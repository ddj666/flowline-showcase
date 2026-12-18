package controller

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/development"
	notificationquery "github.com/ddj666/flowline-showcase/backend/internal/notification/query"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
)

// 错误响应快照：固定迁移前后每个状态码、错误码、文案和可重试标志。
func TestRenderErrorMappings(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rows := []struct {
		name   string
		err    error
		scope  string
		status int
		body   gin.H
	}{
		{"service-error", svcshared.ServiceError("CONFLICT_X", "conflict message", 409, false, "op-1", "rejected"), "", 409, gin.H{"code": "CONFLICT_X", "message": "conflict message", "retryable": false, "operationId": "op-1", "operationStatus": "rejected"}},
		{"identity-forbidden", identity.ErrForbidden, "", 403, gin.H{"code": "FORBIDDEN", "message": "Permission denied", "retryable": false}},
		{"read-not-found", svcshared.ErrReadNotFound, "", 404, gin.H{"code": "NOT_FOUND", "message": "Resource not found", "retryable": false}},
		{"read-invalid-input", svcshared.ErrReadInvalidInput, "", 400, gin.H{"code": "INVALID_INPUT", "message": "Invalid request", "retryable": false}},
		{"read-storage", svcshared.ErrReadStorageUnavailable, "", 503, gin.H{"code": "STORAGE_UNAVAILABLE", "message": "Storage is temporarily unavailable", "retryable": true}},
		{"notification-invalid-input", notificationquery.ErrInvalidInput, "", 400, gin.H{"code": "INVALID_INPUT", "message": "Invalid request", "retryable": false}},
		{"notification-not-found", notificationquery.ErrNotFound, "", 404, gin.H{"code": "NOT_FOUND", "message": "Resource not found", "retryable": false}},
		{"notification-storage", notificationquery.ErrStorageUnavailable, "", 503, gin.H{"code": "STORAGE_UNAVAILABLE", "message": "Storage is temporarily unavailable", "retryable": true}},
		{"auth-invalid-input", auth.ErrInvalidInput, "", 400, gin.H{"code": "INVALID_INPUT", "message": "Invalid request", "retryable": false}},
		{"auth-invalid-input-reset", auth.ErrInvalidInput, errorScopeReset, 400, gin.H{"code": "INVALID_INPUT", "message": "Invalid reset request", "retryable": false}},
		{"auth-unauthenticated", auth.ErrUnauthenticated, "", 401, gin.H{"code": "UNAUTHENTICATED", "message": "Authentication failed", "retryable": false}},
		{"auth-environment-reset", auth.ErrEnvironmentReset, "", 409, gin.H{"code": "ENVIRONMENT_RESET", "message": "Environment has changed; sign in again", "retryable": false}},
		{"auth-environment-reset-reset", auth.ErrEnvironmentReset, errorScopeReset, 409, gin.H{"code": "ENVIRONMENT_RESET", "message": "Environment has changed; reload before resetting", "retryable": false}},
		{"auth-temporarily-unavailable", auth.ErrTemporarilyUnavailable, "", 503, gin.H{"code": "AUTH_TEMPORARILY_UNAVAILABLE", "message": "Authentication is temporarily unavailable", "retryable": true}},
		{"auth-refresh-unknown", auth.ErrRefreshOutcomeUnknown, "", 503, gin.H{"code": "REFRESH_OUTCOME_UNKNOWN", "message": "Refresh outcome is unknown; sign in again", "retryable": false}},
		{"auth-logout-unknown", auth.ErrLogoutOutcomeUnknown, "", 503, gin.H{"code": "LOGOUT_OUTCOME_UNKNOWN", "message": "Session revocation could not be confirmed", "retryable": true}},
		{"auth-storage", auth.ErrStorageUnavailable, "", 503, gin.H{"code": "STORAGE_UNAVAILABLE", "message": "Storage is temporarily unavailable", "retryable": true}},
		{"access-expired", auth.ErrAccessTokenExpired, errorScopeAccess, 401, gin.H{"code": "ACCESS_TOKEN_EXPIRED", "message": "Access token expired", "retryable": true}},
		{"access-expired-business", auth.ErrAccessTokenExpired, "", 500, gin.H{"code": "INTERNAL_ERROR", "message": "Internal server error", "retryable": false}},
		{"reset-invalid-input", development.ErrInvalidInput, errorScopeReset, 400, gin.H{"code": "INVALID_INPUT", "message": "Invalid reset request", "retryable": false}},
		{"reset-unauthenticated", development.ErrUnauthenticated, errorScopeReset, 401, gin.H{"code": "UNAUTHENTICATED", "message": "Authentication failed", "retryable": false}},
		{"reset-forbidden", development.ErrForbidden, errorScopeReset, 403, gin.H{"code": "FORBIDDEN", "message": "Reset is not permitted", "retryable": false}},
		{"reset-generation-conflict", development.ErrGenerationConflict, errorScopeReset, 409, gin.H{"code": "ENVIRONMENT_RESET", "message": "Environment has changed; reload before resetting", "retryable": false}},
		{"reset-storage", development.ErrStorageUnavailable, errorScopeReset, 503, gin.H{"code": "STORAGE_UNAVAILABLE", "message": "Storage is temporarily unavailable", "retryable": true}},
		{"reset-commit-unknown", development.ErrCommitUnknown, errorScopeReset, 503, gin.H{"code": "STORAGE_UNAVAILABLE", "message": "Reset outcome is unknown; inspect the environment before retrying", "retryable": false}},
		{"unknown", errors.New("boom"), "", 500, gin.H{"code": "INTERNAL_ERROR", "message": "Internal server error", "retryable": false}},
	}
	for _, row := range rows {
		status, body := renderBody(t, row.scope, row.err)
		want := map[string]any(row.body)
		if status != row.status || !reflect.DeepEqual(body, want) {
			t.Errorf("%s: got (%d,%v) want (%d,%v)", row.name, status, body, row.status, want)
		}
	}
}

func renderBody(t *testing.T, scope string, err error) (int, map[string]any) {
	t.Helper()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/test", nil)
	if scope != "" {
		c.Set(errorScopeKey, scope)
	}
	renderError(c, err)
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not JSON: %v body=%q", err, w.Body.String())
	}
	delete(body, "requestId")
	return w.Code, body
}

func TestErrorRendererWritesOnlyRegisteredErrors(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(RequestContext(), ErrorRenderer())
	r.GET("/registered", func(c *gin.Context) { _ = c.Error(auth.ErrInvalidInput) })
	r.GET("/written", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"ok": true}) })
	r.GET("/clean", func(c *gin.Context) { c.Status(http.StatusNoContent) })

	cases := []struct {
		path   string
		status int
		body   string
	}{
		{"/registered", http.StatusBadRequest, `"code":"INVALID_INPUT"`},
		{"/written", http.StatusOK, `"ok":true`},
		{"/clean", http.StatusNoContent, ""},
	}
	for _, tc := range cases {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if w.Code != tc.status || (tc.body != "" && !contains(w.Body.String(), tc.body)) {
			t.Errorf("%s: got %d %q", tc.path, w.Code, w.Body.String())
		}
	}
}

func contains(value, part string) bool {
	for i := 0; i+len(part) <= len(value); i++ {
		if value[i:i+len(part)] == part {
			return true
		}
	}
	return false
}
