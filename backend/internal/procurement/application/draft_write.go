// 草稿写入事务，维护操作回执、复制来源、申请编号及行项目的一致性。
package application

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/history"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// executeDraftWrite holds the operation lock through the write and its receipt.
func (s *ApplicationService) executeDraftWrite(ctx context.Context, token, generation, userID string, command domaincmd.DraftCommand, request domaincmd.DraftRequest, hash [32]byte) (domaincmd.DraftResult, error) {
	tx, err := svcshared.BeginOperationTransaction(ctx, s.db)
	if err != nil {
		return domaincmd.DraftResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending", 503, true, request.OperationID, "pending")
	}
	defer tx.Rollback()
	session, locked, err := s.lockDraftOperation(tx, token, generation, userID, request.OperationID, hash)
	if err != nil {
		return domaincmd.DraftResult{}, err
	}
	status := locked.Status
	if status == "succeeded" || status == "rejected" {
		raw, replayErr := operationrecord.ReplayLockedOperation(tx, session, locked, request.OperationID, command.Action, command.TargetID)
		if replayErr != nil {
			return domaincmd.DraftResult{}, replayErr
		}
		if status == "rejected" {
			return domaincmd.DraftResult{}, operationrecord.StoredRejection(raw, request.OperationID)
		}
		if err := tx.Commit().Error; err != nil {
			return domaincmd.DraftResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown", 503, true, request.OperationID, "")
		}
		return decodeDraftResult(raw, request.OperationID)
	}
	if status != "pending" {
		return domaincmd.DraftResult{}, svcshared.ServiceError("OPERATION_PENDING", "Operation is no longer executable", 409, false, request.OperationID, status)
	}
	if err := procurement.CheckProcurementContract(tx, request.WriteContract); err != nil {
		return domaincmd.DraftResult{}, procurement.RejectProcurementError(s.now, tx, generation, userID, request.OperationID, err)
	}

	var draft domaincmd.DraftResult
	var writtenAt time.Time
	statusCode := 200
	if command.Action == domaincmd.CreateDraftAction {
		statusCode = 201
		draft, writtenAt, err = s.createDraftInTx(tx, session, generation, userID, request, command.Values)
	} else {
		draft, writtenAt, err = s.updateDraftInTx(tx, session, generation, userID, command.TargetID, request, command.Values)
	}
	if err != nil {
		return domaincmd.DraftResult{}, err
	}
	if _, err = operationrecord.PersistSuccess(tx, generation, userID, request.OperationID, statusCode, draft, writtenAt); err != nil {
		return domaincmd.DraftResult{}, err
	}
	if err = tx.Commit().Error; err != nil {
		return domaincmd.DraftResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, request.OperationID, "")
	}
	return draft, nil
}

func (s *ApplicationService) createDraftInTx(tx *gorm.DB, session auth.Session, generation, userID string, request domaincmd.DraftRequest, values draftvalues.Values) (domaincmd.DraftResult, time.Time, error) {
	var err error
	if fields := draftvalues.DuplicateLineFields(values); len(fields) != 0 {
		rejection := draftValidationError(request.OperationID, fields)
		return domaincmd.DraftResult{}, time.Time{}, operationrecord.RejectOperationInTx(s.now, tx, generation, userID, request.OperationID, rejection)
	}
	var selection *readmodel.FlowSelection
	if request.WriteContract == domaincmd.MultiFlowWriteContract {
		if request.SourceApplicationID != nil && request.SelectedFlowID != nil {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "INVALID_INPUT", "驳回复制必须重新选择流程", 400)
		}
		selection, err = selectFlow(tx, request.SelectedFlowID, nil)
		if err != nil {
			return domaincmd.DraftResult{}, time.Time{}, procurement.RejectProcurementError(s.now, tx, generation, userID, request.OperationID, err)
		}
	}
	var source any
	if request.SourceApplicationID != nil {
		// 锁住复制源：必须仍是本人名下、状态为 rejected 的申请，执行期间不允许被改动。
		sourceRecord, readErr := procstore.LockApplicationOwnerAndStatus(tx, *request.SourceApplicationID)
		err = readErr
		owner, state := sourceRecord.ApplicantID, sourceRecord.Status
		if errors.Is(err, sql.ErrNoRows) {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "INVALID_STATE", "Copy source is unavailable", 409)
		}
		if err != nil {
			return domaincmd.DraftResult{}, time.Time{}, err
		}
		if owner != userID {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "FORBIDDEN", "Copy source is not available to this applicant", 403)
		}
		if state != "rejected" {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "INVALID_STATE", "Only a rejected application can be copied", 409)
		}
		source = *request.SourceApplicationID
	}
	id, err := identifier.NewV4()
	if err != nil {
		return domaincmd.DraftResult{}, time.Time{}, err
	}
	now := s.now().UTC().Truncate(time.Microsecond)
	insertValues := map[string]any{
		"id": id, "application_no": nil, "applicant_id": userID, "status": "draft", "revision": 0,
		"title": values.Title, "purpose": values.Purpose, "need_date": values.NeedDate, "remarks": values.Remarks,
		"amount_cents": values.AmountCents, "source_application_id": source, "created_at": now, "updated_at": now,
		"submitted_at": nil, "completed_at": nil,
	}
	if selection != nil {
		insertValues["selected_flow_id"] = selection.SelectedFlowID
	}
	appNo, err := procstore.InsertDraft(tx, id, now, insertValues)
	if err != nil {
		return domaincmd.DraftResult{}, time.Time{}, err
	}
	if err := insertDraftLines(tx, id, values.Lines, request.SourceApplicationID != nil); err != nil {
		return domaincmd.DraftResult{}, time.Time{}, err
	}
	// 事件序号固定：1 为创建；从驳回复制时再追加序号 2 的 copied 事件。
	if err = history.AppendDraftEvent(tx, id, 1, "created", session.User, generation, userID, request.OperationID, nil, now); err != nil {
		return domaincmd.DraftResult{}, time.Time{}, err
	}
	if request.SourceApplicationID != nil {
		if err = history.AppendDraftEvent(tx, id, 2, "copied", session.User, generation, userID, request.OperationID, request.SourceApplicationID, now); err != nil {
			return domaincmd.DraftResult{}, time.Time{}, err
		}
	}
	draft := domaincmd.DraftResult{FlowSelection: selection, ApplicationID: id, ApplicationNo: appNo, Revision: 0, Status: "draft", OperationStatus: "succeeded"}
	return draft, now, nil
}

