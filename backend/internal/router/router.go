package router

import (
	"context"
	"database/sql"
	"errors"

	svcaccount "github.com/ddj666/flowline-showcase/backend/internal/account"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	svcdashboard "github.com/ddj666/flowline-showcase/backend/internal/dashboard"
	svcworkflow "github.com/ddj666/flowline-showcase/backend/internal/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/development"
	notification "github.com/ddj666/flowline-showcase/backend/internal/notification"
	notificationlive "github.com/ddj666/flowline-showcase/backend/internal/notification/live"
	notificationquery "github.com/ddj666/flowline-showcase/backend/internal/notification/query"
	svcoperation "github.com/ddj666/flowline-showcase/backend/internal/operation"
	svcapplication "github.com/ddj666/flowline-showcase/backend/internal/procurement/application"
	svcapproval "github.com/ddj666/flowline-showcase/backend/internal/procurement/approval"
	submission "github.com/ddj666/flowline-showcase/backend/internal/procurement/submission"
	svcstatistics "github.com/ddj666/flowline-showcase/backend/internal/statistics"

	"github.com/gin-gonic/gin"
)

type Dependencies struct {
	Dashboard          *svcdashboard.DashboardService
	Statistics         *svcstatistics.StatisticsService
	Profile            *svcaccount.ProfileService
	OperationResults   *svcoperation.OperationService
	Approvals          *svcapproval.ApprovalService
	Applications       *svcapplication.ApplicationService
	Submissions        *submission.Service
	Flows              *svcworkflow.FlowService
	DB                 *sql.DB
	Sessions           svcaccount.SessionService
	AccessTokens       *auth.AccessTokens
	LoginLimiter       svcaccount.LoginLimiter
	FrontendOrigin     string
	RedisPing          func(context.Context) error
	Reset              *development.Service
	Notifications      *notificationquery.Service
	NotificationStream *notificationlive.Hub
}

func NewRouter(deps Dependencies) (*gin.Engine, error) {
	flows, applications, approvals := deps.Flows, deps.Applications, deps.Approvals
	operationResults := deps.OperationResults

	sessions, isAuthService := deps.Sessions.(*auth.Service)
	if deps.Sessions == nil || deps.AccessTokens == nil || (isAuthService && sessions == nil) || deps.Dashboard == nil || deps.Statistics == nil || deps.Profile == nil || operationResults == nil || deps.Notifications == nil || flows == nil || applications == nil || deps.Submissions == nil || approvals == nil {
		return nil, errors.New("required HTTP service dependency is missing")
	}
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(controller.RequestContext(), controller.Recovery(), controller.ErrorRenderer(), controller.ResponseHeaders())
	r.NoRoute(controller.NotFound())

	// Probes and status endpoints do not require a session.
	r.GET("/api/health", controller.Health())
	r.GET("/api/ready", controller.Ready(deps.DB))
	status := r.Group("/api/status")
	status.GET("/redis", controller.RedisStatus(deps.RedisPing))

	// Reads may use an access token; writes additionally require the configured origin.
	session := r.Group("/api/session")
	session.GET("", svcaccount.CurrentSession(deps.Sessions, deps.AccessTokens))
	sessionWrites := session.Group("", svcaccount.RequireSessionOrigin(deps.FrontendOrigin))
	slots := make(chan struct{}, 2)
	registerSession := func(group *gin.RouterGroup, channel auth.Channel) {
		group.POST("/login", svcaccount.Login(deps.Sessions, deps.LoginLimiter, channel, slots))
		group.POST("/:sessionId/refresh", svcaccount.RefreshSession(deps.Sessions, channel))
		group.POST("/:sessionId/logout", svcaccount.Logout(deps.Sessions, channel))
	}
	registerSession(sessionWrites, auth.Web)
	registerSession(r.Group("/api/mobile/session", svcaccount.MobileSession), auth.Android)

	protected := r.Group("", svcaccount.RequireAccessToken(deps.AccessTokens))

	applicationsGroup := protected.Group("/api/applications")
	applicationsGroup.GET("", svcapplication.Applications(applications))
	applicationsGroup.GET("/departments", svcapplication.OrganizationDepartments(applications))
	applicationsGroup.GET("/:applicationId", svcapplication.Application(applications))
	applicationsGroup.POST("/draft", svcapplication.Draft(applications, false))
	applicationsGroup.PUT("/:applicationId/draft", svcapplication.Draft(applications, true))
	applicationsGroup.GET("/:applicationId/approval-preview", svcapplication.SequentialApprovalPreview(applications))
	applicationsGroup.GET("/:applicationId/approval-preview-context/:previewContextId", svcapplication.RestoreApprovalPreview(applications))
	applicationsGroup.POST("/:applicationId/submit", submission.SubmitApplication(deps.Submissions))

	tasks := protected.Group("/api/tasks")
	tasks.GET("", svcapproval.Tasks(approvals))
	tasks.POST("/:taskId/decision", svcapproval.DecideTask(approvals))

	flowsGroup := protected.Group("/api/flows")
	flowsGroup.GET("", svcworkflow.Flows(flows))
	flowsGroup.POST("", svcworkflow.CreateFlow(flows))
	flowsGroup.GET("/:flowId/versions", svcworkflow.FlowVersions(flows))
	flowsGroup.GET("/:flowId/versions/:versionId", svcworkflow.ManagedFlowVersion(flows))
	flowsGroup.GET("/:flowId/draft", svcworkflow.FlowDraft(flows))
	flowsGroup.GET("/:flowId/approver-candidates", svcworkflow.ApproverCandidates(flows))
	flowsGroup.PUT("/:flowId/draft", svcworkflow.SaveFlowDraft(flows))
	flowsGroup.POST("/:flowId/publish", svcworkflow.PublishFlow(flows))
	flowsGroup.PUT("/:flowId/status", svcworkflow.SetFlowStatus(flows))

	// Cross-resource routes keep their existing public paths.
	protected.GET("/api/flow-approver-candidates", svcworkflow.ApproverCandidates(flows))
	protected.GET("/api/procurement-flows/options", svcapplication.ProcurementFlowOptions(applications))

	notifications := protected.Group("/api/notifications")
	notifications.GET("", notification.Notifications(deps.Notifications))
	notifications.GET("/unread-count", notification.UnreadCount(deps.Notifications))
	if deps.NotificationStream != nil {
		notifications.GET("/stream", notificationlive.NotificationStream(deps.Sessions, deps.AccessTokens, deps.NotificationStream))
	}
	notifications.POST("/:id/read", notification.ReadNotification(deps.Notifications))

	operations := protected.Group("/api/operations")
	operations.GET("/:operationId", svcoperation.OperationResult(operationResults))
	operations.POST("/:operationId/finalize", svcoperation.FinalizeOperation(operationResults))

	protected.GET("/api/profile", svcaccount.Profile(deps.Profile))
	protected.GET("/api/dashboard", svcdashboard.Dashboard(deps.Dashboard))
	protected.GET("/api/statistics", svcstatistics.Statistics(deps.Statistics))

	if deps.Reset != nil {
		protected.POST("/api/dev/reset", controller.ResetEnvironment(deps.Reset))
	}

	return r, nil
}
