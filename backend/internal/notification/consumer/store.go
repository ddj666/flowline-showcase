// store.go 是通知消费端的持久化状态机：一条消息要么写入 notifications 并标记
// consumed，要么回滚到保存点后记录有界重试；重复投递只返回 DUPLICATE/TERMINAL。
// 关键不变量：消费记录按 (generation, eventId, recipientId) 唯一；失败尝试与退避
// 时间必须和业务写入处于同一事务，禁止出现「写了通知但没记消费」的状态。
package consumer

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

// 消费动作与结果类型由 domain/notification 维护，本包保留同名别名供现有调用代码使用。
type Action = notification.Action
type Outcome = notification.Outcome

const (
	Ack        = notification.Ack
	Retry      = notification.Retry
	Quarantine = notification.Quarantine
)

// Store 用调用方提供的数据库句柄执行消费事务。
type Store struct {
	db              *gorm.DB
	publishHint     func(context.Context, notification.Hint) error
	failedPublishes atomic.Uint64
}

// ErrStorageUnavailable 表示投递失败且没有可持久化的重试状态；错误值由领域层维护。
var ErrStorageUnavailable = notification.ErrStorageUnavailable

var retryDelays = [...]time.Duration{time.Second, 5 * time.Second, 30 * time.Second, 120 * time.Second}

// NewStore 校验数据库句柄并构造消费者存储。
func NewStore(orm *gorm.DB) (*Store, error) {
	if orm == nil {
		return nil, errors.New("database handle is missing")
	}
	return &Store{db: orm}, nil
}

func (s *Store) WithNotificationHints(publish func(context.Context, notification.Hint) error) *Store {
	return &Store{db: s.db, publishHint: publish}
}

// Process handles one delivery in a database transaction. Notification creation
// and the successful receipt commit together. Failed writes roll back to a
// savepoint, then persist the bounded attempt and delay in that same transaction.
func (s *Store) Process(ctx context.Context, raw []byte) (Outcome, error) {
	event, err := notification.ParseEvent(raw)
	if err != nil {
		// 无法解析的消息直接隔离：确认并丢弃，避免毒消息被无限重投。
		return Outcome{Action: Quarantine, Code: "INVALID_SCHEMA"}, nil
	}
	if err := ctx.Err(); err != nil {
		return Outcome{}, err
	}
	tx := s.db.WithContext(ctx).Begin(nil)
	err = tx.Error
	if err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	defer tx.Rollback()

	generation, err := mysqlrepo.LockEnvironmentGeneration(tx)
	if err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	if generation != event.Generation {
		// generation 变化说明环境已重置，旧消息直接确认丢弃，避免污染新数据。
		if err := tx.Commit().Error; err != nil {
			return Outcome{}, ErrStorageUnavailable
		}
		return Outcome{Action: Ack, Code: "STALE_GENERATION"}, nil
	}
	// 消费前回查 outbox 与源事件，防止伪造、篡改或陈旧消息被写入通知。
	if err := verifyOutbox(tx, event); err != nil {
		if errors.Is(err, sql.ErrNoRows) || errors.Is(err, errEventMismatch) {
			return Outcome{Action: Quarantine, Code: "EVENT_MISMATCH"}, nil
		}
		return Outcome{}, ErrStorageUnavailable
	}

	// 先按唯一键注册消费记录再加锁读取，保证并发投递只有一个执行者继续。
	err = mysqlrepo.RegisterNotificationConsumption(tx, event.Generation, event.EventID, event.RecipientID).Error
	if err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	receipt, err := mysqlrepo.LockNotificationConsumption(tx, event.Generation, event.EventID, event.RecipientID)
	if err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	status, attempts, availableAt := receipt.Status, receipt.AttemptCount, receipt.AvailableAt
	switch status {
	case "consumed", "failed", "discarded":
		// 终态直接确认：consumed 表示已写过通知，其余表示该事件不再重试。
		if err := tx.Commit().Error; err != nil {
			return Outcome{}, ErrStorageUnavailable
		}
		if status == "consumed" {
			return Outcome{Action: Ack, Code: "DUPLICATE"}, nil
		}
		return Outcome{Action: Ack, Code: "TERMINAL"}, nil
	case "pending":
	default:
		return Outcome{}, ErrStorageUnavailable
	}
	dbNow, err := database.ReadDatabaseTime(tx)
	if err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	if availableAt.After(dbNow) {
		// 还没到退避时间，保留已持久化的重试计划。
		if err := tx.Commit().Error; err != nil {
			return Outcome{}, ErrStorageUnavailable
		}
		return Outcome{Action: Retry, RetryAt: availableAt.UTC(), Code: "BACKOFF"}, nil
	}
	nextAttempt := int(attempts) + 1
	if nextAttempt > 5 {
		// 超过 5 次仍失败：确认并丢弃，避免永久占用队列。
		return Outcome{Action: Ack, Code: "TERMINAL"}, nil
	}
	// 通知写入单独设保存点：失败时回滚到此处，同时保留外层事务记录失败尝试。
	if err := mysqlrepo.CreateNotificationWriteSavepoint(tx).Error; err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	id, idErr := newID()
	if idErr != nil {
		return s.persistFailure(tx, event, nextAttempt)
	}
	occurredAt, _ := time.Parse(time.RFC3339Nano, event.OccurredAt)
	err = mysqlrepo.InsertConsumedNotification(tx, id, event.Generation, event.EventID, event.RecipientID, event.EventType, event.ApplicationID, event.TaskID, occurredAt.UTC()).Error
	if err != nil {
		return s.persistFailure(tx, event, nextAttempt)
	}
	result := mysqlrepo.CompleteNotificationConsumption(tx, nextAttempt, event.Generation, event.EventID, event.RecipientID)
	err = result.Error
	if err != nil {
		return s.persistFailure(tx, event, nextAttempt)
	}
	if n, err := result.RowsAffected, result.Error; err != nil || n != 1 {
		return s.persistFailure(tx, event, nextAttempt)
	}
	if err := tx.Commit().Error; err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	if s.publishHint != nil {
		hint := notification.Hint{Generation: event.Generation, RecipientID: event.RecipientID, NotificationID: id}
		if err := s.publishHint(ctx, hint); err != nil {
			slog.Warn("notification hint publish failed", "role", "consumer", "failures", s.failedPublishes.Add(1))
		}
	}
	return Outcome{Action: Ack}, nil
}

