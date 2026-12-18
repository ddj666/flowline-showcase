package store

import (
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 以下方法使用调用方事务，不自行提交或改变锁顺序。
// ReadTaskApplicationID 返回任务所属的申请 ID。
func ReadTaskApplicationID(db *gorm.DB, taskID string) (string, error) {
	record, err := readTaskFields(db, taskID, "application_id", false)
	return record.ApplicationID, err
}

// ReadDecisionTaskAssignment 读取任务的申请与审批人，用于决定前的权限判定。
func ReadDecisionTaskAssignment(db *gorm.DB, taskID string) (model.ApprovalTaskRecord, error) {
	return readTaskFields(db, taskID, "application_id,approver_id", false)
}

// LockDecisionApplication 以 UPDATE 行锁读取申请的 status/revision/applicant_id。
func LockDecisionApplication(db *gorm.DB, applicationID string) (model.ApplicationRecord, error) {
	return readApplicationFields(db, applicationID, "status,revision,applicant_id", true)
}

// LockDecisionTask 以 UPDATE 行锁读取任务的归属与状态。
func LockDecisionTask(db *gorm.DB, taskID string) (model.ApprovalTaskRecord, error) {
	return readTaskFields(db, taskID, "application_id,approver_id,status", true)
}

// ReadTaskState reads the assignment and status without changing the caller's lock order.
func ReadTaskState(db *gorm.DB, taskID string) (model.ApprovalTaskRecord, error) {
	return readTaskFields(db, taskID, "application_id,approver_id,status", false)
}

func readTaskFields(db *gorm.DB, taskID, fields string, lock bool) (model.ApprovalTaskRecord, error) {
	var record model.ApprovalTaskRecord
	query := db.Model(&model.ApprovalTaskRecord{}).Select(fields).Where("id=?", taskID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	err := query.Take(&record).Error
	return record, database.RecordReadError(err)
}

// CompleteDecisionTask 仅在任务仍为 todo 且归属匹配时置为 done，
// 调用方必须检查影响行数来判断是否被并发抢先。
func CompleteDecisionTask(db *gorm.DB, result string, opinion *string, now time.Time, actorName, taskID, applicationID, approverID string) *gorm.DB {
	// WHERE 同时限定 status='todo'：并发决定时只有一方能更新成功，另一方影响行数为 0。
	return db.Model(&model.ApprovalTaskRecord{}).Where("id=? AND application_id=? AND approver_id=? AND status='todo'", taskID, applicationID, approverID).UpdateColumns(map[string]any{
		"status": "done", "result": result, "opinion": opinion, "completed_at": now, "actor_name_snapshot": actorName,
	})
}

// CompleteDecisionApplication 仅在申请仍为 pending 且 revision 匹配时完结申请，
// 并以 revision+1 作为新的乐观锁版本。
func CompleteDecisionApplication(db *gorm.DB, result string, completedAt, updatedAt time.Time, applicationID string, revision uint64) *gorm.DB {
	return db.Model(&model.ApplicationRecord{}).Where("id=? AND status='pending' AND revision=?", applicationID, revision).UpdateColumns(map[string]any{
		"status": result, "completed_at": completedAt, "revision": NextApplicationRevision(), "updated_at": updatedAt,
	})
}

// 任务读取使用调用方事务，不自行提交。
// ReadApplicationTasks 按创建时间读取某申请的全部任务。
func ReadApplicationTasks(db *gorm.DB, applicationID string) ([]model.ApprovalTaskRecord, error) {
	var records []model.ApprovalTaskRecord
	err := db.Model(&model.ApprovalTaskRecord{}).Select("id,application_id,approver_id,status,result,opinion,created_at,completed_at").Where("application_id=?", applicationID).Order("created_at,id").Find(&records).Error
	return records, err
}

// 只有关键词会引用申请人、标题及快照步骤名称，普通任务读取不需要连接这些表。
func taskListBase(db *gorm.DB, keywordSearch bool) *gorm.DB {
	query := db.Model(&model.ApprovalTaskRecord{}).Table("approval_tasks t")
	if !keywordSearch {
		return query
	}
	return query.Joins("JOIN applications a ON a.id=t.application_id").Joins("JOIN users u ON u.id=a.applicant_id").Joins("LEFT JOIN submission_snapshots ss ON ss.application_id=a.id")
}

// 审批事实使用调用方事务；预览不加锁，提交按原位置加SHARE锁。
// ReadApprovalPerson 读取审批人事实（含各类 revision）；locking=true 时加 SHARE 锁，
// 保证提交期间人员状态与 revision 不被修改。
func ReadApprovalPerson(db *gorm.DB, locking bool, userID string) (model.UserRecord, error) {
	var record model.UserRecord
	query := db.Model(&model.UserRecord{}).Select("id,name,department,active,is_applicant,is_approver,manager_id,profile_revision,auth_revision,manager_relation_revision").Where("id=?", userID)
	if locking {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	err := query.Take(&record).Error
	return record, database.RecordReadError(err)
}

// ReadExecutionSteps 读取申请的执行步骤快照，并左连接当前任务与用户状态，
// 结果按 step_order 升序，供详情展示与顺序推进校验使用。
func ReadExecutionSteps(db *gorm.DB, id string) ([]ExecutionStep, error) {
	return readExecutionSteps(db, "s.application_id=?", id)
}

func ReadExecutionStepsByApplication(db *gorm.DB, ids []string) (map[string][]ExecutionStep, error) {
	steps, err := readExecutionSteps(db, "s.application_id IN ?", ids)
	if err != nil {
		return nil, err
	}
	grouped := make(map[string][]ExecutionStep, len(ids))
	for _, step := range steps {
		grouped[step.ApplicationID] = append(grouped[step.ApplicationID], step)
	}
	return grouped, nil
}

func readExecutionSteps(db *gorm.DB, predicate string, value any) ([]ExecutionStep, error) {
	// 左连接任务与用户：尚未推进到的步骤 task_id 为空；账号不存在时 active 视为 0（不可用）。
	result := make([]ExecutionStep, 0)
	err := db.Model(&model.ApplicationStepRecord{}).Table("application_step_snapshots s").Select(`s.application_id,s.step_id,s.step_order,
s.step_name_snapshot AS name,s.step_description_snapshot AS description,s.assignee_rule,s.configured_user_id,
s.approver_id,s.approver_name_snapshot AS approver_name,s.approver_department_snapshot AS approver_department,
t.id AS task_id,t.status AS task_status,t.result,t.opinion,t.created_at,t.completed_at,
COALESCE(u.active,0) AS active,COALESCE(u.is_approver,0) AS is_approver`).
		Joins("LEFT JOIN approval_tasks t ON t.application_id=s.application_id AND t.node_id=s.step_id").
		Joins("LEFT JOIN users u ON u.id=s.approver_id").Where(predicate, value).Order("s.application_id,s.step_order").Find(&result).Error
	return result, err
}

// ReadExecutionSnapshotFormat 返回提交快照的 schemaVersion，用于判断读取端是否兼容。
func ReadExecutionSnapshotFormat(db *gorm.DB, id string) (int, error) {
	var record model.SubmissionSnapshotRecord
	err := db.Model(&model.SubmissionSnapshotRecord{}).Select("schema_version").Where("application_id=?", id).Take(&record).Error
	return record.SchemaVersion, database.RecordReadError(err)
}

// InsertExecutionSnapshot 写入 schemaVersion=2 的提交快照；payload 落库后不可再修改。
func InsertExecutionSnapshot(db *gorm.DB, id string, now time.Time, flowID, versionID string, amount int64, payload []byte) *gorm.DB {
	return db.Model(&model.SubmissionSnapshotRecord{}).Create(map[string]any{"application_id": id, "schema_version": 2, "submitted_at": now, "flow_id": flowID, "version_id": versionID, "approver_id": nil, "amount_cents": amount, "payload": payload})
}

// InsertExecutionStep 写入一步执行快照，order 由调用方按审批顺序给 1..n。
func InsertExecutionStep(db *gorm.DB, applicationID string, s ExecutionStep) *gorm.DB {
	return db.Model(&model.ApplicationStepRecord{}).Create(map[string]any{"application_id": applicationID, "step_id": s.StepID, "step_order": s.Order, "step_name_snapshot": s.Name, "step_description_snapshot": s.Description, "assignee_rule": s.AssigneeRule, "configured_user_id": s.ConfiguredUserID, "approver_id": s.ApproverID, "approver_name_snapshot": s.ApproverName, "approver_department_snapshot": s.ApproverDepartment, "origin": "native"})
}

// InsertExecutionTask 为指定步骤创建 todo 任务；同一申请同一时刻只应有一个激活任务。
func InsertExecutionTask(db *gorm.DB, id, appID, stepID, approverID string, now time.Time) *gorm.DB {
	return db.Model(&model.ApprovalTaskRecord{}).Create(map[string]any{"id": id, "application_id": appID, "node_id": stepID, "approver_id": approverID, "status": "todo", "result": nil, "opinion": nil, "created_at": now, "completed_at": nil, "actor_name_snapshot": nil})
}

// AdvanceExecutionApplication 以 revision 为条件递增申请修订号并保持 pending，
// 影响行数不为 1 说明被并发修改。
func AdvanceExecutionApplication(db *gorm.DB, id string, revision uint64, now time.Time) *gorm.DB {
	return db.Model(&model.ApplicationRecord{}).Where("id=? AND revision=? AND status='pending'", id, revision).UpdateColumns(map[string]any{"revision": revision + 1, "updated_at": now})
}

// ReadTaskStepMetadata 批量读取任务对应的步骤快照元数据；缺少快照的任务会被过滤掉，
// 调用方据返回数量校验完整性。
func ReadTaskStepMetadata(db *gorm.DB, ids []string) ([]TaskStepMetadata, error) {
	rows := make([]TaskStepMetadata, 0, len(ids))
	query := db.Model(&model.ApprovalTaskRecord{}).Table("approval_tasks t").Where("t.id IN ?", ids)
	query = query.Joins("JOIN application_step_snapshots s ON s.application_id=t.application_id AND s.step_id=t.node_id").
		Select("t.id,s.step_id,s.step_order,s.step_name_snapshot AS step_name")
	err := query.Find(&rows).Error
	return rows, err
}

type ExecutionStep struct {
	ApplicationID      string
	StepID             string
	Order              int `gorm:"column:step_order"`
	Name               *string
	Description        *string
	AssigneeRule       string
	ConfiguredUserID   *string
	ApproverID         string
	ApproverName       string
	ApproverDepartment string
	TaskID             *string
	TaskStatus         *string
	Result             *string
	Opinion            *string
	CreatedAt          *time.Time
	CompletedAt        *time.Time
	Active             bool
	IsApprover         bool
}

type TaskStepMetadata struct {
	ID        string
	StepID    string
	StepOrder int
	StepName  *string
}

// TaskListPredicate 构造待办/已办列表的过滤条件；关键词搜索会按步骤名匹配快照。
func TaskListPredicate(ownerID string, f readmodel.TaskFilter, dateCol string, start, end *time.Time) (string, []any) {
	where := []string{"t.approver_id=?", "t.status=?"}
	args := []any{ownerID, f.Tab}
	if f.Keyword != "" {
		like := "%" + database.EscapedLike(f.Keyword) + "%"
		where = append(where, "(a.application_no LIKE ? ESCAPE '!' OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.values.title')),a.title,'') LIKE ? ESCAPE '!' OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.name')),u.name) LIKE ? ESCAPE '!' OR CONVERT(t.id USING utf8mb4) COLLATE utf8mb4_bin LIKE ? ESCAPE '!' OR CONVERT(a.id USING utf8mb4) COLLATE utf8mb4_bin LIKE ? ESCAPE '!' OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,REPLACE(JSON_UNQUOTE(JSON_SEARCH(ss.payload,'one',t.node_id,NULL,'$.steps[*].stepId')),'.stepId','.name'))),'直属主管审批') LIKE ? ESCAPE '!')")
		args = append(args, like, like, like, like, like, like)
	}
	if f.Result != "" {
		where = append(where, "t.result=?")
		args = append(args, f.Result)
	}
	if x, y := database.TimeFilter(dateCol, start, end); x != "" {
		where = append(where, x)
		args = append(args, y...)
	}
	clause := strings.Join(where, " AND ")
	return clause, args
}

// TaskDateColumn 依据页签选择排序列：已办按完成时间，待办按创建时间。
func TaskDateColumn(tab string) string {
	if tab == "done" {
		return "t.completed_at"
	}
	return "t.created_at"
}

// TaskListCount 返回当前任务页签下的总数；keywordSearch 决定是否需要连接申请人相关表。
func TaskListCount(tx *gorm.DB, clause string, args []any, total *int64, keywordSearch bool) *gorm.DB {
	return taskListBase(tx, keywordSearch).Where(clause, args...).Count(total)
}

// ReadTaskList 分页读取任务列表：待办按创建时间正序（先到先处理），已办按完成时间倒序。
func ReadTaskList(tx *gorm.DB, clause string, args []any, dateCol string, size, page int, keywordSearch bool) ([]model.ApprovalTaskRecord, error) {
	var records []model.ApprovalTaskRecord
	order := dateCol + " DESC,t.id ASC"
	if dateCol == "t.created_at" {
		order = dateCol + " ASC,t.id ASC"
	}
	err := taskListBase(tx, keywordSearch).Select("t.id,t.application_id,t.approver_id,t.status,t.result,t.opinion,t.created_at,t.completed_at").Where(clause, args...).Order(order).Limit(size).Offset((page - 1) * size).Find(&records).Error
	return records, err
}

func CountApproverTasks(db *gorm.DB, userID, status string) (int64, error) {
	var total int64
	err := db.Model(&model.ApprovalTaskRecord{}).Where("approver_id=? AND status=?", userID, status).Count(&total).Error
	return total, err
}
