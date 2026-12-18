package mysql

import (
	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 调用方先锁环境，再按用户ID排序获取排他锁。
func LockMaintenanceUser(db *gorm.DB, userID string) (model.UserRecord, error) {
	var record model.UserRecord
	err := db.Model(&model.UserRecord{}).Select("id,account,active,is_applicant,is_approver,is_flow_admin,manager_id,manager_relation_revision,auth_revision").
		Where("id=?", userID).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

func UpdateMaintenanceUser(db *gorm.DB, userID string, values map[string]any) *gorm.DB {
	return db.Model(&model.UserRecord{}).Where("id=?", userID).UpdateColumns(values)
}

type UnfinishedApprovalStep struct {
	ApplicationID string
	ApplicationNo string
	Title         string
	StepOrder     int
	HasTask       bool
}

// Include future steps from the submission snapshot, even before their tasks exist.
func ReadUnfinishedApprovalSteps(db *gorm.DB, approverID string) ([]UnfinishedApprovalStep, error) {
	steps := make([]UnfinishedApprovalStep, 0)
	err := db.Table("application_step_snapshots AS s").
		Select("s.application_id, a.application_no, a.title, s.step_order, t.id IS NOT NULL AS has_task").
		Joins("JOIN applications AS a ON a.id = s.application_id").
		Joins("LEFT JOIN approval_tasks AS t ON t.application_id = s.application_id AND t.node_id = s.step_id").
		Where("s.approver_id = ? AND a.status = 'pending' AND (t.id IS NULL OR t.status = 'todo')", approverID).
		Order("a.application_no, s.application_id, s.step_order").
		Find(&steps).Error
	return steps, err
}
