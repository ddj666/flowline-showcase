// 会话读取与退出，统一读取身份及环境代次。
package auth

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

func (s *Service) Current(ctx context.Context, token, generation string) (Session, error) {
	if token == "" || (generation != "" && !identifier.ValidUUID(generation)) {
		return Session{}, ErrInvalidInput
	}
	if s == nil || s.db == nil {
		return Session{}, ErrStorageUnavailable
	}
	claims, err := s.authenticateAccess(token, generation)
	if err != nil {
		return Session{}, err
	}
	tx := s.db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	err = tx.Error
	if err != nil {
		return Session{}, classifyStorageError(err)
	}
	defer tx.Rollback()
	identity, err := loadIdentity(tx, claims, false)
	if err != nil {
		return Session{}, err
	}
	if err := tx.Commit().Error; err != nil {
		return Session{}, ErrStorageUnavailable
	}
	return Session{SessionID: identity.sessionID, EnvironmentGeneration: identity.environmentGeneration, User: identity.user}, nil
}

type identity struct {
	sessionID, environmentGeneration string
	user                             PublicUser
}

func loadIdentity(tx *gorm.DB, claims accessClaims, exclusiveSession bool) (identity, error) {
	generation, err := LockEnvironment(tx)
	if err != nil {
		return identity{}, err
	}
	return loadIdentityAtGeneration(tx, claims, exclusiveSession, generation)
}

func loadIdentityAtGeneration(tx *gorm.DB, claims accessClaims, exclusiveSession bool, generation string) (identity, error) {
	if claims.Generation != generation {
		return identity{}, ErrEnvironmentReset
	}
	savedSession, err := lockActiveSession(tx, claims, exclusiveSession)
	if err != nil {
		return identity{}, err
	}

	user, err := mysqlrepo.LockIdentityUser(tx, savedSession.UserID)
	if errors.Is(err, sql.ErrNoRows) {
		return identity{}, ErrUnauthenticated
	}
	if err != nil {
		return identity{}, classifyStorageError(err)
	}
	if !user.Active {
		return identity{}, ErrUnauthenticated
	}
	return identity{sessionID: savedSession.ID, environmentGeneration: generation,
		user: publicUser(savedSession.UserID, user.Account, user.Name, user.Department, user.Active, user.IsApplicant, user.IsApprover, user.IsFlowAdmin)}, nil
}

func lockActiveSession(tx *gorm.DB, claims accessClaims, exclusive bool) (model.SessionRecord, error) {
	savedSession, err := mysqlrepo.LockSession(tx, claims.SessionID, exclusive)
	if errors.Is(err, sql.ErrNoRows) {
		return model.SessionRecord{}, ErrUnauthenticated
	}
	if err != nil {
		return model.SessionRecord{}, classifyStorageError(err)
	}
	if savedSession.UserID != claims.Subject || savedSession.RevokedAt.Valid || !time.Now().Before(savedSession.ExpiresAt) {
		return model.SessionRecord{}, ErrUnauthenticated
	}
	if savedSession.Generation != claims.Generation {
		return model.SessionRecord{}, ErrEnvironmentReset
	}
	return savedSession, nil
}

func LockEnvironment(tx *gorm.DB) (string, error) {
	generation, err := mysqlrepo.LockEnvironmentGeneration(tx)
	if err != nil {
		return "", classifyStorageError(err)
	}
	return generation, nil
}
