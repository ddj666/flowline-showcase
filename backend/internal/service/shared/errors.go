package shared

import (
	"errors"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
)

var (
	ErrInvalidInput      = errors.New("invalid input")
	ErrUnauthenticated   = errors.New("unauthenticated")
	ErrForbidden         = errors.New("forbidden")
	ErrNotFound          = errors.New("not found")
	ErrConflict          = errors.New("conflict")
	ErrOperationConflict = errors.New("operation conflict")
	ErrOperationPending  = errors.New("operation pending")
	ErrEnvironmentReset  = errors.New("environment reset")
)

type Error struct {
	Code            string
	Message         string
	HTTPStatus      int
	Retryable       bool
	OperationID     string
	OperationStatus string
	FieldErrors     []draftvalues.FieldError `json:"fieldErrors,omitempty"`
	StepFieldErrors []workflow.FieldError    `json:"-"`
}

func (e *Error) Error() string { return e.Message }

func (e *Error) Unwrap() error {
	switch e.Code {
	case "INVALID_INPUT":
		return ErrInvalidInput
	case "UNAUTHENTICATED":
		return ErrUnauthenticated
	case "FORBIDDEN":
		return ErrForbidden
	case "NOT_FOUND":
		return ErrNotFound
	case "OPERATION_CONFLICT":
		return ErrOperationConflict
	case "OPERATION_PENDING":
		return ErrOperationPending
	case "ENVIRONMENT_RESET":
		return ErrEnvironmentReset
	case "REVISION_CONFLICT", "INVALID_STATE", "FLOW_ASSIGNEE_UNAVAILABLE", "TASK_NOT_ACTIVE", "APPROVAL_BASIS_CHANGED", "FLOW_EXECUTION_UNAVAILABLE":
		return ErrConflict
	default:
		// 未知 code 不假设为存储不可用；调用方按 *Error 的 Code 和 HTTPStatus 处理。
		return nil
	}
}

//flowline:error-forward Error.Code|code|ServiceError calls
func ServiceError(code, message string, status int, retryable bool, operationID, operationStatus string) *Error {
	return &Error{Code: code, Message: message, HTTPStatus: status, Retryable: retryable, OperationID: operationID, OperationStatus: operationStatus}
}

func MapAuthError(err error, operationID, operationStatus string) error {
	switch {
	case errors.Is(err, auth.ErrLockWaitTimeout):
		return ServiceError("OPERATION_PENDING", "Operation is being processed; query it again", 409, false, operationID, "pending")
	case errors.Is(err, auth.ErrInvalidInput):
		return ServiceError("INVALID_INPUT", "Invalid request", 400, false, operationID, operationStatus)
	case errors.Is(err, auth.ErrUnauthenticated):
		return ServiceError("UNAUTHENTICATED", "Authentication is required", 401, false, operationID, operationStatus)
	case errors.Is(err, auth.ErrEnvironmentReset):
		return ServiceError("ENVIRONMENT_RESET", "Environment generation changed", 409, false, operationID, operationStatus)
	default:
		return ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, operationStatus)
	}
}

// PendingOutcomeError 统一收敛执行期错误：已知业务错误原样返回，
// 其余（如网络中断、未知存储错误）转为可重试的 503 pending，避免客户端误判失败。
func PendingOutcomeError(err error, operationID string) error {
	if err == nil {
		return nil
	}
	var known *Error
	if errors.As(err, &known) {
		return err
	}
	return ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending; query the original operation ID", 503, true, operationID, "pending")
}

// ErrDecisionRows 表示按主键更新审批/申请行时影响行数不为 1，
// 通常意味着并发状态变更，调用方应据此判定操作失败。
func ErrDecisionRows(table string) error {
	return errors.New("decision update affected unexpected number of " + table + " rows")
}

//flowline:error-forward ServiceError|code|DesignFieldError calls
func DesignFieldError(code, message string, status int, fields []workflow.FieldError) *Error {
	err := ServiceError(code, message, status, false, "", "")
	err.StepFieldErrors = fields
	return err
}
