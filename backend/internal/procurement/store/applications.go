package store

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 以下方法使用调用方事务，不自行提交。
// ReadApplicationDetailSummary 读取显示用摘要和鉴权用的当前申请人。
func ReadApplicationDetailSummary(db *gorm.DB, id string) (ApplicationDetailSummaryRecord, error) {
	var record ApplicationDetailSummaryRecord
	err := ApplicationListBase(db).Select(applicationSummaryProjection+",a.applicant_id AS current_owner_id").Where("a.id=?", id).Take(&record).Error
	return record, database.RecordReadError(err)
}

// ReadApplicationTaskOwners 返回该申请全部任务的审批人 ID。
func ReadApplicationTaskOwners(db *gorm.DB, id string) ([]string, error) {
	ids := make([]string, 0)
	err := db.Model(&applicationTaskOwnerRecord{}).Where("application_id=?", id).Pluck("approver_id", &ids).Error
	return ids, err
}

// ReadApplicationValues 读取申请表的用途、需求日期与备注字段。
func ReadApplicationValues(db *gorm.DB, id string) (model.ApplicationRecord, error) {
	var record model.ApplicationRecord
	err := db.Model(&model.ApplicationRecord{}).Select("purpose,need_date,remarks").Where("id=?", id).Take(&record).Error
	return record, database.RecordReadError(err)
}

// ReadApplicationLines 按 sort_order 读取申请行项目。
func ReadApplicationLines(db *gorm.DB, id string) ([]model.ApplicationLineRecord, error) {
	var records []model.ApplicationLineRecord
	err := applicationLines(db, id).Order("line_id").Find(&records).Error
	return records, err
}

func applicationLines(db *gorm.DB, id string) *gorm.DB {
	return db.Model(&model.ApplicationLineRecord{}).Select("line_id,name,spec,unit,quantity,unit_price_cents").
		Where("application_id=?", id).Order("sort_order")
}

// ReadApplicationSnapshotPayload 返回提交快照的原始 JSON；草稿没有快照时返回 ErrNoRows。
func ReadApplicationSnapshotPayload(db *gorm.DB, id string) ([]byte, error) {
	var record model.SubmissionSnapshotRecord
	err := db.Model(&model.SubmissionSnapshotRecord{}).Select("payload").Where("application_id=?", id).Take(&record).Error
	return record.Payload, database.RecordReadError(err)
}

// ReadApplicationEvents 按 sequence 升序读取申请的时间线事件。
func ReadApplicationEvents(db *gorm.DB, id string) ([]model.ApplicationEventRecord, error) {
	var records []model.ApplicationEventRecord
	err := db.Model(&model.ApplicationEventRecord{}).Select("sequence,kind,actor_name_snapshot,opinion,occurred_at,operation_id,source_application_id").Where("application_id=?", id).Order("sequence").Find(&records).Error
	return records, err
}

// ApplicationListBase 是列表查询的公共 FROM/JOIN：申请人用户表 + 可能存在的提交快照。
func ApplicationListBase(db *gorm.DB) *gorm.DB {
	return db.Model(&model.ApplicationRecord{}).Table("applications a").Joins("JOIN users u ON u.id=a.applicant_id").Joins("LEFT JOIN submission_snapshots ss ON ss.application_id=a.id")
}

// applicationSummaryProjection 是列表投影：优先取提交快照中的冻结值，
// 没有快照时回退到申请行与用户表，金额统一格式化为两位小数。
const applicationSummaryProjection = `a.id,a.application_no,
COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.id')),u.id) AS applicant_id,
COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.name')),u.name) AS applicant_name,
COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.department')),u.department) AS applicant_department,
a.status,a.revision,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.values.title')),a.title) AS title,
CASE WHEN ss.application_id IS NOT NULL THEN JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.values.amount')) WHEN a.amount_cents IS NULL THEN NULL ELSE CONCAT(FLOOR(a.amount_cents/100),'.',LPAD(MOD(a.amount_cents,100),2,'0')) END AS amount,
a.created_at,a.updated_at,a.submitted_at,a.completed_at`

