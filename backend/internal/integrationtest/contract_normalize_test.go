//go:build integration

package integrationtest

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
)

var dynamicContractFields = map[string]string{
	"request.body.operationId":                       "uuid",
	"request.body.approvalBasis":                     "basis",
	"response.body.applicationId":                    "uuid",
	"response.body.selectedFlowId":                   "uuid",
	"response.body.selectedFlow.id":                  "uuid",
	"response.body.selectedFlow.version.id":          "uuid",
	"response.body.selectedFlow.version.publishedAt": "time",
	"response.body.steps[].stepId":                   "uuid",
	"response.body.approvalBasis":                    "basis",
	"response.body.operationId":                      "uuid",
	"response.body.requestId":                        "request",
	"response.body.applicationNo":                    "number",
	"response.body.taskId":                           "uuid",
	"response.body.submittedAt":                      "time",
	"response.body.result.applicationId":             "uuid",
	"response.body.result.applicationNo":             "number",
	"response.body.result.taskId":                    "uuid",
	"response.body.result.submittedAt":               "time",
}

var (
	contractRequestID     = regexp.MustCompile("^[0-9a-f]{32}$")
	contractApplicationNo = regexp.MustCompile("^CG-[0-9]{8}-[0-9]{6,}$")
	contractBasis         = regexp.MustCompile("^v3[.][A-Za-z0-9_-]{43}[.][A-Za-z0-9_-]{43}$")
)

func normalizeContract(t *testing.T, scenario contractScenario) ([]byte, any) {
	t.Helper()
	wire, err := json.Marshal(scenario)
	if err != nil {
		t.Fatal(err)
	}
	document := decodeContractValue(t, wire).(map[string]any)
	ids := map[string]string{}
	for _, step := range document["steps"].([]any) {
		normalizeContractField(t, step, "", ids)
	}
	data, err := json.MarshalIndent(document, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return append(data, '\n'), document
}

func normalizeContractField(t *testing.T, value any, path string, ids map[string]string) any {
	t.Helper()
	switch node := value.(type) {
	case map[string]any:
		for _, key := range slices.Sorted(maps.Keys(node)) {
			child := key
			if path != "" {
				child = path + "." + key
			}
			node[key] = normalizeContractField(t, node[key], child, ids)
		}
	case []any:
		for i, item := range node {
			node[i] = normalizeContractField(t, item, path+"[]", ids)
		}
	case string:
		switch dynamicContractFields[path] {
		case "uuid":
			if !identifier.ValidUUID(node) {
				t.Fatalf("%s: expected a UUID", path)
			}
			if ids[node] == "" {
				ids[node] = fmt.Sprintf("00000000-0000-4000-8000-%012d", len(ids)+1)
			}
			return ids[node]
		case "number":
			if !contractApplicationNo.MatchString(node) {
				t.Fatalf("%s: expected an application number", path)
			}
			return "CG-20260101-000001"
		case "time":
			if _, err := time.Parse(time.RFC3339Nano, node); err != nil {
				t.Fatalf("%s: expected an RFC3339 timestamp", path)
			}
			return "2026-01-01T00:00:00Z"
		case "basis":
			if !contractBasis.MatchString(node) {
				t.Fatalf("%s: expected a v3 approval basis", path)
			}
			return "v3.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
		case "request":
			if !contractRequestID.MatchString(node) {
				t.Fatalf("%s: expected a request ID", path)
			}
			return "00000000000000000000000000000001"
		}
	}
	return value
}

func decodeContractValue(t *testing.T, raw []byte) any {
	t.Helper()
	var value any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if !json.Valid(raw) {
		t.Fatal("invalid contract JSON")
	}
	if err := decoder.Decode(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

func firstDifference(expected, actual any, path string) string {
	switch want := expected.(type) {
	case map[string]any:
		got, ok := actual.(map[string]any)
		if !ok {
			return path
		}
		for _, key := range slices.Sorted(maps.Keys(want)) {
			value, exists := got[key]
			if !exists {
				return path + "." + key
			}
			if diff := firstDifference(want[key], value, path+"."+key); diff != "" {
				return diff
			}
		}
		for _, key := range slices.Sorted(maps.Keys(got)) {
			if _, exists := want[key]; !exists {
				return path + "." + key
			}
		}
	case []any:
		got, ok := actual.([]any)
		if !ok || len(got) != len(want) {
			return path
		}
		for i := range want {
			if diff := firstDifference(want[i], got[i], fmt.Sprintf("%s[%d]", path, i)); diff != "" {
				return diff
			}
		}
	default:
		switch actual.(type) {
		case map[string]any, []any:
			return path
		}
		if actual != expected {
			return path
		}
	}
	return ""
}
