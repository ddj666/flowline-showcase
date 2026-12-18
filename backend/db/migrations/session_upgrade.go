package migrations

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/pressly/goose/v3"
)

const CurrentSchema = 8

// SessionUpgradeTarget identifies the installation that was selected before migration.
type SessionUpgradeTarget struct {
	ServerUUID string
	Database   string
}

type rowQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// SessionTokenHashNullable accepts only the migration's two supported column definitions.
func SessionTokenHashNullable(ctx context.Context, db rowQuerier) (bool, error) {
	var dataType, columnType, nullable, extra, generated, comment string
	var length int
	var defaultValue, charset, collation sql.NullString
	err := db.QueryRowContext(ctx, `SELECT DATA_TYPE,COLUMN_TYPE,CHARACTER_MAXIMUM_LENGTH,IS_NULLABLE,
		COLUMN_DEFAULT,CHARACTER_SET_NAME,COLLATION_NAME,EXTRA,GENERATION_EXPRESSION,COLUMN_COMMENT
		FROM information_schema.COLUMNS
		WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='sessions' AND COLUMN_NAME='token_hash'`).Scan(
		&dataType, &columnType, &length, &nullable, &defaultValue, &charset, &collation, &extra, &generated, &comment)
	if err != nil {
		return false, fmt.Errorf("read session token column: %w", err)
	}
	if dataType != "binary" || columnType != "binary(32)" || length != 32 ||
		defaultValue.Valid || charset.Valid || collation.Valid || extra != "" || generated != "" || comment != "" ||
		(nullable != "YES" && nullable != "NO") {
		return false, errors.New("unexpected session token column definition")
	}
	var indexCount, matching int
	err = db.QueryRowContext(ctx, `SELECT COUNT(*),
		COUNT(CASE WHEN NON_UNIQUE=0 AND SEQ_IN_INDEX=1 AND SUB_PART IS NULL AND IS_VISIBLE='YES'
			AND ((INDEX_NAME='PRIMARY' AND COLUMN_NAME='id') OR (INDEX_NAME='uq_sessions_token_hash' AND COLUMN_NAME='token_hash'))
			THEN 1 END)
		FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='sessions'
		AND INDEX_NAME IN ('PRIMARY','uq_sessions_token_hash')`).Scan(&indexCount, &matching)
	if err != nil {
		return false, fmt.Errorf("read session identity indexes: %w", err)
	}
	if indexCount != 2 || matching != 2 {
		return false, errors.New("unexpected session identity indexes")
	}
	return nullable == "YES", nil
}

func VerifySessionUpgradeTarget(ctx context.Context, conn *sql.Conn, expected SessionUpgradeTarget) error {
	if conn == nil || expected.ServerUUID == "" || expected.Database == "" {
		return errors.New("database upgrade target is incomplete")
	}
	var serverUUID string
	var database sql.NullString
	if err := conn.QueryRowContext(ctx, "SELECT @@server_uuid,DATABASE()").Scan(&serverUUID, &database); err != nil {
		return fmt.Errorf("read database upgrade target: %w", err)
	}
	if !strings.EqualFold(serverUUID, expected.ServerUUID) || !database.Valid || database.String != expected.Database {
		return errors.New("database upgrade target does not match")
	}
	return nil
}

func latestAppliedVersion(ctx context.Context, db rowQuerier) (int, error) {
	var version int
	var applied bool
	if err := db.QueryRowContext(ctx, "SELECT version_id,is_applied FROM goose_db_version ORDER BY id DESC LIMIT 1").Scan(&version, &applied); err != nil {
		return 0, fmt.Errorf("read migration registration: %w", err)
	}
	if !applied {
		return 0, errors.New("latest migration is not applied")
	}
	return version, nil
}

// verifyCurrentSessionSchema 检查已登记版本对应的会话结构和旧会话状态。
func verifyCurrentSessionSchema(ctx context.Context, conn *sql.Conn) error {
	nullable, err := SessionTokenHashNullable(ctx, conn)
	if err != nil {
		return err
	}
	var activeLegacy bool
	if err := conn.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sessions WHERE token_hash IS NOT NULL AND revoked_at IS NULL)").Scan(&activeLegacy); err != nil {
		return fmt.Errorf("verify legacy session revocation: %w", err)
	}
	if !nullable || activeLegacy {
		return errors.New("registered session migration does not match the database")
	}
	return nil
}

// SupportedSchema 判断给定版本是否为当前代码支持的数据库结构。
func SupportedSchema(version int64) bool { return version == CurrentSchema }

// UpgradeSessionChannel is the schema7-only write path used after target confirmation.
func UpgradeSessionChannel(ctx context.Context, db *sql.DB, target SessionUpgradeTarget) error {
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	err = checkSessionUpgrade(ctx, conn, target)
	conn.Close()
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectMySQL, db, FS)
	if err != nil {
		return err
	}
	if _, err = provider.UpTo(ctx, 8); err != nil {
		return err
	}
	version, err := latestAppliedVersion(ctx, db)
	if err != nil {
		return err
	}
	if version != 8 {
		return errors.New("schema 8 was not registered")
	}
	return VerifySessionChannel(ctx, db)
}

func checkSessionUpgrade(ctx context.Context, conn *sql.Conn, target SessionUpgradeTarget) error {
	if err := VerifySessionUpgradeTarget(ctx, conn, target); err != nil {
		return err
	}
	version, err := latestAppliedVersion(ctx, conn)
	if err != nil {
		return err
	}
	if version != 7 {
		return errors.New("expected schema 7")
	}
	if err := verifyCurrentSessionSchema(ctx, conn); err != nil {
		return err
	}
	// DDL may have committed before Goose recorded the version. Only resume an exact match.
	if err := VerifySessionChannel(ctx, conn); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return nil
}

// VerifySessionChannel compares metadata in Go because MySQL metadata comparisons may ignore case.
func VerifySessionChannel(ctx context.Context, db rowQuerier) error {
	var columnType, nullable, extra string
	var defaultValue sql.NullString
	if err := db.QueryRowContext(ctx, `SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA
 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='sessions' AND COLUMN_NAME='channel'`).
		Scan(&columnType, &nullable, &defaultValue, &extra); err != nil {
		return err
	}
	if columnType != "enum('web','android')" || nullable != "NO" || defaultValue.String != "web" || extra != "" {
		return errors.New("unexpected sessions.channel definition")
	}
	return nil
}
