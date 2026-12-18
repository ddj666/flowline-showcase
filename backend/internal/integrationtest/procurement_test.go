//go:build integration

package integrationtest

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/users"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	"gorm.io/gorm"
)

func TestProcurementIntegration(t *testing.T) {
	f := openFixture(t)
	defer auditFixture(t, f.db)
	applicant := f.login(t, "applicant")
	manager := f.login(t, "manager")
	admin := f.login(t, "flow-admin")

	t.Run("sessions", f.checkSessionChannels)
	t.Run("schema8", f.checkSchema8)
	t.Run("contract", func(t *testing.T) { f.checkContracts(t, applicant, admin) })

	t.Run("approval", func(t *testing.T) {
		flowID := f.publishTwoStepFlow(t, admin, "集成通过流程")
		selfDraft := call[command.DraftResult](t, f, admin, http.MethodPost, "/api/applications/draft",
			f.draftBody(t, flowID, "兼任审批人的本人申请"), http.StatusCreated)
		selfPreview := call[readmodel.SequentialApprovalPreview](t, f, admin, http.MethodGet,
			"/api/applications/"+selfDraft.ApplicationID+"/approval-preview?context=false", nil, http.StatusOK)
		if selfPreview.CanSubmit || !slices.ContainsFunc(selfPreview.Reasons, func(reason flow.SubmissionBlocker) bool { return reason.Code == "selfApproval" }) {
			t.Fatal("a user qualified to approve may not submit a flow that assigns their own application to them")
		}
		disableManager := users.UserChange{UserID: "user-manager", Active: new(false)}
		originalImpact, err := users.ApplyUserChange(t.Context(), f.orm, disableManager, false)
		if err != nil || originalImpact.ApprovalImpact == "" {
			t.Fatalf("expected a confirmation value in the original preview: %v", err)
		}
		const title = "两步通过申请"
		submitted := f.submit(t, applicant, flowID, title)
		pendingStep := func(change users.UserChange, wantOrder int, wantTask bool) users.UserResult {
			t.Helper()
			preview, err := users.ApplyUserChange(t.Context(), f.orm, change, false)
			if err != nil {
				t.Fatal(err)
			}
			if preview.Applied || preview.AffectedApprovalSteps == nil {
				t.Fatalf("expected a read-only approval impact report: %+v", preview)
			}
			found := false
			for _, step := range preview.AffectedApprovalSteps {
				if step.ApplicationID != submitted.ApplicationID {
					continue
				}
				if found || wantOrder == 0 || step.StepOrder != wantOrder || step.HasTask != wantTask || step.ApplicationNo == "" || step.Title != title {
					t.Fatalf("unexpected affected step: %+v", step)
				}
				found = true
			}
			if found != (wantOrder != 0) {
				t.Fatalf("expected affected step %d, found %t", wantOrder, found)
			}
			return preview
		}
		removeAdminApproval := users.UserChange{UserID: "user-flow-admin", Qualifications: new([]string{"applicant", "flow-admin"})}
		activeImpact := pendingStep(disableManager, 1, true)
		apply := disableManager
		apply.ExpectedAuthRevision = &originalImpact.ObservedAuthRevision
		apply.ExpectedManagerRelationRevision = &originalImpact.ObservedManagerRelationRevision
		for _, impact := range []string{"", originalImpact.ApprovalImpact} {
			apply.ExpectedApprovalImpact = impact
			latest, err := users.ApplyUserChange(t.Context(), f.orm, apply, true)
			if !errors.Is(err, users.ErrApprovalImpactChanged) || latest.Applied ||
				latest.ApprovalImpact != activeImpact.ApprovalImpact || latest.ApprovalImpact == originalImpact.ApprovalImpact ||
				!slices.ContainsFunc(latest.AffectedApprovalSteps, func(step mysqlrepo.UnfinishedApprovalStep) bool {
					return step.ApplicationID == submitted.ApplicationID && step.StepOrder == 1 && step.HasTask
				}) {
				t.Fatalf("unconfirmed apply must return the new impact without writing: %+v (%v)", latest, err)
			}
		}
		apply.ExpectedApprovalImpact = activeImpact.ApprovalImpact
		disabled, err := users.ApplyUserChange(t.Context(), f.orm, apply, true)
		if err != nil || !disabled.Applied || disabled.Active {
			t.Fatalf("the same impact must allow applying the change: %+v (%v)", disabled, err)
		}
		taskPath := "/api/tasks/" + submitted.TaskID + "/decision"
		attempt := command.DecisionRequest{OperationID: newID(t), Result: "approved"}
		call[apiError](t, f, manager, http.MethodGet, "/api/session", nil, http.StatusUnauthorized)
		call[apiError](t, f, manager, http.MethodPost, taskPath, attempt, http.StatusUnauthorized)
		reactivate := users.UserChange{UserID: disableManager.UserID, Active: new(true),
			ExpectedAuthRevision: &disabled.AuthRevision, ExpectedManagerRelationRevision: &disabled.ManagerRelationRevision}
		restored, err := users.ApplyUserChange(t.Context(), f.orm, reactivate, true)
		if err != nil || !restored.Active {
			t.Fatalf("restore the fixture approver before continuing: %+v (%v)", restored, err)
		}
		pendingStep(removeAdminApproval, 2, false)
		before := f.details(t, applicant, submitted.ApplicationID)
		assertStepStates(t, before, "pending", "active", "waiting")
		assertCurrentApprover(t, f, applicant, admin, title, "主管审批", "演示直属主管")
		wrongGeneration := manager
		wrongGeneration.Generation = newID(t)
		rejected := call[apiError](t, f, wrongGeneration, http.MethodPost, taskPath, attempt, http.StatusConflict)
		if rejected.Code != "ENVIRONMENT_RESET" {
			t.Fatalf("stale generation returned %s", rejected.Code)
		}
		call[apiError](t, f, applicant, http.MethodPost, taskPath,
			command.DecisionRequest{OperationID: newID(t), Result: "approved"}, http.StatusForbidden)
		first := f.decide(t, manager, submitted.TaskID, "approved", nil)
		if first.NextTaskID == nil || *first.NextTaskID == submitted.TaskID || first.ApplicationStatus != "pending" {
			t.Fatalf("first approval must activate the next task and keep the application pending: %+v", first)
		}
		assertStepStates(t, f.details(t, applicant, submitted.ApplicationID), "pending", "approved", "active")
		assertCurrentApprover(t, f, applicant, admin, title, "复核", "演示流程管理员")
		pendingStep(disableManager, 0, false)
		pendingStep(removeAdminApproval, 2, true)
		last := f.decide(t, admin, *first.NextTaskID, "approved", nil)
		if last.NextTaskID != nil || last.ApplicationCompletedAt == nil {
			t.Fatalf("last approval must complete the application: %+v", last)
		}
		assertStepStates(t, f.details(t, applicant, submitted.ApplicationID), "approved", "approved", "approved")
		assertCurrentApprover(t, f, applicant, admin, title, "", "")
		pendingStep(removeAdminApproval, 0, false)
	})

	t.Run("rejection", func(t *testing.T) {
		flowID := f.publishTwoStepFlow(t, admin, "集成驳回流程")
		submitted := f.submit(t, applicant, flowID, "首步驳回申请")
		taskPath := "/api/tasks/" + submitted.TaskID + "/decision"
		call[apiError](t, f, manager, http.MethodPost, taskPath,
			command.DecisionRequest{OperationID: newID(t), Result: "rejected"}, http.StatusUnprocessableEntity)
		result := f.decide(t, manager, submitted.TaskID, "rejected", new("采购备注需要补充"))
		detail := f.details(t, applicant, submitted.ApplicationID)
		assertStepStates(t, detail, "rejected", "rejected", "notExecuted")
		assertCurrentApprover(t, f, applicant, admin, "首步驳回申请", "", "")
		if result.NextTaskID != nil || detail.ApprovalSteps[1].TaskID != nil || len(detail.Tasks) != 1 {
			t.Fatal("rejecting the first step must leave the second step without a task")
		}
	})

	t.Run("recovery", func(t *testing.T) {
		const drafts = "/api/applications/draft"
		const title = "原草稿编号恢复"
		operationID := newID(t)
		body := f.draftBody(t, "procurement-default", title)
		body["operationId"] = operationID
		unknown := call[command.OperationState](t, f, applicant, http.MethodGet, "/api/operations/"+operationID, nil, http.StatusOK)
		if unknown.Status != "unknown" {
			t.Fatalf("expected unknown before write, got %q", unknown.Status)
		}
		created := call[command.DraftResult](t, f, applicant, http.MethodPost, drafts, body, http.StatusCreated)
		replayed := call[command.DraftResult](t, f, applicant, http.MethodPost, drafts, body, http.StatusCreated)
		if created.ApplicationID == "" || replayed.ApplicationID != created.ApplicationID || replayed.ApplicationNo != created.ApplicationNo || replayed.Revision != created.Revision {
			t.Fatal("replaying the original write must return the same draft receipt")
		}
		changed := f.draftBody(t, "procurement-default", "不同采购内容")
		changed["operationId"] = operationID
		conflict := call[apiError](t, f, applicant, http.MethodPost, drafts, changed, http.StatusConflict)
		if conflict.Code != "OPERATION_CONFLICT" {
			t.Fatalf("expected operation conflict: %s", conflict.Code)
		}
		state := call[command.OperationState](t, f, applicant, http.MethodGet, "/api/operations/"+operationID, nil, http.StatusOK)
		var recovered command.DraftResult
		if err := json.Unmarshal(state.Result, &recovered); state.Status != "succeeded" || err != nil || recovered.ApplicationID != created.ApplicationID {
			t.Fatalf("could not recover original successful draft: %s (%v)", state.Status, err)
		}
		updateURL := "/api/applications/" + created.ApplicationID + "/draft"
		update := f.draftBody(t, "procurement-default", title)
		update["expectedRevision"] = created.Revision
		saved := call[command.DraftResult](t, f, applicant, http.MethodPut, updateURL, update, http.StatusOK)
		if saved.Revision <= created.Revision {
			t.Fatalf("editing the draft must advance its revision from %d", created.Revision)
		}
		update["operationId"] = newID(t)
		stale := call[apiError](t, f, applicant, http.MethodPut, updateURL, update, http.StatusConflict)
		if stale.Code != "REVISION_CONFLICT" {
			t.Fatalf("expected revision conflict: %s", stale.Code)
		}
		page := call[readmodel.ApplicationPage](t, f, applicant, http.MethodGet,
			"/api/applications?scope=mine&keyword="+url.QueryEscape(title)+"&page=1&pageSize=10", nil, http.StatusOK)
		if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != created.ApplicationID {
			t.Fatal("the original request and its replay must leave exactly one draft")
		}

		submitURL := "/api/applications/" + created.ApplicationID + "/submit"
		preview := call[readmodel.SequentialApprovalPreview](t, f, applicant, http.MethodGet,
			"/api/applications/"+created.ApplicationID+"/approval-preview?context=false", nil, http.StatusOK)
		if !preview.CanSubmit || preview.ApprovalBasis == nil {
			t.Fatal("expected the updated draft to have an approval basis")
		}
		rejectedRequest := command.SubmitRequest{OperationID: newID(t), ExpectedRevision: created.Revision, ApprovalBasis: *preview.ApprovalBasis}
		rejected := call[apiError](t, f, applicant, http.MethodPost, submitURL, rejectedRequest, http.StatusConflict)
		if rejected.Code != "REVISION_CONFLICT" {
			t.Fatalf("expected a stored revision conflict, got %q", rejected.Code)
		}

		ownerReads := 0
		queries := f.orm.Callback().Query()
		const callback = "test:count_ownership_reads"
		if err := queries.Before("gorm:query").Register(callback, func(tx *gorm.DB) {
			if tx.Statement.Table == "applications" && strings.Join(tx.Statement.Selects, ",") == "applicant_id,status" {
				ownerReads++
			}
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := queries.Remove(callback); err != nil {
				t.Error(err)
			}
		})
		replayedRejection := call[apiError](t, f, applicant, http.MethodPost, submitURL, rejectedRequest, http.StatusConflict)
		if replayedRejection.Code != rejected.Code || ownerReads != 1 {
			t.Fatalf("replay returned %q after %d ownership reads, want %q after one read", replayedRejection.Code, ownerReads, rejected.Code)
		}

		t.Run("finalize", func(t *testing.T) {
			const title = "终结后不再执行的采购草稿"
			draft := f.draftBody(t, "procurement-default", title)
			originalValues := draft["values"].(map[string]any)
			originalLine := originalValues["lines"].([]map[string]any)[0]
			// The recovery command stores decimal yuan while the live draft endpoint receives cents.
			commandValues := map[string]any{
				"title": title, "purpose": originalValues["purpose"], "needDate": originalValues["needDate"],
				"lines": []map[string]any{{
					"lineId": originalLine["lineId"], "name": originalLine["name"], "unit": originalLine["unit"],
					"quantity": originalLine["quantity"], "unitPrice": "12.30",
				}},
			}
			operationID := draft["operationId"].(string)
			operationURL := "/api/operations/" + operationID
			stop := map[string]any{
				"confirmed":       true,
				"contractVersion": command.MultiFlowWriteContract,
				"command": map[string]any{
					"action": "createDraft", "method": http.MethodPost, "path": drafts, "targetId": nil,
					"writeContract": command.MultiFlowWriteContract, "selectedFlowId": draft["selectedFlowId"], "values": commandValues,
				},
			}
			finalized := call[command.OperationState](t, f, applicant, http.MethodPost, operationURL+"/finalize", stop, http.StatusOK)
			if finalized.Status != "finalized" || finalized.OperationID != operationID {
				t.Fatalf("expected a finalized original operation, got %+v", finalized)
			}
			call[apiError](t, f, applicant, http.MethodPost, drafts, draft, http.StatusConflict)
			ownerState := call[command.OperationState](t, f, applicant, http.MethodGet, operationURL, nil, http.StatusOK)
			otherState := call[command.OperationState](t, f, manager, http.MethodGet, operationURL, nil, http.StatusOK)
			if ownerState.Status != "finalized" || otherState.Status != "unknown" {
				t.Fatalf("unexpected operation visibility: owner=%s other=%s", ownerState.Status, otherState.Status)
			}
			list := call[readmodel.ApplicationPage](t, f, applicant, http.MethodGet,
				"/api/applications?scope=mine&keyword="+url.QueryEscape(title)+"&page=1&pageSize=10", nil, http.StatusOK)
			if list.Total != 0 {
				t.Fatal("resending a finalized operation created a draft")
			}
		})
	})

	t.Run("reporting", func(t *testing.T) { f.checkReporting(t, applicant, manager, admin) })
	t.Run("maintenance", func(t *testing.T) {
		checkMaintenanceLocks(t, f)
		if err := database.CheckNotificationConsumerSchema(f.orm); err != nil {
			t.Fatal(err)
		}
	})
}

