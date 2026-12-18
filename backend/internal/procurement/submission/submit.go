package submission

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
	approval "github.com/ddj666/flowline-showcase/backend/internal/procurement/application/preview"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// SubmitApplication 提交草稿进入审批。先登记 pending 操作并按 operationId 判定重放，
// 再调用 executeSequentialSubmit 执行；只有已知业务错误会原样返回。
func (s *Service) SubmitApplication(ctx context.Context, token, generation, applicationID string, request domaincmd.SubmitRequest) (domaincmd.SubmitResult, error) {
	if s == nil || s.db == nil || s.auth == nil || s.approval == nil {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, request.OperationID, "")
	}
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(applicationID) || !identifier.ValidUUID(request.OperationID) || request.ExpectedRevision > domaincmd.MaxSafeInteger || strings.TrimSpace(request.ApprovalBasis) == "" || len(request.ApprovalBasis) > 4096 {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("INVALID_INPUT", "Invalid submit request", 400, false, request.OperationID, "")
	}
	// 提交只支持多流程写契约；旧契约在此直接拒绝，不登记操作记录。
	if request.WriteContract != domaincmd.MultiFlowWriteContract {
		return domaincmd.SubmitResult{}, operationrecord.WithOperationID(procurement.ContractUnsupported(), request.OperationID)
	}
	command := domaincmd.NewSubmitCommand(request.WriteContract, applicationID, request.ExpectedRevision, request.ApprovalBasis)
	hash, err := domaincmd.CanonicalHash(command)
	if err != nil {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("INTERNAL_ERROR", "Unable to normalize operation", 500, false, request.OperationID, "")
	}
	record, err := s.registerSubmitPending(ctx, token, generation, applicationID, request.OperationID, hash, request.WriteContract)
	userID, status, prior := record.UserID, record.Status, record.Prior
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if status == "succeeded" {
		return decodeSubmitResult(prior, request.OperationID)
	}
	if status == "rejected" {
		return domaincmd.SubmitResult{}, operationrecord.StoredRejection(prior, request.OperationID)
	}
	if status == "finalized" {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("OPERATION_PENDING", "Operation was finalized and cannot be executed", 409, false, request.OperationID, status)
	}
	var result domaincmd.SubmitResult
	// 仅死锁/锁超时等可安全重试的错误会重跑执行事务，其余错误立即上抛。
	err = svcshared.RetryWrite(ctx, func() error {
		result, err = s.executeSequentialSubmit(ctx, token, generation, userID, applicationID, request, hash)
		return err
	}, retryableSubmissionError)
	if err == nil {
		return result, nil
	}

	return domaincmd.SubmitResult{}, svcshared.PendingOutcomeError(err, request.OperationID)
}

