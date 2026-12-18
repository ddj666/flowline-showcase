// execution.go 实现审批决定的执行事务：锁定申请与任务，按不可变步骤快照推进状态。
// 关键不变量：只处理当前激活步骤，前序步骤必须全部通过；后续任务在推进时才创建，
// 审批人始终沿用提交时固化的快照，不因后续资格变化被替换。
package approval

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/history"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// executeDecision 是审批决定的执行体：鉴权与操作重放 → 锁申请/任务 →
// 校验归属、快照格式与任务状态 → 交给 completeSequentialDecision 完成推进。
//
//flowline:error-forward ServiceError|code|approval reject closure
//flowline:error-forward rejectDecision|code|approval reject closure
func (s *ApprovalService) executeDecision(ctx context.Context, token, generation, userID, taskID, appID string, request domaincmd.DecisionRequest) (domaincmd.DecisionResult, error) {
	tx, err := svcshared.BeginOperationTransaction(ctx, s.db)
	if err != nil {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is pending", 503, true, request.OperationID, "pending")
	}
	defer tx.Rollback()
	session, err := s.auth.AuthenticateOperationTx(tx, token, generation, request.OperationID)
	if err != nil {
		return domaincmd.DecisionResult{}, svcshared.MapAuthError(err, request.OperationID, "pending")
	}
	if session.User.ID != userID || !svcshared.Principal(session).Has("approver") {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("FORBIDDEN", "Current approver qualification is required", 403, false, request.OperationID, "pending")
	}
	locked, err := operationrecord.LockAndCheckOperation(tx, generation, userID, request.OperationID, mustDecisionHash(taskID, request))
	if err != nil {
		return domaincmd.DecisionResult{}, err
	}
	status := locked.Status
	if status == "succeeded" || status == "rejected" {
		raw, replayErr := operationrecord.ReplayLockedOperation(tx, session, locked, request.OperationID, domaincmd.DecisionAction, taskID)
		if replayErr != nil {
			return domaincmd.DecisionResult{}, replayErr
		}
		if status == "rejected" {
			return domaincmd.DecisionResult{}, operationrecord.StoredRejection(raw, request.OperationID)
		}
		if err := tx.Commit().Error; err != nil {
			return domaincmd.DecisionResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown", 503, true, request.OperationID, "")
		}
		return decodeDecisionResult(raw, request.OperationID)
	}
	if status != "pending" {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("OPERATION_PENDING", "Operation is no longer executable", 409, false, request.OperationID, status)
	}
	reject := func(code, message string, statusCode int) error {
		if err := s.rejectDecision(tx, generation, userID, request.OperationID, code, message, statusCode, nil); err != nil {
			return err
		}
		if err := tx.Commit().Error; err != nil {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, request.OperationID, "")
		}
		return svcshared.ServiceError(code, message, statusCode, false, request.OperationID, "rejected")
	}
	rejectFields := func(operationErr *svcshared.Error) error {
		if err := operationrecord.PersistRejection(tx, generation, userID, request.OperationID, operationErr, s.now()); err != nil {
			return err
		}
		if err := tx.Commit().Error; err != nil {
			return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, request.OperationID, "")
		}
		operationErr.OperationStatus = "rejected"
		return operationErr
	}
	// 锁顺序固定：先申请行、后任务行，与提交/其它决定并发时保持同一加锁次序。
	application, err := procstore.LockDecisionApplication(tx, appID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domaincmd.DecisionResult{}, reject("NOT_FOUND", "Application was not found", 404)
		}
		return domaincmd.DecisionResult{}, err
	}
	appStatus, revision, applicantID := application.Status, application.Revision, application.ApplicantID
	task, err := procstore.LockDecisionTask(tx, taskID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domaincmd.DecisionResult{}, reject("NOT_FOUND", "Task was not found", 404)
		}
		return domaincmd.DecisionResult{}, err
	}
	taskAppID, approverID, taskStatus := task.ApplicationID, task.ApproverID, task.Status
	// 任务必须属于该申请：防止用某申请路径操作另一申请的任务。
	if taskAppID != appID {
		return domaincmd.DecisionResult{}, reject("INVALID_STATE", "Task changed; retry with a new operation ID", 409)
	}
	// 权限校验点：只有任务指定的审批人本人可以作出决定。
	if approverID != session.User.ID {
		return domaincmd.DecisionResult{}, reject("FORBIDDEN", "Only the assigned approver can decide this task", 403)
	}
	snapshotFormat, formatErr := procstore.ReadExecutionSnapshotFormat(tx, appID)
	if formatErr != nil {
		return domaincmd.DecisionResult{}, formatErr
	}
	if snapshotFormat != 2 {
		return domaincmd.DecisionResult{}, errors.New("unsupported submission snapshot format")
	}
	// 只有 todo 任务 + pending 申请可以处理；其余状态说明已被并发决定。
	if taskStatus != "todo" || appStatus != "pending" {
		return domaincmd.DecisionResult{}, reject("TASK_NOT_ACTIVE", "当前任务已不可处理", 409)
	}
	if request.Result == "rejected" && request.Opinion == nil {
		e := svcshared.ServiceError("INVALID_INPUT", "A rejection opinion is required", 422, false, request.OperationID, "pending")
		e.FieldErrors = []draftvalues.FieldError{{Field: "opinion", Code: "required", Message: "is required when rejecting"}}
		return domaincmd.DecisionResult{}, rejectFields(e)
	}
	if revision >= domaincmd.MaxSafeInteger {
		return domaincmd.DecisionResult{}, reject("INVALID_STATE", "Application revision cannot be increased", 409)
	}
	return s.completeSequentialDecision(tx, session, generation, taskID, appID, applicantID, revision, request)
}

