package mysql

import (
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func EnqueueNotificationTx(tx *gorm.DB, event notification.Event) error {
	if tx == nil {
		return errors.New("notification transaction is required")
	}
	payload, err := notification.EncodeEvent(event)
	if err != nil {
		return err
	}
	occurredAt, err := time.Parse(time.RFC3339Nano, event.OccurredAt)
	if err != nil {
		return err
	}
	err = tx.Model(&model.OutboxEventRecord{}).Create(map[string]any{
		"event_id": event.EventID, "generation": event.Generation, "schema_version": event.SchemaVersion,
		"event_type": event.EventType, "application_id": event.ApplicationID, "task_id": event.TaskID,
		"recipient_id": event.RecipientID, "source_application_event_id": event.SourceApplicationEventID,
		"occurred_at": occurredAt.UTC(), "payload": gorm.Expr("CAST(? AS JSON)", string(payload)),
		"status": "pending", "attempt_count": 0, "available_at": occurredAt.UTC(),
		"lease_token": nil, "lease_until": nil, "published_at": nil, "last_error_code": nil,
		"replay_count": 0, "replayed_at": nil, "created_at": occurredAt.UTC(), "updated_at": occurredAt.UTC(),
	}).Error
	return err
}

// 发布存储使用调用方短事务，领取候选时跳过已锁定记录。
func LockOutboxCandidate(db *gorm.DB, generation string) (model.OutboxEventRecord, error) {
	var record model.OutboxEventRecord
	err := db.Model(&model.OutboxEventRecord{}).
		Select("event_id,generation,event_type,application_id,task_id,recipient_id,source_application_event_id,occurred_at,payload,status,attempt_count,schema_version").
		Where("generation=? AND ((status='pending' AND attempt_count<5 AND available_at<=UTC_TIMESTAMP(6)) OR (status='publishing' AND lease_until<=UTC_TIMESTAMP(6)))", generation).
		Order("available_at,created_at,event_id").Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

func FailExhaustedOutboxLease(db *gorm.DB, updatedAt time.Time, eventID, generation string, expiredAt time.Time) *gorm.DB {
	return db.Model(&model.OutboxEventRecord{}).
		Where("event_id=? AND generation=? AND status='publishing' AND attempt_count=5 AND lease_until<=?", eventID, generation, expiredAt).
		UpdateColumns(map[string]any{"status": "failed", "lease_token": nil, "lease_until": nil, "last_error_code": "CONFIRM_TIMEOUT", "updated_at": updatedAt})
}

func FailInvalidOutboxPayload(db *gorm.DB, now time.Time, eventID, generation string) *gorm.DB {
	return db.Model(&model.OutboxEventRecord{}).Where("event_id=? AND generation=?", eventID, generation).
		UpdateColumns(map[string]any{"status": "failed", "attempt_count": 5, "lease_token": nil, "lease_until": nil, "last_error_code": "INTERNAL_ERROR", "updated_at": now})
}

func LeaseOutboxEvent(db *gorm.DB, token, eventID, generation string) *gorm.DB {
	return db.Model(&model.OutboxEventRecord{}).Where("event_id=? AND generation=?", eventID, generation).UpdateColumns(map[string]any{
		"status": "publishing", "attempt_count": gorm.Expr("attempt_count+1"), "lease_token": token,
		"lease_until": gorm.Expr("DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 60 SECOND)"), "last_error_code": nil, "updated_at": gorm.Expr("UTC_TIMESTAMP(6)"),
	})
}

func ReadOutboxLeaseUntil(db *gorm.DB, eventID, generation, token string) (time.Time, error) {
	var record model.OutboxEventRecord
	err := db.Model(&model.OutboxEventRecord{}).Select("lease_until").Where("event_id=? AND generation=? AND lease_token=?", eventID, generation, token).Take(&record).Error
	if err != nil {
		return time.Time{}, database.RecordReadError(err)
	}
	if record.LeaseUntil == nil {
		return time.Time{}, errors.New("outbox lease deadline is missing")
	}
	return *record.LeaseUntil, nil
}

func LockOutboxLeaseAttempt(db *gorm.DB, eventID, generation, token string) (int, error) {
	var record model.OutboxEventRecord
	err := db.Model(&model.OutboxEventRecord{}).Select("attempt_count").Where("event_id=? AND generation=? AND status='publishing' AND lease_token=?", eventID, generation, token).
		Clauses(clause.Locking{Strength: "UPDATE"}).Take(&record).Error
	return record.AttemptCount, database.RecordReadError(err)
}

func OutboxLeaseIsLive(db *gorm.DB, eventID, generation, token string, now time.Time) (bool, error) {
	var count int64
	err := liveOutboxLease(db, eventID, generation, token, now).Count(&count).Error
	return count > 0, err
}

func CompleteOutboxPublish(db *gorm.DB, publishedAt, updatedAt time.Time, eventID, generation, token string, now time.Time) *gorm.DB {
	return liveOutboxLease(db, eventID, generation, token, now).UpdateColumns(map[string]any{
		"status": "published", "lease_token": nil, "lease_until": nil, "published_at": publishedAt, "last_error_code": nil, "updated_at": updatedAt,
	})
}

func FailOutboxPublish(db *gorm.DB, code string, updatedAt time.Time, eventID, generation, token string, now time.Time) *gorm.DB {
	return liveOutboxLease(db, eventID, generation, token, now).UpdateColumns(map[string]any{
		"status": "failed", "lease_token": nil, "lease_until": nil, "last_error_code": code, "updated_at": updatedAt,
	})
}

func RescheduleOutboxPublish(db *gorm.DB, availableAt time.Time, code string, updatedAt time.Time, eventID, generation, token string, now time.Time) *gorm.DB {
	return liveOutboxLease(db, eventID, generation, token, now).UpdateColumns(map[string]any{
		"status": "pending", "available_at": availableAt, "lease_token": nil, "lease_until": nil, "last_error_code": code, "updated_at": updatedAt,
	})
}

func liveOutboxLease(db *gorm.DB, eventID, generation, token string, now time.Time) *gorm.DB {
	return db.Model(&model.OutboxEventRecord{}).Where("event_id=? AND generation=? AND status='publishing' AND lease_token=? AND lease_until>?", eventID, generation, token, now)
}

func LockOutboxForReplay(db *gorm.DB, generation, eventID string) (model.OutboxEventRecord, error) {
	var row model.OutboxEventRecord
	err := db.Model(&model.OutboxEventRecord{}).Select("status,recipient_id,replay_count").Where("generation=? AND event_id=?", generation, eventID).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&row).Error
	return row, err
}

func ScheduleOutboxReplay(db *gorm.DB, generation, eventID string, expected int64) *gorm.DB {
	return db.Model(&model.OutboxEventRecord{}).Where("generation=? AND event_id=? AND replay_count=?", generation, eventID, expected).UpdateColumns(map[string]any{
		"status": "pending", "attempt_count": 0, "available_at": gorm.Expr("UTC_TIMESTAMP(6)"), "lease_token": nil, "lease_until": nil, "published_at": nil, "last_error_code": nil,
		"replay_count": gorm.Expr("replay_count+1"), "replayed_at": gorm.Expr("UTC_TIMESTAMP(6)"), "updated_at": gorm.Expr("UTC_TIMESTAMP(6)"),
	})
}

// NotificationReplayFailure 是一条可重放失败的只读快照：类型、事件、代次、重放次数与错误码。
type NotificationReplayFailure struct {
	Kind        string `json:"kind"`
	EventID     string `json:"eventId"`
	Generation  string `json:"generation"`
	ReplayCount int64  `json:"replayCount"`
	ErrorCode   string `json:"errorCode"`
}

func ReadNotificationReplayFailures(db *gorm.DB, generation string) ([]NotificationReplayFailure, error) {
	publication := db.Model(&model.OutboxEventRecord{}).Table("outbox_events o").
		Select("'publication' AS kind,o.event_id,o.generation,o.replay_count,o.last_error_code AS error_code").Where("o.generation=? AND o.status='failed'", generation)
	consumption := db.Model(&model.OutboxEventRecord{}).Table("outbox_events o").
		Select("'consumption' AS kind,o.event_id,o.generation,o.replay_count,c.last_error_code AS error_code").
		Joins("JOIN notification_consumptions c ON c.generation=o.generation AND c.event_id=o.event_id AND c.recipient_id=o.recipient_id").
		Where("o.generation=? AND o.status='published' AND c.status='failed'", generation)
	rows := make([]NotificationReplayFailure, 0)
	err := db.Table("(? UNION ALL ?) AS failures", publication, consumption).Select("kind,event_id,generation,replay_count,error_code").Order("event_id,kind").Limit(100).Find(&rows).Error
	return rows, err
}