// registerSubmitPending 在独立事务内鉴权、校验申请归属并登记 pending 提交操作。
// 已存在的 operationId 若哈希一致则返回可重放的状态，否则按冲突拒绝。
func (s *Service) registerSubmitPending(ctx context.Context, token, generation, applicationID, operationID string, hash [32]byte, contract string) (operationrecord.OperationRecord, error) {
	return operationrecord.RegisterPendingWithRetry(ctx, operationrecord.PendingSpec{
		Now: s.now,
		DB:  s.db, Sessions: s.auth, Token: token, Generation: generation, OperationID: operationID, Action: domaincmd.SubmitAction, Target: applicationID, Hash: hash,
		RequireQualification: func(session auth.Session) error {
			if !svcshared.Principal(session).Has("applicant") {
				return svcshared.ServiceError("FORBIDDEN", "Applicant qualification is required", 403, false, operationID, "")
			}
			return nil
		},
		Authorize: func(tx *gorm.DB, session auth.Session, existing operationrecord.OperationRecord) error {
			missingStatus := ""
			if existing.Status == "" {
				missingStatus = "not_registered"
			}
			application, readErr := procstore.ReadApplicationOwnerState(tx, applicationID)
			if readErr != nil {
				if errors.Is(readErr, sql.ErrNoRows) {
					return svcshared.ServiceError("NOT_FOUND", "Application was not found", 404, false, operationID, missingStatus)
				}
				return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
			}
			// 只有申请本人可以登记/重放该提交操作。
			if application.ApplicantID != session.User.ID {
				if application.Status == "draft" {
					return svcshared.ServiceError("NOT_FOUND", "Application was not found", 404, false, operationID, missingStatus)
				}
				return svcshared.ServiceError("FORBIDDEN", "Application is not available to this applicant", 403, false, operationID, "")
			}
			return nil
		},
		Visible: func(tx *gorm.DB, session auth.Session, existing operationrecord.OperationRecord) (bool, error) {
			if existing.Status == "rejected" {
				// Authorize 已确认申请归属，可以直接返回存储的拒绝结果。
				return true, nil
			}
			return operationrecord.OperationResultVisible(tx, session, domaincmd.SubmitAction, applicationID, existing.Status, existing.Result, existing.Rejection)
		},
		VisibleDenied: func() error {
			return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow viewing this result", 403, false, operationID, "")
		},
		ContractCheck: func(tx *gorm.DB) error {
			return operationrecord.WithOperationID(procurement.CheckProcurementContract(tx, contract), operationID)
		},
		LoadError: func(error) error {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
		},
	})
}

func decodeSubmitResult(raw []byte, operationID string) (domaincmd.SubmitResult, error) {
	var r domaincmd.SubmitResult
	if err := json.Unmarshal(raw, &r); err != nil || r.ApplicationID == "" {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Stored operation result is invalid", 503, true, operationID, "succeeded")
	}
	return r, nil
}

// submissionDraft 是提交时对草稿行的最小快照：归属、状态、编号与修订号。
type submissionDraft struct {
	owner, status, number string
	revision              uint64
}

// lockSubmissionDraft 对草稿行加锁并读出提交所需字段；锁持有到外层事务结束，
// 保证归属、状态与修订号在后续校验和写入期间不再变化。
func lockSubmissionDraft(tx *gorm.DB, applicationID string) (submissionDraft, error) {
	record, err := procstore.LockDraftForUpdate(tx, applicationID)
	if err != nil {
		return submissionDraft{}, err
	}
	if !record.ApplicationNo.Valid {
		return submissionDraft{}, errors.New("application number is missing")
	}
	return submissionDraft{owner: record.ApplicantID, status: record.Status, number: record.ApplicationNo.String, revision: record.Revision}, nil
}

// 提交字段校验和快照构建不访问数据库。
func buildSubmittedValues(v draftvalues.Values) snapshot.SubmittedValues {
	amount := draftvalues.FormatCents(*v.AmountCents)
	submitted := snapshot.SubmittedValues{Title: submitDeref(v.Title), Purpose: submitDeref(v.Purpose), NeedDate: submitDeref(v.NeedDate), Remarks: v.Remarks, Amount: amount, Lines: make([]snapshot.SubmittedLine, 0, len(v.Lines))}
	for _, l := range v.Lines {
		sub := *l.SubtotalCents
		submitted.Lines = append(submitted.Lines, snapshot.SubmittedLine{LineID: l.LineID, Name: submitDeref(l.Name), Spec: l.Spec, Unit: submitDeref(l.Unit), Quantity: int(*l.Quantity), UnitPrice: submitDeref(l.UnitPrice), Subtotal: draftvalues.FormatCents(sub)})
	}
	return submitted
}

func submitDeref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func retryableSubmissionError(err error) bool {
	return svcshared.RetryableTransactionError(err) || errors.Is(err, auth.ErrFactsChanged)
}

type Service struct {
	db       *gorm.DB
	auth     *auth.Service
	approval *approval.Service
	now      func() time.Time
}

func NewService(db *gorm.DB, sessions *auth.Service, previews *approval.Service) *Service {
	return &Service{db: db, auth: sessions, approval: previews, now: time.Now}
}
