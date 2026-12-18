package flow

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
)

type CreateFlowResult struct {
	FlowID          string                     `json:"flowId"`
	DraftRevision   uint64                     `json:"draftRevision"`
	ConfigRevision  uint64                     `json:"configRevision"`
	Enabled         bool                       `json:"enabled"`
	LatestVersion   *readmodel.ReadFlowVersion `json:"latestVersion"`
	OperationStatus string                     `json:"operationStatus"`
}

func (s *FlowService) CreateFlow(ctx context.Context, token, generation, operationID, contract string, values workflow.Values) (CreateFlowResult, error) {
	if contract != domaincmd.MultiFlowWriteContract {
		return CreateFlowResult{}, svcshared.ServiceError("CONTRACT_VERSION_UNSUPPORTED", "请刷新后使用当前写入契约", 409, false, operationID, "")
	}
	command, err := flowrules.CreateFlowCommand(values)
	if err != nil {
		return CreateFlowResult{}, operationrecord.WithOperationID(err, operationID)
	}
	raw, err := s.runFlowDesign(ctx, token, generation, operationID, command)
	if err != nil {
		return CreateFlowResult{}, err
	}
	var result CreateFlowResult
	if json.Unmarshal(raw, &result) != nil || !identifier.ValidUUID(result.FlowID) || result.OperationStatus != "succeeded" {
		return result, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}

func (s *FlowService) SaveFlowDraft(ctx context.Context, token, generation, flowID string, request domaincmd.FlowDraftRequest) (readmodel.SaveFlowDraftResult, error) {
	command, err := flowrules.SaveFlowCommand(flowID, request)
	if err != nil {
		return readmodel.SaveFlowDraftResult{}, operationrecord.WithOperationID(err, request.OperationID)
	}
	raw, err := s.runFlowDesign(ctx, token, generation, request.OperationID, command)
	if err != nil {
		return readmodel.SaveFlowDraftResult{}, err
	}
	var result readmodel.SaveFlowDraftResult
	if json.Unmarshal(raw, &result) != nil || result.FlowID != flowID || result.OperationStatus != "succeeded" {
		return result, svcshared.ServiceError("STORAGE_UNAVAILABLE", "已保存的流程操作结果不完整", 503, true, request.OperationID, "succeeded")
	}
	return result, nil
}

func (s *FlowService) PublishFlow(ctx context.Context, token, generation, flowID string, request domaincmd.FlowPublishRequest) (readmodel.PublishFlowResult, error) {
	raw, err := s.runFlowDesign(ctx, token, generation, request.OperationID, domaincmd.PublishFlowCommand(flowID, request.ExpectedDraftRevision))
	if err != nil {
		return readmodel.PublishFlowResult{}, err
	}
	var result readmodel.PublishFlowResult
	if json.Unmarshal(raw, &result) != nil || result.FlowID != flowID || result.VersionID == "" || result.OperationStatus != "succeeded" {
		return result, svcshared.ServiceError("STORAGE_UNAVAILABLE", "已保存的发布操作结果不完整", 503, true, request.OperationID, "succeeded")
	}
	return result, nil
}

func (s *FlowService) runFlowDesign(ctx context.Context, token, generation, operationID string, command domaincmd.FlowDesignCommand) ([]byte, error) {
	if s == nil || s.db == nil || s.auth == nil {
		return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "服务不可用", 503, true, operationID, "")
	}
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(operationID) || (command.Action != domaincmd.CreateFlowAction && !identifier.ValidFlowID(command.TargetID)) ||
		(command.ExpectedRevision != nil && *command.ExpectedRevision > domaincmd.MaxSafeInteger) ||
		(command.ExpectedDraftRevision != nil && *command.ExpectedDraftRevision > domaincmd.MaxSafeInteger) {
		return nil, svcshared.ServiceError("INVALID_INPUT", "流程操作参数不合法", 400, false, operationID, "")
	}
	// Reject unsupported operations before registering them.
	ready, _, err := s.beginDesignCommand(ctx, token, generation, command)
	if err != nil {
		return nil, operationrecord.WithOperationID(err, operationID)
	}
	if ready.Commit().Error != nil {
		return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "暂时无法读取流程状态", 503, true, operationID, "")
	}
	hash, err := domaincmd.CanonicalHash(command)
	if err != nil {
		return nil, svcshared.ServiceError("INVALID_INPUT", "无法规范化流程操作", 400, false, operationID, "")
	}
	var record operationrecord.OperationRecord
	if command.Action == domaincmd.CreateFlowAction {
		record.Status = "pending"
	} else {
		err = svcshared.RetryWrite(ctx, func() error {
			var attemptErr error
			record, attemptErr = s.registerFlowOperation(ctx, token, generation, command.TargetID, operationID, command.Action, hash)
			return attemptErr
		}, operationrecord.RetryableOperationRegistration)
		if err != nil {
			var known *svcshared.Error
			if errors.As(err, &known) {
				return nil, err
			}
			return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, operationID, "")
		}
	}
	switch record.Status {
	case "succeeded":
		return record.Prior, nil
	case "rejected":
		return nil, operationrecord.StoredRejection(record.Prior, operationID)
	case "finalized":
		return nil, svcshared.ServiceError("OPERATION_PENDING", "原操作已终结，不能再次执行", 409, false, operationID, "finalized")
	case "pending":
	default:
		return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作状态不完整", 503, true, operationID, "")
	}
	retryable := svcshared.RetryableRolledBackWrite
	if command.Action == domaincmd.CreateFlowAction {
		// Creation registers its operation inside the execution transaction.
		retryable = operationrecord.RetryableOperationRegistration
	}
	var raw []byte
	err = svcshared.RetryWrite(ctx, func() error {
		var attemptErr error
		raw, attemptErr = s.executeFlowDesign(ctx, token, generation, record.UserID, operationID, command, hash)
		return attemptErr
	}, retryable)
	if err == nil {
		return raw, nil
	}
	var known *svcshared.Error
	if errors.As(err, &known) {
		return nil, err
	}
	return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, operationID, "pending")
}

