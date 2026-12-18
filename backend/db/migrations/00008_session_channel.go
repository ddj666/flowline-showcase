package migrations

import (
	"context"
	"database/sql"
	"errors"
	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddNamedMigrationNoTxContext("00008_session_channel.go", applySessionChannel, func(context.Context, *sql.DB) error {
		return errors.New("schema 8 rollback requires restoring backup")
	})
}

func applySessionChannel(ctx context.Context, db *sql.DB) error {
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='sessions' AND column_name='channel'").Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		if _, err := db.ExecContext(ctx, "ALTER TABLE sessions ADD COLUMN channel ENUM('web','android') NOT NULL DEFAULT 'web'"); err != nil {
			return err
		}
	}
	return db.QueryRowContext(ctx, "SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='sessions' AND column_name='channel' AND column_type=? AND is_nullable='NO' AND column_default='web'", "enum('web','android')").Scan(&count)
}
