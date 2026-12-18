package mysql

import (
	"time"

	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 消费方法使用调用方事务，登记去重仍采用INSERT IGNORE。
func RegisterNotificationConsumption(db *gorm.DB, generation, eventID, recipientID string) *gorm.DB {
	return db.Model(&model.NotificationConsumptionRecord{}).Clauses(clause.Insert{Modifier: "IGNORE"}).Create(map[string]any{
		"generation": generation, "event_id": eventID, "recipient_id": recipientID,
		"status": "pending", "attempt_count": 0, "available_at": gorm.Expr("UTC_TIMESTAMP(6)"),
		"consumed_at": nil, "last_error_code": nil, "created_at": gorm.Expr("UTC_TIMESTAMP(6)"), "updated_at": gorm.Expr("UTC_TIMESTAMP(6)"),
	})
}

func LockNotificationConsumption(db *gorm.DB, generation, eventID, recipientID string) (model.NotificationConsumptionRecord, error) {
	var record model.NotificationConsumptionRecord
	err := db.Model(&model.NotificationConsumptionRecord{}).Select("status,attempt_count,available_at").
		Where("generation=? AND event_id=? AND recipient_id=?", generation, eventID, recipientID).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

// 保存点是事务控制，保留原语句及错误传播，不映射为表模型。
func CreateNotificationWriteSavepoint(db *gorm.DB) *gorm.DB {
	return db.Exec("SAVEPOINT notification_write")
}

func InsertConsumedNotification(db *gorm.DB, id, generation, eventID, recipientID, eventType, applicationID, taskID string, occurredAt time.Time) *gorm.DB {
	return db.Model(&model.NotificationRecord{}).Create(map[string]any{
		"id": id, "generation": generation, "event_id": eventID, "recipient_id": recipientID,
		"event_type": eventType, "application_id": applicationID, "task_id": taskID, "occurred_at": occurredAt,
		"created_at": gorm.Expr("UTC_TIMESTAMP(6)"), "read_at": nil,
	})
}

func CompleteNotificationConsumption(db *gorm.DB, attempt int, generation, eventID, recipientID string) *gorm.DB {
	return db.Model(&model.NotificationConsumptionRecord{}).Where("generation=? AND event_id=? AND recipient_id=? AND status='pending'", generation, eventID, recipientID).
		UpdateColumns(map[string]any{"status": "consumed", "attempt_count": attempt, "consumed_at": gorm.Expr("UTC_TIMESTAMP(6)"), "last_error_code": nil, "updated_at": gorm.Expr("UTC_TIMESTAMP(6)")})
}

func ReadNotificationOutbox(db *gorm.DB, generation, eventID, recipientID string) (model.OutboxEventRecord, error) {
	var record model.OutboxEventRecord
	err := db.Model(&model.OutboxEventRecord{}).Select("schema_version,event_type,application_id,task_id,recipient_id,source_application_event_id,occurred_at,payload").
		Where("generation=? AND event_id=? AND recipient_id=?", generation, eventID, recipientID).Take(&record).Error
	return record, database.RecordReadError(err)
}

func RollbackNotificationWriteSavepoint(db *gorm.DB) *gorm.DB {
	return db.Exec("ROLLBACK TO SAVEPOINT notification_write")
}

func RecordNotificationConsumptionFailure(db *gorm.DB, state string, attempt, delaySeconds int, code, generation, eventID, recipientID string) *gorm.DB {
	return db.Model(&model.NotificationConsumptionRecord{}).Where("generation=? AND event_id=? AND recipient_id=? AND status='pending'", generation, eventID, recipientID).
		UpdateColumns(map[string]any{"status": state, "attempt_count": attempt, "available_at": gorm.Expr("DATE_ADD(UTC_TIMESTAMP(6),INTERVAL ? SECOND)", delaySeconds), "last_error_code": code, "updated_at": gorm.Expr("UTC_TIMESTAMP(6)")})
}

func ReadNotificationConsumptionAvailableAt(db *gorm.DB, generation, eventID, recipientID string) (time.Time, error) {
	var record model.NotificationConsumptionRecord
	err := db.Model(&model.NotificationConsumptionRecord{}).Select("available_at").Where("generation=? AND event_id=? AND recipient_id=?", generation, eventID, recipientID).Take(&record).Error
	return record.AvailableAt, database.RecordReadError(err)
}

type NotificationRetry struct {
	Generation   string
	EventID      string
	RecipientID  string
	AttemptCount int
	AvailableAt  time.Time
	Payload      []byte
}

func ReadDueNotificationRetries(db *gorm.DB, through time.Time, after *NotificationRetry, limit int) ([]NotificationRetry, error) {
	query := db.Table("notification_consumptions c").
		Select("c.generation,c.event_id,c.recipient_id,c.attempt_count,c.available_at,o.payload").
		Joins("JOIN environment_meta m ON m.singleton_id=1 AND m.generation=c.generation").
		Joins("JOIN outbox_events o ON o.generation=c.generation AND o.event_id=c.event_id AND o.recipient_id=c.recipient_id").
		Where("c.status='pending' AND c.attempt_count>0 AND c.available_at<=?", through)
	if after != nil {
		query = query.Where("(c.available_at>? OR (c.available_at=? AND (c.event_id,c.recipient_id)>(?,?)))",
			after.AvailableAt, after.AvailableAt, after.EventID, after.RecipientID)
	}
	var rows []NotificationRetry
	err := query.Order("c.available_at,c.event_id,c.recipient_id").Limit(limit).Find(&rows).Error
	return rows, err
}

func DiscardNotificationRetry(db *gorm.DB, row NotificationRetry, code string) error {
	return db.Model(&model.NotificationConsumptionRecord{}).
		Where("generation=? AND event_id=? AND recipient_id=? AND status='pending' AND attempt_count=?", row.Generation, row.EventID, row.RecipientID, row.AttemptCount).
		UpdateColumns(map[string]any{"status": "discarded", "last_error_code": code, "updated_at": gorm.Expr("UTC_TIMESTAMP(6)")}).Error
}

// 来源校验只读取身份、状态和时间，不读取采购内容。
func ReadSequentialNotificationSource(db *gorm.DB, generation, eventID string) (SequentialNotificationSource, error) {
	var row SequentialNotificationSource
	err := sequentialNotificationSource(db).Where("e.operation_generation=? AND e.id=?", generation, eventID).Take(&row).Error
	return row, database.RecordReadError(err)
}

func ReadSequentialNotificationSources(db *gorm.DB, generation string, ids []string) (map[string]SequentialNotificationSource, error) {
	var rows []SequentialNotificationSource
	if err := sequentialNotificationSource(db).Where("e.operation_generation=? AND e.id IN ?", generation, ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	sources := make(map[string]SequentialNotificationSource, len(rows))
	for _, row := range rows {
		sources[row.EventID] = row
	}
	return sources, nil
}

func sequentialNotificationSource(db *gorm.DB) *gorm.DB {
	lastStep := db.Model(&model.ApplicationStepRecord{}).Select("MAX(step_order)").Where("application_id=a.id")
	return db.Model(&model.ApplicationEventRecord{}).Table("application_events e").
		Select(`e.id AS event_id,e.kind,e.application_id AS event_application_id,e.task_id AS event_task_id,e.actor_id,e.occurred_at,
t.application_id AS task_application_id,t.node_id AS step_id,t.approver_id,t.status AS task_status,t.result,
t.created_at AS task_created_at,t.completed_at AS task_completed_at,a.applicant_id,a.status AS application_status,
a.completed_at AS application_completed_at,ss.schema_version AS snapshot_schema,s.step_order,
(?) AS last_step_order,s.approver_id AS fixed_approver_id`, lastStep).
		Joins("JOIN approval_tasks t ON t.id=e.task_id").Joins("JOIN applications a ON a.id=t.application_id").
		Joins("JOIN submission_snapshots ss ON ss.application_id=a.id").
		Joins("JOIN application_step_snapshots s ON s.application_id=t.application_id AND s.step_id=t.node_id")
}

type SequentialNotificationSource struct {
	EventID                                           string
	Kind, EventApplicationID, EventTaskID, ActorID    string
	OccurredAt                                        time.Time
	TaskApplicationID, StepID, ApproverID, TaskStatus string
	Result                                            *string
	TaskCreatedAt                                     time.Time
	TaskCompletedAt                                   *time.Time
	ApplicantID, ApplicationStatus                    string
	ApplicationCompletedAt                            *time.Time
	SnapshotSchema                                    int
	StepOrder, LastStepOrder                          int
	FixedApproverID                                   string
}

func LockNotificationConsumptionForReplay(db *gorm.DB, generation, eventID, recipient string) (string, error) {
	var row model.NotificationConsumptionRecord
	err := db.Model(&model.NotificationConsumptionRecord{}).Select("status").Where("generation=? AND event_id=? AND recipient_id=?", generation, eventID, recipient).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&row).Error
	return row.Status, err
}

func ResetFailedNotificationConsumption(db *gorm.DB, generation, eventID, recipient string) *gorm.DB {
	return db.Model(&model.NotificationConsumptionRecord{}).Where("generation=? AND event_id=? AND recipient_id=? AND status='failed'", generation, eventID, recipient).UpdateColumns(map[string]any{
		"status": "pending", "attempt_count": 0, "available_at": gorm.Expr("UTC_TIMESTAMP(6)"), "consumed_at": nil, "last_error_code": nil, "updated_at": gorm.Expr("UTC_TIMESTAMP(6)"),
	})
}
