package approval

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// DecideTask 对指定审批任务作出通过/驳回决定。先规范化请求并登记 pending 操作，
// 再交给 executeDecision 执行；重放时直接返回首次结果。
func (s *ApprovalService) DecideTask(ctx context.Context, token, generation, taskID string, request domaincmd.DecisionRequest) (domaincmd.DecisionResult, error) {
	if s == nil || s.db == nil || s.auth == nil {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, request.OperationID, "")
	}
	request, err := normalizeDecisionRequest(token, generation, taskID, request)
	if err != nil {
		return domaincmd.DecisionResult{}, err
	}
	hash, err := domaincmd.CanonicalHash(domaincmd.NewDecisionCommand(taskID, request.Result, request.Opinion))
	if err != nil {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("INTERNAL_ERROR", "Unable to normalize operation", 500, false, request.OperationID, "")
	}
	if _, err = s.auth.Current(ctx, token, generation); err != nil {
		return domaincmd.DecisionResult{}, svcshared.MapAuthError(err, request.OperationID, "")
	}
	// 先按任务反查所属申请，后续登记与执行都以该申请为锁对象。
	appID, err := procstore.ReadTaskApplicationID(s.db.WithContext(ctx), taskID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domaincmd.DecisionResult{}, svcshared.ServiceError("NOT_FOUND", "Task was not found", 404, false, request.OperationID, "")
		}
		return domaincmd.DecisionResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, request.OperationID, "")
	}
	// 登记操作并取得可重放状态：同一任务上的重复请求在此收敛为原结果或冲突。
	record, err := s.registerDecisionPending(ctx, token, generation, taskID, appID, request.OperationID, hash)
	userID, status, prior := record.UserID, record.Status, record.Prior
	if err != nil {
		return domaincmd.DecisionResult{}, err
	}
	switch status {
	case "succeeded":
		return decodeDecisionResult(prior, request.OperationID)
	case "rejected":
		return domaincmd.DecisionResult{}, operationrecord.StoredRejection(prior, request.OperationID)
	case "finalized":
		return domaincmd.DecisionResult{}, svcshared.ServiceError("OPERATION_PENDING", "Operation was finalized and cannot be executed", 409, false, request.OperationID, status)
	}
	var result domaincmd.DecisionResult
	// 执行事务因死锁被回滚时重试；操作记录已是 pending，重试不会重复执行决定。
	err = svcshared.RetryWrite(ctx, func() error {
		result, err = s.executeDecision(ctx, token, generation, userID, taskID, appID, request)
		return err
	}, svcshared.RetryableRolledBackWrite)
	if err == nil {
		return result, nil
	}

	return domaincmd.DecisionResult{}, svcshared.PendingOutcomeError(err, request.OperationID)
}

// normalizeDecisionRequest 校验决定请求的基础字段，并规范化审批意见文本；
// 规范化必须发生在计算操作哈希之前，否则同一请求会得到不同哈希。
func normalizeDecisionRequest(token, generation, taskID string, request domaincmd.DecisionRequest) (domaincmd.DecisionRequest, error) {
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(taskID) || !identifier.ValidUUID(request.OperationID) || (request.Result != "approved" && request.Result != "rejected") {
		return request, svcshared.ServiceError("INVALID_INPUT", "Invalid decision request", 400, false, request.OperationID, "")
	}
	var normalizeErr error
	request.Opinion, normalizeErr = domaincmd.NormalizeDecisionOpinion(request.Opinion)
	if normalizeErr != nil {
		return request, svcshared.ServiceError("INVALID_INPUT", "Invalid decision opinion", 400, false, request.OperationID, "")
	}
	return request, nil
}

func mustDecisionHash(taskID string, request domaincmd.DecisionRequest) [32]byte {
	hash, _ := domaincmd.CanonicalHash(domaincmd.NewDecisionCommand(taskID, request.Result, request.Opinion))
	return hash
}

func decodeDecisionResult(raw []byte, operationID string) (domaincmd.DecisionResult, error) {
	var result domaincmd.DecisionResult
	if err := json.Unmarshal(raw, &result); err != nil || result.TaskID == "" || result.ApplicationID == "" {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Stored operation result is invalid", 503, true, operationID, "succeeded")
	}
	return result, nil
}

// ApprovalService owns task decisions and sequential approval advancement.
// Pending registration and execution retain their separate transactions.
type ApprovalService struct {
	db   *gorm.DB
	auth *auth.Service
	now  func() time.Time
}

func NewApprovalService(db *gorm.DB, sessions *auth.Service) *ApprovalService {
	return &ApprovalService{db: db, auth: sessions, now: time.Now}
}

func (s *ApprovalService) registerDecisionPending(ctx context.Context, token, generation, taskID, appID, operationID string, hash [32]byte) (operationrecord.OperationRecord, error) {
	return operationrecord.RegisterPendingWithRetry(ctx, operationrecord.PendingSpec{
		Now: s.now,
		DB:  s.db, Sessions: s.auth, Token: token, Generation: generation, OperationID: operationID, Action: domaincmd.DecisionAction, Target: taskID, Hash: hash,
		RequireQualification: func(session auth.Session) error {
			if !svcshared.Principal(session).Has("approver") {
				return svcshared.ServiceError("FORBIDDEN", "Current approver qualification is required", 403, false, operationID, "")
			}
			return nil
		},
		Authorize: func(tx *gorm.DB, session auth.Session, existing operationrecord.OperationRecord) error {
			task, readErr := procstore.ReadDecisionTaskAssignment(tx, taskID)
			if readErr != nil || task.ApplicationID != appID {
				if errors.Is(readErr, sql.ErrNoRows) || readErr == nil {
					return svcshared.ServiceError("NOT_FOUND", "Task was not found", 404, false, operationID, "")
				}
				return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
			}
			if task.ApproverID != session.User.ID {
				return svcshared.ServiceError("FORBIDDEN", "Only the assigned approver can decide this task", 403, false, operationID, "")
			}
			return nil
		},
		Visible: func(tx *gorm.DB, session auth.Session, existing operationrecord.OperationRecord) (bool, error) {
			return operationrecord.OperationResultVisible(tx, session, domaincmd.DecisionAction, taskID, existing.Status, existing.Result, existing.Rejection)
		},
		VisibleDenied: func() error {
			return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow viewing this result", 403, false, operationID, "")
		},
		LoadError: func(error) error {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation record is unavailable", 503, true, operationID, "")
		},
	})
}
