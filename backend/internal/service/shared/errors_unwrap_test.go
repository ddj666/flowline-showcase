package shared_test

import (
	"errors"
	"testing"

	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
)

// 未知 code 不再默认归为存储不可用，避免调用方把新错误误判为可重试的基础设施故障。
func TestErrorUnwrapKnownCodes(t *testing.T) {
	cases := []struct {
		code string
		want error
	}{
		{"INVALID_INPUT", svcshared.ErrInvalidInput},
		{"UNAUTHENTICATED", svcshared.ErrUnauthenticated},
		{"FORBIDDEN", svcshared.ErrForbidden},
		{"NOT_FOUND", svcshared.ErrNotFound},
		{"OPERATION_CONFLICT", svcshared.ErrOperationConflict},
		{"OPERATION_PENDING", svcshared.ErrOperationPending},
		{"ENVIRONMENT_RESET", svcshared.ErrEnvironmentReset},
		{"REVISION_CONFLICT", svcshared.ErrConflict},
		{"INVALID_STATE", svcshared.ErrConflict},
		{"UNKNOWN_NEW_CODE", nil},
	}
	for _, tc := range cases {
		got := (&svcshared.Error{Code: tc.code}).Unwrap()
		if !errors.Is(got, tc.want) && !(got == nil && tc.want == nil) {
			t.Errorf("%s: got %v want %v", tc.code, got, tc.want)
		}
	}
}
