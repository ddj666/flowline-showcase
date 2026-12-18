package store

import (
	"database/sql"
	"time"

	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ReadFlowForSelection 选择流程只需稳定读取流程头。共享锁允许并行保存，阻止发布和启停直到草稿事务结束。
func ReadFlowForSelection(tx *gorm.DB, flowID string) (DesignFlow, error) {
	return ReadDesignFlow(tx.Clauses(clause.Locking{Strength: "SHARE"}), flowID, false)
}

// ReadDesignFlow 读取流程头；lock=true 时加 UPDATE 锁，供发布/启停写路径使用。
func ReadDesignFlow(db *gorm.DB, flowID string, lock bool) (DesignFlow, error) {
	var row DesignFlow
	query := db.Model(&model.FlowRecord{}).Select("id,name,enabled,config_revision,latest_version_id").Where("id=?", flowID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	err := query.Take(&row).Error
	return row, database.RecordReadError(err)
}

// ReadDesignDraft 读取流程草稿；lock=true 时加 UPDATE 锁，避免并发保存覆盖。
func ReadDesignDraft(db *gorm.DB, flowID string, lock bool) (DesignDraft, error) {
	var row DesignDraft
	query := db.Model(&model.FlowDraftRecord{}).Select("flow_id,revision,name,description,definition,content_hash,updated_by,updated_at").Where("flow_id=?", flowID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	err := query.Take(&row).Error
	return row, database.RecordReadError(err)
}

const versionColumns = "id,flow_id,version_no,name_snapshot,graph_snapshot,assignee_rule,published_by,published_at,definition_schema_version,description_snapshot,content_hash"

// ReadDesignVersion 读取指定流程的发布版本快照；版本行发布后不可变。
func ReadDesignVersion(db *gorm.DB, flowID, versionID string) (DesignVersion, error) {
	var row DesignVersion
	err := db.Model(&model.FlowVersionRecord{}).Select(versionColumns).Where("flow_id=? AND id=?", flowID, versionID).Take(&row).Error
	return row, database.RecordReadError(err)
}

// ReadDesignVersions 分页读取流程的发布版本历史，按版本号倒序。
func ReadDesignVersions(db *gorm.DB, flowID string, page, size int, rows *[]DesignVersion, total *int64) error {
	if err := db.Model(&model.FlowVersionRecord{}).Where("flow_id=?", flowID).Count(total).Error; err != nil {
		return err
	}
	return db.Model(&model.FlowVersionRecord{}).Select(versionColumns).Where("flow_id=?", flowID).
		Order("version_no DESC,id DESC").Limit(size).Offset((page - 1) * size).Find(rows).Error
}

const designPersonColumns = "id,name,department,active,is_approver"

// ReadDesignPeople 按 ID 批量读取人员；lock=true 时加 SHARE 锁以固化审批人事实。
func ReadDesignPeople(db *gorm.DB, ids []string, lock bool) ([]DesignPerson, error) {
	rows := make([]DesignPerson, 0, len(ids))
	if len(ids) == 0 {
		return rows, nil
	}
	query := db.Model(&flowPersonRecord{}).Select(designPersonColumns).Where("id IN ?", ids).Order("id")
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	err := query.Find(&rows).Error
	return rows, err
}

// ReadDesignCandidates 分页查询可担任审批人的账号，仅返回启用且具审批资格者。
func ReadDesignCandidates(db *gorm.DB, keyword string, page, size int, rows *[]DesignPerson, total *int64) error {
	predicate, args := "active=1 AND is_approver=1", []any{}
	if keyword != "" {
		predicate += " AND (name LIKE ? ESCAPE '!' OR department LIKE ? ESCAPE '!')"
		like := "%" + database.EscapedLike(keyword) + "%"
		args = append(args, like, like)
	}
	if err := db.Model(&flowPersonRecord{}).Where(predicate, args...).Count(total).Error; err != nil {
		return err
	}
	return db.Model(&flowPersonRecord{}).Select(designPersonColumns).Where(predicate, args...).Order("name,id").Limit(size).Offset((page - 1) * size).Find(rows).Error
}

// ReadDesignReceipt 按草稿修订号读取发布回执，用于发布操作的幂等回放。
func ReadDesignReceipt(db *gorm.DB, flowID string, revision uint64) (DesignReceipt, error) {
	var row DesignReceipt
	err := db.Model(&model.FlowPublishReceiptRecord{}).Table("flow_publish_receipts AS r").Select("r.version_id,v.version_no,r.outcome,v.published_at").
		Joins("JOIN flow_versions v ON v.flow_id=r.flow_id AND v.id=r.version_id").Where("r.flow_id=? AND r.draft_revision=?", flowID, revision).Take(&row).Error
	return row, database.RecordReadError(err)
}

// UpdateDesignDraft 仅在草稿 revision 匹配时更新，影响行数用于判定并发冲突。
func UpdateDesignDraft(db *gorm.DB, flowID string, revision uint64, values map[string]any) *gorm.DB {
	return db.Model(&model.FlowDraftRecord{}).Where("flow_id=? AND revision=?", flowID, revision).UpdateColumns(values)
}

// InsertDesignVersion 写入一条不可变的发布版本行。
func InsertDesignVersion(db *gorm.DB, values map[string]any) *gorm.DB {
	return db.Model(&model.FlowVersionRecord{}).Create(values)
}

// InsertDesignReceipt 写入发布回执，(flow_id, draft_revision) 上应有唯一约束。
func InsertDesignReceipt(db *gorm.DB, values map[string]any) *gorm.DB {
	return db.Model(&model.FlowPublishReceiptRecord{}).Create(values)
}

// UpdateDesignHead 以 config_revision 为条件更新流程配置头（latest_version_id 等）。
func UpdateDesignHead(db *gorm.DB, flowID string, revision uint64, values map[string]any) *gorm.DB {
	return db.Model(&model.FlowRecord{}).Where("id=? AND config_revision=?", flowID, revision).UpdateColumns(values)
}

// DesignMaxVersion 返回流程已发布的最大版本号，无版本时为 0。
func DesignMaxVersion(db *gorm.DB, flowID string) (uint64, error) {
	var version uint64
	err := db.Model(&model.FlowVersionRecord{}).Select("COALESCE(MAX(version_no),0)").Where("flow_id=?", flowID).Scan(&version).Error
	return version, err
}

// UpdateFlowStatus 仅在 revision 匹配且启停状态确实变化时更新，避免重复通知。
func UpdateFlowStatus(db *gorm.DB, flowID string, expectedRevision uint64, enabled bool, values map[string]any) *gorm.DB {
	return db.Model(&model.FlowRecord{}).Where("id=? AND config_revision=? AND enabled<>?", flowID, expectedRevision, enabled).UpdateColumns(values)
}

// InsertManagedFlow 新建流程头。
func InsertManagedFlow(db *gorm.DB, values map[string]any) error {
	return db.Model(&model.FlowRecord{}).Create(values).Error
}

// InsertManagedDraft 新建流程草稿。
func InsertManagedDraft(db *gorm.DB, values map[string]any) error {
	return db.Model(&model.FlowDraftRecord{}).Create(values).Error
}

// ReadManagedFlows 分页读取流程管理列表，包含草稿与最新发布版本。
func ReadManagedFlows(db *gorm.DB, keyword, status string, page, size int, rows any, total *int64) error {
	query := func() *gorm.DB {
		q := db.Model(&model.FlowRecord{}).Table("flows AS f").Joins("JOIN flow_drafts d ON d.flow_id=f.id").Where("f.business_type=?", "procurement")
		if keyword != "" {
			q = q.Where("d.name LIKE ? ESCAPE '!'", "%"+database.EscapedLike(keyword)+"%")
		}
		if status != "all" {
			// all 表示不按启停状态过滤；其余值按 enabled 布尔比较。
			q = q.Where("f.enabled=?", status == "enabled")
		}
		return q
	}
	if err := query().Count(total).Error; err != nil {
		return err
	}
	return query().Select("f.id,f.name,f.enabled,f.config_revision,d.name AS draft_name,d.description AS draft_description,d.revision AS draft_revision,d.updated_at, v.id AS version_id,v.flow_id AS version_flow_id,v.version_no,v.name_snapshot AS version_name,v.published_at AS version_published_at,v.assignee_rule AS version_assignee_rule").Joins("LEFT JOIN flow_versions v ON v.flow_id=f.id AND v.id=f.latest_version_id").Order("d.updated_at DESC,f.id ASC").Limit(size).Offset((page - 1) * size).Find(rows).Error
}

func NextFlowRevision() clause.Expr { return gorm.Expr("config_revision+1") }

type DesignFlow struct {
	ID              string
	Name            string
	Enabled         bool
	ConfigRevision  uint64
	LatestVersionID *string
}

// DesignDraft shares the persisted fields without inheriting GORM table methods.
type DesignDraft model.FlowDraftRecord

// DesignVersion shares the persisted fields without inheriting GORM table methods.
type DesignVersion model.FlowVersionRecord

type DesignPerson struct {
	ID         string
	Name       string
	Department string
	Active     bool
	IsApprover bool
}

type DesignReceipt struct {
	VersionID   string
	VersionNo   uint32
	Outcome     string
	PublishedAt time.Time
}

type flowPersonRecord DesignPerson

func (flowPersonRecord) TableName() string { return "users" }

type ProcurementOption struct {
	DesignVersion
	ConfigRevision uint64
}

// ReadProcurementOptions 分页读取可选的采购流程：必须启用，且返回的是当前最新版本。
func ReadProcurementOptions(db *gorm.DB, keyword string, page, size int, rows *[]ProcurementOption, total *int64) error {
	query := func() *gorm.DB {
		// JOIN 条件要求版本必须等于流程当前的 latest_version_id，历史版本不会被选中。
		q := db.Model(&model.FlowVersionRecord{}).Table("flow_versions AS v").Joins("JOIN flows f ON f.id=v.flow_id AND f.latest_version_id=v.id").Where("f.business_type=? AND f.enabled=1", "procurement")
		if keyword != "" {
			q = q.Where("v.name_snapshot LIKE ? ESCAPE '!'", "%"+database.EscapedLike(keyword)+"%")
		}
		return q
	}
	if err := query().Count(total).Error; err != nil {
		return err
	}
	return query().Select("v.id,v.flow_id,v.version_no,v.name_snapshot,v.description_snapshot,v.graph_snapshot,v.definition_schema_version,v.content_hash,v.assignee_rule,v.published_by,v.published_at,f.config_revision").Order("v.published_at DESC,f.id ASC").Limit(size).Offset((page - 1) * size).Find(rows).Error
}

// ReadListVersions 按 ID 批量读取流程发布版本（列表补齐用）。
func ReadListVersions(db *gorm.DB, ids []string) ([]DesignVersion, error) {
	rows := []DesignVersion{}
	if len(ids) == 0 {
		return rows, nil
	}
	err := db.Model(&model.FlowVersionRecord{}).Select(versionColumns).Where("id IN ?", ids).Find(&rows).Error
	return rows, err
}

// ReadApprovalFlow 读取采购流程及其最新发布版本；locking=true 时加 SHARE 锁，
// 防止提交期间流程被改配置或重新发布。
func ReadApprovalFlow(db *gorm.DB, locking bool, flowID string) (ApprovalFlowRecord, error) {
	var record ApprovalFlowRecord
	query := db.Model(&model.FlowRecord{}).Table("flows f").
		Select("f.id,f.name,f.enabled,f.config_revision,f.latest_version_id AS version_id,v.flow_id AS version_flow_id,v.version_no,v.name_snapshot AS version_name,v.published_at,v.assignee_rule").
		Joins("LEFT JOIN flow_versions v ON v.id=f.latest_version_id").Where("f.id=? AND f.business_type=?", flowID, "procurement")
	if locking {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	err := query.Take(&record).Error
	return record, database.RecordReadError(err)
}

type ApprovalFlowRecord struct {
	ID             string
	Name           string
	Enabled        bool
	ConfigRevision uint64
	VersionID      sql.NullString
	VersionFlowID  sql.NullString
	VersionNo      sql.NullInt64
	VersionName    sql.NullString
	PublishedAt    sql.NullTime
	AssigneeRule   sql.NullString
}

func LockFinalizeFlow(db *gorm.DB, flowID string) (string, error) {
	var record model.FlowRecord
	err := db.Model(&model.FlowRecord{}).Select("id").Where("id=?", flowID).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&record).Error
	return record.ID, database.RecordReadError(err)
}
