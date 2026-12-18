//go:build integration

package integrationtest

import (
	"encoding/json"
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
)

var updateContract = flag.Bool("update-contract", false, "rewrite verified HTTP contract snapshots")

type contractMessage struct {
	Method  string            `json:"method,omitempty"`
	Path    string            `json:"path,omitempty"`
	Role    string            `json:"role,omitempty"`
	Status  int               `json:"status,omitempty"`
	Headers map[string]string `json:"headers"`
	Body    json.RawMessage   `json:"body,omitempty"`
}

type contractExchange struct {
	Request  contractMessage `json:"request"`
	Response contractMessage `json:"response"`
}

type contractScenario struct {
	Name  string             `json:"name"`
	Steps []contractExchange `json:"steps"`
}

func (f fixture) contractExchange(t *testing.T, applicant session, method, path, template string, body any, status int) contractExchange {
	t.Helper()
	req, response := capture(t, f, applicant, method, path, body, status)
	request := contractMessage{
		Method: req.Method, Path: template, Role: "applicant", Headers: map[string]string{},
	}
	if body != nil {
		request.Headers["X-Flowline-Write-Contract"] = req.Header.Get("X-Flowline-Write-Contract")
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		request.Body = raw
	}
	return contractExchange{Request: request, Response: contractMessage{
		Status: response.Code, Headers: map[string]string{"X-Flowline-Read-Revision": response.Header().Get("X-Flowline-Read-Revision")},
		Body: append(json.RawMessage(nil), response.Body.Bytes()...),
	}}
}

func decodeContract[T any](t *testing.T, body json.RawMessage) T {
	t.Helper()
	var decoded T
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded
}

