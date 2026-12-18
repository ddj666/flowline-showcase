package development

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/seed"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

var (
	ErrInvalidInput       = errors.New("invalid reset input")
	ErrUnauthenticated    = errors.New("reset requires an authenticated session")
	ErrForbidden          = errors.New("reset requires flow-admin qualification")
	ErrGenerationConflict = errors.New("environment generation changed; reload before resetting")
	ErrStorageUnavailable = errors.New("reset storage unavailable")
	ErrCommitUnknown      = errors.New("reset commit outcome is unknown; inspect the environment before retrying")
)

type ResetResult struct {
	EnvironmentGeneration string    `json:"environmentGeneration"`
	ResetAt               time.Time `json:"resetAt"`
}

type Service struct {
	db           *gorm.DB
	demoPassword string
	identity     *auth.Service
	writeLock    func(context.Context) (*gorm.DB, func(), error)
}

func NewService(resetDB *gorm.DB, demoPassword string, identity *auth.Service, writeLock func(context.Context) (*gorm.DB, func(), error)) *Service {
	return &Service{db: resetDB, demoPassword: demoPassword, identity: identity, writeLock: writeLock}
}

func (s *Service) Reset(ctx context.Context, token, generation, operationID string, confirmed bool) (ResetResult, error) {
	if s == nil || s.db == nil || !identitydomain.ValidDemoPassword(s.demoPassword) {
		return ResetResult{}, ErrStorageUnavailable
	}
	if !confirmed || !identifier.ValidUUID(generation) || !identifier.ValidUUID(operationID) || token == "" {
		return ResetResult{}, ErrInvalidInput
	}
	db := s.db
	if s.writeLock != nil {
		locked, unlock, err := s.writeLock(ctx)
		if err != nil {
			return ResetResult{}, ErrStorageUnavailable
		}
		defer unlock()
		db = locked
	}
	// Compute bcrypt before taking the global exclusive environment lock.
	passwordHash, err := bcrypt.GenerateFromPassword([]byte(s.demoPassword), 12)
	if err != nil {
		return ResetResult{}, ErrStorageUnavailable
	}
	tx := db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	err = tx.Error
	if err != nil {
		return ResetResult{}, ErrStorageUnavailable
	}
	defer tx.Rollback()
	currentGeneration, err := mysqlrepo.LockEnvironmentGenerationForUpdate(tx)
	if err != nil {
		return ResetResult{}, ErrStorageUnavailable
	}
	if currentGeneration != generation {
		return ResetResult{}, ErrGenerationConflict
	}
	session, err := s.identity.AuthenticateOperationTx(tx, token, generation, operationID)
	if err != nil {
		return ResetResult{}, mapAuthError(err)
	}
	if !contains(session.User.Qualifications, "flow-admin") {
		return ResetResult{}, ErrForbidden
	}
	newGeneration, err := identifier.NewV4()
	if err != nil {
		return ResetResult{}, ErrStorageUnavailable
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil || schema != migrations.CurrentSchema {
		return ResetResult{}, ErrStorageUnavailable
	}
	// 全表写入仅用于已认证、已明确确认的重置事务。
	reset := tx.Session(&gorm.Session{AllowGlobalUpdate: true})
	steps := []func() error{
		func() error { return reset.Delete(&model.NotificationRecord{}).Error },
		func() error { return reset.Delete(&model.NotificationConsumptionRecord{}).Error },
		func() error { return reset.Delete(&model.OutboxEventRecord{}).Error },
		func() error { return reset.Delete(&model.ApplicationEventRecord{}).Error },
		func() error { return reset.Delete(&model.ApprovalTaskRecord{}).Error },
	}
	steps = append(steps, func() error { return reset.Delete(&model.ApplicationStepRecord{}).Error })
	steps = append(steps,
		func() error { return reset.Delete(&model.SubmissionSnapshotRecord{}).Error },
		func() error { return reset.Delete(&model.ApplicationLineRecord{}).Error },
		func() error {
			return reset.Model(&model.ApplicationRecord{}).UpdateColumns(map[string]any{"source_application_id": nil}).Error
		},
		func() error { return reset.Delete(&model.ApplicationRecord{}).Error },
		func() error { return reset.Delete(&model.OperationRecord{}).Error },
		func() error { return reset.Delete(&model.SessionRecord{}).Error },
		func() error {
			return reset.Model(&model.FlowRecord{}).Where("business_type=?", "procurement").UpdateColumns(map[string]any{"latest_version_id": nil}).Error
		},
	)
	steps = append(steps,
		func() error { return reset.Delete(&model.FlowPublishReceiptRecord{}).Error },
		func() error { return reset.Delete(&model.FlowDraftRecord{}).Error },
	)
	steps = append(steps,
		func() error { return reset.Delete(&model.FlowVersionRecord{}).Error },
		func() error { return reset.Delete(&model.FlowRecord{}).Error },
		func() error {
			return reset.Model(&model.UserRecord{}).UpdateColumns(map[string]any{"manager_id": nil}).Error
		},
		func() error { return reset.Delete(&model.UserRecord{}).Error },
	)
	for _, step := range steps {
		if err := step(); err != nil {
			return ResetResult{}, ErrStorageUnavailable
		}
	}
	if err := seed.ResetInTx(ctx, tx, passwordHash, newGeneration, now); err != nil {
		return ResetResult{}, ErrStorageUnavailable
	}
	if err := tx.Commit().Error; err != nil {
		return ResetResult{}, ErrCommitUnknown
	}
	return ResetResult{EnvironmentGeneration: newGeneration, ResetAt: now}, nil
}

func mapAuthError(err error) error {
	switch {
	case errors.Is(err, auth.ErrInvalidInput):
		return ErrInvalidInput
	case errors.Is(err, auth.ErrUnauthenticated):
		return ErrUnauthenticated
	case errors.Is(err, auth.ErrEnvironmentReset):
		return ErrGenerationConflict
	default:
		return ErrStorageUnavailable
	}
}

func contains(values []string, value string) bool {
	for _, item := range values {
		if item == value {
			return true
		}
	}
	return false
}
