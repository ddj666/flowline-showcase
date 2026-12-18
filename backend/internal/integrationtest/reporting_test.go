//go:build integration

package integrationtest

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/notification/consumer"

	"github.com/go-sql-driver/mysql"
)

func (f fixture) checkReporting(t *testing.T, applicant, manager, admin session) {
	t.Helper()
	t.Run("shared_selection", func(t *testing.T) {
		tx := f.orm.Begin()
		if tx.Error != nil {
			t.Fatal(tx.Error)
		}
		defer tx.Rollback()
		const id = "procurement-default"
		if _, err := flowstore.ReadFlowForSelection(tx, id); err != nil {
			t.Fatal(err)
		}
		other, err := f.db.BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		defer other.Rollback()
		var got string
		if err = other.QueryRow("SELECT id FROM flows WHERE id=? FOR SHARE NOWAIT", id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		err = other.QueryRow("SELECT id FROM flows WHERE id=? FOR UPDATE NOWAIT", id).Scan(&got)
		var conflict *mysql.MySQLError
		if !errors.As(err, &conflict) || conflict.Number != 3572 {
			t.Fatalf("expected NOWAIT lock conflict, got %v", err)
		}
	})
	const scope = "/api/applications?scope=organization&pageSize=10&page="
	call[apiError](t, f, manager, http.MethodGet, scope+"1", nil, http.StatusForbidden)
	page := call[readmodel.ApplicationPage](t, f, admin, http.MethodGet, scope+"1", nil, http.StatusOK)
	next := call[readmodel.ApplicationPage](t, f, admin, http.MethodGet, scope+"2", nil, http.StatusOK)
	if page.Page != 1 || page.PageSize != 10 || page.Total < 3 || page.Total != int64(len(page.Items)) ||
		next.Page != 1 || next.Total != page.Total || !slices.EqualFunc(page.Items, next.Items, func(a, b readmodel.ApplicationSummary) bool { return a.ID == b.ID }) {
		t.Fatal("organization pages did not preserve the submitted total and pagination")
	}
	const departmentsPath = "/api/applications/departments"
	call[apiError](t, f, applicant, http.MethodGet, departmentsPath, nil, http.StatusForbidden)
	call[apiError](t, f, admin, http.MethodGet, scope+"1&includeDepartments=invalid", nil, http.StatusBadRequest)
	legacy := call[readmodel.ApplicationPage](t, f, admin, http.MethodGet, scope+"1&includeDepartments=true", nil, http.StatusOK)
	if !slices.Equal(legacy.Departments, page.Departments) {
		t.Fatal("legacy department options changed")
	}
	call[apiError](t, f, manager, http.MethodGet, departmentsPath, nil, http.StatusForbidden)
	departments := call[struct {
		Departments []string
	}](t, f, admin, http.MethodGet, departmentsPath, nil, http.StatusOK)
	listOnly := call[readmodel.ApplicationPage](t, f, admin, http.MethodGet, scope+"1&includeDepartments=false", nil, http.StatusOK)
	if len(page.Departments) == 0 || !slices.Equal(departments.Departments, page.Departments) || len(listOnly.Departments) != 0 || listOnly.Total != page.Total {
		t.Fatal("independent department options do not match the organization list")
	}
	sample := page.Items[0]
	keywords := "&keyword=" + url.QueryEscape(sample.ID) + "&department=" + url.QueryEscape(sample.Applicant.Department)
	match := call[readmodel.ApplicationPage](t, f, admin, http.MethodGet, scope+"1&includeDepartments=false"+keywords, nil, http.StatusOK)
	if match.Total != 1 || len(match.Items) != 1 || match.Items[0].ID != sample.ID {
		t.Fatal("organization count did not retain keyword and historical department filters")
	}
	for _, item := range page.Items {
		if item.Status == "draft" {
			t.Fatal("organization listing includes a private draft")
		}
	}
	for _, days := range []int{7, 30} {
		path := fmt.Sprintf("/api/statistics?section=overview&days=%d", days)
		var sharedTotal int64
		for _, viewer := range []struct {
			session
			organization bool
		}{{applicant, false}, {admin, true}} {
			stats := call[readmodel.Statistics](t, f, viewer.session, http.MethodGet, path, nil, http.StatusOK)
			if stats.Days != days || len(stats.DailyTrend) != days || stats.SubmittedTotal < 3 ||
				stats.SubmittedTotal != stats.RangeCounts.Pending+stats.RangeCounts.Approved+stats.RangeCounts.Rejected ||
				stats.CanViewApplications != viewer.organization || (viewer.organization && stats.SubmittedTotal != sharedTotal) {
				t.Fatalf("unexpected %d-day statistics for organization access=%t", days, viewer.organization)
			}
			sharedTotal = stats.SubmittedTotal
		}
	}

	first := f.submit(t, applicant, "procurement-default", "较早的采购待办通知")
	second := f.submit(t, applicant, "procurement-default", "较新的采购待办通知")
	orm, err := database.FromSQLPool(f.db)
	if err != nil {
		t.Fatalf("open consumer fixture: %v", err)
	}
	store, err := consumer.NewStore(orm)
	if err != nil {
		t.Fatalf("open notification consumer: %v", err)
	}
	// Deliver newer events first so delivery order cannot also satisfy the time sort.
	f.consumeEvent(t, store, second, "task.activated")
	f.consumeEvent(t, store, first, "task.activated")
	f.decide(t, manager, first.TaskID, "approved", nil)
	f.consumeEvent(t, store, first, "application.approved")
	t.Run("duration_pagination", func(t *testing.T) {
		for i := 0; i < 6; i++ {
			title := fmt.Sprintf("耗时分页%d", i)
			submitted := f.submit(t, applicant, f.publishTwoStepFlow(t, admin, title), title)
			f.decide(t, manager, submitted.TaskID, "rejected", new("退回"))
		}
		const path = "/api/statistics?section=duration&days=30&pageSize=5&page="
		last := call[readmodel.ApprovalDurationPage](t, f, admin, http.MethodGet, path+"999", nil, 200)
		all := call[readmodel.ApprovalDurationPage](t, f, admin, http.MethodGet, "/api/statistics?section=duration&days=30&page=1&pageSize=50", nil, 200)
		if all.Total < 7 || all.Total != int64(len(all.Groups)) || last.Total != all.Total || last.Page != (len(all.Groups)+4)/5 {
			t.Fatalf("unexpected duration metadata: %+v", last.PageMeta)
		}
		want := all.Groups[(last.Page-1)*5:]
		if !slices.EqualFunc(want, last.Groups, func(a, b readmodel.Group) bool {
			return a.FlowVersionID == b.FlowVersionID && a.SampleCount == b.SampleCount && a.SampleCount > 0 && b.AverageDurationSeconds != nil
		}) {
			t.Fatal("duration page lost groups")
		}
	})
	const endpoint = "/api/notifications"
	type badge struct{ UnreadCount int64 }
	badgePath := endpoint + "/unread-count"
	before := call[badge](t, f, manager, http.MethodGet, badgePath, nil, http.StatusOK)
	if before.UnreadCount != 2 {
		t.Fatalf("unread badge before mark: %d", before.UnreadCount)
	}
	read := call[notification.Page](t, f, manager, http.MethodGet, endpoint+"?unread=true", nil, http.StatusOK)
	if read.UnreadCount != 2 || len(read.Items) != 2 || read.Items[0].ApplicationID != second.ApplicationID || read.Items[1].ApplicationID != first.ApplicationID {
		t.Fatal("manager notifications are not sorted newest first")
	}
	readPath := endpoint + "/" + read.Items[0].ID + "/read"
	call[apiError](t, f, applicant, http.MethodPost, readPath, nil, http.StatusNotFound)
	call[apiError](t, f, manager, http.MethodPost, readPath, nil, http.StatusNoContent)
	after := call[badge](t, f, manager, http.MethodGet, badgePath, nil, http.StatusOK)
	applicantBadge := call[badge](t, f, applicant, http.MethodGet, badgePath, nil, http.StatusOK)
	if after.UnreadCount != 1 || applicantBadge.UnreadCount != 1 {
		t.Fatalf("unread badge after mark: manager=%d applicant=%d", after.UnreadCount, applicantBadge.UnreadCount)
	}
	remaining := call[notification.Page](t, f, manager, http.MethodGet, endpoint+"?unread=true", nil, http.StatusOK)
	other := call[notification.Page](t, f, applicant, http.MethodGet, endpoint+"?unread=true", nil, http.StatusOK)
	if remaining.UnreadCount != 1 || len(remaining.Items) != 1 || remaining.Items[0].ApplicationID != first.ApplicationID ||
		other.UnreadCount != 1 || len(other.Items) != 1 || other.Items[0].EventType != "application.approved" {
		t.Fatal("marking a notification read did not preserve per-account unread state")
	}
}

func (f fixture) consumeEvent(t *testing.T, store *consumer.Store, application command.SubmitResult, eventType string) {
	t.Helper()
	var payload []byte
	err := f.db.QueryRowContext(t.Context(), `SELECT payload FROM outbox_events WHERE application_id=? AND event_type=?`,
		application.ApplicationID, eventType).Scan(&payload)
	if err != nil {
		t.Fatalf("read generated %s event: %v", eventType, err)
	}
	outcome, err := store.Process(t.Context(), payload)
	if err != nil || outcome.Action != consumer.Ack || outcome.Code != "" {
		t.Fatalf("consume %s: action=%s code=%s err=%v", eventType, outcome.Action, outcome.Code, err)
	}
}
