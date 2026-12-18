package seed

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"time"

	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

// applicationSpec 描述一条样例申请的状态、相对创建时间与是否由驳回复制而来。
type applicationSpec struct {
	key, title, status, decision string
	createdOffset                time.Duration
	copied                       bool
}

// seedApplication 写入一条样例申请及其行项目、快照、任务、事件、操作与通知。
func seedApplication(tx *gorm.DB, now time.Time, needDate, generation, versionID, flowID, applicantID, applicantName, managerID, managerName string, spec applicationSpec, sourceID string) (string, error) {
	applicationID, err := newUUID()
	if err != nil {
		return "", err
	}
	lineID, err := newUUID()
	if err != nil {
		return "", err
	}
	createOperationID, err := newUUID()
	if err != nil {
		return "", err
	}
	createEventID, err := newUUID()
	if err != nil {
		return "", err
	}
	// 时间线固定：创建 → +1h 提交 → +1h 决定，保证事件顺序与耗时展示稳定。
	createdAt := now.Add(spec.createdOffset)
	submittedAt := createdAt.Add(time.Hour)
	updatedAt := submittedAt
	var completedAt any
	var amount any
	revision := 0
	if spec.status != "draft" {
		amount = int64(12500)
		revision = 1
	}
	if spec.decision != "" {
		completedAt = submittedAt.Add(time.Hour)
		updatedAt = completedAt.(time.Time)
		revision = 2
	}
	if sourceID == "" {
		sourceID = ""
	}
	var sourceValue any
	if sourceID != "" {
		sourceValue = sourceID
	}
	result := tx.Model(&model.ApplicationRecord{}).Create(map[string]any{"id": applicationID, "application_no": nil, "applicant_id": applicantID, "status": spec.status, "revision": revision, "title": spec.title, "purpose": "验收用固定采购样例", "need_date": needDate, "remarks": nil, "amount_cents": amount, "source_application_id": sourceValue, "created_at": createdAt, "updated_at": updatedAt, "submitted_at": nullableTime(spec.status != "draft", submittedAt), "completed_at": completedAt})
	err = result.Error
	if err != nil {
		return "", errors.New("sample application seed failed")
	}
	applicationNo, err := procstore.AssignApplicationNumber(tx, applicationID, createdAt)
	if err != nil {
		return "", errors.New("sample application number assignment failed")
	}
	var lineQuantity, linePrice any
	var lineName any
	if spec.status == "draft" {
		lineName = spec.title
	} else {
		lineName, lineQuantity, linePrice = "演示办公用品", 1, 12500
	}
	if err := tx.Model(&model.ApplicationLineRecord{}).Create(map[string]any{"application_id": applicationID, "line_id": lineID, "sort_order": 1, "name": lineName, "spec": nil, "unit": nullableString(spec.status != "draft", "件"), "quantity": lineQuantity, "unit_price_cents": linePrice}).Error; err != nil {
		return "", errors.New("sample application line seed failed")
	}
	createResult, _ := json.Marshal(map[string]any{"applicationId": applicationID, "applicationNo": applicationNo, "revision": 0, "status": "draft", "operationStatus": "succeeded"})
	if err := insertOperation(tx, generation, applicantID, createOperationID, "createDraft", applicationID, createResult, 201, createdAt, spec.key+"-create"); err != nil {
		return "", err
	}
	// 事件序号约定：1 = 创建/复制、2 = 提交、3 = 激活、4 = 决定，查询与审计都依赖该顺序。
	eventKind, sourceEvent := "created", any(nil)
	if spec.copied {
		eventKind, sourceEvent = "copied", sourceID
	}
	if err := tx.Model(&model.ApplicationEventRecord{}).Create(map[string]any{"id": createEventID, "application_id": applicationID, "sequence": 1, "kind": eventKind, "actor_id": applicantID, "actor_name_snapshot": applicantName, "task_id": nil, "source_application_id": sourceEvent, "operation_generation": generation, "operation_user_id": applicantID, "operation_id": createOperationID, "opinion": nil, "occurred_at": createdAt}).Error; err != nil {
		return "", errors.New("sample creation event seed failed")
	}
	if spec.status == "draft" {
		return applicationID, nil
	}

	taskID, err := newUUID()
	if err != nil {
		return "", err
	}
	submitOperationID, err := newUUID()
	if err != nil {
		return "", err
	}
	submitEventID, err := newUUID()
	if err != nil {
		return "", err
	}
	taskStatus := "todo"
	var taskResult, opinion, actorSnapshot any
	if spec.decision != "" {
		taskStatus, taskResult, actorSnapshot = "done", spec.decision, managerName
		if spec.decision == "rejected" {
			opinion = "采购信息需要补充。"
		}
	}
	if err := insertSubmissionSnapshot(tx, applicationID, applicationNo, submittedAt, flowID, versionID, applicantID, applicantName, managerID, managerName, spec.title, needDate, lineID); err != nil {
		return "", err
	}
	stepID := sequentialStepID
	if err := tx.Model(&model.ApprovalTaskRecord{}).Create(map[string]any{"id": taskID, "application_id": applicationID, "node_id": stepID, "approver_id": managerID, "status": taskStatus, "result": taskResult, "opinion": opinion, "created_at": submittedAt, "completed_at": completedAt, "actor_name_snapshot": actorSnapshot}).Error; err != nil {
		return "", errors.New("sample approval task seed failed")
	}
	submitFields := map[string]any{"applicationId": applicationID, "applicationNo": applicationNo, "revision": 1, "status": "pending", "taskId": taskID, "submittedAt": submittedAt.Format(time.RFC3339Nano), "operationStatus": "succeeded"}
	submitResult, _ := json.Marshal(submitFields)
	if err := insertOperation(tx, generation, applicantID, submitOperationID, "submitApplication", applicationID, submitResult, 200, submittedAt, spec.key+"-submit"); err != nil {
		return "", err
	}
	if err := tx.Model(&model.ApplicationEventRecord{}).Create(map[string]any{"id": submitEventID, "application_id": applicationID, "sequence": 2, "kind": "submitted", "actor_id": applicantID, "actor_name_snapshot": applicantName, "task_id": taskID, "source_application_id": nil, "operation_generation": generation, "operation_user_id": applicantID, "operation_id": submitOperationID, "opinion": nil, "occurred_at": submittedAt}).Error; err != nil {
		return "", errors.New("sample submission event seed failed")
	}
	if err := seedActivation(tx, applicationID, taskID, managerID, applicantID, applicantName, generation, submitOperationID, submittedAt); err != nil {
		return "", err
	}
	if spec.decision == "" {
		return applicationID, nil
	}
	decisionAt := completedAt.(time.Time)
	decisionOperationID, err := newUUID()
	if err != nil {
		return "", err
	}
	decisionEventID, err := newUUID()
	if err != nil {
		return "", err
	}
	decisionFields := map[string]any{"taskId": taskID, "applicationId": applicationID, "result": spec.decision, "applicationStatus": spec.decision, "completedAt": decisionAt.Format(time.RFC3339Nano), "operationStatus": "succeeded"}
	decisionFields["stepId"] = sequentialStepID
	decisionFields["applicationRevision"] = revision
	decisionFields["applicationCompletedAt"] = decisionAt.Format(time.RFC3339Nano)
	decisionFields["nextTaskId"] = nil
	decisionResult, _ := json.Marshal(decisionFields)
	if err := insertOperation(tx, generation, managerID, decisionOperationID, "decideTask", taskID, decisionResult, 200, decisionAt, spec.key+"-decision"); err != nil {
		return "", err
	}
	// 决定事件固定为序号 4：此前依次是创建(1)、提交(2)、激活(3)。
	decisionSequence := 4
	if err := tx.Model(&model.ApplicationEventRecord{}).Create(map[string]any{"id": decisionEventID, "application_id": applicationID, "sequence": decisionSequence, "kind": spec.decision, "actor_id": managerID, "actor_name_snapshot": managerName, "task_id": taskID, "source_application_id": nil, "operation_generation": generation, "operation_user_id": managerID, "operation_id": decisionOperationID, "opinion": opinion, "occurred_at": decisionAt}).Error; err != nil {
		return "", errors.New("sample decision event seed failed")
	}
	if err := seedNotification(tx, generation, applicationID, taskID, applicantID, decisionEventID, "application."+spec.decision, decisionAt); err != nil {
		return "", err
	}
	return applicationID, nil
}

