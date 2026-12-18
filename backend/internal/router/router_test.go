package router

import (
	"reflect"
	"sort"
	"testing"

	svcaccount "github.com/ddj666/flowline-showcase/backend/internal/account"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	svcdashboard "github.com/ddj666/flowline-showcase/backend/internal/dashboard"
	svcworkflow "github.com/ddj666/flowline-showcase/backend/internal/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/development"
	notificationlive "github.com/ddj666/flowline-showcase/backend/internal/notification/live"
	notificationquery "github.com/ddj666/flowline-showcase/backend/internal/notification/query"
	svcoperation "github.com/ddj666/flowline-showcase/backend/internal/operation"
	svcapplication "github.com/ddj666/flowline-showcase/backend/internal/procurement/application"
	svcapproval "github.com/ddj666/flowline-showcase/backend/internal/procurement/approval"
	submission "github.com/ddj666/flowline-showcase/backend/internal/procurement/submission"
	svcstatistics "github.com/ddj666/flowline-showcase/backend/internal/statistics"
)

func TestRoutesRemainStable(t *testing.T) {
	engine, err := NewRouter(Dependencies{
		Dashboard:          new(svcdashboard.DashboardService),
		Statistics:         new(svcstatistics.StatisticsService),
		Profile:            new(svcaccount.ProfileService),
		OperationResults:   new(svcoperation.OperationService),
		Approvals:          new(svcapproval.ApprovalService),
		Applications:       new(svcapplication.ApplicationService),
		Submissions:        new(submission.Service),
		Flows:              new(svcworkflow.FlowService),
		Sessions:           new(auth.Service),
		AccessTokens:       new(auth.AccessTokens),
		Notifications:      new(notificationquery.Service),
		NotificationStream: new(notificationlive.Hub),
		Reset:              new(development.Service),
	})
	if err != nil {
		t.Fatalf("NewRouter() error = %v", err)
	}

	got := make([]string, 0, len(engine.Routes()))
	for _, route := range engine.Routes() {
		got = append(got, route.Method+" "+route.Path)
	}
	sort.Strings(got)

	want := []string{
		"GET /api/applications",
		"GET /api/applications/:applicationId",
		"GET /api/applications/:applicationId/approval-preview",
		"GET /api/applications/:applicationId/approval-preview-context/:previewContextId",
		"GET /api/applications/departments",
		"GET /api/dashboard",
		"GET /api/flow-approver-candidates",
		"GET /api/flows",
		"GET /api/flows/:flowId/approver-candidates",
		"GET /api/flows/:flowId/draft",
		"GET /api/flows/:flowId/versions",
		"GET /api/flows/:flowId/versions/:versionId",
		"GET /api/health",
		"GET /api/notifications",
		"GET /api/notifications/stream",
		"GET /api/notifications/unread-count",
		"GET /api/operations/:operationId",
		"GET /api/procurement-flows/options",
		"GET /api/profile",
		"GET /api/ready",
		"GET /api/session",
		"GET /api/statistics",
		"GET /api/status/redis",
		"GET /api/tasks",
		"POST /api/applications/:applicationId/submit",
		"POST /api/applications/draft",
		"POST /api/dev/reset",
		"POST /api/flows",
		"POST /api/flows/:flowId/publish",
		"POST /api/notifications/:id/read",
		"POST /api/operations/:operationId/finalize",
		"POST /api/session/:sessionId/logout",
		"POST /api/session/:sessionId/refresh",
		"POST /api/session/login",
		"POST /api/mobile/session/login",
		"POST /api/mobile/session/:sessionId/refresh",
		"POST /api/mobile/session/:sessionId/logout",
		"POST /api/tasks/:taskId/decision",
		"PUT /api/applications/:applicationId/draft",
		"PUT /api/flows/:flowId/draft",
		"PUT /api/flows/:flowId/status",
	}
	sort.Strings(want)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("routes changed:\n got: %v\nwant: %v", got, want)
	}

	seen := make(map[string]struct{}, len(got))
	for _, route := range got {
		if _, ok := seen[route]; ok {
			t.Fatalf("duplicate route %s", route)
		}
		seen[route] = struct{}{}
	}
}