// completeSequentialDecision 在已持有申请/任务锁的事务内推进审批链：
// 通过则激活下一步任务并保持 pending，驳回或末步通过则完结申请；
// 同时追加事件并写回操作结果。
//
//flowline:error-forward ServiceError|code|sequential approval reject closure
func (s *ApprovalService) completeSequentialDecision(tx *gorm.DB, session auth.Session, generation, taskID, appID, applicantID string, revision uint64, request domaincmd.DecisionRequest) (domaincmd.DecisionResult, error) {
	reject := func(code, message string) error {
		return operationrecord.RejectOperationInTx(s.now, tx, generation, session.User.ID, request.OperationID, svcshared.ServiceError(code, message, 409, false, request.OperationID, "pending"))
	}
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil {
		return domaincmd.DecisionResult{}, err
	}
	if schema != migrations.CurrentSchema {
		return domaincmd.DecisionResult{}, reject("FLOW_EXECUTION_UNAVAILABLE", "顺序审批数据库尚未就绪")
	}
	steps, err := procstore.ReadExecutionSteps(tx, appID)
	if err != nil {
		return domaincmd.DecisionResult{}, err
	}
	current := -1
	// 在不可变步骤快照中定位当前任务所在位置，之后的推进都以该下标为基准。
	for i, step := range steps {
		if step.TaskID != nil && *step.TaskID == taskID {
			current = i
			break
		}
	}
	if current < 0 {
		return domaincmd.DecisionResult{}, errors.New("active task has no immutable step snapshot")
	}
	step := steps[current]
	if step.ApproverID != session.User.ID || step.Order != current+1 {
		return domaincmd.DecisionResult{}, errors.New("active task does not match its immutable step")
	}
	// 步骤顺序必须连续且与下标一致；前一步未通过或后续步骤已被激活都属于状态异常。
	for i, item := range steps {
		if item.Order != i+1 {
			return domaincmd.DecisionResult{}, errors.New("non-contiguous immutable steps")
		}
		if i < current && (item.TaskStatus == nil || *item.TaskStatus != "done" || item.Result == nil || *item.Result != "approved") {
			return domaincmd.DecisionResult{}, reject("TASK_NOT_ACTIVE", "前序步骤尚未通过")
		}
		if i > current && item.TaskID != nil {
			return domaincmd.DecisionResult{}, reject("TASK_NOT_ACTIVE", "审批步骤状态已变更")
		}
	}
	// 只有「通过且存在下一步」才推进；驳回或最后一步通过都会完结申请。
	advance := request.Result == "approved" && current+1 < len(steps)
	sequence, err := procstore.ReadApplicationEventSequence(tx, appID)
	if err != nil {
		return domaincmd.DecisionResult{}, err
	}
	count := uint64(1)
	if advance {
		count = 2
	}
	if sequence > domaincmd.MaxSafeInteger-count {
		return domaincmd.DecisionResult{}, reject("INVALID_STATE", "事件序号已达上限")
	}
	now := s.now().UTC().Truncate(time.Microsecond)
	update := procstore.CompleteDecisionTask(tx, request.Result, request.Opinion, now, session.User.Name, taskID, appID, session.User.ID)
	if update.Error != nil {
		return domaincmd.DecisionResult{}, update.Error
	}
	if update.RowsAffected != 1 {
		return domaincmd.DecisionResult{}, svcshared.ErrDecisionRows("task")
	}
	status := request.Result
	var nextTaskID *string
	var completedAt *time.Time
	if advance {
		status = "pending"
		next := steps[current+1]
		// 推进时使用提交快照中的审批人。
		id, err := CreateStepTask(tx, appID, next.StepID, next.ApproverID, now)
		if err != nil {
			return domaincmd.DecisionResult{}, err
		}
		nextTaskID = &id
		// 申请更新带 revision 条件，行数不为 1 说明期间被并发改动。
		update = procstore.AdvanceExecutionApplication(tx, appID, revision, now)
	} else {
		completedAt = &now
		update = procstore.CompleteDecisionApplication(tx, status, now, now, appID, revision)
	}
	if update.Error != nil {
		return domaincmd.DecisionResult{}, update.Error
	}
	if update.RowsAffected != 1 {
		return domaincmd.DecisionResult{}, svcshared.ErrDecisionRows("application")
	}
	eventType := ""
	if !advance {
		eventType = "application." + request.Result
	}
	// 决定事件与激活事件使用连续的事件序号，保证事件流可按 sequence 顺序重放。
	if err = history.AppendExecutionEvent(tx, appID, sequence+1, taskID, request.Result, eventType, applicantID, session.User, generation, request.OperationID, request.Opinion, now); err != nil {
		return domaincmd.DecisionResult{}, err
	}
	if advance {
		next := steps[current+1]
		if err = history.AppendExecutionEvent(tx, appID, sequence+2, *nextTaskID, "taskActivated", "task.activated", next.ApproverID, session.User, generation, request.OperationID, nil, now); err != nil {
			return domaincmd.DecisionResult{}, err
		}
	}
	result := domaincmd.DecisionResult{StepID: step.StepID, TaskID: taskID, ApplicationID: appID, ApplicationRevision: revision + 1, Result: request.Result, ApplicationStatus: status, CompletedAt: now, ApplicationCompletedAt: completedAt, NextTaskID: nextTaskID, OperationStatus: "succeeded"}
	if _, err = operationrecord.PersistSuccess(tx, generation, session.User.ID, request.OperationID, 200, result, now); err != nil {
		return domaincmd.DecisionResult{}, err
	}
	if err = tx.Commit().Error; err != nil {
		return domaincmd.DecisionResult{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, request.OperationID, "")
	}
	return result, nil
}

// CreateStepTask inserts the task for a captured step in the caller's transaction.
func CreateStepTask(tx *gorm.DB, applicationID, stepID, approverID string, now time.Time) (string, error) {
	id, err := identifier.NewV4()
	if err != nil {
		return "", err
	}
	if err = procstore.InsertExecutionTask(tx, id, applicationID, stepID, approverID, now).Error; err != nil {
		return "", err
	}
	return id, nil
}

// rejectDecision 把业务拒绝写成可见的操作终态；调用方负责随后的提交与错误返回。
//
//flowline:error-forward ServiceError|code|rejectDecision calls
func (s *ApprovalService) rejectDecision(tx *gorm.DB, generation, userID, operationID, code, message string, status int, fields []draftvalues.FieldError) error {
	e := svcshared.ServiceError(code, message, status, false, operationID, "pending")
	e.FieldErrors = fields
	return operationrecord.PersistRejection(tx, generation, userID, operationID, e, s.now())
}
