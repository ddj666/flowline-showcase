package application

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
	approval "github.com/ddj666/flowline-showcase/backend/internal/procurement/application/preview"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// CreateDraft 创建草稿。请求先规范化为领域命令并计算输入哈希，
// 再登记 pending 操作；若该操作 ID 已执行过则按原结果重放或返回冲突。
func (s *ApplicationService) CreateDraft(ctx context.Context, token, generation string, request domaincmd.DraftRequest) (domaincmd.DraftResult, error) {
	if !identifier.ValidUUID(request.OperationID) || (request.SourceApplicationID != nil && !identifier.ValidUUID(*request.SourceApplicationID)) || !identifier.ValidUUID(generation) || token == "" {
		return domaincmd.DraftResult{}, svcshared.ServiceError("INVALID_INPUT", "Invalid draft request", 400, false, request.OperationID, "")
	}
	command := domaincmd.DraftCommand{
		Action: domaincmd.CreateDraftAction, Method: "POST", Path: domaincmd.CreateDraftPath,
		SourceApplicationID: request.SourceApplicationID,
	}
	return s.writeDraft(ctx, token, generation, request, command, nil)
}

// UpdateDraft 修改已有草稿。ExpectedRevision 是客户端持有的乐观锁版本，
// 只有内容或流程选择真的变化时才会递增修订号。
func (s *ApplicationService) UpdateDraft(ctx context.Context, token, generation, applicationID string, request domaincmd.DraftRequest) (domaincmd.DraftResult, error) {
	if !identifier.ValidUUID(request.OperationID) || !identifier.ValidUUID(generation) || !identifier.ValidUUID(applicationID) || token == "" || request.SourceApplicationID != nil || request.ExpectedRevision > domaincmd.MaxSafeInteger {
		return domaincmd.DraftResult{}, svcshared.ServiceError("INVALID_INPUT", "Invalid draft request", 400, false, request.OperationID, "")
	}
	// 更新命令必须携带修订号，且不允许借更新接口做复制。
	revision := request.ExpectedRevision
	command := domaincmd.DraftCommand{
		Action: domaincmd.UpdateDraftAction, Method: "PUT", Path: domaincmd.UpdateDraftPath,
		TargetID: applicationID, ExpectedRevision: &revision,
	}
	return s.writeDraft(ctx, token, generation, request, command, &applicationID)
}

// writeDraft normalizes the command before reserving its operation ID and replays any prior result.
func (s *ApplicationService) writeDraft(
	ctx context.Context,
	token, generation string,
	request domaincmd.DraftRequest,
	command domaincmd.DraftCommand,
	target *string,
) (domaincmd.DraftResult, error) {
	values, fieldErrors := draftvalues.Normalize(request.Values)
	if len(fieldErrors) != 0 {
		return domaincmd.DraftResult{}, draftValidationError(request.OperationID, fieldErrors)
	}
	command.Values = values
	canonical, err := procurement.NormalizedDraftCommand(command, request)
	if err != nil {
		return domaincmd.DraftResult{}, operationrecord.WithOperationID(err, request.OperationID)
	}
	hash, err := domaincmd.CanonicalHash(canonical)
	if err != nil {
		return domaincmd.DraftResult{}, svcshared.ServiceError("INTERNAL_ERROR", "Unable to normalize operation", 500, false, request.OperationID, "")
	}
	record, err := s.registerDraftPending(ctx, token, generation, request.OperationID, command.Action, target, hash, request.WriteContract)
	if err != nil {
		return domaincmd.DraftResult{}, err
	}
	switch record.Status {
	case "succeeded":
		return decodeDraftResult(record.Prior, request.OperationID)
	case "rejected":
		return domaincmd.DraftResult{}, operationrecord.StoredRejection(record.Prior, request.OperationID)
	case "finalized":
		return domaincmd.DraftResult{}, svcshared.ServiceError("OPERATION_PENDING", "Operation was finalized and cannot be executed", 409, false, request.OperationID, "finalized")
	}
	var result domaincmd.DraftResult
	err = svcshared.RetryWrite(ctx, func() error {
		result, err = s.executeDraftWrite(ctx, token, generation, record.UserID, command, request, hash)
		return err
	}, svcshared.RetryableRolledBackWrite)
	return draftOutcome(result, err, request.OperationID)
}

