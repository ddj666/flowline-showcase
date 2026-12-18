//go:build integration

package integrationtest

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
)

// openFixture has verified both server identities and installed an empty database.
// Only the disposable copies change. Restore the original two tables before the API tests.
func (f fixture) checkSchema8(t *testing.T) {
	target := migrations.SessionUpgradeTarget{ServerUUID: os.Getenv("FLOWLINE_IT_MYSQL_UUID"), Database: os.Getenv("FLOWLINE_IT_SCHEMA")}
	ctx := t.Context()
	exec := func(t *testing.T, query string) {
		t.Helper()
		if _, err := f.db.ExecContext(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	scalar := func(t *testing.T, query string) int {
		t.Helper()
		var n int
		if err := f.db.QueryRowContext(ctx, query).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	const registered = "SELECT COUNT(*) FROM goose_db_version WHERE version_id=8"
	check := func(t *testing.T, want int) {
		t.Helper()
		if scalar(t, registered) != want || scalar(t, "SELECT version_id FROM goose_db_version WHERE is_applied=1 ORDER BY id DESC LIMIT 1") != 7+want {
			t.Fatal("wrong migration registration")
		}
	}
	t.Run("fresh", func(t *testing.T) {
		check(t, 1)
		if err := migrations.VerifySessionChannel(ctx, f.db); err != nil {
			t.Fatal(err)
		}
	})
	original := scalar(t, "SELECT COUNT(*) FROM sessions WHERE channel='web'")
	if original == 0 {
		t.Fatal("expected existing Web sessions")
	}
	const add = "ALTER TABLE sessions ADD COLUMN channel "
	const valid = "ENUM('web','android') NOT NULL DEFAULT 'web'"
	for _, name := range []string{"upgrade", "resume", "invalid", "target", "version"} {
		t.Run(name, func(t *testing.T) {
			exec(t, "CREATE TABLE copy_sessions LIKE sessions")
			exec(t, "INSERT INTO copy_sessions SELECT * FROM sessions WHERE channel='web'")
			exec(t, "ALTER TABLE copy_sessions DROP COLUMN channel")
			exec(t, "CREATE TABLE copy_versions LIKE goose_db_version")
			exec(t, "INSERT INTO copy_versions SELECT * FROM goose_db_version WHERE version_id<=7")
			exec(t, `RENAME TABLE sessions TO original_sessions, goose_db_version TO original_versions,
 copy_sessions TO sessions, copy_versions TO goose_db_version`)
			defer func() {
				exec(t, `RENAME TABLE sessions TO copy_sessions, goose_db_version TO copy_versions,
 original_sessions TO sessions, original_versions TO goose_db_version`)
				exec(t, "DROP TABLE copy_sessions,copy_versions")
			}()
			check(t, 0)
			upgrade := func(want migrations.SessionUpgradeTarget) error {
				return migrations.UpgradeSessionChannel(ctx, f.db, want)
			}
			switch name {
			case "target":
				for _, wrong := range []migrations.SessionUpgradeTarget{{ServerUUID: newID(t), Database: target.Database}, {ServerUUID: target.ServerUUID, Database: target.Database + "_wrong"}} {
					if upgrade(wrong) == nil {
						t.Fatal("accepted another installation")
					}
					check(t, 0)
				}
				checkNoChannel(t, ctx, f.db)
				return
			case "version":
				exec(t, "UPDATE goose_db_version SET is_applied=0 WHERE version_id=7")
				if upgrade(target) == nil || scalar(t, registered) != 0 {
					t.Fatal("accepted unapplied version")
				}
				checkNoChannel(t, ctx, f.db)
				return
			case "invalid":
				for _, definition := range []string{"VARCHAR(16) NOT NULL DEFAULT 'web'", "ENUM('web','android') NULL DEFAULT 'web'", "ENUM('web','android') NOT NULL DEFAULT 'android'", "ENUM('WEB','android') NOT NULL DEFAULT 'WEB'"} {
					exec(t, add+definition)
					if upgrade(target) == nil {
						t.Fatalf("accepted wrong column %s", definition)
					}
					check(t, 0)
					exec(t, "ALTER TABLE sessions DROP COLUMN channel")
				}
				return
			case "resume":
				exec(t, add+valid)
			}
			if err := upgrade(target); err != nil {
				t.Fatal(err)
			}
			check(t, 1)
			if scalar(t, "SELECT COUNT(*) FROM sessions s JOIN original_sessions o ON o.id=s.id WHERE s.channel='web' AND s.user_id=o.user_id AND s.generation=o.generation AND s.revoked_at <=> o.revoked_at") != original {
				t.Fatal("historical sessions changed")
			}
			if upgrade(target) == nil {
				t.Fatal("accepted schema 8 as schema 7")
			}
			check(t, 1)
		})
	}
}

func checkNoChannel(t *testing.T, ctx context.Context, db *sql.DB) {
	t.Helper()
	if !errors.Is(migrations.VerifySessionChannel(ctx, db), sql.ErrNoRows) {
		t.Fatal("unexpected DDL on rejected target")
	}
}
