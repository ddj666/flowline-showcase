package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"log/slog"
	"time"

	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
)

// 会话错误值由 domain/account 统一维护，这里保留同名导出供现有调用代码使用。
var (
	ErrTemporarilyUnavailable = identitydomain.ErrTemporarilyUnavailable
	ErrRefreshOutcomeUnknown  = identitydomain.ErrRefreshOutcomeUnknown
	ErrRefreshSessionGone     = identitydomain.ErrRefreshSessionGone
	ErrRefreshReuse           = identitydomain.ErrRefreshReuse
	ErrLogoutOutcomeUnknown   = errors.New("logout outcome is unknown")
)

type RefreshRateLimit = identitydomain.RefreshRateLimit

type RefreshStore interface {
	CheckRefreshSource(context.Context, string) (time.Duration, error)
	Create(ctx context.Context, id, digest string, expiresAt time.Time) error
	Rotate(ctx context.Context, id, oldDigest, newDigest string) (time.Time, error)
	MatchesCurrent(ctx context.Context, id, digest string) (bool, error)
	Remove(ctx context.Context, id string) error
}

type SessionTokens struct {
	AccessToken           string     `json:"accessToken"`
	AccessExpiresAt       time.Time  `json:"accessExpiresAt"`
	SessionID             string     `json:"sessionId"`
	SessionExpiresAt      time.Time  `json:"sessionExpiresAt"`
	EnvironmentGeneration string     `json:"environmentGeneration"`
	User                  PublicUser `json:"user"`
	RefreshToken          string     `json:"-"`
}

func (s *Service) Refresh(ctx context.Context, sessionID, refreshToken, source string, channel Channel) (SessionTokens, error) {
	if s == nil || s.refresh == nil {
		return SessionTokens{}, ErrTemporarilyUnavailable
	}
	retryAfter, err := s.refresh.CheckRefreshSource(ctx, source)
	if err != nil {
		return SessionTokens{}, ErrTemporarilyUnavailable
	}
	if retryAfter > 0 {
		return SessionTokens{}, &RefreshRateLimit{RetryAfter: retryAfter}
	}
	digest, ok := refreshDigest(refreshToken)
	if !identifier.ValidUUID(sessionID) || !ok {
		return SessionTokens{}, ErrUnauthenticated
	}
	saved, err := s.readRefreshSession(ctx, sessionID)
	if err != nil {
		return SessionTokens{}, err
	}
	if saved.record.Channel != string(channel) {
		return SessionTokens{}, ErrUnauthenticated
	}
	nextToken, nextDigest, err := newRefreshToken()
	if err != nil {
		return SessionTokens{}, ErrTemporarilyUnavailable
	}
	rotatedAt, err := s.refresh.Rotate(ctx, sessionID, digest, nextDigest)
	if errors.Is(err, ErrRefreshReuse) {
		return SessionTokens{}, s.revokeReusedSession(ctx, saved.record)
	}
	if err != nil {
		return SessionTokens{}, err
	}

	current, err := s.readRefreshSession(ctx, sessionID)
	if errors.Is(err, ErrRefreshSessionGone) || errors.Is(err, ErrUnauthenticated) {
		return SessionTokens{}, ErrRefreshSessionGone
	}
	if err != nil {
		return SessionTokens{}, ErrRefreshOutcomeUnknown
	}
	if current.record.UserID != saved.record.UserID || current.record.Generation != saved.record.Generation {
		return SessionTokens{}, ErrRefreshSessionGone
	}
	tokens, err := s.sessionTokens(current.record, current.user, nextToken, rotatedAt)
	if err != nil {
		// A successful rotation has consumed the old cookie, even if JWT issuance fails.
		return SessionTokens{}, ErrRefreshOutcomeUnknown
	}
	return tokens, nil
}

type refreshSession struct {
	record model.SessionRecord
	user   PublicUser
}

func (s *Service) readRefreshSession(ctx context.Context, sessionID string) (refreshSession, error) {
	if s.db == nil {
		return refreshSession{}, ErrTemporarilyUnavailable
	}
	tx := s.db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if tx.Error != nil {
		return refreshSession{}, ErrTemporarilyUnavailable
	}
	defer tx.Rollback()

	generation, err := LockEnvironment(tx)
	if err != nil {
		return refreshSession{}, ErrTemporarilyUnavailable
	}
	record, err := mysqlrepo.LockSession(tx, sessionID, false)
	if errors.Is(err, sql.ErrNoRows) {
		// The path is a locator. A missing row does not authenticate this cookie.
		return refreshSession{}, ErrUnauthenticated
	}
	if err != nil {
		return refreshSession{}, ErrTemporarilyUnavailable
	}
	if record.Generation != generation || record.RevokedAt.Valid || !time.Now().Before(record.ExpiresAt) {
		return refreshSession{}, ErrRefreshSessionGone
	}
	user, err := mysqlrepo.LockIdentityUser(tx, record.UserID)
	if err != nil {
		return refreshSession{}, ErrTemporarilyUnavailable
	}
	if !user.Active {
		return refreshSession{}, ErrRefreshSessionGone
	}
	if err := tx.Commit().Error; err != nil {
		return refreshSession{}, ErrTemporarilyUnavailable
	}
	return refreshSession{record: record, user: publicUser(record.UserID, user.Account, user.Name, user.Department, user.Active, user.IsApplicant, user.IsApprover, user.IsFlowAdmin)}, nil
}

func (s *Service) sessionTokens(record model.SessionRecord, user PublicUser, refreshToken string, issuedAt time.Time) (SessionTokens, error) {
	accessToken, expiry, err := s.access.issue(record.UserID, record.ID, record.Generation, issuedAt, record.ExpiresAt)
	if err != nil {
		return SessionTokens{}, err
	}
	return SessionTokens{
		AccessToken: accessToken, AccessExpiresAt: expiry, SessionID: record.ID, SessionExpiresAt: record.ExpiresAt,
		EnvironmentGeneration: record.Generation, User: user, RefreshToken: refreshToken,
	}, nil
}

func (s *Service) revokeReusedSession(ctx context.Context, record model.SessionRecord) error {
	ctx, cancel := sessionRevocationContext(ctx)
	defer cancel()
	err := s.revokeSessionForIdentity(ctx, record)
	slog.WarnContext(ctx, "refresh_reuse_detected", "mysqlRevoked", err == nil)
	if err == nil {
		return ErrRefreshSessionGone
	}
	return ErrUnauthenticated
}

func newRefreshToken() (string, string, error) {
	var value [32]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", "", err
	}
	sum := sha256.Sum256(value[:])
	return base64.RawURLEncoding.EncodeToString(value[:]), hex.EncodeToString(sum[:]), nil
}

func refreshDigest(raw string) (string, bool) {
	if len(raw) != base64.RawURLEncoding.EncodedLen(32) {
		return "", false
	}
	value, err := base64.RawURLEncoding.Strict().DecodeString(raw)
	if err != nil || len(value) != 32 {
		return "", false
	}
	sum := sha256.Sum256(value)
	return hex.EncodeToString(sum[:]), true
}
