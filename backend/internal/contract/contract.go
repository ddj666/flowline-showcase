// Package contract defines the public HTTP error codes and operation status vocabularies.
package contract

import "slices"

// publicErrorCodes contains API-wide codes. Field and worker outcome codes use separate vocabularies.
var publicErrorCodes = []string{
	"ACCESS_TOKEN_EXPIRED", "APPROVAL_BASIS_CHANGED", "AUTH_TEMPORARILY_UNAVAILABLE",
	"CONTRACT_VERSION_UNSUPPORTED", "ENVIRONMENT_RESET", "FLOW_ASSIGNEE_UNAVAILABLE",
	"FLOW_EXECUTION_UNAVAILABLE", "FORBIDDEN", "INTERNAL_ERROR", "INVALID_INPUT", "INVALID_STATE",
	"LOGIN_BUSY", "LOGIN_RATE_LIMITED", "LOGOUT_OUTCOME_UNKNOWN", "NOT_FOUND",
	"NOTIFICATION_STREAM_UNAVAILABLE", "OPERATION_CONFLICT", "OPERATION_PENDING", "ORIGIN_NOT_ALLOWED",
	"PREVIEW_CONTEXT_CHANGED", "PREVIEW_CONTEXT_NOT_FOUND", "PREVIEW_CONTEXT_UNAVAILABLE",
	"REFRESH_OUTCOME_UNKNOWN", "REFRESH_RATE_LIMITED",
	"REVISION_CONFLICT", "STORAGE_UNAVAILABLE", "TASK_NOT_ACTIVE", "UNAUTHENTICATED",
}

var (
	queryStatuses      = []string{"pending", "succeeded", "rejected", "finalized", "unknown"}
	writeErrorStatuses = []string{"pending", "rejected", "finalized", "not_registered"}
	conflictStatuses   = []string{"pending", "succeeded", "rejected", "finalized"}
	successStatuses    = []string{"succeeded"}
)

// PublicErrorCodes returns a copy of the registered codes.
func PublicErrorCodes() []string { return slices.Clone(publicErrorCodes) }

func QueryStatuses() []string { return slices.Clone(queryStatuses) }

func WriteErrorStatuses() []string { return slices.Clone(writeErrorStatuses) }

func ConflictStatuses() []string { return slices.Clone(conflictStatuses) }

func SuccessStatuses() []string { return slices.Clone(successStatuses) }
