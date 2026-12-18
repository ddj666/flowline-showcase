package migrations

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"

	"github.com/pressly/goose/v3"
)

// InstallFresh builds the current schema in a newly created, empty database.
func InstallFresh(ctx context.Context, db *sql.DB, target SessionUpgradeTarget) error {
	if err := verifyEmptyDatabase(ctx, db, target); err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectMySQL, db, FS)
	if err != nil {
		return fmt.Errorf("configure fresh installation: %w", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("install database baseline: %w", err)
	}

	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("reserve session migration connection: %w", err)
	}
	defer conn.Close()
	if err := VerifySessionUpgradeTarget(ctx, conn, target); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, statisticsIndexesSQL); err != nil {
		return fmt.Errorf("install statistics indexes: %w", err)
	}
	if _, err := conn.ExecContext(ctx, notificationOrderIndexSQL); err != nil {
		return fmt.Errorf("install notification order index: %w", err)
	}
	if _, err := conn.ExecContext(ctx, applicationOrderSQL); err != nil {
		return fmt.Errorf("install applications order indexes: %w", err)
	}
	if _, err := conn.ExecContext(ctx, taskOrderSQL); err != nil {
		return fmt.Errorf("install approval_tasks order indexes: %w", err)
	}
	version, err := latestAppliedVersion(ctx, conn)
	if err != nil {
		return err
	}
	if version != CurrentSchema {
		return errors.New("fresh installation did not register the current schema")
	}
	if err := verifyCurrentSessionSchema(ctx, conn); err != nil {
		return err
	}
	return VerifySessionChannel(ctx, conn)
}

func verifyEmptyDatabase(ctx context.Context, db *sql.DB, target SessionUpgradeTarget) error {
	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("reserve fresh installation connection: %w", err)
	}
	defer conn.Close()
	if err := VerifySessionUpgradeTarget(ctx, conn, target); err != nil {
		return err
	}
	var hasTables bool
	if err := conn.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE())").Scan(&hasTables); err != nil {
		return fmt.Errorf("inspect fresh installation target: %w", err)
	}
	if hasTables {
		return errors.New("fresh installation requires an empty database")
	}
	return nil
}

// FS contains the schema baseline applied to fresh and existing installations.
// 版本 7、8 由同包的 Go 迁移注册；这里只嵌入 schema6 基线。
//
//go:embed 00006_schema6_baseline.sql
var FS embed.FS

//go:embed statistics_indexes.sql
var statisticsIndexesSQL string

//go:embed notification_order_index.sql
var notificationOrderIndexSQL string

//go:embed applications_order.sql
var applicationOrderSQL string

//go:embed approval_tasks_order.sql
var taskOrderSQL string
