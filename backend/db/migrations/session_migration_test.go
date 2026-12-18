package migrations

import (
	"context"
	"strings"
	"testing"
)

func TestSchema7RollbackRequiresBackup(t *testing.T) {
	err := rollbackSessionSchema7(context.Background(), nil)
	if err == nil {
		t.Fatal("schema 7 rollback must be refused")
	}
	if !strings.Contains(err.Error(), "backup") {
		t.Fatalf("rollback error should point at backup recovery, got %q", err)
	}
}
