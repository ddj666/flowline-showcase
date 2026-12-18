package database

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

var ErrMaintenanceBusy = errors.New("another database maintenance write is active")
var errMaintenanceLock = errors.New("database maintenance lock unavailable")

// AcquireMaintenanceLock reserves the SQL session used for both the lock and the maintenance transaction.
func AcquireMaintenanceLock(ctx context.Context, db *sql.DB) (*sql.Conn, func(), error) {
	if db == nil {
		return nil, nil, errMaintenanceLock
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, nil, errMaintenanceLock
	}
	var schema string
	if err := conn.QueryRowContext(ctx, "SELECT DATABASE()").Scan(&schema); err != nil || schema == "" {
		_ = conn.Close()
		return nil, nil, errMaintenanceLock
	}
	release, err := acquireNamedLock(ctx, conn, "flowline:maintenance:"+schema)
	if err != nil {
		return nil, nil, err
	}
	return conn, release, nil
}

// AcquireInstallationLock serializes installers targeting the same schema, including before it exists.
func AcquireInstallationLock(ctx context.Context, db *sql.DB, schema string) (func(), error) {
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, errMaintenanceLock
	}
	return acquireNamedLock(ctx, conn, "flowline:install:"+schema)
}

func acquireNamedLock(ctx context.Context, conn *sql.Conn, name string) (func(), error) {
	if len(name) > 64 {
		digest := sha256.Sum256([]byte(name))
		name = hex.EncodeToString(digest[:])
	}
	var acquired sql.NullInt64
	if err := conn.QueryRowContext(ctx, "SELECT GET_LOCK(?, 0)", name).Scan(&acquired); err != nil || !acquired.Valid {
		discardConnection(conn)
		return nil, errMaintenanceLock
	}
	if acquired.Int64 != 1 {
		_ = conn.Close()
		return nil, ErrMaintenanceBusy
	}
	return sync.OnceFunc(func() {
		releaseCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		var released sql.NullInt64
		if err := conn.QueryRowContext(releaseCtx, "SELECT RELEASE_LOCK(?)", name).Scan(&released); err != nil || !released.Valid || released.Int64 != 1 {
			discardConnection(conn)
			return
		}
		_ = conn.Close()
	}), nil
}

func discardConnection(conn *sql.Conn) {
	_ = conn.Raw(func(any) error { return driver.ErrBadConn })
	_ = conn.Close()
}