func (s *ApplicationService) updateDraftInTx(tx *gorm.DB, session auth.Session, generation, userID, applicationID string, request domaincmd.DraftRequest, values draftvalues.Values) (domaincmd.DraftResult, time.Time, error) {
	// 行锁保证校验与写入之间状态不被并发改变；查不到即视为 404。
	record, err := procstore.LockEditableDraft(tx, applicationID)
	if errors.Is(err, sql.ErrNoRows) {
		return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "NOT_FOUND", "Application was not found", 404)
	}
	if err != nil {
		return domaincmd.DraftResult{}, time.Time{}, err
	}
	owner, state, revision, appNo := record.ApplicantID, record.Status, record.Revision, record.ApplicationNo.String
	if owner != userID {
		if state == "draft" {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "NOT_FOUND", "Application was not found", 404)
		}
		return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "FORBIDDEN", "Application is not available to this applicant", 403)
	}
	if !record.ApplicationNo.Valid {
		return domaincmd.DraftResult{}, time.Time{}, errors.New("application number is missing")
	}
	// 权限与状态校验：仅本人可编辑草稿；修订号不匹配时单独映射为 REVISION_CONFLICT。
	if !identity.CanEditDraft(svcshared.Principal(session), owner, state, request.ExpectedRevision, revision) {
		code, msg := "INVALID_STATE", "Only the current draft can be edited"
		if state == "draft" && revision != request.ExpectedRevision {
			code, msg = "REVISION_CONFLICT", "Draft changed; refresh before saving"
		}
		return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, code, msg, 409)
	}
	if fields := draftvalues.DuplicateLineFields(values); len(fields) != 0 {
		rejection := draftValidationError(request.OperationID, fields)
		return domaincmd.DraftResult{}, time.Time{}, operationrecord.RejectOperationInTx(s.now, tx, generation, userID, request.OperationID, rejection)
	}
	var selection *readmodel.FlowSelection
	var selectionChanged bool
	if request.WriteContract == domaincmd.MultiFlowWriteContract {
		selection, err = selectFlow(tx, request.SelectedFlowID, record.SelectedFlowID)
		if err != nil {
			return domaincmd.DraftResult{}, time.Time{}, procurement.RejectProcurementError(s.now, tx, generation, userID, request.OperationID, err)
		}
		selectionChanged = !sameSelection(request.SelectedFlowID, record.SelectedFlowID)
	}
	linesChanged, err := draftLinesDiffer(tx, applicationID, values.Lines)
	if err != nil {
		return domaincmd.DraftResult{}, time.Time{}, err
	}
	// 内容与流程选择都没变时不递增修订号，避免无意义版本上涨导致客户端预览失效。
	fieldsChanged := draftFieldsDiffer(record.DraftValuesRecord, values)
	newRevision := revision
	now := s.now().UTC().Truncate(time.Microsecond)
	if fieldsChanged || selectionChanged || linesChanged {
		if revision >= domaincmd.MaxSafeInteger {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "INVALID_STATE", "Draft revision cannot be increased", 409)
		}
		updates := map[string]any{"revision": procstore.NextApplicationRevision(), "updated_at": now}
		if fieldsChanged {
			updates["title"] = values.Title
			updates["purpose"] = values.Purpose
			updates["need_date"] = values.NeedDate
			updates["remarks"] = values.Remarks
			updates["amount_cents"] = values.AmountCents
		}
		if selectionChanged {
			updates["selected_flow_id"] = selection.SelectedFlowID
		}
		// UPDATE 带 applicant 与 expected_revision 条件；影响行数不为 1 说明已被并发修改。
		res := procstore.UpdateDraft(tx, applicationID, userID, request.ExpectedRevision, updates)
		if res.Error != nil {
			return domaincmd.DraftResult{}, time.Time{}, res.Error
		}
		rows := res.RowsAffected
		if rows != 1 {
			return domaincmd.DraftResult{}, time.Time{}, s.rejectDraftCommand(tx, generation, userID, request.OperationID, "REVISION_CONFLICT", "Draft changed; refresh before saving", 409)
		}
		if linesChanged {
			if err := procstore.DeleteDraftLines(tx, applicationID).Error; err != nil {
				return domaincmd.DraftResult{}, time.Time{}, err
			}
			if err := insertDraftLines(tx, applicationID, values.Lines, false); err != nil {
				return domaincmd.DraftResult{}, time.Time{}, err
			}
		}
		newRevision++
	}
	draft := domaincmd.DraftResult{FlowSelection: selection, ApplicationID: applicationID, ApplicationNo: appNo, Revision: newRevision, Status: "draft", OperationStatus: "succeeded"}
	return draft, now, nil
}