// ID字段以ascii_bin存储。关键词允许中文，转换为utf8mb4_bin后比较并保留原大小写语义。
// ApplicationListPredicate 把过滤条件拼成参数化 WHERE；scope 决定可见范围，
// 组织范围永远排除草稿。返回的 clause 与 args 必须成对使用。
func ApplicationListPredicate(scope, ownerID string, f readmodel.ApplicationFilter, dateCol string, start, end *time.Time) (string, []any) {
	where := []string{"1=1"}
	args := []any{}
	// 本人范围按申请人过滤；草稿只有申请人自己可见，因此无需再重复状态条件。
	if scope == "mine" {
		where = append(where, "a.applicant_id=?")
		args = append(args, ownerID)
	}
	if scope == "organization" {
		where = append(where, "a.status <> 'draft'")
	}
	if f.Status != "" {
		where = append(where, "a.status=?")
		args = append(args, f.Status)
	}
	if f.Keyword != "" {
		like := "%" + database.EscapedLike(f.Keyword) + "%"
		where = append(where, "(CONVERT(a.id USING utf8mb4) COLLATE utf8mb4_bin LIKE ? ESCAPE '!' OR a.application_no LIKE ? ESCAPE '!' OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.values.title')),a.title,'') LIKE ? ESCAPE '!' OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.name')),u.name) LIKE ? ESCAPE '!')")
		args = append(args, like, like, like, like)
	}
	if f.Department != "" {
		where = append(where, "COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.department')),u.department)=?")
		args = append(args, f.Department)
	}
	if f.Decision != "" {
		where = append(where, "a.status=?")
		args = append(args, f.Decision)
	}
	if datestr, vals := database.TimeFilter(dateCol, start, end); datestr != "" {
		where = append(where, datestr)
		args = append(args, vals...)
	}
	clause := strings.Join(where, " AND ")
	return clause, args
}

// ApplicationDateColumn 把前端排序字段名映射为白名单列名，防止 SQL 注入。
func ApplicationDateColumn(field string) (string, bool) {
	v, ok := map[string]string{"createdAt": "a.created_at", "updatedAt": "a.updated_at", "submittedAt": "a.submitted_at"}[field]
	return v, ok
}

// 额外日期过滤只接受固定字段名，列名由仓储层白名单决定，调用方不拼接 SQL。
var applicationDateRangeColumns = map[string]string{"submittedAt": "a.submitted_at", "completedAt": "a.completed_at"}

// ApplicationDateRangeClause 生成提交或完成时间的半开区间附加条件，参数统一转 UTC。
func ApplicationDateRangeClause(field string, start, end *time.Time) (string, []any, bool) {
	column, ok := applicationDateRangeColumns[field]
	if !ok {
		return "", nil, false
	}
	clause, args := database.TimeFilter(column, start, end)
	if clause == "" {
		return "", nil, true
	}
	return " AND " + clause, args, true
}

// ApplicationListCount 返回当前过滤条件下的申请总数。
func ApplicationListCount(tx *gorm.DB, scope string, filter readmodel.ApplicationFilter, clause string, args []any, total *int64) *gorm.DB {
	if filter.Keyword == "" && filter.Department == "" {
		// 这些筛选只使用申请表。申请人外键和快照主键保证关联不会改变计数。
		return tx.Model(&model.ApplicationRecord{}).Table("applications a").Where(clause, args...).Count(total)
	}
	if scope != "organization" {
		return ApplicationListBase(tx).Where(clause, args...).Count(total)
	}
	return ApplicationListBase(tx).Where(clause, args...).Select(organizationApplicantJoinHint + "COUNT(*)").Find(total)
}

// ApplicationListRows 按排序列倒序分页读取申请摘要；dateCol 必须来自白名单映射。
func ApplicationListRows(tx *gorm.DB, scope string, filter readmodel.ApplicationFilter, clause string, args []any, dateCol string, size, page int) ([]ApplicationSummaryRecord, error) {
	var records []ApplicationSummaryRecord
	projection := applicationSummaryProjection
	if scope == "organization" {
		projection = organizationApplicantJoinHint + projection
	}
	// 不依赖快照的筛选先按索引取一页编号，避免逐条读取被 OFFSET 跳过的快照。
	if filter.Keyword == "" && filter.Department == "" {
		order := dateCol + " DESC,a.id DESC"
		ids := tx.Table("applications a").Select("a.id").Where(clause, args...).Order(order).Limit(size).Offset((page - 1) * size)
		err := ApplicationListBase(tx).Joins("JOIN (?) AS selected ON selected.id=a.id", ids).Select(projection).Order(order).Find(&records).Error
		return records, err
	}
	err := ApplicationListBase(tx).Select(projection).Where(clause, args...).Order(dateCol + " DESC,a.id DESC").Limit(size).Offset((page - 1) * size).Find(&records).Error
	return records, err
}

