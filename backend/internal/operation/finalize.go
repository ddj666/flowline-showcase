package operation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// Finalize 将一条操作显式定稿为 finalized，或返回其当前状态。
// 若 operationId 尚未登记，会先做权限校验再写入 finalized 记录，不执行原命令。
func (s *OperationService) Finalize(ctx context.Context, token, generation, operationID string, request domaincmd.FinalizeRequest) (domaincmd.OperationState, error) {
	state := domaincmd.OperationState{Status: "unknown", OperationID: operationID}
	if s == nil || s.db == nil || s.auth == nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(operationID) || !request.Confirmed {
		return domaincmd.OperationState{}, svcshared.ServiceError("INVALID_INPUT", "Invalid finalize request", 400, false, operationID, "")
	}
	// 定稿契约只支持多流程写契约；旧契约或与登记不一致的契约直接拒绝。
	if request.ContractVersion != domaincmd.MultiFlowWriteContract ||
		(request.Command.WriteContract != "" && request.Command.WriteContract != domaincmd.MultiFlowWriteContract) {
		return domaincmd.OperationState{}, operationrecord.WithOperationID(procurement.ContractUnsupported(), operationID)
	}
	switch request.Command.Action {
	case domaincmd.CreateDraftAction, domaincmd.UpdateDraftAction, domaincmd.SubmitAction:
		if request.Command.WriteContract != domaincmd.MultiFlowWriteContract {
			return domaincmd.OperationState{}, operationrecord.WithOperationID(procurement.ContractUnsupported(), operationID)
		}
	}
	// 重算原命令哈希，用于确认定稿请求与最初登记的是同一条命令。
	command, hash, target, err := normalizeOriginalCommand(request.Command)
	invalidDraft := errors.Is(err, errInvalidDraftValues)
	if err != nil && !invalidDraft {
		return domaincmd.OperationState{}, svcshared.ServiceError("INVALID_INPUT", "Invalid original command", 400, false, operationID, "")
	}
	tx, err := svcshared.BeginOperationTransaction(ctx, s.db)
	if err != nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	defer tx.Rollback()
	session, err := s.auth.AuthenticateOperationTx(tx, token, generation, operationID)
	if err != nil {
		return domaincmd.OperationState{}, svcshared.MapAuthError(err, operationID, "")
	}
	principal := svcshared.Principal(session)
	// 锁定操作记录；ErrNoRows 表示该操作从未登记，属于「定稿未执行命令」的场景。
	record, err := mysqlrepo.LockOperationForFinalize(tx, generation, session.User.ID, operationID)
	action, oldTarget, status := record.Action, operationrecord.OperationTarget(record.TargetID), record.Status
	oldHash, result, failure := record.InputHash, record.Result, record.Error
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		if svcshared.RetryableTransactionError(err) {
			return domaincmd.OperationState{}, svcshared.ServiceError("OPERATION_PENDING", "Operation is being processed; query it again", 409, false, operationID, "pending")
		}
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	if errors.Is(err, sql.ErrNoRows) {
		// 未登记时仍要校验当前账号有权执行该命令，避免用定稿接口绕过权限。
		if err := authorizeFinalize(tx, principal, command, false); err != nil {
			var rejection *svcshared.Error
			if (command.Action == domaincmd.UpdateDraftAction || command.Action == domaincmd.SubmitAction) &&
				errors.As(err, &rejection) && rejection.HTTPStatus == 404 {
				return domaincmd.OperationState{}, svcshared.ServiceError("NOT_FOUND", "Application was not found", 404, false, operationID, "not_registered")
			}
			return domaincmd.OperationState{}, operationrecord.WithOperationID(err, operationID)
		}
		if invalidDraft {
			return domaincmd.OperationState{}, svcshared.ServiceError("INVALID_INPUT", "Draft values are invalid", 422, false, operationID, "not_registered")
		}
		now := time.Now().UTC().Truncate(time.Microsecond)
		// 直接写入 finalized 终态，避免客户端把从未执行的命令永久留在 pending。
		err = mysqlrepo.InsertFinalizedOperation(tx, generation, session.User.ID, operationID, command.Action, operationrecord.NullableTarget(target), hash[:], now, now, request.ContractVersion).Error
		if err != nil {
			if svcshared.RetryableTransactionError(err) || svcshared.DuplicateKeyError(err) {
				return domaincmd.OperationState{}, svcshared.ServiceError("OPERATION_PENDING", "Operation is being processed; query it again", 409, false, operationID, "pending")
			}
			return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
		}
		state.Status = "finalized"
		state.ContractVersion = request.ContractVersion
	} else {
		storedContract := ""
		if record.WriteContract != nil {
			storedContract = *record.WriteContract
		}
		state.ContractVersion = storedContract
		if storedContract != request.ContractVersion {
			return domaincmd.OperationState{}, operationrecord.WithOperationID(procurement.ContractUnsupported(), operationID)
		}
		// 哈希、动作或目标任一不一致都说明复用了操作 ID，必须按冲突拒绝而非静默接受。
		if invalidDraft || !domaincmd.EqualHash(oldHash, hash[:]) || action != command.Action || oldTarget != target {
			return domaincmd.OperationState{}, svcshared.ServiceError("OPERATION_CONFLICT", "Operation ID was already used with a different command", 409, false, operationID, status)
		}
		// 结果可见性按操作类型复查，组织级只读等旁路权限不能越权查看他人结果。
		if status == "succeeded" || status == "rejected" {
			visible, visibilityErr := operationrecord.OperationResultVisible(tx, session, action, oldTarget, status, result, failure)
			if visibilityErr != nil {
				return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
			}
			if !visible {
				return domaincmd.OperationState{}, svcshared.ServiceError("FORBIDDEN", "Current permission does not allow viewing this operation result", 403, false, operationID, "")
			}
			state.Status, state.Action = status, action
			if status == "succeeded" {
				state.Result = append(json.RawMessage(nil), result...)
			} else {
				state.Error = append(json.RawMessage(nil), failure...)
			}
		} else if err := authorizeFinalize(tx, principal, command, status == "pending" || status == "finalized"); err != nil {
			return domaincmd.OperationState{}, operationrecord.WithOperationID(err, operationID)
		}
		switch status {
		case "pending":
			var result *gorm.DB
			// 带状态条件的更新：只有 pending 会被定稿，不能覆盖已成功/已拒绝的结果。
			result = mysqlrepo.FinalizePendingOperation(tx, time.Now().UTC().Truncate(time.Microsecond), generation, session.User.ID, operationID)
			err = result.Error
			if err != nil {
				if svcshared.RetryableTransactionError(err) {
					return domaincmd.OperationState{}, svcshared.ServiceError("OPERATION_PENDING", "Operation is being processed; query it again", 409, false, operationID, "pending")
				}
				return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
			}
			if result.RowsAffected != 1 {
				return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation state changed while finalizing", 503, true, operationID, "")
			}
			state.Status = "finalized"
		case "succeeded", "rejected":
		case "finalized":
			state.Status = "finalized"
		default:
			return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation state is invalid", 503, true, operationID, "")
		}
	}
	if err := tx.Commit().Error; err != nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Finalize outcome is unknown; query the original operation ID", 503, true, operationID, "")
	}
	return state, nil
}