func (f fixture) checkContracts(t *testing.T, applicant, admin session) {
	scenarios := []struct {
		name string
		run  func(*testing.T) []contractExchange
	}{
		{"approval-preview", func(t *testing.T) []contractExchange {
			preview, _ := f.prepareContractSubmit(t, applicant, admin)
			return []contractExchange{preview}
		}},
		{"submit-success", func(t *testing.T) []contractExchange {
			_, submit, _ := f.contractSubmit(t, applicant, admin)
			return []contractExchange{submit}
		}},
		{"submit-conflict", func(t *testing.T) []contractExchange {
			draft, submit, request := f.contractSubmit(t, applicant, admin)
			request.ExpectedRevision++
			conflict := f.contractExchange(t, applicant, http.MethodPost, "/api/applications/"+draft.ApplicationID+"/submit",
				"/api/applications/{applicationId}/submit", request, http.StatusConflict)
			failure := decodeContract[struct {
				Code            string `json:"code"`
				OperationStatus string `json:"operationStatus"`
			}](t, conflict.Response.Body)
			if failure.Code != "OPERATION_CONFLICT" || failure.OperationStatus != "succeeded" {
				t.Fatalf("conflict should report the original success, got %+v", failure)
			}
			query := f.contractExchange(t, applicant, http.MethodGet, "/api/operations/"+request.OperationID,
				"/api/operations/{operationId}", nil, http.StatusOK)
			state := decodeContract[command.OperationState](t, query.Response.Body)
			if state.Status != "succeeded" || state.OperationID != request.OperationID || state.Action != "submitApplication" ||
				firstDifference(decodeContractValue(t, submit.Response.Body), decodeContractValue(t, state.Result), "result") != "" {
				t.Fatal("operation query did not recover the original submit receipt")
			}
			return []contractExchange{submit, conflict, query}
		}},
		{"operation-pending", func(t *testing.T) []contractExchange {
			id := newID(t)
			_, draft := f.prepareContractSubmit(t, applicant, admin)
			now := time.Now().UTC()
			_, err := f.db.ExecContext(t.Context(),
				"INSERT INTO operations (generation, user_id, operation_id, action, target_id, input_hash, write_contract, status, created_at, updated_at) SELECT ?, applicant_id, ?, 'submitApplication', id, ?, ?, 'pending', ?, ? FROM applications WHERE id = ?",
				applicant.Generation, id, make([]byte, 32), command.MultiFlowWriteContract, now, now, draft.ApplicationID)
			if err != nil {
				t.Fatal(err)
			}
			query := f.contractExchange(t, applicant, http.MethodGet, "/api/operations/"+id, "/api/operations/{operationId}", nil, http.StatusOK)
			state := decodeContract[map[string]any](t, query.Response.Body)
			if state["status"] != "pending" || state["operationId"] != id || state["contractVersion"] != command.MultiFlowWriteContract || len(state) != 3 {
				t.Fatal("pending lookup must contain only status, operation ID and write contract")
			}
			if _, err := f.db.ExecContext(t.Context(), "DELETE FROM operations WHERE generation = ? AND operation_id = ? AND status = 'pending'", applicant.Generation, id); err != nil {
				t.Fatal(err)
			}
			return []contractExchange{query}
		}},
	}
	candidates := map[string][]byte{}
	for _, scenario := range scenarios {
		t.Run(scenario.name, func(t *testing.T) {
			captureScenario := func() ([]byte, any) {
				t.Helper()
				value := contractScenario{Name: scenario.name, Steps: scenario.run(t)}
				return normalizeContract(t, value)
			}
			data, actual := captureScenario()
			if *updateContract {
				_, repeated := captureScenario()
				if field := firstDifference(actual, repeated, "$"); field != "" {
					t.Fatalf("unregistered varying contract value at %s", field)
				}
				candidates[scenario.name] = data
				return
			}
			path := filepath.Join("testdata", "contracts", scenario.name+".json")
			expected, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if field := firstDifference(decodeContractValue(t, expected), actual, "$"); field != "" {
				t.Fatalf("%s: response contract differs at %s", path, field)
			}
		})
	}
	if *updateContract && !t.Failed() {
		if len(candidates) != len(scenarios) {
			t.Fatal("contract update requires all scenarios")
		}
		dir := filepath.Join("testdata", "contracts")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for name, data := range candidates {
			if err := os.WriteFile(filepath.Join(dir, name+".json"), data, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func (f fixture) prepareContractSubmit(t *testing.T, applicant, admin session) (contractExchange, command.DraftResult) {
	t.Helper()
	flowID := f.publishTwoStepFlow(t, admin, "契约验收流程")
	draft := call[command.DraftResult](t, f, applicant, http.MethodPost, "/api/applications/draft",
		f.draftBody(t, flowID, "采购契约验收"), http.StatusCreated)
	preview := f.contractExchange(t, applicant, http.MethodGet, "/api/applications/"+draft.ApplicationID+"/approval-preview",
		"/api/applications/{applicationId}/approval-preview", nil, http.StatusOK)
	parsed := decodeContract[readmodel.SequentialApprovalPreview](t, preview.Response.Body)
	if !parsed.CanSubmit || parsed.ApprovalBasis == nil || parsed.ApplicationRevision != draft.Revision {
		t.Fatalf("expected a submittable draft at revision %d", draft.Revision)
	}
	return preview, draft
}

func (f fixture) contractSubmit(t *testing.T, applicant, admin session) (command.DraftResult, contractExchange, command.SubmitRequest) {
	t.Helper()
	preview, draft := f.prepareContractSubmit(t, applicant, admin)
	parsed := decodeContract[readmodel.SequentialApprovalPreview](t, preview.Response.Body)
	request := command.SubmitRequest{OperationID: newID(t), ExpectedRevision: draft.Revision, ApprovalBasis: *parsed.ApprovalBasis}
	exchange := f.contractExchange(t, applicant, http.MethodPost, "/api/applications/"+draft.ApplicationID+"/submit",
		"/api/applications/{applicationId}/submit", request, http.StatusOK)
	receipt := decodeContract[command.SubmitResult](t, exchange.Response.Body)
	if receipt.ApplicationID != draft.ApplicationID || receipt.ApplicationNo != draft.ApplicationNo || receipt.Revision <= draft.Revision ||
		receipt.TaskID == "" || receipt.SubmittedAt.IsZero() || receipt.Status != "pending" || receipt.OperationStatus != "succeeded" {
		t.Fatalf("unexpected submit receipt: %+v", receipt)
	}
	return draft, exchange, request
}
