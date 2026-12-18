package migrations

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/pressly/goose/v3"
)

const sessionSchema7Migration = "00007_sessions_token_hash_nullable.go"

func init() {
	// 版本号取自文件名中的 00007；与 schema6 基线一起由 goose 记录。
	goose.AddNamedMigrationNoTxContext(sessionSchema7Migration, applySessionSchema7, rollbackSessionSchema7)
}

// applySessionSchema7 允许已撤销会话释放 token_hash，并撤销升级前仍然有效的旧会话。
// 两条语句都可重复执行，崩溃后再次运行迁移能够收敛到同一结构。
func applySessionSchema7(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, "ALTER TABLE sessions MODIFY COLUMN token_hash BINARY(32) NULL"); err != nil {
		return fmt.Errorf("session token column migration: %w", err)
	}
	if _, err := db.ExecContext(ctx, "UPDATE sessions SET revoked_at=UTC_TIMESTAMP(6) WHERE token_hash IS NOT NULL AND revoked_at IS NULL"); err != nil {
		return fmt.Errorf("revoke legacy sessions: %w", err)
	}
	return nil
}

// rollbackSessionSchema7 明确拒绝自动回退：项目通过备份恢复回到 schema6，
// 避免版本记录被移除而字段结构与会话状态仍停留在 schema7。
func rollbackSessionSchema7(context.Context, *sql.DB) error {
	return errors.New("schema 7 rollback requires restoring the registered backup")
}
