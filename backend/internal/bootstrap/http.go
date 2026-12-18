package bootstrap

import (
	"context"
	"database/sql"
	"errors"
	"time"

	svcaccount "github.com/ddj666/flowline-showcase/backend/internal/account"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	svcdashboard "github.com/ddj666/flowline-showcase/backend/internal/dashboard"
	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	svcworkflow "github.com/ddj666/flowline-showcase/backend/internal/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/development"
	notificationlive "github.com/ddj666/flowline-showcase/backend/internal/notification/live"
	notificationquery "github.com/ddj666/flowline-showcase/backend/internal/notification/query"
	svcoperation "github.com/ddj666/flowline-showcase/backend/internal/operation"
	svcapplication "github.com/ddj666/flowline-showcase/backend/internal/procurement/application"
	approval "github.com/ddj666/flowline-showcase/backend/internal/procurement/application/preview"
	svcapproval "github.com/ddj666/flowline-showcase/backend/internal/procurement/approval"
	submission "github.com/ddj666/flowline-showcase/backend/internal/procurement/submission"
	httpapi "github.com/ddj666/flowline-showcase/backend/internal/router"
	svcstatistics "github.com/ddj666/flowline-showcase/backend/internal/statistics"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type Options struct {
	ApprovalKey        []byte
	AccessKey          []byte
	ResetEnabled       bool
	ResetDB            *sql.DB
	ResetWriteLock     func(context.Context) (*gorm.DB, func(), error)
	DemoPassword       string
	LoginLimiter       svcaccount.LoginLimiter
	RefreshStore       auth.RefreshStore
	FrontendOrigin     string
	RedisPing          func(context.Context) error
	StatisticsCache    *svcstatistics.OverviewCache
	PreviewContexts    *svcapplication.PreviewContexts
	NotificationStream *notificationlive.Hub
}

// NewHTTP is the sole production composition point. It does not connect to or
// ping the database, so health and readiness remain available during outages.
func NewHTTP(orm *gorm.DB, options Options) (*gin.Engine, error) {
	if len(options.ApprovalKey) != 32 {
		return nil, errors.New("approval signing key must be exactly 32 bytes")
	}
	var db *sql.DB
	if orm != nil {
		var err error
		db, err = orm.DB()
		if err != nil {
			return nil, errors.New("database pool is unavailable")
		}
	}
	if options.ResetEnabled && (options.ResetDB == nil || options.ResetDB == db || !identitydomain.ValidDemoPassword(options.DemoPassword)) {
		return nil, errors.New("enabled development reset dependencies are incomplete")
	}
	accessTokens, err := auth.NewAccessTokens(options.AccessKey)
	if err != nil {
		return nil, err
	}
	sessions := auth.NewService(orm, 8*time.Hour, accessTokens, options.RefreshStore)
	previews := approval.NewService(options.ApprovalKey)
	flows := svcworkflow.NewFlowService(orm, sessions)
	applications := svcapplication.NewApplicationService(orm, sessions, previews, options.PreviewContexts)
	approvals := svcapproval.NewApprovalService(orm, sessions)
	dashboard := svcdashboard.NewDashboardService(orm, sessions)
	statistics := svcstatistics.NewStatisticsService(orm, sessions, options.StatisticsCache)
	profile := svcaccount.NewProfileService(orm, sessions)
	operations := svcoperation.NewOperationService(orm, sessions)
	notifications := notificationquery.NewService(orm, sessions)
	var reset *development.Service
	if options.ResetEnabled {
		resetORM, err := database.FromSQLPool(options.ResetDB)
		if err != nil {
			return nil, errors.New("reset database initialization failed")
		}
		reset = development.NewService(resetORM, options.DemoPassword, auth.NewService(resetORM, 0, accessTokens, nil), options.ResetWriteLock)
	}
	return httpapi.NewRouter(httpapi.Dependencies{
		DB:                 db,
		Sessions:           sessions,
		AccessTokens:       accessTokens,
		LoginLimiter:       options.LoginLimiter,
		FrontendOrigin:     options.FrontendOrigin,
		RedisPing:          options.RedisPing,
		Flows:              flows,
		Applications:       applications,
		Submissions:        submission.NewService(orm, sessions, previews),
		Approvals:          approvals,
		Dashboard:          dashboard,
		Statistics:         statistics,
		Profile:            profile,
		OperationResults:   operations,
		Reset:              reset,
		Notifications:      notifications,
		NotificationStream: options.NotificationStream,
	})
}
