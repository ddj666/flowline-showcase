// 调用方事务内的鉴权、操作及审批参与人校验，保持原锁顺序。
package auth

import (
	"database/sql"
	"errors"
	"sort"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

// AuthenticateTx validates the current bearer session and environment generation
// using the caller's transaction. It does not commit or roll back tx. Callers
// that read current qualifications and protected rows should keep this check in
// the same transaction so the authorization snapshot matches the business work.
// AuthenticateTx shares the caller's transaction and never ends it.
func (s *Service) AuthenticateTx(tx *gorm.DB, token, generation string) (Session, error) {
	if token == "" || !identifier.ValidUUID(generation) {
		return Session{}, ErrInvalidInput
	}
	if s == nil || s.db == nil || tx == nil {
		return Session{}, ErrStorageUnavailable
	}
	claims, err := s.authenticateAccess(token, generation)
	if err != nil {
		return Session{}, err
	}
	identity, err := loadIdentity(tx, claims, false)
	if err != nil {
		return Session{}, err
	}
	return Session{SessionID: identity.sessionID, EnvironmentGeneration: identity.environmentGeneration, User: identity.user}, nil
}

// AuthenticateOperationTx follows the business write lock order. It takes the
// environment shared lock, resolves the session's immutable user ID without a
// row lock, locks that user's operation row, and only then locks/revalidates the
// session and user. The operation row remains locked until the caller ends tx.
// AuthenticateOperationTx preserves the business write lock order and leaves
// transaction completion with the caller.
func (s *Service) AuthenticateOperationTx(tx *gorm.DB, token, generation, operationID string) (Session, error) {
	claims, currentGeneration, err := s.authenticateOperationIdentity(tx, token, generation, operationID)
	if err != nil {
		return Session{}, err
	}
	err = mysqlrepo.LockAuthOperation(tx, generation, claims.Subject, operationID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return Session{}, classifyStorageError(err)
	}
	identity, err := loadIdentityAtGeneration(tx, claims, false, currentGeneration)
	if err != nil {
		return Session{}, err
	}
	return Session{SessionID: identity.sessionID, EnvironmentGeneration: identity.environmentGeneration, User: identity.user}, nil
}

// AuthenticateSequentialSubmissionTx locks every resolved participant by stable ID.
func (s *Service) AuthenticateSequentialSubmissionTx(tx *gorm.DB, token, generation, operationID, applicantID, expectedManagerID string, participants []string) (Session, error) {
	if !validPrincipalID(applicantID) || (expectedManagerID != "" && !validPrincipalID(expectedManagerID)) {
		return Session{}, ErrInvalidInput
	}
	claims, currentGeneration, err := s.authenticateOperationIdentity(tx, token, generation, operationID)
	if err != nil {
		return Session{}, err
	}
	if claims.Subject != applicantID {
		return Session{}, ErrUnauthenticated
	}
	err = mysqlrepo.LockAuthOperation(tx, generation, applicantID, operationID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return Session{}, ErrStorageUnavailable
	}
	savedSession, err := lockActiveSession(tx, claims, false)
	if err != nil {
		return Session{}, err
	}
	managerID, err := mysqlrepo.ReadUserManagerID(tx, applicantID)
	if err != nil {
		return Session{}, ErrStorageUnavailable
	}
	if !managerID.Valid && expectedManagerID != "" || managerID.Valid && managerID.String != expectedManagerID {
		return Session{}, ErrFactsChanged
	}
	ids := []string{applicantID}
	if expectedManagerID != "" {
		ids = append(ids, expectedManagerID)
	}
	seen := map[string]bool{}
	for _, id := range participants {
		if !validPrincipalID(id) {
			return Session{}, ErrInvalidInput
		}
		ids = append(ids, id)
	}
	sort.Strings(ids)
	ordered := make([]string, 0, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			ordered = append(ordered, id)
		}
	}
	var applicant PublicUser
	for _, id := range ordered {
		user, err := mysqlrepo.LockSubmissionUser(tx, id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				if participants != nil && id != applicantID {
					continue
				}
				return Session{}, ErrFactsChanged
			}
			return Session{}, ErrStorageUnavailable
		}
		if id == applicantID {
			rel := user.ManagerID
			if rel.Valid && rel.String != expectedManagerID || !rel.Valid && expectedManagerID != "" {
				return Session{}, ErrFactsChanged
			}
			if !user.Active {
				return Session{}, ErrUnauthenticated
			}
			applicant = publicUser(id, user.Account, user.Name, user.Department, user.Active, user.IsApplicant, user.IsApprover, user.IsFlowAdmin)
		}
	}
	return Session{SessionID: savedSession.ID, EnvironmentGeneration: currentGeneration, User: applicant}, nil
}

func (s *Service) authenticateOperationIdentity(tx *gorm.DB, token, generation, operationID string) (accessClaims, string, error) {
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(operationID) {
		return accessClaims{}, "", ErrInvalidInput
	}
	if s == nil || s.db == nil || tx == nil {
		return accessClaims{}, "", ErrStorageUnavailable
	}
	claims, currentGeneration, err := s.authenticateWriteEnvironment(tx, token, generation)
	if err != nil {
		return accessClaims{}, "", err
	}
	userID, err := mysqlrepo.ReadSessionUserID(tx, claims.SessionID)
	if errors.Is(err, sql.ErrNoRows) {
		return accessClaims{}, "", ErrUnauthenticated
	}
	if err != nil {
		return accessClaims{}, "", ErrStorageUnavailable
	}
	if userID != claims.Subject {
		return accessClaims{}, "", ErrUnauthenticated
	}
	return claims, currentGeneration, nil
}

func validPrincipalID(value string) bool {
	if value == "" || len(value) > 64 {
		return false
	}
	for i := 0; i < len(value); i++ {
		if value[i] < 0x21 || value[i] > 0x7e {
			return false
		}
	}
	return true
}

func (s *Service) authenticateWriteEnvironment(tx *gorm.DB, token, generation string) (accessClaims, string, error) {
	claims, err := s.authenticateAccess(token, generation)
	if err != nil {
		return accessClaims{}, "", err
	}
	currentGeneration, err := LockEnvironment(tx)
	if err != nil {
		return accessClaims{}, "", err
	}
	if claims.Generation != currentGeneration {
		return accessClaims{}, "", ErrEnvironmentReset
	}
	return claims, currentGeneration, nil
}