// 组织范围涉及大量已提交快照，使用申请人主键查找可避免哈希连接缓冲快照。
const organizationApplicantJoinHint = "/*+ NO_BNL(u) */ "

// ReadOrganizationApplicationDepartments 返回已提交申请在提交时所属的部门。
func ReadOrganizationApplicationDepartments(tx *gorm.DB) ([]string, error) {
	departments := []string{}
	const projection = organizationApplicantJoinHint + "DISTINCT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(ss.payload,'$.applicant.department')),u.department) AS department"
	err := ApplicationListBase(tx).Select(projection).Where("a.status <> 'draft'").Order("department").Pluck("department", &departments).Error
	return departments, err
}

// 一次读取本页选择与快照，版本和当前节点另行批量读取。
func ReadListSelections(db *gorm.DB, ids []string) ([]ListSelectionRecord, error) {
	rows := []ListSelectionRecord{}
	err := db.Model(&model.ApplicationRecord{}).Table("applications a").
		Joins("LEFT JOIN submission_snapshots ss ON ss.application_id=a.id").
		Joins("LEFT JOIN flows f ON f.id=a.selected_flow_id").
		Select("a.id,a.selected_flow_id,CASE WHEN a.status='draft' THEN f.latest_version_id ELSE ss.version_id END AS version_id,COALESCE(f.enabled,0) AS flow_enabled,ss.payload").
		Where("a.id IN ?", ids).Find(&rows).Error
	return rows, err
}

// ReadListCurrentNodes 批量读取 pending 申请当前激活步骤及与待办匹配的审批人快照。
func ReadListCurrentNodes(db *gorm.DB, ids []string) ([]ListCurrentNode, error) {
	rows := []ListCurrentNode{}
	if len(ids) == 0 {
		return rows, nil
	}
	err := db.Model(&model.ApprovalTaskRecord{}).Table("approval_tasks t").
		Joins("LEFT JOIN application_step_snapshots s ON s.application_id=t.application_id AND s.step_id=t.node_id").
		Select("t.application_id,t.approver_id,s.step_name_snapshot AS step_name,CASE WHEN s.approver_id=t.approver_id THEN s.approver_name_snapshot END AS approver_name").Where("t.application_id IN ? AND t.status='todo'", ids).Find(&rows).Error
	return rows, err
}

// ReadListApplicationSummaries 按 ID 批量读取申请摘要，供任务列表补齐申请人信息。
func ReadListApplicationSummaries(db *gorm.DB, ids []string) ([]ApplicationSummaryRecord, error) {
	rows := []ApplicationSummaryRecord{}
	if len(ids) == 0 {
		return rows, nil
	}
	err := ApplicationListBase(db).Select(applicationSummaryProjection).Where("a.id IN ?", ids).Find(&rows).Error
	return rows, err
}

type ListSelectionRecord struct {
	ID             string
	SelectedFlowID *string
	VersionID      *string
	FlowEnabled    bool
	Payload        []byte
}

type ListCurrentNode struct {
	ApplicationID string
	StepName      *string
	ApproverID    string
	ApproverName  *string
}

type ApplicationSummaryRecord struct {
	ID                  string
	ApplicationNo       sql.NullString
	ApplicantID         string
	ApplicantName       string
	ApplicantDepartment string
	Status              string
	Revision            uint64
	Title               sql.NullString
	Amount              sql.NullString
	CreatedAt           time.Time
	UpdatedAt           time.Time
	SubmittedAt         sql.NullTime
	CompletedAt         sql.NullTime
}

type ApplicationDetailSummaryRecord struct {
	ApplicationSummaryRecord
	CurrentOwnerID string
}

type applicationTaskOwnerRecord struct {
	ApproverID string
}

func (applicationTaskOwnerRecord) TableName() string { return "approval_tasks" }

// 以下方法使用调用方事务，不自行提交或改变锁顺序。
func ReadApplicationOwnerState(db *gorm.DB, applicationID string) (model.ApplicationRecord, error) {
	var record model.ApplicationRecord
	err := db.Model(&model.ApplicationRecord{}).Select("applicant_id,status").Where("id=?", applicationID).Take(&record).Error
	return record, database.RecordReadError(err)
}

const applicationExecutionColumns = "applicant_id,status,revision,application_no"

