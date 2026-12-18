package seed

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/businessdate"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// seedVersion 是固定初始化数据版本，用于识别可安全重入的库。
const seedVersion = "be-b02-v1"

// Apply 在全新库上写入演示数据；已存在同版本种子时直接成功，否则拒绝覆盖。
func Apply(ctx context.Context, db *sql.DB, demoPassword string) error {
	if db == nil || !identitydomain.ValidDemoPassword(demoPassword) {
		return errors.New("seed requires a database and configured demo password of 12 to 18 characters")
	}
	passwordHash, err := bcrypt.GenerateFromPassword([]byte(demoPassword), 12)
	if err != nil {
		return errors.New("demo password hashing failed")
	}
	orm, err := database.FromSQLPool(db)
	if err != nil {
		return errors.New("seed pool unavailable")
	}
	tx := orm.WithContext(ctx).Begin()
	err = tx.Error
	if err != nil {
		return errors.New("seed transaction could not start")
	}
	defer tx.Rollback()
	var existing int64
	if err := tx.Model(&model.EnvironmentRecord{}).Count(&existing).Error; err != nil {
		return errors.New("seed state could not be read")
	}
	if existing > 0 {
		// 仅同版本种子允许重入（视为已完成）；其他已有状态一律拒绝，避免覆盖真实数据。
		var environment model.EnvironmentRecord
		if err := tx.Model(&model.EnvironmentRecord{}).Select("seed_version").Where("singleton_id=?", 1).Take(&environment).Error; err == nil && environment.SeedVersion == seedVersion {
			return nil
		}
		return errors.New("database already contains initialization state; refusing to overwrite")
	}
	if err := ensureEmpty(tx); err != nil {
		return err
	}
	if err := applyInitialRows(tx, string(passwordHash)); err != nil {
		return err
	}
	if err := tx.Commit().Error; err != nil {
		// 提交结果未知：提示先检查固定初始化行再决定是否重试，而不是盲目重跑。
		return errors.New("seed commit outcome is unknown; inspect fixed initialization rows before retry")
	}
	return nil
}

// ensureEmpty 校验当前结构与所有涉及表为空，避免在既有数据上播种。
func ensureEmpty(tx *gorm.DB) error {
	if err := requireCurrentSchema(tx); err != nil {
		return err
	}
	// 流程草稿、发布回执和步骤快照必须为空，避免与初始申请数据冲突。
	for _, table := range []string{"flow_drafts", "flow_publish_receipts", "application_step_snapshots"} {
		var count int64
		if tx.Table(table).Count(&count).Error != nil || count != 0 {
			return errors.New("sequential seed tables are not empty")
		}
	}
	for _, table := range []string{"notifications", "notification_consumptions", "outbox_events", "users", "sessions", "flows", "flow_versions", "applications", "application_lines", "submission_snapshots", "approval_tasks", "operations", "application_events"} {
		var count int64
		if err := tx.Table(table).Count(&count).Error; err != nil {
			return errors.New("seed state could not be inspected")
		}
		if count != 0 {
			return fmt.Errorf("table %s is not empty; refusing to seed over existing data", table)
		}
	}
	return nil
}

// applyInitialRows 生成 generation 并写入环境行，随后写其余演示数据。
func applyInitialRows(tx *gorm.DB, passwordHash string) error {
	now := time.Now().UTC().Truncate(time.Microsecond)
	generation, err := newUUID()
	if err != nil {
		return err
	}
	if err := tx.Model(&model.EnvironmentRecord{}).Create(map[string]any{"singleton_id": 1, "generation": generation, "seed_version": seedVersion, "initialized_at": now}).Error; err != nil {
		return errors.New("environment seed failed")
	}
	return applyRows(tx, passwordHash, now, generation)
}

