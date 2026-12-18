package lifecycle

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"runtime"

	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"gorm.io/gorm"
)

func lockPath(root string) string { return filepath.Join(root, "logs", "local-notifications.lock") }

// LockDatabaseWrite runs a maintenance write on the SQL session holding the database lock.
// The MySQL named lock is what serializes maintenance writes. On Windows the write also
// takes the local lifecycle lock so it cannot overlap a scripted start or stop; other
// platforms have no lifecycle scripts, so that step is skipped there.
func LockDatabaseWrite(ctx context.Context, envFile string, db *sql.DB) (*gorm.DB, func(), error) {
	unlockDirectory := func() {}
	if runtime.GOOS == "windows" {
		var err error
		if unlockDirectory, err = lockProfileDirectory(envFile); err != nil {
			return nil, nil, err
		}
	}
	conn, unlockDatabase, err := database.AcquireMaintenanceLock(ctx, db)
	if err != nil {
		unlockDirectory()
		return nil, nil, err
	}
	unlock := func() {
		defer unlockDirectory()
		unlockDatabase()
	}
	orm, err := database.FromSQLConnection(conn)
	if err != nil {
		unlock()
		return nil, nil, err
	}
	return orm, unlock, nil
}

// lockProfileDirectory takes the lifecycle lock of the installation that owns envFile.
func lockProfileDirectory(envFile string) (func(), error) {
	if envFile == "" {
		return nil, errors.New("choose the maintenance profile with --env-file")
	}
	profile, err := filepath.Abs(envFile)
	if err != nil {
		return nil, errors.New("maintenance profile path unavailable")
	}
	profile, err = filepath.EvalSymlinks(profile)
	if err != nil {
		return nil, errors.New("maintenance profile path unavailable")
	}
	return Lock(filepath.Dir(profile))
}