func insertDraftLines(tx *gorm.DB, applicationID string, lines []draftvalues.Line, newIDs bool) error {
	rows := make([]map[string]any, 0, len(lines))
	for i, line := range lines {
		lineID := line.LineID
		if newIDs {
			var err error
			lineID, err = identifier.NewV4()
			if err != nil {
				return err
			}
		}
		rows = append(rows, map[string]any{
			"application_id": applicationID, "line_id": lineID, "sort_order": i + 1,
			"name": line.Name, "spec": line.Spec, "unit": line.Unit,
			"quantity": line.Quantity, "unit_price_cents": line.UnitPriceCents,
		})
	}
	return procstore.InsertDraftLines(tx, rows)
}

func draftFieldsDiffer(record procstore.DraftValuesRecord, values draftvalues.Values) bool {
	return !sameString(record.Title, values.Title) || !sameString(record.Purpose, values.Purpose) ||
		!sameString(record.NeedDate, values.NeedDate) || !sameString(record.Remarks, values.Remarks) ||
		!sameInt(record.AmountCents, values.AmountCents)
}

func draftLinesDiffer(tx *gorm.DB, id string, values []draftvalues.Line) (bool, error) {
	lines, err := procstore.ReadDraftLines(tx, id)
	if err != nil {
		return false, err
	}
	if len(lines) != len(values) {
		return true, nil
	}
	for index, stored := range lines {
		line := values[index]
		if stored.LineID != line.LineID || !sameString(stored.Name, line.Name) || !sameString(stored.Spec, line.Spec) || !sameString(stored.Unit, line.Unit) || !sameInt(stored.Quantity, line.Quantity) || !sameInt(stored.UnitPriceCents, line.UnitPriceCents) {
			return true, nil
		}
	}
	return false, nil
}

func sameString(old sql.NullString, value *string) bool {
	return old.Valid == (value != nil) && (!old.Valid || old.String == *value)
}

func sameInt(old sql.NullInt64, value *int64) bool {
	return old.Valid == (value != nil) && (!old.Valid || old.Int64 == *value)
}

func (s *ApplicationService) lockDraftOperation(tx *gorm.DB, token, generation, userID, operationID string, hash [32]byte) (auth.Session, model.OperationRecord, error) {
	session, err := s.auth.AuthenticateOperationTx(tx, token, generation, operationID)
	if err != nil {
		return auth.Session{}, model.OperationRecord{}, svcshared.MapAuthError(err, operationID, "pending")
	}
	if session.User.ID != userID || !svcshared.Principal(session).Has("applicant") {
		return auth.Session{}, model.OperationRecord{}, svcshared.ServiceError("FORBIDDEN", "Current applicant qualification is required", 403, false, operationID, "pending")
	}
	locked, err := operationrecord.LockAndCheckOperation(tx, generation, userID, operationID, hash)
	return session, locked, err
}

//flowline:error-forward ServiceError|code|rejectDraftCommand calls
func (s *ApplicationService) rejectDraftCommand(tx *gorm.DB, generation, userID, operationID, code, message string, statusCode int) error {
	rejection := svcshared.ServiceError(code, message, statusCode, false, operationID, "pending")
	if err := operationrecord.PersistRejection(tx, generation, userID, operationID, rejection, s.now()); err != nil {
		return err
	}
	if err := tx.Commit().Error; err != nil {
		return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, operationID, "")
	}
	rejection.OperationStatus = "rejected"
	return rejection
}