// ReadExecutionApplication reads the fields needed by approval preview.
func ReadExecutionApplication(db *gorm.DB, id string) (model.ApplicationRecord, error) {
	return readApplicationFields(db, id, applicationExecutionColumns, false)
}

const draftValuesProjection = `title,purpose,DATE_FORMAT(need_date,'%Y-%m-%d') AS need_date,remarks,amount_cents`

func ReadDraftValues(db *gorm.DB, id string) (DraftValuesRecord, error) {
	var record DraftValuesRecord
	err := db.Model(&model.ApplicationRecord{}).Select(draftValuesProjection).Where("id=?", id).Take(&record).Error
	return record, database.RecordReadError(err)
}

func ReadDraftLines(db *gorm.DB, id string) ([]model.ApplicationLineRecord, error) {
	var records []model.ApplicationLineRecord
	err := applicationLines(db, id).Find(&records).Error
	return records, err
}

type DraftValuesRecord struct {
	Title       sql.NullString
	Purpose     sql.NullString
	NeedDate    sql.NullString
	Remarks     sql.NullString
	AmountCents sql.NullInt64
}

// ReadSelectedFlowID 读取申请当前选中的流程 ID；草稿未选择时为 nil。
func ReadSelectedFlowID(db *gorm.DB, id string) (*string, error) {
	var row model.ApplicationRecord
	err := db.Model(&model.ApplicationRecord{}).Select("selected_flow_id").Where("id=?", id).Take(&row).Error
	return row.SelectedFlowID, database.RecordReadError(err)
}

// ReadProcurementSelection 读取提交计划所需的申请状态与所选流程字段。
func ReadProcurementSelection(db *gorm.DB, id string) (model.ApplicationRecord, error) {
	var row model.ApplicationRecord
	q := db.Model(&model.ApplicationRecord{}).Select("applicant_id,status,revision,application_no,selected_flow_id").Where("id=?", id)
	err := q.Take(&row).Error
	return row, database.RecordReadError(err)
}

type SubmissionApplicantRecord struct {
	ApplicantID string
	ManagerID   sql.NullString
}

func ReadSubmissionApplicantAndManager(db *gorm.DB, applicationID string) (SubmissionApplicantRecord, error) {
	var record SubmissionApplicantRecord
	err := db.Model(&model.ApplicationRecord{}).Table("applications a").Select("a.applicant_id,u.manager_id").Joins("JOIN users u ON u.id=a.applicant_id").Where("a.id=?", applicationID).Take(&record).Error
	return record, database.RecordReadError(err)
}

// 写入相关的锁和更新使用调用方事务。
func NextApplicationRevision() clause.Expr { return gorm.Expr("revision+1") }

func LockApplicationOwnerAndStatus(db *gorm.DB, id string) (model.ApplicationRecord, error) {
	return readApplicationFields(db, id, "applicant_id,status", true)
}

func LockApplicationStatus(db *gorm.DB, id string) (string, error) {
	record, err := readApplicationFields(db, id, "status", true)
	return record.Status, err
}

func readApplicationFields(db *gorm.DB, id, columns string, lock bool) (model.ApplicationRecord, error) {
	var record model.ApplicationRecord
	query := db.Model(&model.ApplicationRecord{}).Select(columns).Where("id=?", id)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	err := query.Take(&record).Error
	return record, database.RecordReadError(err)
}

// InsertDraft 直接使用本次 INSERT 返回的自增序号，不再按主键重读。
func InsertDraft(db *gorm.DB, id string, createdAt time.Time, values map[string]any) (string, error) {
	result := gorm.WithResult()
	if err := db.Model(&model.ApplicationRecord{}).Clauses(result).Create(values).Error; err != nil {
		return "", err
	}
	seq, err := result.Result.LastInsertId()
	if err != nil || seq <= 0 {
		return "", errors.New("missing draft sequence")
	}
	return writeApplicationNumber(db, id, createdAt, uint64(seq))
}

// AssignApplicationNumber uses the sequence already allocated to this application.
func AssignApplicationNumber(db *gorm.DB, id string, createdAt time.Time) (string, error) {
	var record model.ApplicationRecord
	err := db.Model(&model.ApplicationRecord{}).Select("number_seq").Where("id=?", id).Take(&record).Error
	if err != nil {
		return "", database.RecordReadError(err)
	}
	return writeApplicationNumber(db, id, createdAt, record.NumberSeq)
}