func (f fixture) publishTwoStepFlow(t *testing.T, admin session, name string) string {
	t.Helper()
	values := flow.Values{Name: name, Steps: []flow.Step{
		{ID: newID(t), Name: "主管审批", Assignee: &flow.Assignee{Type: flow.DirectManager}},
		{ID: newID(t), Name: "复核", Assignee: &flow.Assignee{Type: flow.SpecifiedUser, UserID: new("user-flow-admin")}},
	}}
	created := call[struct {
		FlowID        string `json:"flowId"`
		DraftRevision uint64 `json:"draftRevision"`
	}](t, f, admin, http.MethodPost, "/api/flows", map[string]any{"operationId": newID(t), "values": values}, http.StatusCreated)
	published := call[readmodel.PublishFlowResult](t, f, admin, http.MethodPost, "/api/flows/"+created.FlowID+"/publish",
		command.FlowPublishRequest{OperationID: newID(t), ExpectedDraftRevision: created.DraftRevision}, http.StatusOK)
	if !published.Enabled {
		path := "/api/flows/" + created.FlowID + "/status"
		request := command.FlowStatusRequest{OperationID: newID(t), ExpectedRevision: published.ConfigRevision, Status: "enabled"}
		enabled := call[flow.FlowSummary](t, f, admin, http.MethodPut, path, request, http.StatusOK)
		replayed := call[flow.FlowSummary](t, f, admin, http.MethodPut, path, request, http.StatusOK)
		if !enabled.Enabled || !replayed.Enabled || enabled.ConfigRevision != published.ConfigRevision+1 || replayed.ConfigRevision != enabled.ConfigRevision {
			t.Fatal("enabling and replaying the same operation must change the flow revision once")
		}
	}
	return created.FlowID
}

