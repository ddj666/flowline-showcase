// operation_results.go 校验成功操作记录的结果 JSON 与持久化业务事实一致：
// 提交操作对上申请/快照/任务/事件，决定操作再对任务结果、申请终态与下一步激活。
// 关键不变量：只读比对、不修改数据；发现里只输出操作 ID 与固定文案，不泄露业务值；
// 时间统一转 UTC 后按瞬刻比较，避免时区表示差异造成误报。
package consistency

import (
	"database/sql"
	"encoding/json"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/model"
	"gorm.io/gorm"
)

// operationResultRecord 是操作行中校验所需的字段子集。
type operationResultRecord struct {
	operationID, action, targetID, generation, userID string
	result                                            []byte
}

// submitOperationResult 是提交操作结果 JSON 中参与校验的字段。
type submitOperationResult struct {
	ApplicationID  string `json:"applicationId"`
	TaskID         string `json:"taskId"`
	Status         string `json:"status"`
	SubmittedAt    string `json:"submittedAt"`
	OperationState string `json:"operationStatus"`
}

// decisionOperationResult 是决定操作结果 JSON 中参与校验的字段。
type decisionOperationResult struct {
	StepID                 string  `json:"stepId"`
	NextTaskID             *string `json:"nextTaskId"`
	ApplicationCompletedAt *string `json:"applicationCompletedAt"`
	TaskID                 string  `json:"taskId"`
	ApplicationID          string  `json:"applicationId"`
	Result                 string  `json:"result"`
	ApplicationState       string  `json:"applicationStatus"`
	CompletedAt            string  `json:"completedAt"`
	OperationState         string  `json:"operationStatus"`
}

// collectOperationResults checks result JSON against durable facts without
// returning any user supplied or procurement field values in findings.
func collectOperationResults(q *gorm.DB, report *Report) error {
	type operationProjection struct {
		OperationID, Action, TargetID, Generation, UserID string
		Result                                            []byte
	}
	var stored []operationProjection
	// 只取 succeeded 的提交/决定操作；其它动作由同一文件中的 SQL 审计覆盖。
	err := q.Model(&model.OperationRecord{}).Select("operation_id,action,COALESCE(target_id,'') AS target_id,generation,user_id,result").Where("status=? AND action IN ?", "succeeded", []string{"submitApplication", "decideTask"}).Find(&stored).Error
	if err != nil {
		return err
	}
	records := make([]operationResultRecord, 0, len(stored))
	for _, row := range stored {
		records = append(records, operationResultRecord{operationID: row.OperationID, action: row.Action, targetID: row.TargetID, generation: row.Generation, userID: row.UserID, result: row.Result})
	}
	for _, record := range records {
		valid := false
		if record.action == "submitApplication" {
			valid, err = validateSubmitOperationResult(q, record)
		} else {
			valid, err = validateDecisionOperationResult(q, record)
		}
		if err != nil {
			return err
		}
		if !valid {
			report.Findings = append(report.Findings, Finding{
				CheckID: "operation-result-facts", ResourceID: record.operationID,
				Code: "OPERATION_RESULT_MISMATCH", Reason: "Successful operation result disagrees with its durable business facts.", Count: 1,
			})
			report.ErrorCount++
		}
	}
	return nil
}

// validateSubmitOperationResult 校验提交结果中的申请、任务、快照与提交事件
// 指向同一业务事实，且时间戳完全一致。
func validateSubmitOperationResult(q *gorm.DB, record operationResultRecord) (bool, error) {
	result, ok := parseSubmitOperationResult(record.result)
	if !ok {
		return false, nil
	}
	resultTime, err := time.Parse(time.RFC3339Nano, result.SubmittedAt)
	if err != nil || record.targetID != result.ApplicationID {
		return false, nil
	}
	var appID, appStatus string
	var appSubmitted, snapshotSubmitted, taskCreated, eventAt sql.NullTime
	var snapshotAppID, taskID, taskAppID, eventID sql.NullString
	err = q.Model(&model.ApplicationRecord{}).Table("applications AS a").Select("a.id,a.status,a.submitted_at,s.application_id,s.submitted_at,t.id,t.application_id,t.created_at,e.id,e.occurred_at").Joins("LEFT JOIN submission_snapshots s ON s.application_id=a.id").Joins("LEFT JOIN approval_tasks t ON t.application_id=a.id AND t.id=?", result.TaskID).Joins("LEFT JOIN application_events e ON e.application_id=a.id AND e.kind='submitted' AND e.task_id=t.id AND e.operation_generation=? AND e.operation_user_id=? AND e.operation_id=?", record.generation, record.userID, record.operationID).Where("a.id=?", result.ApplicationID).Row().Scan(&appID, &appStatus, &appSubmitted, &snapshotAppID, &snapshotSubmitted, &taskID, &taskAppID, &taskCreated, &eventID, &eventAt)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return appID == result.ApplicationID && (appStatus == "pending" || appStatus == "approved" || appStatus == "rejected") && appSubmitted.Valid && sameInstant(resultTime, appSubmitted.Time) && snapshotAppID.Valid && snapshotAppID.String == appID && snapshotSubmitted.Valid && sameInstant(resultTime, snapshotSubmitted.Time) && taskID.Valid && taskID.String == result.TaskID && taskAppID.Valid && taskAppID.String == appID && taskCreated.Valid && sameInstant(resultTime, taskCreated.Time) && eventID.Valid && eventAt.Valid && sameInstant(resultTime, eventAt.Time), nil
}