func writeApplicationNumber(db *gorm.DB, id string, createdAt time.Time, seq uint64) (string, error) {
	number := draftvalues.ApplicationNumber(createdAt, seq)
	result := db.Model(&model.ApplicationRecord{}).Where("id=? AND application_no IS NULL", id).UpdateColumn("application_no", number)
	if result.Error != nil {
		return "", result.Error
	}
	if result.RowsAffected != 1 {
		return "", errors.New("application number update affected an unexpected number of rows")
	}
	return number, nil
}

func InsertDraftLines(db *gorm.DB, values []map[string]any) error {
	if len(values) == 0 {
		return nil
	}
	return db.Model(&model.ApplicationLineRecord{}).Create(values).Error
}

func LockDraftForUpdate(db *gorm.DB, id string) (model.ApplicationRecord, error) {
	return readApplicationFields(db, id, applicationExecutionColumns, true)
}

type EditableDraftRecord struct {
	DraftValuesRecord
	ApplicantID    string
	Status         string
	Revision       uint64
	ApplicationNo  sql.NullString
	SelectedFlowID *string
}

func LockEditableDraft(db *gorm.DB, id string) (EditableDraftRecord, error) {
	var record EditableDraftRecord
	err := db.Model(&model.ApplicationRecord{}).
		Select("applicant_id,status,revision,application_no,selected_flow_id,"+draftValuesProjection).
		Where("id=?", id).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

func UpdateDraft(db *gorm.DB, applicationID, userID string, expectedRevision uint64, values map[string]any) *gorm.DB {
	return db.Model(&model.ApplicationRecord{}).Where("id=? AND applicant_id=? AND status='draft' AND revision=?", applicationID, userID, expectedRevision).UpdateColumns(values)
}

func DeleteDraftLines(db *gorm.DB, applicationID string) *gorm.DB {
	return db.Where("application_id=?", applicationID).Delete(&model.ApplicationLineRecord{})
}

func MarkApplicationSubmitted(db *gorm.DB, submittedAt time.Time, amountCents int64, updatedAt time.Time, applicationID, userID string, expectedRevision uint64) *gorm.DB {
	return db.Model(&model.ApplicationRecord{}).Where("id=? AND applicant_id=? AND status='draft' AND revision=?", applicationID, userID, expectedRevision).UpdateColumns(map[string]any{
		"status": "pending", "submitted_at": submittedAt, "amount_cents": amountCents,
		"revision": NextApplicationRevision(), "updated_at": updatedAt,
	})
}

// ReadApplicationEventSequence 返回申请当前的最大事件序号，无事件时为 0。
func ReadApplicationEventSequence(db *gorm.DB, applicationID string) (uint64, error) {
	var record struct {
		Sequence uint64
	}
	err := db.Model(&model.ApplicationEventRecord{}).Select("COALESCE(MAX(sequence),0) AS sequence").Where("application_id=?", applicationID).Scan(&record).Error
	return record.Sequence, err
}

// InsertApplicationEvent 在调用方的事务内写入事件，空的任务、来源和意见按 NULL 保存。
func InsertApplicationEvent(db *gorm.DB, event model.ApplicationEventRecord) *gorm.DB {
	return db.Model(&model.ApplicationEventRecord{}).Create(map[string]any{
		"id": event.ID, "application_id": event.ApplicationID, "sequence": event.Sequence, "kind": event.Kind,
		"actor_id": event.ActorID, "actor_name_snapshot": event.ActorNameSnapshot,
		"task_id": event.TaskID, "source_application_id": event.SourceApplicationID,
		"operation_generation": event.OperationGeneration, "operation_user_id": event.OperationUserID,
		"operation_id": event.OperationID, "opinion": database.NullableString(event.Opinion), "occurred_at": event.OccurredAt,
	})
}

// InsertApplicationTaskEvent 在调用方的事务内追加与审批任务关联的业务事件。
func InsertApplicationTaskEvent(db *gorm.DB, id, appID string, sequence uint64, kind, actorID, actorName, taskID, generation, userID, operationID string, opinion *string, now time.Time) *gorm.DB {
	event := model.ApplicationEventRecord{
		ID: id, ApplicationID: appID, Sequence: sequence, Kind: kind,
		ActorID: actorID, ActorNameSnapshot: actorName, TaskID: &taskID,
		OperationGeneration: generation, OperationUserID: userID, OperationID: operationID, OccurredAt: now,
	}
	if opinion != nil {
		event.Opinion = sql.NullString{String: *opinion, Valid: true}
	}
	return InsertApplicationEvent(db, event)
}