func decodeDraftResult(raw []byte, operationID string) (domaincmd.DraftResult, error) {
	var result domaincmd.DraftResult
	if err := json.Unmarshal(raw, &result); err != nil || result.ApplicationID == "" {
		return domaincmd.DraftResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Stored operation result is invalid", 503, true, operationID, "succeeded")
	}
	return result, nil
}

// draftOutcome 把执行期错误收敛为对外语义：已知业务错误原样返回，
// 其余一律视为结果未知的 pending，提示客户端用原 operationId 查询。
func draftOutcome(result domaincmd.DraftResult, err error, operationID string) (domaincmd.DraftResult, error) {
	if err == nil {
		return result, nil
	}
	var known *svcshared.Error
	if errors.As(err, &known) {
		return domaincmd.DraftResult{}, err
	}
	return domaincmd.DraftResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending; query the original operation ID", 503, true, operationID, "pending")
}

func draftValidationError(operationID string, fields []draftvalues.FieldError) *svcshared.Error {
	err := svcshared.ServiceError("INVALID_INPUT", "Draft values are invalid", 422, false, operationID, "not_registered")
	err.FieldErrors = fields
	return err
}

// registerDraftPending 在一个独立事务内完成鉴权、契约校验与 pending 操作登记，
// 返回操作当前状态供调用方决定重放还是执行。已存在同一 operationId 时，哈希一致
// 视为重放，哈希不同视为客户端复用了操作 ID 并返回冲突。
func (s *ApplicationService) registerDraftPending(ctx context.Context, token, generation, operationID, action string, target *string, hash [32]byte, contract string) (operationrecord.OperationRecord, error) {
	if s == nil || s.db == nil || s.auth == nil {
		return operationrecord.OperationRecord{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	return operationrecord.RegisterPendingWithRetry(ctx, operationrecord.PendingSpec{
		Now: s.now,
		DB:  s.db, Sessions: s.auth, Token: token, Generation: generation, OperationID: operationID, Action: action, Target: target, Hash: hash,
		RequireQualification: func(session auth.Session) error {
			if !svcshared.Principal(session).Has("applicant") {
				return svcshared.ServiceError("FORBIDDEN", "Applicant qualification is required", 403, false, operationID, "")
			}
			return nil
		},
		Visible: func(tx *gorm.DB, session auth.Session, existing operationrecord.OperationRecord) (bool, error) {
			return operationrecord.OperationResultVisible(tx, session, action, operationrecord.OperationTarget(target), existing.Status, existing.Result, existing.Rejection)
		},
		VisibleDenied: func() error {
			return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow viewing this draft result", 403, false, operationID, "")
		},
		ContractCheck: func(tx *gorm.DB) error {
			return operationrecord.WithOperationID(procurement.CheckProcurementContract(tx, contract), operationID)
		},
		BeginError: func(error) error {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending; query the original operation ID", 503, true, operationID, "pending")
		},
		LoadError: func(error) error {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending; query the original operation ID", 503, true, operationID, "pending")
		},
		RetryRolledBackAuth: true,
	})
}

// ApplicationService owns application reads, drafts and previews.
// Task decisions and operation queries remain separate responsibilities.
type ApplicationService struct {
	db       *gorm.DB
	auth     *auth.Service
	approval *approval.Service
	contexts *PreviewContexts
	now      func() time.Time
}

func NewApplicationService(db *gorm.DB, sessions *auth.Service, previews *approval.Service, contexts *PreviewContexts) *ApplicationService {
	return &ApplicationService{db: db, auth: sessions, approval: previews, contexts: contexts, now: time.Now}
}

func (s *ApplicationService) begin(ctx context.Context, token, generation string) (*gorm.DB, auth.Session, error) {
	if s == nil {
		return nil, auth.Session{}, svcshared.ErrReadStorageUnavailable
	}
	return svcshared.BeginReadTransaction(ctx, s.db, s.auth, token, generation)
}