// insertOperation 写入一条 succeeded 的样例操作记录，使操作结果校验与业务事实对得上。
func insertOperation(tx *gorm.DB, generation, userID, operationID, action, targetID string, result []byte, status int, at time.Time, purpose string) error {
	// 输入哈希由固定 purpose 派生：既不可预测业务内容，又能让同一 purpose 稳定复现。
	hash := sha256.Sum256([]byte(seedVersion + ":" + purpose + ":" + targetID))
	if err := tx.Model(&model.OperationRecord{}).Create(map[string]any{"generation": generation, "user_id": userID, "operation_id": operationID, "action": action, "target_id": targetID, "input_hash": hash[:], "write_contract": domaincmd.MultiFlowWriteContract, "status": "succeeded", "http_status": status, "result": result, "error": nil, "created_at": at, "updated_at": at}).Error; err != nil {
		return errors.New("sample operation seed failed")
	}
	return nil
}

// insertSubmissionSnapshot 写入当前顺序审批快照和唯一执行步骤。
func insertSubmissionSnapshot(tx *gorm.DB, applicationID, applicationNo string, submittedAt time.Time, flowID, versionID, applicantID, applicantName, managerID, managerName, title, needDate, lineID string) error {
	name, description := "主管审批", ""
	payload := map[string]any{
		"applicationNo": applicationNo,
		"submittedAt":   submittedAt.Format(time.RFC3339Nano),
		"applicant":     map[string]string{"id": applicantID, "name": applicantName, "department": "采购部"},
		"schemaVersion": 2,
		"flow":          map[string]any{"id": versionID, "flowId": flowID, "versionNo": 1, "name": "默认采购审批", "description": "", "assigneeRule": "sequential"},
		"steps":         []any{map[string]any{"stepId": sequentialStepID, "order": 1, "name": name, "description": description, "assigneeRule": workflow.DirectManager, "configuredUserId": nil, "approver": map[string]string{"id": managerID, "name": managerName, "department": "采购部"}}},
		"values":        map[string]any{"title": title, "purpose": "验收用固定采购样例", "needDate": needDate, "remarks": nil, "amount": "125.00", "lines": []any{map[string]any{"lineId": lineID, "name": "演示办公用品", "spec": nil, "unit": "件", "quantity": 1, "unitPrice": "125.00", "subtotal": "125.00"}}},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	if err = procstore.InsertExecutionSnapshot(tx, applicationID, submittedAt, flowID, versionID, 12500, raw).Error; err != nil {
		return err
	}
	return procstore.InsertExecutionStep(tx, applicationID, procstore.ExecutionStep{StepID: sequentialStepID, Order: 1, Name: &name, Description: &description, AssigneeRule: workflow.DirectManager, ApproverID: managerID, ApproverName: managerName, ApproverDepartment: "采购部"}).Error
}

// seedActivation 追加序号 3 的 taskActivated 事件，并写入对应的 outbox 通知。
func seedActivation(tx *gorm.DB, appID, taskID, recipientID, applicantID, applicantName, generation, operationID string, now time.Time) error {
	id, err := newUUID()
	if err != nil {
		return err
	}
	if err = procstore.InsertApplicationTaskEvent(tx, id, appID, 3, "taskActivated", applicantID, applicantName, taskID, generation, applicantID, operationID, nil, now).Error; err != nil {
		return err
	}
	return seedNotification(tx, generation, appID, taskID, recipientID, id, "task.activated", now)
}

// seedNotification 直接写一条 outbox 事件，模拟尚未投递的通知。
func seedNotification(tx *gorm.DB, generation, appID, taskID, recipientID, sourceID, eventType string, now time.Time) error {
	id, err := newUUID()
	if err != nil {
		return err
	}
	return mysqlrepo.EnqueueNotificationTx(tx, notification.Event{SchemaVersion: 2, EventID: id, Generation: generation, ApplicationID: appID, TaskID: taskID, RecipientID: recipientID, SourceApplicationEventID: sourceID, EventType: eventType, OccurredAt: now.UTC().Format("2006-01-02T15:04:05.000000Z")})
}
