package flow

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

func (s *FlowService) SetFlowStatus(ctx context.Context, token, generation, flowID string, request domaincmd.FlowStatusRequest) (workflow.FlowSummary, error) {
	if s == nil || s.db == nil || s.auth == nil {
		return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, "", "")
	}
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(request.OperationID) ||
		!identifier.ValidFlowID(flowID) || request.ExpectedRevision > domaincmd.MaxSafeInteger ||
		(request.Status != "enabled" && request.Status != "disabled") {
		return workflow.FlowSummary{}, svcshared.ServiceError("INVALID_INPUT", "Invalid flow status request", 400, false, request.OperationID, "")
	}
	command := domaincmd.NewFlowStatusCommand(flowID, request.ExpectedRevision, request.Status)
	hash, err := domaincmd.CanonicalHash(command)
	if err != nil {
		return workflow.FlowSummary{}, svcshared.ServiceError("INTERNAL_ERROR", "Unable to normalize operation", 500, false, request.OperationID, "")
	}

	var record operationrecord.OperationRecord
	err = svcshared.RetryWrite(ctx, func() error {
		var attemptErr error
		record, attemptErr = s.registerFlowOperation(ctx, token, generation, flowID, request.OperationID, domaincmd.FlowStatusAction, hash)
		return attemptErr
	}, operationrecord.RetryableOperationRegistration)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending", 503, true, request.OperationID, "")
		}
		return workflow.FlowSummary{}, err
	}
	userID, status, prior := record.UserID, record.Status, record.Prior
	if status == "succeeded" {
		var summary workflow.FlowSummary
		if err := json.Unmarshal(prior, &summary); err != nil {
			return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Stored operation result is invalid", 503, true, request.OperationID, "succeeded")
		}
		return summary, nil
	}
	if status == "rejected" {
		return workflow.FlowSummary{}, operationrecord.StoredRejection(prior, request.OperationID)
	}
	if status == "finalized" {
		return workflow.FlowSummary{}, svcshared.ServiceError("OPERATION_PENDING", "Operation was finalized and cannot be executed", 409, false, request.OperationID, "finalized")
	}
	if status != "pending" {
		return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation state is invalid", 503, true, request.OperationID, "pending")
	}

	var result workflow.FlowSummary
	err = svcshared.RetryWrite(ctx, func() error {
		var attemptErr error
		result, attemptErr = s.executeFlowStatus(ctx, token, generation, userID, flowID, request, hash)
		return attemptErr
	}, svcshared.RetryableRolledBackWrite)
	if err == nil {
		return result, nil
	}
	var known *svcshared.Error
	if errors.As(err, &known) {
		return result, err
	}
	return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending", 503, true, request.OperationID, "pending")
}

