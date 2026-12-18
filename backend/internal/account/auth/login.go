// 密码登录及会话签发，密码校验先于写入事务。
package auth

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"golang.org/x/crypto/bcrypt"
)

// Matches the bcrypt cost of the current account seeds.
const inactiveLoginHash = "$2b$12$2mHIP3D8A0/4mZbkctv.xurHi8/iIhcEOp6xMg4Q0rwoa.fKvNQEO"

func (s *Service) Login(ctx context.Context, account, password string, channel Channel) (SessionTokens, error) {
	if channel != Web && channel != Android {
		return SessionTokens{}, ErrInvalidInput
	}
	if strings.TrimSpace(account) == "" || !utf8.ValidString(account) || utf8.RuneCountInString(account) > 64 || !identitydomain.ValidPassword(password) {
		return SessionTokens{}, ErrInvalidInput
	}
	if !isASCII(account) {
		return SessionTokens{}, ErrUnauthenticated
	}
	if s == nil || s.db == nil || s.refresh == nil {
		return SessionTokens{}, ErrTemporarilyUnavailable
	}
	db := s.db.WithContext(ctx)
	generationBeforeVerification, err := mysqlrepo.ReadEnvironmentGeneration(db)
	if err != nil {
		return SessionTokens{}, classifyStorageError(err)
	}
	credentials, err := mysqlrepo.ReadLoginCredentials(db, account)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return SessionTokens{}, classifyStorageError(err)
	}
	hash := inactiveLoginHash
	if credentials.Active {
		hash = credentials.PasswordHash
	}
	passwordErr := bcrypt.CompareHashAndPassword([]byte(hash), []byte(password))
	if !credentials.Active || passwordErr != nil {
		return SessionTokens{}, ErrUnauthenticated
	}

	tx := db.Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if tx.Error != nil {
		return SessionTokens{}, classifyStorageError(tx.Error)
	}
	defer tx.Rollback()

	generation, err := LockEnvironment(tx)
	if err != nil {
		return SessionTokens{}, err
	}
	if generation != generationBeforeVerification {
		return SessionTokens{}, ErrEnvironmentReset
	}
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil || schema != migrations.CurrentSchema {
		return SessionTokens{}, ErrStorageUnavailable
	}
	user, err := mysqlrepo.LockLoginUser(tx, account)
	if errors.Is(err, sql.ErrNoRows) {
		return SessionTokens{}, ErrUnauthenticated
	}
	if err != nil {
		return SessionTokens{}, ErrStorageUnavailable
	}
	if !user.Active || user.ID != credentials.ID || user.PasswordHash != credentials.PasswordHash {
		return SessionTokens{}, ErrUnauthenticated
	}

	sessionID, err := identifier.NewV4()
	if err != nil {
		return SessionTokens{}, ErrStorageUnavailable
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	expiresAt := now.Add(s.ttl).Truncate(time.Microsecond)
	refreshToken, digest, err := newRefreshToken()
	if err != nil {
		return SessionTokens{}, ErrStorageUnavailable
	}
	if err := mysqlrepo.InsertSession(tx, map[string]any{
		"id": sessionID, "channel": string(channel), "user_id": user.ID,
		"generation": generation, "created_at": now, "expires_at": expiresAt, "revoked_at": nil,
	}).Error; err != nil {
		return SessionTokens{}, ErrStorageUnavailable
	}
	if err := tx.Commit().Error; err != nil {
		return SessionTokens{}, ErrStorageUnavailable
	}
	record := model.SessionRecord{ID: sessionID, UserID: user.ID, Generation: generation, ExpiresAt: expiresAt}
	if err := s.refresh.Create(ctx, sessionID, digest, expiresAt); err != nil {
		s.abortLogin(ctx, record)
		return SessionTokens{}, ErrTemporarilyUnavailable
	}
	public := publicUser(user.ID, account, user.Name, user.Department, user.Active, user.IsApplicant, user.IsApprover, user.IsFlowAdmin)
	tokens, err := s.sessionTokens(record, public, refreshToken, now)
	if err != nil {
		s.abortLogin(ctx, record)
		return SessionTokens{}, ErrTemporarilyUnavailable
	}
	return tokens, nil
}

func (s *Service) abortLogin(ctx context.Context, record model.SessionRecord) {
	ctx, cancel := sessionRevocationContext(ctx)
	defer cancel()
	err := s.revokeSessionForIdentity(ctx, record)
	if err != nil {
		slog.WarnContext(ctx, "login session revocation could not be confirmed", "sessionId", record.ID)
	}
	// No credentials were issued, even when the Redis write result was unknown.
	if err := s.refresh.Remove(ctx, record.ID); err != nil {
		slog.WarnContext(ctx, "could not remove refresh record for incomplete login", "sessionId", record.ID)
	}
}

func isASCII(value string) bool {
	for index := 0; index < len(value); index++ {
		if value[index] > 0x7f {
			return false
		}
	}
	return true
}