func (f fixture) draftBody(t *testing.T, flowID, title string) map[string]any {
	t.Helper()
	needDate := f.now.In(time.FixedZone("Asia/Shanghai", 8*60*60)).AddDate(0, 0, 14).Format(time.DateOnly)
	return map[string]any{
		"operationId": newID(t), "selectedFlowId": flowID,
		"values": map[string]any{
			"title": title, "purpose": "隔离采购验收", "needDate": needDate,
			"lines": []map[string]any{{"lineId": newID(t), "name": "打印纸", "unit": "包", "quantity": 2, "unitPriceCents": 1230}},
		},
	}
}

func (f fixture) submit(t *testing.T, applicant session, flowID, title string) command.SubmitResult {
	t.Helper()
	draft := call[command.DraftResult](t, f, applicant, http.MethodPost, "/api/applications/draft", f.draftBody(t, flowID, title), http.StatusCreated)
	path := "/api/applications/" + draft.ApplicationID
	preview := call[readmodel.SequentialApprovalPreview](t, f, applicant, http.MethodGet, path+"/approval-preview?context=false", nil, http.StatusOK)
	if !preview.CanSubmit || preview.ApprovalBasis == nil || preview.ApplicationRevision != draft.Revision {
		t.Fatalf("saved draft is not submittable: %+v", preview.Reasons)
	}
	return call[command.SubmitResult](t, f, applicant, http.MethodPost, path+"/submit",
		command.SubmitRequest{OperationID: newID(t), ExpectedRevision: draft.Revision, ApprovalBasis: *preview.ApprovalBasis}, http.StatusOK)
}

