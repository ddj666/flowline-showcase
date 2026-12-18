// 通知 outbox 领取和完成事务，写回必须持有当前有效租约。
package publisher

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

var retryDelays = [...]time.Duration{time.Second, 5 * time.Second, 30 * time.Second, 120 * time.Second}

type Claim struct {
	// Event 与 LeaseToken 必须成对使用：回写时用 token 证明仍持有该事件。
	Event      notification.Event
	LeaseToken string
	LeaseUntil time.Time
}

// Outcome 只携带投递错误；Err 为 nil 表示 broker 已确认。
type Outcome struct{ Err error }

// Store 封装 outbox 的领取与完成事务。
type Store struct{ db *gorm.DB }

// NewStore 校验数据库句柄并构造 outbox 存储。
func NewStore(orm *gorm.DB) (*Store, error) {
	if orm == nil {
		return nil, errors.New("database handle is missing")
	}
	return &Store{db: orm}, nil
}

// Claim 在短事务内领取事件并提交，Run 随后进行网络发送。
// 环境SHARE锁用于协调发布与环境重置。
func (s *Store) Claim(ctx context.Context) (*Claim, error) {
	tx := s.db.WithContext(ctx).Begin(nil)
	err := tx.Error
	if err != nil {
		return nil, errors.New("outbox claim transaction unavailable")
	}
	defer tx.Rollback()
	generation, err := mysqlrepo.LockEnvironmentGeneration(tx)
	if err != nil {
		return nil, errors.New("outbox environment unavailable")
	}
	record, err := mysqlrepo.LockOutboxCandidate(tx, generation)
	if errors.Is(err, sql.ErrNoRows) {
		if err := tx.Commit().Error; err != nil {
			return nil, errors.New("outbox claim commit failed")
		}
		return nil, nil
	}
	if err != nil {
		return nil, errors.New("outbox candidate read failed")
	}
	c := Claim{Event: notification.Event{
		EventID: record.EventID, Generation: record.Generation, SchemaVersion: record.SchemaVersion, EventType: record.EventType,
		ApplicationID: record.ApplicationID, TaskID: record.TaskID, RecipientID: record.RecipientID, SourceApplicationEventID: record.SourceApplicationEventID,
	}}
	payload, occurredAt, status, attempt := record.Payload, record.OccurredAt, record.Status, record.AttemptCount
	now, err := database.ReadDatabaseTime(tx)
	if err != nil {
		return nil, errors.New("outbox database time unavailable")
	}
	now = now.UTC()
	if status == "publishing" && attempt == 5 {
		// 第 5 次尝试后仍停留在 publishing 且租约已过期：直接标记失败，不再无限重试。
		err = mysqlrepo.FailExhaustedOutboxLease(tx, now, c.Event.EventID, generation, now).Error
		if err != nil {
			return nil, errors.New("outbox expired lease update failed")
		}
		if err := tx.Commit().Error; err != nil {
			return nil, errors.New("outbox expired lease commit failed")
		}
		return nil, nil
	}
	c.Event.OccurredAt = occurredAt.UTC().Format(time.RFC3339Nano)
	parsed, parseErr := notification.ParseEvent(payload)
	if parseErr != nil || !notification.SameEvent(parsed, c.Event) {
		// payload 与行内字段不一致说明事件已损坏，隔离为失败，绝不重新发布。
		updateErr := mysqlrepo.FailInvalidOutboxPayload(tx, now, c.Event.EventID, generation).Error
		if updateErr != nil {
			return nil, errors.New("invalid outbox payload could not be isolated")
		}
		if err := tx.Commit().Error; err != nil {
			return nil, errors.New("invalid outbox payload isolation failed")
		}
		return nil, nil
	}
	token, err := identifier.NewV4()
	if err != nil {
		return nil, errors.New("outbox lease token generation failed")
	}
	c.LeaseToken = token
	// 写回租约并读回到期时间；Complete 必须携带同一 token 才能修改该事件。
	err = mysqlrepo.LeaseOutboxEvent(tx, token, c.Event.EventID, generation).Error
	if err != nil {
		return nil, errors.New("outbox lease update failed")
	}
	if c.LeaseUntil, err = mysqlrepo.ReadOutboxLeaseUntil(tx, c.Event.EventID, generation, token); err != nil {
		return nil, errors.New("outbox lease readback failed")
	}
	if err := tx.Commit().Error; err != nil {
		return nil, errors.New("outbox claim commit failed")
	}
	return &c, nil
}

// Complete 仅接受当前环境代次中仍有效的租约。
func (s *Store) Complete(ctx context.Context, c *Claim, outcome Outcome) error {
	if c == nil || c.LeaseToken == "" {
		return errors.New("outbox claim is invalid")
	}
	tx := s.db.WithContext(ctx).Begin(nil)
	err := tx.Error
	if err != nil {
		return errors.New("outbox completion transaction unavailable")
	}
	defer tx.Rollback()
	generation, err := mysqlrepo.LockEnvironmentGeneration(tx)
	if err != nil {
		return errors.New("outbox environment unavailable")
	}
	if generation != c.Event.Generation {
		// 环境已重置，旧租约作废；直接放弃本次完成，事件由新环境自行处理。
		return errors.New("outbox lease is stale")
	}
	attempt, err := mysqlrepo.LockOutboxLeaseAttempt(tx, c.Event.EventID, generation, c.LeaseToken)
	if err != nil {
		return errors.New("outbox lease is stale")
	}
	now, err := database.ReadDatabaseTime(tx)
	if err != nil {
		return errors.New("outbox database time unavailable")
	}
	now = now.UTC()
	live, err := mysqlrepo.OutboxLeaseIsLive(tx, c.Event.EventID, generation, c.LeaseToken, now)
	if err != nil || !live {
		// 租约过期或已被其它进程接管：本次投递结果作废，避免重复/丢失计数。
		return errors.New("outbox lease is stale")
	}
	var result *gorm.DB
	if outcome.Err == nil {
		result = mysqlrepo.CompleteOutboxPublish(tx, now, now, c.Event.EventID, generation, c.LeaseToken, now)
		err = result.Error
	} else {
		code := errorCode(outcome.Err)
		if attempt >= 5 {
			result = mysqlrepo.FailOutboxPublish(tx, code, now, c.Event.EventID, generation, c.LeaseToken, now)
			err = result.Error
		} else {
			// 失败按 1s/5s/30s/120s 退避，第 5 次失败改为置 failed。
			delay := retryDelays[attempt-1]
			result = mysqlrepo.RescheduleOutboxPublish(tx, now.Add(delay), code, now, c.Event.EventID, generation, c.LeaseToken, now)
			err = result.Error
		}
	}
	if err != nil {
		return errors.New("outbox completion update failed")
	}
	n, err := result.RowsAffected, result.Error
	if err != nil || n != 1 {
		return errors.New("outbox lease is stale")
	}
	if err := tx.Commit().Error; err != nil {
		return errors.New("outbox completion commit failed")
	}
	return nil
}

// errorCode 把发布错误收敛为 outbox 允许的错误码枚举，未知错误记为 UNKNOWN。
func errorCode(err error) string {
	var pe *notification.PublishError
	if errors.As(err, &pe) {
		switch pe.Code {
		case "CONNECTION_ERROR", "CONFIRM_TIMEOUT", "PUBLISH_NACK", "UNROUTABLE", "INTERNAL_ERROR":
			return pe.Code
		}
	}
	return "UNKNOWN"
}