var errEventMismatch = errors.New("notification event does not match its source")

func verifyOutbox(tx *gorm.DB, event notification.Event) error {
	record, err := mysqlrepo.ReadNotificationOutbox(tx, event.Generation, event.EventID, event.RecipientID)
	if err != nil {
		return err
	}
	stored, err := notification.ParseEvent(record.Payload)
	if err != nil || record.SchemaVersion != event.SchemaVersion || record.EventType != event.EventType || record.ApplicationID != event.ApplicationID || record.TaskID != event.TaskID || record.RecipientID != event.RecipientID || record.SourceApplicationEventID != event.SourceApplicationEventID || !record.OccurredAt.UTC().Equal(parseOccurredAt(event.OccurredAt)) || !notification.SameEvent(stored, event) {
		return errEventMismatch
	}
	return verifySequentialSource(tx, event)
}

func parseOccurredAt(value string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, value)
	return t.UTC()
}

// persistFailure 回滚通知写入的保存点，并把有界重试次数与退避时间写回消费记录；
// 达到上限时置 failed 并确认，不再重投。
func (s *Store) persistFailure(tx *gorm.DB, event notification.Event, attempt int) (Outcome, error) {
	if err := mysqlrepo.RollbackNotificationWriteSavepoint(tx).Error; err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	code := "STORAGE_ERROR"
	state := "pending"
	var delay time.Duration
	if attempt >= 5 {
		state = "failed"
	} else {
		delay = retryDelays[attempt-1]
	}
	if err := mysqlrepo.RecordNotificationConsumptionFailure(tx, state, attempt, int(delay.Seconds()), code, event.Generation, event.EventID, event.RecipientID).Error; err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	var availableAt time.Time
	if attempt < 5 {
		var err error
		if availableAt, err = mysqlrepo.ReadNotificationConsumptionAvailableAt(tx, event.Generation, event.EventID, event.RecipientID); err != nil {
			return Outcome{}, ErrStorageUnavailable
		}
	}
	if err := tx.Commit().Error; err != nil {
		return Outcome{}, ErrStorageUnavailable
	}
	if attempt >= 5 {
		return Outcome{Action: Ack, Code: "FAILED"}, nil
	}
	return Outcome{Action: Retry, RetryAt: availableAt.UTC(), Code: code}, nil
}

func newID() (string, error) {
	id, err := identifier.NewV4()
	if err != nil {
		return "", errors.New("notification ID generation failed")
	}
	return id, nil
}

// Delayed deliveries remain valid after a task finishes. Current eligibility is
// enforced when reading the referenced application, not by rewriting its notice.
func verifySequentialSource(tx *gorm.DB, event notification.Event) error {
	source, err := mysqlrepo.ReadSequentialNotificationSource(tx, event.Generation, event.SourceApplicationEventID)
	if err != nil {
		return err
	}
	if !SequentialSourceMatches(event, source) {
		return errEventMismatch
	}
	return nil
}

// SequentialSourceMatches applies the same durable-source checks during delivery and offline audits.
func SequentialSourceMatches(event notification.Event, source mysqlrepo.SequentialNotificationSource) bool {
	occurredAt := parseOccurredAt(event.OccurredAt)
	if source.SnapshotSchema != 2 || source.EventApplicationID != event.ApplicationID || source.TaskApplicationID != event.ApplicationID || source.EventTaskID != event.TaskID || source.ApproverID != source.FixedApproverID || !source.OccurredAt.UTC().Equal(occurredAt) {
		return false
	}
	if event.EventType == "task.activated" {
		if source.Kind != "taskActivated" || event.RecipientID != source.FixedApproverID || !source.TaskCreatedAt.UTC().Equal(occurredAt) {
			return false
		}
		return true
	}
	result := "approved"
	if event.EventType == "application.rejected" {
		result = "rejected"
	}
	if source.Kind != result || source.ActorID != source.ApproverID || event.RecipientID != source.ApplicantID || source.TaskStatus != "done" || source.Result == nil || *source.Result != result || source.ApplicationStatus != result || source.TaskCompletedAt == nil || source.ApplicationCompletedAt == nil || !source.TaskCompletedAt.UTC().Equal(occurredAt) || !source.ApplicationCompletedAt.UTC().Equal(occurredAt) {
		return false
	}
	if result == "approved" && source.StepOrder != source.LastStepOrder {
		return false
	}
	return true
}