func (f fixture) details(t *testing.T, applicant session, id string) readmodel.ApplicationDetail {
	t.Helper()
	return call[readmodel.ApplicationDetail](t, f, applicant, http.MethodGet, "/api/applications/"+id, nil, http.StatusOK)
}

func (f fixture) decide(t *testing.T, reviewer session, taskID, decision string, opinion *string) command.DecisionResult {
	t.Helper()
	return call[command.DecisionResult](t, f, reviewer, http.MethodPost, "/api/tasks/"+taskID+"/decision",
		command.DecisionRequest{OperationID: newID(t), Result: decision, Opinion: opinion}, http.StatusOK)
}

func assertStepStates(t *testing.T, detail readmodel.ApplicationDetail, status, first, second string) {
	t.Helper()
	if detail.Application.Status != status || len(detail.ApprovalSteps) != 2 ||
		detail.ApprovalSteps[0].State != first || detail.ApprovalSteps[1].State != second {
		t.Fatalf("want %s with steps %s and %s; got %s with steps %+v", status, first, second, detail.Application.Status, detail.ApprovalSteps)
	}
}

func assertCurrentApprover(t *testing.T, f fixture, applicant, admin session, title, node, name string) {
	t.Helper()
	for scope, user := range map[string]session{"mine": applicant, "organization": admin} {
		page := call[readmodel.ApplicationPage](t, f, user, http.MethodGet, "/api/applications?scope="+scope+"&keyword="+url.QueryEscape(title)+"&page=1&pageSize=10", nil, http.StatusOK)
		if len(page.Items) != 1 {
			t.Fatalf("%s expected one matching application, got %d", scope, len(page.Items))
		}
		row := page.Items[0]
		if row.ApproverCount != 2 || len(row.Approvers) != 2 || row.Approvers[0].Name != "演示直属主管" || row.Approvers[1].Name != "演示流程管理员" || row.CurrentNode != node || row.CurrentApproverName != name || row.ApproverNames != "演示直属主管、演示流程管理员" {
			t.Fatalf("%s: node=%q approver=%q list=%q", scope, row.CurrentNode, row.CurrentApproverName, row.ApproverNames)
		}
	}
}