//flowline:error-forward ServiceError|code|flow status reject closure
//flowline:error-forward rejectInTx|code|flow status reject closure
func (s *FlowService) executeFlowStatus(ctx context.Context, token, generation, userID, flowID string, request domaincmd.FlowStatusRequest, hash [32]byte) (workflow.FlowSummary, error) {
	tx, err := svcshared.BeginOperationTransaction(ctx, s.db)
	if err != nil {
		return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending", 503, true, request.OperationID, "pending")
	}
	defer tx.Rollback()
	session, err := s.auth.AuthenticateOperationTx(tx, token, generation, request.OperationID)
	if err != nil {
		return workflow.FlowSummary{}, svcshared.MapAuthError(err, request.OperationID, "pending")
	}
	if session.User.ID != userID || !(identity.Principal{ID: session.User.ID, Active: session.User.Active, Qualifications: session.User.Qualifications}).Has("flow-admin") {
		return workflow.FlowSummary{}, svcshared.ServiceError("FORBIDDEN", "Current flow administrator qualification is required", 403, false, request.OperationID, "pending")
	}
	lockedOperation, err := mysqlrepo.LockOperationRecord(tx, generation, userID, request.OperationID)
	storedHash, operationStatus := lockedOperation.InputHash, lockedOperation.Status
	if err != nil {
		return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation record is unavailable", 503, true, request.OperationID, "pending")
	}
	if !domaincmd.EqualHash(storedHash, hash[:]) {
		return workflow.FlowSummary{}, svcshared.ServiceError("OPERATION_CONFLICT", "Operation ID was already used with a different command", 409, false, request.OperationID, operationStatus)
	}
	switch operationStatus {
	case "finalized":
		return workflow.FlowSummary{}, svcshared.ServiceError("OPERATION_PENDING", "Operation was finalized and cannot be executed", 409, false, request.OperationID, "finalized")
	case "succeeded":
		var summary workflow.FlowSummary
		if err := json.Unmarshal(lockedOperation.Result, &summary); err != nil {
			return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Stored operation result is invalid", 503, true, request.OperationID, "succeeded")
		}
		if err := tx.Commit().Error; err != nil {
			return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown", 503, true, request.OperationID, "")
		}
		return summary, nil
	case "rejected":
		return workflow.FlowSummary{}, operationrecord.StoredRejection(lockedOperation.Error, request.OperationID)
	case "pending":
	default:
		return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation state is invalid", 503, true, request.OperationID, "pending")
	}

	reject := func(code, message string, status int, retryable bool) error {
		rejectionErr := s.rejectInTx(tx, generation, userID, request.OperationID, code, message, status, retryable)
		if rejectionErr != nil {
			return rejectionErr
		}
		if err := tx.Commit().Error; err != nil {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, request.OperationID, "")
		}
		return svcshared.ServiceError(code, message, status, retryable, request.OperationID, "rejected")
	}

	flow, err := flowstore.ReadDesignFlow(tx, flowID, true)
	summary := workflow.FlowSummary{ID: flow.ID, Name: flow.Name, Enabled: flow.Enabled, ConfigRevision: flow.ConfigRevision}
	if errors.Is(err, sql.ErrNoRows) {
		return workflow.FlowSummary{}, reject("NOT_FOUND", "Flow was not found", 404, false)
	}
	if err != nil {
		return workflow.FlowSummary{}, err
	}
	if summary.ConfigRevision != request.ExpectedRevision {
		return workflow.FlowSummary{}, reject("REVISION_CONFLICT", "Flow configuration changed; refresh before retrying", 409, false)
	}
	wantEnabled := request.Status == "enabled"
	if wantEnabled && flow.LatestVersionID == nil {
		return workflow.FlowSummary{}, reject("INVALID_STATE", "A published flow version is required before enabling", 409, false)
	}
	if flow.LatestVersionID != nil {
		version, versionErr := loadVersion(tx, *flow.LatestVersionID, flowID)
		if versionErr != nil {
			return workflow.FlowSummary{}, versionErr
		}
		summary.LatestVersion = version
	}
	now := s.now().UTC().Truncate(time.Microsecond)
	if summary.Enabled != wantEnabled {
		if summary.ConfigRevision >= domaincmd.MaxSafeInteger {
			return workflow.FlowSummary{}, reject("INVALID_STATE", "Flow configuration revision cannot be increased", 409, false)
		}
		result := flowstore.UpdateFlowStatus(tx, flowID, request.ExpectedRevision, wantEnabled, map[string]any{"enabled": wantEnabled, "config_revision": flowstore.NextFlowRevision(), "updated_at": now})
		if result.Error != nil {
			return workflow.FlowSummary{}, result.Error
		}
		rows := result.RowsAffected
		if rows != 1 {
			return workflow.FlowSummary{}, errors.New("flow status update affected an unexpected number of rows")
		}
		summary.Enabled = wantEnabled
		summary.ConfigRevision++
	}
	if _, err := operationrecord.PersistSuccess(tx, generation, userID, request.OperationID, 200, summary, now); err != nil {
		return workflow.FlowSummary{}, err
	}
	if err := tx.Commit().Error; err != nil {
		// A failed Commit can mean that MySQL committed. Never overwrite this as a rejection.
		return workflow.FlowSummary{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, request.OperationID, "")
	}
	return summary, nil
}

//flowline:error-forward ServiceError|code|rejectInTx calls
func (s *FlowService) rejectInTx(tx *gorm.DB, generation, userID, operationID, code, message string, status int, retryable bool) error {
	rejection := svcshared.ServiceError(code, message, status, retryable, operationID, "pending")
	return operationrecord.PersistRejection(tx, generation, userID, operationID, rejection, s.now())
}

func loadVersion(tx *gorm.DB, versionID, flowID string) (*workflow.FlowVersion, error) {
	row, err := flowstore.ReadDesignVersion(tx, flowID, versionID)
	value := workflow.FlowVersion{ID: row.ID, FlowID: row.FlowID, VersionNo: row.VersionNo, Name: row.NameSnapshot, PublishedAt: row.PublishedAt, AssigneeRule: row.AssigneeRule}
	if err != nil {
		return nil, err
	}
	return &value, nil
}
