package shared

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"

	"github.com/go-sql-driver/mysql"
	"gorm.io/gorm"
)

var (
	ErrReadInvalidInput       = errors.New("invalid input")
	ErrReadNotFound           = errors.New("not found")
	ErrReadStorageUnavailable = errors.New("storage unavailable")
)

func BeginReadTransaction(ctx context.Context, db *gorm.DB, sessions *auth.Service, token, generation string) (*gorm.DB, auth.Session, error) {
	return beginAuthenticatedTransaction(ctx, db, sessions, token, generation, false)
}

func BeginReadOnlyTransaction(ctx context.Context, db *gorm.DB, sessions *auth.Service, token, generation string) (*gorm.DB, auth.Session, error) {
	return beginAuthenticatedTransaction(ctx, db, sessions, token, generation, true)
}

func beginAuthenticatedTransaction(ctx context.Context, db *gorm.DB, sessions *auth.Service, token, generation string, readOnly bool) (*gorm.DB, auth.Session, error) {
	if db == nil || sessions == nil {
		return nil, auth.Session{}, ErrReadStorageUnavailable
	}

	tx := db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: readOnly})
	err := tx.Error
	if err != nil {
		return nil, auth.Session{}, ErrReadStorageUnavailable
	}
	identity, err := sessions.AuthenticateTx(tx, token, generation)
	if err != nil {
		_ = tx.Rollback()
		return nil, auth.Session{}, err
	}
	return tx, identity, nil
}

func Principal(session auth.Session) identity.Principal {
	return identity.Principal{ID: session.User.ID, Active: session.User.Active, Qualifications: session.User.Qualifications}
}

func DbErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return ErrReadNotFound
	}
	return ErrReadStorageUnavailable
}

func BeginOperationTransaction(ctx context.Context, db *gorm.DB) (*gorm.DB, error) {
	tx := db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	return tx, tx.Error
}

// RetryableTransactionError 识别 MySQL 死锁(1213)与锁等待超时(1205)，二者可安全重试。
func RetryableTransactionError(err error) bool {
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) {
		return mysqlErr.Number == 1213 || mysqlErr.Number == 1205
	}
	return false
}

// DuplicateKeyError 识别 MySQL 唯一键冲突(1062)，用于操作登记阶段的并发重试。
func DuplicateKeyError(err error) bool {
	var mysqlErr *mysql.MySQLError
	return errors.As(err, &mysqlErr) && mysqlErr.Number == 1062
}

// RetryableRolledBackWrite accepts only raw lock errors from an uncommitted attempt.
func RetryableRolledBackWrite(err error) bool {
	var known *Error
	return !errors.As(err, &known) && RetryableTransactionError(err)
}

// WaitBackoff 按尝试次数做线性退避等待，可被上下文取消。
func WaitBackoff(ctx context.Context, attempt int) error {
	delay := time.Duration(attempt+1) * 20 * time.Millisecond
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// retryWrite只统一重试次数和等待，权限、锁和事务仍由具体写入动作负责。
func RetryWrite(ctx context.Context, execute func() error, retryable func(error) bool) error {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		err = execute()
		if err == nil || !retryable(err) || attempt == 2 || ctx.Err() != nil {
			break
		}
		if err = WaitBackoff(ctx, attempt); err != nil {
			break
		}
	}
	return err
}