// ResetInTx rebuilds demo rows in the caller's transaction. The caller owns
// the environment_meta lock and supplies a password hash prepared beforehand.
func ResetInTx(ctx context.Context, tx *gorm.DB, passwordHash []byte, generation string, now time.Time) error {
	if tx == nil || len(passwordHash) == 0 || generation == "" {
		return errors.New("reset seed requires transaction, password hash, and generation")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	now = now.UTC().Truncate(time.Microsecond)
	result := tx.Model(&model.EnvironmentRecord{}).Where("singleton_id=?", 1).UpdateColumns(map[string]any{"generation": generation, "seed_version": seedVersion, "initialized_at": now})
	err := result.Error
	if err != nil {
		return errors.New("environment reset update failed")
	}
	rows, err := result.RowsAffected, result.Error
	if err != nil || rows != 1 {
		return errors.New("environment reset row is missing")
	}
	return applyRows(tx, string(passwordHash), now, generation)
}

// applyRows 写入账号、演示流程和样例申请；是否提交由外层事务决定。
func applyRows(tx *gorm.DB, passwordHash string, now time.Time, generation string) error {
	versionID, err := newUUID()
	if err != nil {
		return err
	}
	applicantID, managerID, adminID := "user-applicant", "user-manager", "user-flow-admin"
	flowID := "procurement-default"
	applicantName, managerName := "演示申请人", "演示直属主管"
	needDate := businessdate.AddDays(now, 14)

	if err := tx.Model(&model.UserRecord{}).Create(map[string]any{"id": managerID, "account": "manager", "password_hash": passwordHash, "name": managerName, "department": "采购部", "active": true, "is_applicant": false, "is_approver": true, "is_flow_admin": false, "manager_id": nil, "manager_relation_revision": 0, "profile_revision": 0, "auth_revision": 0}).Error; err != nil {
		return errors.New("manager seed failed")
	}
	if err := tx.Model(&model.UserRecord{}).Create(map[string]any{"id": applicantID, "account": "applicant", "password_hash": passwordHash, "name": applicantName, "department": "采购部", "active": true, "is_applicant": true, "is_approver": false, "is_flow_admin": false, "manager_id": managerID, "manager_relation_revision": 1, "profile_revision": 0, "auth_revision": 0}).Error; err != nil {
		return errors.New("applicant seed failed")
	}
	if err := tx.Model(&model.UserRecord{}).Create(map[string]any{"id": adminID, "account": "flow-admin", "password_hash": passwordHash, "name": "演示流程管理员", "department": "采购部", "active": true, "is_applicant": true, "is_approver": true, "is_flow_admin": true, "manager_id": managerID, "manager_relation_revision": 1, "profile_revision": 0, "auth_revision": 0}).Error; err != nil {
		return errors.New("flow administrator seed failed")
	}
	if err := tx.Model(&model.FlowRecord{}).Create(map[string]any{"id": flowID, "business_type": "procurement", "name": "默认采购审批", "enabled": true, "draft_revision": 1, "config_revision": 1, "latest_version_id": nil, "updated_at": now}).Error; err != nil {
		return errors.New("default flow seed failed")
	}
	if err := seedPublishedFlow(tx, versionID, flowID, adminID, now); err != nil {
		return errors.New("immutable flow version seed failed")
	}
	if err := tx.Model(&model.FlowRecord{}).Where("id=? AND latest_version_id IS NULL", flowID).UpdateColumn("latest_version_id", versionID).Error; err != nil {
		return errors.New("default flow head update failed")
	}
	var rejectedApplicationID string
	specs := []applicationSpec{
		{key: "draft", title: "未完成的办公采购", status: "draft"},
		{key: "pending", title: "待审批的办公采购", status: "pending", createdOffset: -24 * time.Hour},
		{key: "approved", title: "已通过的设备采购", status: "approved", decision: "approved", createdOffset: -72 * time.Hour},
		{key: "rejected", title: "已驳回的耗材采购", status: "rejected", decision: "rejected", createdOffset: -120 * time.Hour},
	}
	for _, spec := range specs {
		id, err := seedApplication(tx, now, needDate, generation, versionID, flowID, applicantID, applicantName, managerID, managerName, spec, "")
		if err != nil {
			return err
		}
		if spec.key == "rejected" {
			rejectedApplicationID = id
		}
	}
	copySpec := applicationSpec{key: "rejected-copy", title: "从驳回申请复制的草稿", status: "draft", copied: true}
	if _, err := seedApplication(tx, now, needDate, generation, versionID, flowID, applicantID, applicantName, managerID, managerName, copySpec, rejectedApplicationID); err != nil {
		return err
	}
	return nil
}

func nullableTime(present bool, value time.Time) any {
	if present {
		return value
	}
	return nil
}

func nullableString(present bool, value string) any {
	if present {
		return value
	}
	return nil
}

func newUUID() (string, error) {
	id, err := identifier.NewV4()
	if err != nil {
		return "", errors.New("secure identifier generation failed")
	}
	return id, nil
}

const sequentialStepID = "20000000-0000-4000-8000-000000000001"

// requireCurrentSchema 拒绝在结构未就绪的库上播种，避免写入缺失列。
func requireCurrentSchema(tx *gorm.DB) error {
	version, err := database.ReadMigrationHeadVersion(tx)
	if err != nil || version != migrations.CurrentSchema {
		return errors.New("seed requires the current database schema")
	}
	return nil
}

// seedPublishedFlow 写入不可变版本、草稿与发布回执，三者使用同一内容哈希。
func seedPublishedFlow(tx *gorm.DB, versionID, flowID, adminID string, now time.Time) error {
	content := workflow.Content{Name: "默认采购审批", Description: "", Definition: workflow.Definition{SchemaVersion: 2, Steps: []workflow.Step{{ID: sequentialStepID, Name: "主管审批", Description: "", Assignee: &workflow.Assignee{Type: workflow.DirectManager}}}}}
	hash, err := content.Hash()
	if err != nil {
		return err
	}
	definition, err := json.Marshal(content.Definition)
	if err != nil {
		return err
	}
	if err = tx.Model(&model.FlowVersionRecord{}).Create(map[string]any{"id": versionID, "flow_id": flowID, "version_no": 1, "name_snapshot": content.Name, "description_snapshot": "", "definition_schema_version": 2, "content_hash": hash[:], "graph_snapshot": definition, "assignee_rule": "sequential", "published_by": adminID, "published_at": now}).Error; err != nil {
		return err
	}
	if err = tx.Model(&model.FlowDraftRecord{}).Create(map[string]any{"flow_id": flowID, "revision": 1, "name": content.Name, "description": "", "definition": definition, "content_hash": hash[:], "updated_by": adminID, "updated_at": now}).Error; err != nil {
		return err
	}
	return tx.Model(&model.FlowPublishReceiptRecord{}).Create(map[string]any{"flow_id": flowID, "draft_revision": 1, "version_id": versionID, "content_hash": hash[:], "outcome": "published", "confirmed_by": adminID, "confirmed_at": now}).Error
}
