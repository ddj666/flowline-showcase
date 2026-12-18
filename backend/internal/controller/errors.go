package controller

import (
	"errors"
	"net/http"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/development"
	notificationquery "github.com/ddj666/flowline-showcase/backend/internal/notification/query"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
)

// 错误响应的唯一出口。调用方只登记错误，写出响应由 ErrorRenderer 中间件完成。
// 先处理结构化业务错误，再按读取、认证、通知和重置的哨兵错误分流，
// 最后兜底 500。重置入口的认证错误使用该入口原有文案，通过请求内的作用域标记区分。
const (
	errorScopeKey    = "flowline.errorScope"
	errorScopeReset  = "reset"
	errorScopeAccess = "access"
)

// markResetScope 标记当前请求为重置入口，供统一错误映射选择重置文案。
func markResetScope(c *gin.Context) {
	c.Set(errorScopeKey, errorScopeReset)
}

// MarkAccessScope 标记当前请求为访问令牌入口，区分过期令牌的专用响应。
func MarkAccessScope(c *gin.Context) {
	c.Set(errorScopeKey, errorScopeAccess)
}

//flowline:error-forward errorBody|op.Code|shared.Error
func renderError(c *gin.Context, err error) {
	var op *svcshared.Error
	if errors.As(err, &op) {
		body := ErrorBody(c, op.Code, op.Message, op.Retryable)
		if len(op.FieldErrors) > 0 {
			body["fieldErrors"] = op.FieldErrors
		}
		if len(op.StepFieldErrors) > 0 {
			body["fieldErrors"] = op.StepFieldErrors
		}
		if op.OperationID != "" {
			body["operationId"] = op.OperationID
		}
		if op.OperationStatus != "" {
			body["operationStatus"] = op.OperationStatus
		}
		c.JSON(op.HTTPStatus, body)
		return
	}
	scope := c.GetString(errorScopeKey)
	reset, access, business := scope == errorScopeReset, scope == errorScopeAccess, scope == ""
	status, code, message, retryable := http.StatusInternalServerError, "INTERNAL_ERROR", "Internal server error", false
	switch {
	case access && errors.Is(err, auth.ErrAccessTokenExpired):
		status, code, message, retryable = http.StatusUnauthorized, "ACCESS_TOKEN_EXPIRED", "Access token expired", true
	case reset && errors.Is(err, development.ErrInvalidInput):
		status, code, message = http.StatusBadRequest, "INVALID_INPUT", "Invalid reset request"
	case reset && errors.Is(err, development.ErrUnauthenticated):
		status, code, message = http.StatusUnauthorized, "UNAUTHENTICATED", "Authentication failed"
	case reset && errors.Is(err, development.ErrForbidden):
		status, code, message = http.StatusForbidden, "FORBIDDEN", "Reset is not permitted"
	case reset && errors.Is(err, development.ErrGenerationConflict):
		status, code, message = http.StatusConflict, "ENVIRONMENT_RESET", "Environment has changed; reload before resetting"
	case reset && errors.Is(err, development.ErrStorageUnavailable):
		status, code, message, retryable = http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "Storage is temporarily unavailable", true
	case reset && errors.Is(err, development.ErrCommitUnknown):
		status, code, message = http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "Reset outcome is unknown; inspect the environment before retrying"
	case business && errors.Is(err, identity.ErrForbidden):
		status, code, message = http.StatusForbidden, "FORBIDDEN", "Permission denied"
	case business && errors.Is(err, svcshared.ErrReadNotFound):
		status, code, message = http.StatusNotFound, "NOT_FOUND", "Resource not found"
	case business && errors.Is(err, svcshared.ErrReadInvalidInput):
		status, code, message = http.StatusBadRequest, "INVALID_INPUT", "Invalid request"
	case business && errors.Is(err, svcshared.ErrReadStorageUnavailable):
		status, code, message, retryable = http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "Storage is temporarily unavailable", true
	case business && errors.Is(err, notificationquery.ErrInvalidInput):
		status, code, message = http.StatusBadRequest, "INVALID_INPUT", "Invalid request"
	case business && errors.Is(err, notificationquery.ErrNotFound):
		status, code, message = http.StatusNotFound, "NOT_FOUND", "Resource not found"
	case business && errors.Is(err, notificationquery.ErrStorageUnavailable):
		status, code, message, retryable = http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "Storage is temporarily unavailable", true
	case errors.Is(err, auth.ErrInvalidInput):
		if reset {
			status, code, message = http.StatusBadRequest, "INVALID_INPUT", "Invalid reset request"
		} else {
			status, code, message = http.StatusBadRequest, "INVALID_INPUT", "Invalid request"
		}
	case errors.Is(err, auth.ErrUnauthenticated):
		status, code, message = http.StatusUnauthorized, "UNAUTHENTICATED", "Authentication failed"
	case errors.Is(err, auth.ErrEnvironmentReset):
		if reset {
			status, code, message = http.StatusConflict, "ENVIRONMENT_RESET", "Environment has changed; reload before resetting"
		} else {
			status, code, message = http.StatusConflict, "ENVIRONMENT_RESET", "Environment has changed; sign in again"
		}
	case !reset && errors.Is(err, auth.ErrTemporarilyUnavailable):
		status, code, message, retryable = http.StatusServiceUnavailable, "AUTH_TEMPORARILY_UNAVAILABLE", "Authentication is temporarily unavailable", true
	case !reset && errors.Is(err, auth.ErrRefreshOutcomeUnknown):
		status, code, message = http.StatusServiceUnavailable, "REFRESH_OUTCOME_UNKNOWN", "Refresh outcome is unknown; sign in again"
	case !reset && errors.Is(err, auth.ErrLogoutOutcomeUnknown):
		status, code, message, retryable = http.StatusServiceUnavailable, "LOGOUT_OUTCOME_UNKNOWN", "Session revocation could not be confirmed", true
	case errors.Is(err, auth.ErrStorageUnavailable):
		status, code, message, retryable = http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "Storage is temporarily unavailable", true
	}
	c.JSON(status, ErrorBody(c, code, message, retryable))
}

// ErrorRenderer 在处理器和中间件返回后统一写出已登记的错误。
// 已写出响应（例如健康检查、SSE 或直接拒绝）时保持原样，不覆盖。
func ErrorRenderer() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Next()
		if len(c.Errors) == 0 || c.Writer.Written() {
			return
		}
		renderError(c, c.Errors.Last().Err)
	}
}