// authorizeFinalize 按动作校验定稿权限，并锁住相关主体行（申请/任务/流程）。
// 已登记且命令匹配的操作只需复查当前资格及归属，目标状态变化不能阻止终结原操作。
func authorizeFinalize(tx *gorm.DB, principal identity.Principal, c domaincmd.OriginalCommand, allowAdvanced bool) error {
	if !principal.Active {
		return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow this operation", 403, false, "", "")
	}
	if c.WriteContract == domaincmd.MultiFlowWriteContract && c.Action != domaincmd.CreateFlowAction {
		if err := procurement.CheckProcurementContract(tx, c.WriteContract); err != nil {
			return err
		}
	}
	switch c.Action {
	case domaincmd.CreateFlowAction:
		if !identity.CanManageFlow(principal) {
			return identity.ErrForbidden
		}
		if _, err := flowrules.FlowDesignSchema(tx); err != nil {
			return err
		}
	case domaincmd.CreateDraftAction:
		if !principal.Has("applicant") {
			return svcshared.ServiceError("FORBIDDEN", "Applicant qualification is required", 403, false, "", "")
		}
		if c.SourceApplicationID != nil {
			application, err := procstore.LockApplicationOwnerAndStatus(tx, *c.SourceApplicationID)
			if err != nil {
				return finalizeLookupError(err, "Copy source is unavailable")
			}
			if application.ApplicantID != principal.ID || (!allowAdvanced && application.Status != "rejected") {
				return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow this copy source", 403, false, "", "")
			}
		}
	case domaincmd.UpdateDraftAction, domaincmd.SubmitAction:
		if !principal.Has("applicant") {
			return svcshared.ServiceError("FORBIDDEN", "Applicant qualification is required", 403, false, "", "")
		}
		application, err := procstore.LockApplicationOwnerAndStatus(tx, *c.TargetID)
		if err != nil {
			return finalizeLookupError(err, "Application was not found")
		}
		if application.ApplicantID != principal.ID && application.Status == "draft" {
			return finalizeLookupError(sql.ErrNoRows, "Application was not found")
		}
		if application.ApplicantID != principal.ID || (!allowAdvanced && application.Status != "draft") {
			return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow this application operation", 403, false, "", "")
		}
	case domaincmd.DecisionAction:
		if !principal.Has("approver") {
			return svcshared.ServiceError("FORBIDDEN", "Approver qualification is required", 403, false, "", "")
		}
		task, err := procstore.ReadTaskState(tx, *c.TargetID)
		if err != nil {
			return finalizeLookupError(err, "Task was not found")
		}
		appStatus, err := procstore.LockApplicationStatus(tx, task.ApplicationID)
		if err != nil {
			return finalizeLookupError(err, "Application was not found")
		}
		if task.ApproverID != principal.ID || (!allowAdvanced && (task.Status != "todo" || appStatus != "pending")) {
			return svcshared.ServiceError("FORBIDDEN", "Current permission does not allow this task operation", 403, false, "", "")
		}
	case domaincmd.FlowStatusAction, domaincmd.SaveFlowDraftAction, domaincmd.PublishFlowAction:
		if !identity.CanManageFlow(principal) {
			return svcshared.ServiceError("FORBIDDEN", "Flow administrator qualification is required", 403, false, "", "")
		}
		if c.Action != domaincmd.FlowStatusAction {
			if _, err := flowrules.FlowDesignSchema(tx); err != nil {
				return err
			}
		}
		if _, err := flowstore.LockFinalizeFlow(tx, *c.TargetID); err != nil {
			return finalizeLookupError(err, "Flow was not found")
		}
	}
	return nil
}

func finalizeLookupError(err error, notFoundMessage string) error {
	if errors.Is(err, sql.ErrNoRows) {
		return svcshared.ServiceError("NOT_FOUND", notFoundMessage, 404, false, "", "")
	}
	if svcshared.RetryableTransactionError(err) {
		return svcshared.ServiceError("OPERATION_PENDING", "Operation is being processed; query it again", 409, false, "", "pending")
	}
	return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, "", "")
}

var errInvalidDraftValues = errors.New("invalid draft values")
