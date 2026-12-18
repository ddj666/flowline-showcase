// 认证服务构造、公共契约及共用身份辅助。
package auth

import (
	"errors"
	"fmt"
	"time"

	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"

	"github.com/go-sql-driver/mysql"
	"gorm.io/gorm"
)

type Channel string

const (
	Web     Channel = "web"
	Android Channel = "android"
)

const defaultSessionTTL = 8 * time.Hour

var (
	ErrInvalidInput       = identitydomain.ErrInvalidInput
	ErrUnauthenticated    = identitydomain.ErrUnauthenticated
	ErrEnvironmentReset   = identitydomain.ErrEnvironmentReset
	ErrStorageUnavailable = identitydomain.ErrStorageUnavailable
	ErrLockWaitTimeout    = identitydomain.ErrLockWaitTimeout
	ErrFactsChanged       = identitydomain.ErrFactsChanged
)

type PublicUser = identitydomain.PublicUser

type Session = identitydomain.Session

type Service struct {
	db      *gorm.DB
	ttl     time.Duration
	access  *AccessTokens
	refresh RefreshStore
}

// NewService 构造带会话时长配置的认证服务。
func NewService(db *gorm.DB, ttl time.Duration, access *AccessTokens, refresh RefreshStore) *Service {
	if ttl <= 0 || ttl > defaultSessionTTL {
		ttl = defaultSessionTTL
	}
	return &Service{db: db, ttl: ttl, access: access, refresh: refresh}
}

func classifyStorageError(err error) error {
	var mysqlErr *mysql.MySQLError
	if errors.As(err, &mysqlErr) && mysqlErr.Number == 1205 {
		return fmt.Errorf("%w: %w", ErrStorageUnavailable, ErrLockWaitTimeout)
	}
	return ErrStorageUnavailable
}

func publicUser(id, account, name, department string, active, applicant, approver, flowAdmin bool) PublicUser {
	qualifications := make([]string, 0, 3)
	if applicant {
		qualifications = append(qualifications, "applicant")
	}
	if approver {
		qualifications = append(qualifications, "approver")
	}
	if flowAdmin {
		qualifications = append(qualifications, "flow-admin")
	}
	return PublicUser{ID: id, Account: account, Name: name, Department: department, Active: active, Qualifications: qualifications}
}
