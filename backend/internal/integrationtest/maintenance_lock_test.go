//go:build integration

package integrationtest

import (
	"errors"
	"os"
	"strconv"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
)

func checkMaintenanceLocks(t *testing.T, f fixture) {
	t.Helper()
	ctx := t.Context()
	conn, release, err := database.AcquireMaintenanceLock(ctx, f.db)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, unlock, busy := database.AcquireMaintenanceLock(ctx, f.db); !errors.Is(busy, database.ErrMaintenanceBusy) {
		if unlock != nil {
			unlock()
		}
		t.Fatalf("same database lock: %v", busy)
	}
	var lockSessionID uint64
	if err := conn.QueryRowContext(ctx, "SELECT CONNECTION_ID()").Scan(&lockSessionID); err != nil {
		t.Fatal(err)
	}
	orm, err := database.FromSQLConnection(conn)
	if err != nil {
		t.Fatal(err)
	}
	tx := orm.WithContext(ctx).Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	var transactionID uint64
	if err := tx.Raw("SELECT CONNECTION_ID()").Row().Scan(&transactionID); err != nil || transactionID != lockSessionID {
		_ = tx.Rollback()
		t.Fatal("maintenance transaction did not use the lock session")
	}
	if err := tx.Rollback().Error; err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(os.Getenv("FLOWLINE_IT_DB_PORT"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{DBHost: "127.0.0.1", DBPort: port, DBName: "information_schema", DBUser: "flowline_it", DBPassword: os.Getenv("FLOWLINE_IT_DB_PASSWORD")}
	_, other, err := database.Open(cfg.MySQLConfig())
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	_, unlockOther, err := database.AcquireMaintenanceLock(ctx, other)
	if err != nil {
		t.Fatalf("different database lock: %v", err)
	}
	unlockOther()
	release()
	_, again, err := database.AcquireMaintenanceLock(ctx, f.db)
	if err != nil {
		t.Fatalf("reacquire after release: %v", err)
	}
	again()
}
