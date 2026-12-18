package account

import (
	"context"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func (s *ProfileService) Profile(ctx context.Context, token, generation string) (ProfileResponse, error) {
	if s == nil {
		return ProfileResponse{}, svcshared.ErrReadStorageUnavailable
	}
	tx, sess, err := svcshared.BeginReadTransaction(ctx, s.db, s.auth, token, generation)
	if err != nil {
		return ProfileResponse{}, err
	}
	defer tx.Rollback()
	out := ProfileResponse{User: sess.User}
	manager, err := mysqlrepo.ReadProfileManager(tx, sess.User.ID)
	if err != nil {
		return ProfileResponse{}, svcshared.ErrReadStorageUnavailable
	}
	if manager.ID.Valid {
		out.Manager = &snapshot.PersonSnapshot{ID: manager.ID.String, Name: manager.Name.String, Department: manager.Department.String}
	}
	if err = tx.Commit().Error; err != nil {
		return ProfileResponse{}, svcshared.ErrReadStorageUnavailable
	}
	return out, nil
}

// ProfileService读取当前账号资料，使用共享只读事务。
type ProfileService struct {
	db   *gorm.DB
	auth *auth.Service
}

func NewProfileService(db *gorm.DB, sessions *auth.Service) *ProfileService {
	return &ProfileService{db: db, auth: sessions}
}

func Profile(reads ProfileReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) { return reads.Profile(ctx, t, g) })
}

type ProfileReader interface {
	Profile(context.Context, string, string) (ProfileResponse, error)
}

type ProfileResponse struct {
	User    identity.PublicUser      `json:"user"`
	Manager *snapshot.PersonSnapshot `json:"manager"`
}