// parseSubmitOperationResult 解析提交结果并做基本形状校验，失败即视为结果不合法。
func parseSubmitOperationResult(raw []byte) (submitOperationResult, bool) {
	var result submitOperationResult
	if err := json.Unmarshal(raw, &result); err != nil || result.ApplicationID == "" || result.TaskID == "" || result.Status != "pending" || result.OperationState != "succeeded" {
		return submitOperationResult{}, false
	}
	if _, err := time.Parse(time.RFC3339Nano, result.SubmittedAt); err != nil {
		return submitOperationResult{}, false
	}
	return result, true
}

// parseDecisionOperationResult 允许「通过但仍有下一步」的 pending 应用状态。
func parseDecisionOperationResult(raw []byte) (decisionOperationResult, bool) {
	var result decisionOperationResult
	if err := json.Unmarshal(raw, &result); err != nil || result.TaskID == "" || result.ApplicationID == "" || result.OperationState != "succeeded" || (result.Result != "approved" && result.Result != "rejected") || (result.ApplicationState != result.Result && !(result.StepID != "" && result.Result == "approved" && result.ApplicationState == "pending")) {
		return decisionOperationResult{}, false
	}
	if _, err := time.Parse(time.RFC3339Nano, result.CompletedAt); err != nil {
		return decisionOperationResult{}, false
	}
	return result, true
}

// sameInstant 把两侧时间转 UTC 后比较瞬刻，忽略时区表示差异。
func sameInstant(left, right time.Time) bool {
	return left.UTC().Equal(right.UTC())
}

// validateDecisionOperationResult 核对审批回执与已完成的任务、事件、申请及后续步骤。
func validateDecisionOperationResult(q *gorm.DB, record operationResultRecord) (bool, error) {
	result, ok := parseDecisionOperationResult(record.result)
	if !ok {
		return false, nil
	}
	// 已保存回执可能以申请或任务为目标，任务始终与审批事件交叉核对。
	if record.targetID != result.TaskID && record.targetID != result.ApplicationID {
		return false, nil
	}
	completedAt, err := time.Parse(time.RFC3339Nano, result.CompletedAt)
	if err != nil {
		return false, nil
	}
	var appID, stepID, approverID, taskResult, appStatus string
	var taskCompleted time.Time
	var appCompleted *time.Time
	var order, last sql.NullInt64
	err = q.Model(&model.ApprovalTaskRecord{}).Table("approval_tasks AS t").Select(`t.application_id,t.node_id,t.approver_id,t.result,t.completed_at,a.status,a.completed_at,s.step_order,(SELECT MAX(p.step_order) FROM application_step_snapshots p WHERE p.application_id=t.application_id)`).
		Joins("JOIN applications a ON a.id=t.application_id").
		Joins("LEFT JOIN application_step_snapshots s ON s.application_id=t.application_id AND s.step_id=t.node_id").
		Joins("JOIN application_events e ON e.task_id=t.id AND e.application_id=t.application_id AND e.kind=t.result AND e.operation_generation=? AND e.operation_user_id=? AND e.operation_id=? AND e.occurred_at=t.completed_at", record.generation, record.userID, record.operationID).
		Where("t.id=? AND t.status=?", result.TaskID, "done").Row().Scan(&appID, &stepID, &approverID, &taskResult, &taskCompleted, &appStatus, &appCompleted, &order, &last)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if appID != result.ApplicationID || taskResult != result.Result || !taskCompleted.Equal(completedAt) {
		return false, nil
	}
	// 旧回执只描述最终决定，按申请的终态和完成时间核对。
	if result.StepID == "" {
		return appStatus == result.ApplicationState && appCompleted != nil && appCompleted.Equal(completedAt), nil
	}
	if stepID != result.StepID || approverID != record.userID || !order.Valid || !last.Valid {
		return false, nil
	}
	if result.ApplicationState == "pending" {
		// 通过且非末步：必须有下一步任务，且其激活事件与本次决定属于同一操作。
		if result.Result != "approved" || result.NextTaskID == nil || result.ApplicationCompletedAt != nil || order.Int64 >= last.Int64 {
			return false, nil
		}
		var count int64
		err = q.Model(&model.ApprovalTaskRecord{}).Table("approval_tasks AS t").
			Joins("JOIN application_step_snapshots s ON s.application_id=t.application_id AND s.step_id=t.node_id").
			Joins("JOIN application_events e ON e.task_id=t.id AND e.application_id=t.application_id AND e.kind='taskActivated' AND e.occurred_at=t.created_at").
			Where("t.id=? AND t.application_id=? AND s.step_order=? AND t.created_at=? AND e.operation_generation=? AND e.operation_user_id=? AND e.operation_id=?", *result.NextTaskID, appID, order.Int64+1, completedAt, record.generation, record.userID, record.operationID).Count(&count).Error
		return count == 1, err
	}
	if result.NextTaskID != nil || result.ApplicationCompletedAt == nil || appCompleted == nil || appStatus != result.Result || (result.Result == "approved" && order.Int64 != last.Int64) {
		return false, nil
	}
	applicationTime, err := time.Parse(time.RFC3339Nano, *result.ApplicationCompletedAt)
	return err == nil && applicationTime.Equal(completedAt) && appCompleted.Equal(completedAt), nil
}
