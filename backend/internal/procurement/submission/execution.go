package submission

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
	approval "github.com/ddj666/flowline-showcase/backend/internal/procurement/application/preview"
	svcapproval "github.com/ddj666/flowline-showcase/backend/internal/procurement/approval"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/history"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
)

// executeSequentialSubmit 用可重复读的只读事务确定需要加锁的参与人。
// 写事务使用 READ COMMITTED，在锁内复核参与人和草稿修订、重算审批计划，
// 再一并写入提交快照、首个任务、申请状态和操作结果。
//
//flowline:error-forward ServiceError|code|submit reject closure
func (s *Service) executeSequentialSubmit(ctx context.Context, token, generation, userID, appID string, request domaincmd.SubmitRequest, hash [32]byte) (domaincmd.SubmitResult, error) {
	// 在事务外先读申请人/主管，仅用于确定加锁参与者集合，锁内会重新校验。
	participant, err := procstore.ReadSubmissionApplicantAndManager(s.db.WithContext(ctx), appID)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	applicantID, manager := participant.ApplicantID, participant.ManagerID
	// Resolve participant IDs before taking ordered user locks; recheck after configuration locks.
	read := s.db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if read.Error != nil {
		return domaincmd.SubmitResult{}, read.Error
	}
	initial, planErr := approval.ReadExecutionPlan(read, applicantID, appID, generation, request.ExpectedRevision, s.now(), false, nil)
	read.Rollback()
	participants := initial.Participants
	if planErr != nil {
		// 预读失败时退化为只锁申请人，真正的错误留到锁内重读计划时再返回。
		participants = []string{applicantID}
	}
	tx, err := svcshared.BeginOperationTransaction(ctx, s.db)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	defer tx.Rollback()
	// 鉴权按 participants 的固定顺序加用户锁，并依据 operationId 判断是否为重放请求。
	session, err := s.auth.AuthenticateSequentialSubmissionTx(tx, token, generation, request.OperationID, applicantID, manager.String, participants)
	if err != nil {
		if errors.Is(err, auth.ErrFactsChanged) {
			return domaincmd.SubmitResult{}, err
		}
		return domaincmd.SubmitResult{}, svcshared.MapAuthError(err, request.OperationID, "pending")
	}
	if session.User.ID != userID || !svcshared.Principal(session).Has("applicant") {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("FORBIDDEN", "需要当前申请人资格", 403, false, request.OperationID, "pending")
	}
	// 锁住操作行：succeeded/rejected 说明该 operationId 已执行，pending 才需要继续往下走。
	locked, err := operationrecord.LockAndCheckOperation(tx, generation, userID, request.OperationID, hash)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	status := locked.Status
	if status == "succeeded" || status == "rejected" {
		// 重放路径：直接解包上次落库的结果，保证同一操作 ID 的重试幂等。
		raw, e := operationrecord.ReplayLockedOperation(tx, session, locked, request.OperationID, domaincmd.SubmitAction, appID)
		if e != nil {
			return domaincmd.SubmitResult{}, e
		}
		if status == "rejected" {
			return domaincmd.SubmitResult{}, operationrecord.StoredRejection(raw, request.OperationID)
		}
		if e = tx.Commit().Error; e != nil {
			return domaincmd.SubmitResult{}, e
		}
		return decodeSubmitResult(raw, request.OperationID)
	}
	if status != "pending" {
		return domaincmd.SubmitResult{}, svcshared.ServiceError("OPERATION_PENDING", "操作已不可执行", 409, false, request.OperationID, status)
	}
	reject := func(code, message string, httpStatus int) error {
		return operationrecord.RejectOperationInTx(s.now, tx, generation, userID, request.OperationID, svcshared.ServiceError(code, message, httpStatus, false, request.OperationID, "pending"))
	}
	// 多流程写契约校验：拒绝仍按旧版单流程语义提交的客户端。
	if err := procurement.CheckProcurementContract(tx, request.WriteContract); err != nil {
		return domaincmd.SubmitResult{}, procurement.RejectProcurementError(s.now, tx, generation, userID, request.OperationID, err)
	}
	if planErr != nil {
		return domaincmd.SubmitResult{}, planErr
	}
	saved, err := lockSubmissionDraft(tx, appID)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if saved.owner != userID {
		return domaincmd.SubmitResult{}, reject("FORBIDDEN", "只能提交自己的申请", 403)
	}
	if saved.status != "draft" {
		return domaincmd.SubmitResult{}, reject("INVALID_STATE", "只有草稿可以提交", 409)
	}
	// 乐观并发控制：客户端预览时的修订号必须仍是当前草稿版本，否则要求重新预览。
	if saved.revision != request.ExpectedRevision {
		return domaincmd.SubmitResult{}, reject("REVISION_CONFLICT", "草稿已变更，请重新预览", 409)
	}
	if saved.revision >= domaincmd.MaxSafeInteger {
		return domaincmd.SubmitResult{}, reject("INVALID_STATE", "申请修订号已达上限", 409)
	}
	now := s.now().UTC().Truncate(time.Microsecond)
	plan, err := approval.ReadExecutionPlan(tx, applicantID, appID, generation, saved.revision, now, true, participants)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	// 锁内重算的审批链摘要必须与预览时下发的一致，否则视为审批信息已变更。
	err = s.approval.VerifyMultiFlow(request.ApprovalBasis, plan.Facts)
	if err != nil || len(plan.Reasons) > 0 {
		return domaincmd.SubmitResult{}, reject("APPROVAL_BASIS_CHANGED", "审批信息已变更，请重新预览确认", 409)
	}
	values, err := approval.LoadSavedSubmissionValues(tx, appID)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if fields := draftvalues.ValidateSubmissionAt(values, now); len(fields) > 0 {
		e := svcshared.ServiceError("INVALID_INPUT", "采购申请不完整或无效", 422, false, request.OperationID, "pending")
		e.FieldErrors = fields
		if err = operationrecord.PersistRejection(tx, generation, userID, request.OperationID, e, now); err != nil {
			return domaincmd.SubmitResult{}, err
		}
		if err = tx.Commit().Error; err != nil {
			return domaincmd.SubmitResult{}, err
		}
		e.OperationStatus = "rejected"
		return domaincmd.SubmitResult{}, e
	}
	// 已发布的流程必须至少解析出一个可执行步骤，否则快照无法确定首个审批人。
	if len(plan.Steps) == 0 {
		return domaincmd.SubmitResult{}, errors.New("published flow contains no executable steps")
	}
	sequence, err := procstore.ReadApplicationEventSequence(tx, appID)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if sequence > domaincmd.MaxSafeInteger-2 {
		return domaincmd.SubmitResult{}, reject("INVALID_STATE", "事件序号已达上限", 409)
	}
	seq := sequence + 1
	// 提交瞬间固化快照：流程、步骤顺序、审批人与金额一次性写入，之后只读不改。
	snap := snapshot.SequentialSubmissionSnapshot{ApplicationNo: saved.number, SchemaVersion: 2, SubmittedAt: now, Applicant: snapshot.PersonSnapshot{ID: session.User.ID, Name: session.User.Name, Department: session.User.Department}, Flow: snapshot.SequentialFlow{SnapshotFlow: snapshot.SnapshotFlow{ID: plan.Facts.VersionID, FlowID: plan.Facts.FlowID, VersionNo: int(plan.Facts.VersionNo), Name: plan.Facts.FlowName, AssigneeRule: plan.Flow.LatestVersion.AssigneeRule}, Description: plan.Facts.FlowDescription}, Steps: plan.Steps, Values: buildSubmittedValues(values)}
	payload, err := json.Marshal(snap)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if err = procstore.InsertExecutionSnapshot(tx, appID, now, plan.Facts.FlowID, plan.Facts.VersionID, *values.AmountCents, payload).Error; err != nil {
		return domaincmd.SubmitResult{}, err
	}
	for _, step := range plan.Steps {
		row := procstore.ExecutionStep{StepID: step.StepID, Order: step.Order, Name: &step.Name, Description: &step.Description, AssigneeRule: step.AssigneeRule, ConfiguredUserID: step.ConfiguredUserID, ApproverID: step.Approver.ID, ApproverName: step.Approver.Name, ApproverDepartment: step.Approver.Department}
		if err = procstore.InsertExecutionStep(tx, appID, row).Error; err != nil {
			return domaincmd.SubmitResult{}, err
		}
	}
	// 只创建并激活第一步任务，后续步骤在前一步通过后按 order 依次推进。
	first := plan.Steps[0]
	taskID, err := svcapproval.CreateStepTask(tx, appID, first.StepID, first.Approver.ID, now)
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	submittedID, err := identifier.NewV4()
	if err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if err = procstore.InsertApplicationTaskEvent(tx, submittedID, appID, seq, "submitted", session.User.ID, session.User.Name, taskID, generation, userID, request.OperationID, nil, now).Error; err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if err = history.AppendExecutionEvent(tx, appID, seq+1, taskID, "taskActivated", "task.activated", first.Approver.ID, session.User, generation, request.OperationID, nil, now); err != nil {
		return domaincmd.SubmitResult{}, err
	}
	// 带 revision 条件的更新把申请从 draft 推到 pending，影响行数不为 1 说明状态被并发改变。
	update := procstore.MarkApplicationSubmitted(tx, now, *values.AmountCents, now, appID, userID, saved.revision)
	if update.Error != nil {
		return domaincmd.SubmitResult{}, update.Error
	}
	if update.RowsAffected != 1 {
		return domaincmd.SubmitResult{}, svcshared.ErrDecisionRows("application")
	}
	result := domaincmd.SubmitResult{ApplicationID: appID, ApplicationNo: saved.number, Revision: saved.revision + 1, Status: "pending", TaskID: taskID, SubmittedAt: now, OperationStatus: "succeeded"}
	if _, err = operationrecord.PersistSuccess(tx, generation, userID, request.OperationID, 200, result, now); err != nil {
		return domaincmd.SubmitResult{}, err
	}
	if err = tx.Commit().Error; err != nil {
		// 事务结束时失败，操作结果尚未确认：返回可重试的 503，客户端用同一 operationId 重放查询。
		return domaincmd.SubmitResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, request.OperationID, "")
	}
	return result, nil
}
