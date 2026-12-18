// replay.go 是通知重放的管理面：Preview 列出当前 generation 的失败事件，
// Replay 在确认预览值后把原始 outbox 事件重新排期，交给发布/消费端处理。
// 关键不变量：只重放当前 generation 的事件；replayCount 必须与预览一致以防并发
// 误放；不创建第二条事件/通知，也不做任何网络 I/O。
package replay

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

// ErrStale 表示预览已过期或事件不再满足重放前置条件；ErrInvalid 表示请求字段非法。
var ErrStale = errors.New("notification replay preview is stale or ineligible")
var ErrInvalid = errors.New("invalid notification replay request")

// Failure is a read-only record of a failed notification eligible for replay.
type Failure = mysqlrepo.NotificationReplayFailure

// Request 是执行重放所需的精确预览字段：类型、事件、代次与期望重放计数。
type Request struct {
	Kind                string
	EventID             string
	Generation          string
	ExpectedReplayCount int64
}

// Store 在管理库上执行预览与重放事务。
type Store struct{ db *gorm.DB }

// NewStore 校验数据库句柄并构造重放存储。
func NewStore(orm *gorm.DB) (*Store, error) {
	if orm == nil {
		return nil, errors.New("database handle is missing")
	}
	return &Store{db: orm}, nil
}

// Validate 校验 kind、UUID 格式、代次与重放计数上限。
func (r Request) Validate() error {
	if (r.Kind != "publication" && r.Kind != "consumption") || !identifier.ValidUUID(r.EventID) || !identifier.ValidUUID(r.Generation) || r.ExpectedReplayCount < 0 || r.ExpectedReplayCount >= int64(domaincmd.MaxSafeInteger) {
		return ErrInvalid
	}
	return nil
}

// Preview reads one consistent current-generation snapshot and never mutates it.
// The limit bounds output; an exact event must be selected for each apply.
func (s *Store) Preview(ctx context.Context) ([]Failure, error) {
	// 只读可重复读：保证预览列表来自同一快照，且不会修改任何状态。
	tx := s.db.WithContext(ctx).Begin(&sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	err := tx.Error
	if err != nil {
		return nil, errors.New("notification failure preview unavailable")
	}
	defer tx.Rollback()
	gen, err := mysqlrepo.ReadEnvironmentGeneration(tx)
	if err != nil {
		return nil, errors.New("notification environment unavailable")
	}
	rows, err := mysqlrepo.ReadNotificationReplayFailures(tx, gen)
	if err != nil {
		return nil, errors.New("notification failure preview unavailable")
	}
	if err = tx.Commit().Error; err != nil {
		return nil, errors.New("notification failure preview unavailable")
	}
	return rows, nil
}

// Replay schedules the original immutable outbox event for the normal publisher.
// It never performs network I/O or creates a second event/notification.
func (s *Store) Replay(ctx context.Context, r Request) error {
	if err := r.Validate(); err != nil {
		return err
	}
	tx := s.db.WithContext(ctx).Begin(nil)
	err := tx.Error
	if err != nil {
		return errors.New("notification replay unavailable")
	}
	defer tx.Rollback()
	gen, err := mysqlrepo.LockEnvironmentGeneration(tx)
	if err != nil {
		return errors.New("notification environment unavailable")
	}
	if gen != r.Generation {
		// 代次必须与预览一致；环境重置后旧的预览结果自动失效。
		return ErrStale
	}
	row, err := mysqlrepo.LockOutboxForReplay(tx, gen, r.EventID)
	status, recipient, count := row.Status, row.RecipientID, int64(row.ReplayCount)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrStale
	}
	if err != nil {
		return errors.New("notification replay unavailable")
	}
	if count != r.ExpectedReplayCount {
		// 重放计数充当乐观锁：预览后被他人重放过则计数已变化，拒绝本次操作。
		return ErrStale
	}
	if r.Kind == "publication" {
		// 发布重放只接受 failed 的 outbox 事件。
		if status != "failed" {
			return ErrStale
		}
	} else {
		// 消费重放要求 outbox 已发布，且对应消费记录处于 failed。
		if status != "published" {
			return ErrStale
		}
		cs, err := mysqlrepo.LockNotificationConsumptionForReplay(tx, gen, r.EventID, recipient)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrStale
		}
		if err != nil {
			return errors.New("notification replay unavailable")
		}
		if cs != "failed" {
			return ErrStale
		}
		if err = mysqlrepo.ResetFailedNotificationConsumption(tx, gen, r.EventID, recipient).Error; err != nil {
			return errors.New("notification replay unavailable")
		}
	}
	// 只把原事件重新排期（重置可执行时间/状态），绝不复制出第二条事件。
	result := mysqlrepo.ScheduleOutboxReplay(tx, gen, r.EventID, count)
	err = result.Error
	if err != nil {
		return errors.New("notification replay unavailable")
	}
	if result.RowsAffected != 1 {
		return ErrStale
	}
	if err = tx.Commit().Error; err != nil {
		return errors.New("notification replay commit outcome unknown; preview again before any retry")
	}
	return nil
}

// CheckSchema 只读检查当前数据库结构是否已应用，不执行安装或迁移。
func CheckSchema(ctx context.Context, orm *gorm.DB) error {
	if orm == nil {
		return errors.New("database handle is missing")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	record, err := database.ReadLatestMigration(orm.WithContext(ctx))
	if err != nil || !migrations.SupportedSchema(int64(record.VersionID)) || !record.IsApplied {
		return errors.New("notification schema is not ready")
	}
	return nil
}
