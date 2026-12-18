package auth

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
)

func (s *Service) Logout(ctx context.Context, sessionID, accessToken, refreshToken string, channel Channel) error {
	if !identifier.ValidUUID(sessionID) {
		return ErrInvalidInput
	}
	claims, accessErr := s.access.verify(accessToken, "", time.Now())
	matchesJWT := accessErr == nil && claims.SessionID == sessionID
	digest, hasRefresh := refreshDigest(refreshToken)
	if channel == Android && (!hasRefresh || claims.SessionID != sessionID || (accessErr != nil && !errors.Is(accessErr, ErrAccessTokenExpired))) {
		return ErrUnauthenticated
	}
	if !matchesJWT && !hasRefresh {
		return ErrUnauthenticated
	}

	err := s.revokeSession(ctx, sessionID, func(stored model.SessionRecord) error {
		if stored.Channel != string(channel) {
			return ErrUnauthenticated
		}
		if channel == Android && (stored.UserID != claims.Subject || stored.Generation != claims.Generation) {
			return ErrUnauthenticated
		}
		if channel == Web && matchesJWT && stored.UserID == claims.Subject && stored.Generation == claims.Generation {
			return nil
		}
		if !hasRefresh {
			return ErrUnauthenticated
		}
		if s.refresh == nil {
			return ErrTemporarilyUnavailable
		}
		matches, err := s.refresh.MatchesCurrent(ctx, sessionID, digest)
		if err != nil {
			return ErrTemporarilyUnavailable
		}
		if !matches {
			return ErrUnauthenticated
		}
		return nil
	})
	if err != nil {
		return err
	}
	if s.refresh != nil {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		defer cancel()
		if err := s.refresh.Remove(cleanup, sessionID); err != nil {
			slog.WarnContext(cleanup, "could not remove refresh record after session revocation", "sessionId", sessionID)
		}
	}
	return nil
}

// Revocations serialize with other MySQL session checks. Authorization runs
// before returning success, including when a prior attempt already committed.
func (s *Service) revokeSession(ctx context.Context, sessionID string, authorize func(model.SessionRecord) error) error {
	if s == nil || s.db == nil {
		return ErrStorageUnavailable
	}
	tx := s.db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if tx.Error != nil {
		return classifyStorageError(tx.Error)
	}
	defer tx.Rollback()
	if _, err := LockEnvironment(tx); err != nil {
		return err
	}
	stored, err := mysqlrepo.LockSession(tx, sessionID, true)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrUnauthenticated
	}
	if err != nil {
		return classifyStorageError(err)
	}
	if err := authorize(stored); err != nil {
		return err
	}
	if stored.RevokedAt.Valid {
		return nil
	}
	result := mysqlrepo.RevokeSession(tx, stored.ID, time.Now().UTC().Truncate(time.Microsecond))
	if result.Error != nil || result.RowsAffected != 1 {
		return ErrStorageUnavailable
	}
	if err := tx.Commit().Error; err != nil {
		return ErrLogoutOutcomeUnknown
	}
	return nil
}

func sessionRevocationContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
}

func (s *Service) revokeSessionForIdentity(ctx context.Context, record model.SessionRecord) error {
	return s.revokeSession(ctx, record.ID, func(stored model.SessionRecord) error {
		if stored.UserID != record.UserID || stored.Generation != record.Generation {
			return ErrUnauthenticated
		}
		return nil
	})
}