func (s *FlowService) registerFlowOperation(ctx context.Context, token, generation, flowID, operationID, action string, hash [32]byte) (operationrecord.OperationRecord, error) {
	return operationrecord.RegisterPending(ctx, operationrecord.PendingSpec{
		Now: s.now,
		DB:  s.db, Sessions: s.auth, Token: token, Generation: generation, OperationID: operationID, Action: action, Target: operationrecord.NullableTarget(flowID), Hash: hash,
		RequireQualification: func(session auth.Session) error {
			if !(identity.Principal{ID: session.User.ID, Active: session.User.Active, Qualifications: session.User.Qualifications}).Has("flow-admin") {
				return svcshared.ServiceError("FORBIDDEN", "Flow administrator qualification is required", 403, false, operationID, "")
			}
			return nil
		},
		ReplayCommitError: func(status string) error {
			if status == "pending" {
				return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending", 503, true, operationID, "pending")
			}
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown", 503, true, operationID, "")
		},
	})
}

func (s *FlowService) executeFlowDesign(ctx context.Context, token, generation, userID, operationID string, command domaincmd.FlowDesignCommand, hash [32]byte) ([]byte, error) {
	tx, err := svcshared.BeginOperationTransaction(ctx, s.db)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	session, err := s.auth.AuthenticateOperationTx(tx, token, generation, operationID)
	if err != nil {
		return nil, svcshared.MapAuthError(err, operationID, "pending")
	}
	if command.Action == domaincmd.CreateFlowAction && userID == "" {
		userID = session.User.ID
	}
	if session.User.ID != userID || !identity.CanManageFlow(svcshared.Principal(session)) {
		return nil, svcshared.ServiceError("FORBIDDEN", "当前没有流程管理资格", 403, false, operationID, "pending")
	}
	newCreation := false
	if command.Action == domaincmd.CreateFlowAction {
		_, lookupErr := operationrecord.LoadOperationRecord(tx, generation, userID, operationID)
		newCreation = errors.Is(lookupErr, sql.ErrNoRows)
		if lookupErr != nil && !newCreation {
			return nil, lookupErr
		}
	}
	locked := model.OperationRecord{Status: "pending"}
	if !newCreation {
		locked, err = operationrecord.LockAndCheckOperation(tx, generation, userID, operationID, hash)
		if err != nil {
			return nil, err
		}
	}
	status := locked.Status
	if status == "succeeded" || status == "rejected" {
		raw, err := operationrecord.ReplayLockedOperation(tx, session, locked, operationID, command.Action, command.TargetID)
		if err != nil {
			return nil, err
		}
		if status == "rejected" {
			return nil, operationrecord.StoredRejection(raw, operationID)
		}
		if tx.Commit().Error != nil {
			return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, operationID, "")
		}
		return raw, nil
	}
	if status != "pending" {
		return nil, svcshared.ServiceError("OPERATION_PENDING", "当前操作不可执行", 409, false, operationID, status)
	}
	_, err = flowrules.FlowDesignSchema(tx)
	if err != nil {
		return nil, err
	}
	now := s.now().UTC().Truncate(time.Microsecond)
	if newCreation {
		if err := operationrecord.InsertPendingOperation(tx, generation, userID, operationID, domaincmd.CreateFlowAction, nil, hash[:], now); err != nil {
			return nil, err
		}
	}
	var flow flowstore.DesignFlow
	if command.Action != domaincmd.CreateFlowAction {
		flow, err = readDesignFlow(tx, command.TargetID, true)
	}
	if err != nil {
		err = designLookupError(err)
	}
	var result any
	if err == nil && command.Values != nil {
		if fields := workflow.MissingSpecifiedPeople(*command.Values); len(fields) != 0 {
			err = svcshared.DesignFieldError("INVALID_INPUT", "流程草稿字段不合法", 422, fields)
		}
	}
	if err == nil {
		switch command.Action {
		case domaincmd.CreateFlowAction:
			result, err = s.createDesignFlow(tx, userID, command, now)
		case domaincmd.SaveFlowDraftAction:
			result, err = s.saveDesignDraft(tx, flow, userID, command, now)
		case domaincmd.PublishFlowAction:
			result, err = s.publishDesign(tx, flow, userID, command, now)
		default:
			err = errors.New("unsupported flow design action")
		}
	}
	if err != nil {
		var rejected *svcshared.Error
		if !errors.As(err, &rejected) || rejected.HTTPStatus >= 500 {
			return nil, err
		}
		return nil, operationrecord.RejectOperationInTx(s.now, tx, generation, userID, operationID, rejected)
	}
	httpStatus := 200
	if command.Action == domaincmd.CreateFlowAction {
		httpStatus = 201
	}
	raw, err := operationrecord.PersistSuccess(tx, generation, userID, operationID, httpStatus, result, now)
	if err != nil {
		return nil, err
	}
	if tx.Commit().Error != nil {
		return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, operationID, "")
	}
	return raw, nil
}
