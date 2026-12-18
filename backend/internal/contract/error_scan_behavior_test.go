package contract

import (
	"maps"
	"slices"
	"strings"
	"testing"
)

func TestPublicErrorRegistry(t *testing.T) {
	scan := loadAPIErrorSources(t)
	for _, issue := range scan.unresolved {
		t.Error(issue)
	}
	if missing := scan.missingCodes(); len(missing) != 0 {
		t.Errorf("public error codes missing from registry: %v", missing)
	}
	for _, code := range publicErrorCodes {
		if !scan.codes[code] {
			t.Errorf("registered code %s has no scanned producer", code)
		}
	}
	for key, boundary := range scan.declared {
		if !scan.forwards[key] {
			t.Errorf("forwarder %s (%s) was not observed", key, boundary)
		}
	}
	expected := map[string][]string{
		"controller.renderError/errorBody": {"ACCESS_TOKEN_EXPIRED", "AUTH_TEMPORARILY_UNAVAILABLE", "ENVIRONMENT_RESET",
			"FORBIDDEN", "INTERNAL_ERROR", "INVALID_INPUT", "LOGOUT_OUTCOME_UNKNOWN", "NOT_FOUND",
			"REFRESH_OUTCOME_UNKNOWN", "STORAGE_UNAVAILABLE", "UNAUTHENTICATED"},
		"account.Login/sessionRateLimit":                     {"LOGIN_RATE_LIMITED"},
		"account.RefreshSession/sessionRateLimit":            {"REFRESH_RATE_LIMITED"},
		"submission.executeSequentialSubmit/reject closure":  {"APPROVAL_BASIS_CHANGED", "FORBIDDEN", "INVALID_STATE", "REVISION_CONFLICT"},
		"procurement.MultiFlowUnavailable/ServiceError":      {"FLOW_EXECUTION_UNAVAILABLE"},
		"application.createDraftInTx/rejectDraftCommand":     {"FORBIDDEN", "INVALID_INPUT", "INVALID_STATE"},
		"application.updateDraftInTx/rejectDraftCommand":     {"FORBIDDEN", "INVALID_STATE", "NOT_FOUND", "REVISION_CONFLICT"},
		"approval.executeDecision/reject closure":            {"FORBIDDEN", "INVALID_STATE", "NOT_FOUND", "TASK_NOT_ACTIVE"},
		"approval.completeSequentialDecision/reject closure": {"FLOW_EXECUTION_UNAVAILABLE", "INVALID_STATE", "TASK_NOT_ACTIVE"},
		"flow.executeFlowStatus/reject closure":              {"INVALID_STATE", "NOT_FOUND", "REVISION_CONFLICT"},
		"record.StoredRejection/ServiceError":                {"STORAGE_UNAVAILABLE"},
		"shared.MapAuthError/ServiceError":                   {"ENVIRONMENT_RESET", "INVALID_INPUT", "OPERATION_PENDING", "STORAGE_UNAVAILABLE", "UNAUTHENTICATED"},
		"shared.PendingOutcomeError/ServiceError":            {"STORAGE_UNAVAILABLE"},
		"rules.SaveFlowCommand/DesignFieldError":             {"INVALID_INPUT"},
		"rules.CreateFlowCommand/DesignFieldError":           {"INVALID_INPUT"},
		"application.draftValidationError/ServiceError":      {"INVALID_INPUT"},
	}
	for site, want := range expected {
		got := slices.Sorted(maps.Keys(scan.bySite[site]))
		if !slices.Equal(got, want) {
			t.Errorf("%s emitted %v, want %v", site, got, want)
		}
	}
}

func TestErrorScanRejectsUnregisteredAndUnresolvedCodes(t *testing.T) {
	scan := newErrorScan()
	if err := scan.file("example.go", `package controller
func example() {
	status, code := 500, "INTERNAL_ERROR"
	if ok() {
		status, code = 400, "NEW_ERROR_CODE"
	} else {
		status, code = 403, "FORBIDDEN"
	}
	errorBody(ctx, code, "", false)
	code = pick()
	errorBody(ctx, code, "", false)
}
func other() { errorBody(ctx, "DIRECT_NEW_ERROR", "", false) }`); err != nil {
		t.Fatal(err)
	}
	if missing := scan.missingCodes(); !slices.Equal(missing, []string{"DIRECT_NEW_ERROR", "NEW_ERROR_CODE"}) {
		t.Errorf("missing codes = %v", missing)
	}
	if len(scan.unresolved) == 0 || !strings.Contains(scan.unresolved[0], "example.go:") {
		t.Errorf("expected a located unresolved assignment, got %v", scan.unresolved)
	}
}
