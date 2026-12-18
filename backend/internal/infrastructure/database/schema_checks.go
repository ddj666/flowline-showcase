// 数据库结构、约束、索引与生成列校验，供就绪检查调用。
package database

import (
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"gorm.io/gorm"
)

// addSequentialColumns 将顺序审批所需字段加入结构校验清单。
func addSequentialColumns(columns map[string][]string) {
	columns["flow_drafts"] = []string{"flow_id", "revision", "name", "description", "definition", "content_hash", "updated_by", "updated_at"}
	columns["flow_publish_receipts"] = []string{"flow_id", "draft_revision", "version_id", "content_hash", "outcome", "confirmed_by", "confirmed_at"}
	columns["application_step_snapshots"] = []string{"application_id", "step_id", "step_order", "step_name_snapshot", "step_description_snapshot", "assignee_rule", "configured_user_id", "approver_id", "approver_name_snapshot", "approver_department_snapshot", "origin"}
	columns["flow_versions"] = append(columns["flow_versions"], "definition_schema_version", "description_snapshot", "content_hash")
	columns["approval_tasks"] = append(columns["approval_tasks"], "active_application_id")
}

type objectKey struct{ TableName, ObjectName string }

// Match MySQL's canonical CASE and the equivalent IF without accepting other columns or conditions.
const todoCondition = "(?:status|`status`)" + `\s*=\s*(?:_utf8mb4|_ascii|_utf8mb3)?(?-i:'todo'|\\'todo\\')`
const activeCondition = "(?:" + todoCondition + `|\(\s*` + todoCondition + `\s*\))`
const applicationColumn = "(?:application_id|`application_id`)"
const activeTaskCase = `case\s+when\s+` + activeCondition + `\s+then\s+` + applicationColumn + `\s+else\s+null\s+end`
const activeTaskIf = `if\s*\(\s*` + activeCondition + `\s*,\s*` + applicationColumn + `\s*,\s*null\s*\)`
const activeTaskSQL = "(?:" + activeTaskCase + "|" + activeTaskIf + ")"

var activeTaskExpression = regexp.MustCompile(`(?i)^\s*(?:` + activeTaskSQL + `|\(\s*` + activeTaskSQL + `\s*\))\s*$`)

type columnInfo struct{ TableName, ColumnName, IsNullable, Extra, GenerationExpression string }
type constraintInfo struct{ TableName, ConstraintName, ConstraintType, Enforced string }
type indexInfo struct {
	TableName, IndexName, ColumnList string
	NonUnique                        int
}

var requiredConstraints = []objectKey{
	{"environment_meta", "chk_environment_singleton"},
	{"users", "fk_users_manager"},
	{"users", "chk_users_active"},
	{"users", "chk_users_qualification"},
	{"users", "chk_users_revisions"},
	{"sessions", "fk_sessions_user"},
	{"sessions", "chk_sessions_expiry"},
	{"flows", "chk_flows_enabled"},
	{"flows", "chk_flows_business"},
	{"flows", "chk_flows_revisions"},
	{"flow_versions", "fk_flow_versions_flow"},
	{"flow_versions", "fk_flow_versions_publisher"},
	{"flow_versions", "chk_flow_versions_number"},
	{"flow_versions", "chk_flow_versions_assignee"},
	{"flow_versions", "chk_flow_versions_definition"},
	{"flows", "fk_flows_latest_version"},
	{"applications", "fk_applications_applicant"},
	{"applications", "fk_applications_source"},
	{"applications", "chk_applications_status"},
	{"applications", "chk_applications_amount"},
	{"applications", "chk_applications_revision"},
	{"applications", "chk_applications_terminal_times"},
	{"application_lines", "fk_application_lines_application"},
	{"application_lines", "chk_application_lines_quantity"},
	{"application_lines", "chk_application_lines_price"},
	{"submission_snapshots", "fk_snapshots_application"},
	{"submission_snapshots", "fk_snapshots_version"},
	{"submission_snapshots", "fk_snapshots_approver"},
	{"submission_snapshots", "chk_snapshots_schema"},
	{"submission_snapshots", "chk_snapshots_amount"},
	{"approval_tasks", "fk_tasks_application"},
	{"approval_tasks", "fk_tasks_approver"},
	{"approval_tasks", "chk_tasks_state"},
	{"approval_tasks", "chk_tasks_rejection_opinion"},
	{"approval_tasks", "chk_tasks_result"},
	{"operations", "fk_operations_user"},
	{"operations", "chk_operations_status"},
	{"operations", "chk_operations_http"},
	{"operations", "chk_operations_final_fields"},
	{"application_events", "fk_events_application"},
	{"application_events", "fk_events_actor"},
	{"application_events", "fk_events_task"},
	{"application_events", "fk_events_source"},
	{"application_events", "fk_events_operation"},
	{"application_events", "chk_events_sequence"},
	{"application_events", "chk_events_kind"},
	{"outbox_events", "fk_outbox_source_event"},
	{"outbox_events", "fk_outbox_application"},
	{"outbox_events", "fk_outbox_task"},
	{"outbox_events", "fk_outbox_recipient"},
	{"outbox_events", "chk_outbox_schema_version"},
	{"outbox_events", "chk_outbox_event_type"},
	{"outbox_events", "chk_outbox_payload_shape"},
	{"outbox_events", "chk_outbox_status"},
	{"outbox_events", "chk_outbox_attempt_count"},
	{"outbox_events", "chk_outbox_replay_count"},
	{"outbox_events", "chk_outbox_error_code"},
	{"outbox_events", "chk_outbox_replay_fields"},
	{"outbox_events", "chk_outbox_state_fields"},
	{"notification_consumptions", "fk_consumptions_outbox"},
	{"notification_consumptions", "chk_consumptions_status"},
	{"notification_consumptions", "chk_consumptions_attempt_count"},
	{"notification_consumptions", "chk_consumptions_error_code"},
	{"notification_consumptions", "chk_consumptions_state_fields"},
	{"notifications", "fk_notifications_consumption"},
	{"notifications", "fk_notifications_recipient"},
	{"notifications", "fk_notifications_application"},
	{"notifications", "fk_notifications_task"},
	{"notifications", "chk_notifications_event_type"},
	{"notifications", "chk_notifications_read_time"},
	{"flow_drafts", "fk_flow_drafts_flow"},
	{"flow_drafts", "fk_flow_drafts_editor"},
	{"flow_drafts", "chk_flow_drafts_revision"},
	{"flow_drafts", "chk_flow_drafts_name"},
	{"flow_drafts", "chk_flow_drafts_definition"},
	{"flow_publish_receipts", "fk_flow_receipts_version"},
	{"flow_publish_receipts", "fk_flow_receipts_actor"},
	{"flow_publish_receipts", "chk_flow_receipts_revision"},
	{"flow_publish_receipts", "chk_flow_receipts_outcome"},
	{"application_step_snapshots", "fk_step_snapshots_submission"},
	{"application_step_snapshots", "fk_step_snapshots_approver"},
	{"application_step_snapshots", "fk_step_snapshots_configured"},
	{"application_step_snapshots", "chk_step_snapshots_order"},
	{"application_step_snapshots", "chk_step_snapshots_assignee"},
	{"application_step_snapshots", "chk_step_snapshots_origin"},
	{"approval_tasks", "fk_tasks_step_assignee"},
	{"applications", "fk_applications_selected_flow"},
}
var requiredIndexes = []indexInfo{
	{"users", "uq_users_account", "account", 0},
	{"users", "ix_users_manager", "manager_id", 1},
	{"sessions", "uq_sessions_token_hash", "token_hash", 0},
	{"sessions", "ix_sessions_user_expiry", "user_id,expires_at", 1},
	{"flows", "ix_flows_business_name", "business_type,name", 1},
	{"flows", "uq_flows_id_latest", "id,latest_version_id", 0},
	{"flow_versions", "uq_flow_versions_flow_id", "flow_id,id", 0},
	{"flow_versions", "uq_flow_versions_number", "flow_id,version_no", 0},
	{"applications", "uq_applications_number_seq", "number_seq", 0},
	{"applications", "uq_applications_number", "application_no", 0},
	{"applications", "ix_applications_owner_status_updated", "applicant_id,status,updated_at,id", 1},
	{"applications", "ix_applications_org_status_updated", "status,updated_at,id", 1},
	{"applications", "ix_applications_source", "source_application_id", 1},
	{"application_lines", "uq_application_lines_order", "application_id,sort_order", 0},
	{"submission_snapshots", "ix_snapshots_version", "flow_id,version_id", 1},
	{"submission_snapshots", "ix_snapshots_approver", "approver_id", 1},
	{"approval_tasks", "uq_tasks_application_step", "application_id,node_id", 0},
	{"approval_tasks", "ix_tasks_approver_status_created", "approver_id,status,created_at,id", 1},
	{"approval_tasks", "ix_tasks_approver_completed", "approver_id,completed_at,id", 1},
	{"operations", "ix_operations_user_updated", "user_id,updated_at", 1},
	{"application_events", "uq_events_application_sequence", "application_id,sequence", 0},
	{"application_events", "ix_events_task", "task_id", 1},
	{"application_events", "ix_events_source", "source_application_id", 1},
	{"application_events", "ix_events_operation", "operation_generation,operation_user_id,operation_id", 1},
	{"application_events", "uq_events_generation_id", "operation_generation,id", 0},
	{"outbox_events", "uq_outbox_source_recipient", "generation,source_application_event_id,recipient_id", 0},
	{"outbox_events", "uq_outbox_event_generation_recipient", "generation,event_id,recipient_id", 0},
	{"outbox_events", "ix_outbox_claim", "status,available_at,lease_until,created_at", 1},
	{"outbox_events", "ix_outbox_generation_status", "generation,status,created_at", 1},
	{"notification_consumptions", "ix_consumptions_retry", "status,available_at,updated_at", 1},
	{"notification_consumptions", "ix_consumptions_recipient", "generation,recipient_id,status,updated_at", 1},
	{"notifications", "uq_notifications_event_recipient", "generation,event_id,recipient_id", 0},
	{"notifications", "ix_notifications_recipient_unread", "generation,recipient_id,read_at,created_at,id", 1},
	{"notifications", "ix_notifications_application", "application_id", 1},
	{"application_step_snapshots", "uq_step_snapshots_order", "application_id,step_order", 0},
	{"application_step_snapshots", "uq_step_snapshots_assignee", "application_id,step_id,approver_id", 0},
	{"approval_tasks", "uq_tasks_active_application", "active_application_id", 0},
	{"applications", "ix_applications_selected_flow", "selected_flow_id", 1},
}

func requiredColumns() map[string][]string {
	columns := map[string][]string{
		"environment_meta":          {"singleton_id", "generation", "seed_version", "initialized_at"},
		"users":                     {"id", "account", "password_hash", "name", "department", "active", "is_applicant", "is_approver", "is_flow_admin", "manager_id", "manager_relation_revision", "profile_revision", "auth_revision"},
		"sessions":                  {"id", "token_hash", "channel", "user_id", "generation", "created_at", "expires_at", "revoked_at"},
		"flows":                     {"id", "business_type", "name", "enabled", "draft_revision", "config_revision", "latest_version_id", "updated_at"},
		"flow_versions":             {"id", "flow_id", "version_no", "name_snapshot", "graph_snapshot", "assignee_rule", "published_by", "published_at"},
		"applications":              {"id", "number_seq", "application_no", "applicant_id", "status", "revision", "title", "purpose", "need_date", "remarks", "amount_cents", "source_application_id", "created_at", "updated_at", "submitted_at", "completed_at"},
		"application_lines":         {"application_id", "line_id", "sort_order", "name", "spec", "unit", "quantity", "unit_price_cents"},
		"submission_snapshots":      {"application_id", "schema_version", "submitted_at", "flow_id", "version_id", "approver_id", "amount_cents", "payload"},
		"approval_tasks":            {"id", "application_id", "node_id", "approver_id", "status", "result", "opinion", "created_at", "completed_at", "actor_name_snapshot"},
		"operations":                {"generation", "user_id", "operation_id", "action", "target_id", "input_hash", "status", "http_status", "result", "error", "created_at", "updated_at"},
		"application_events":        {"id", "application_id", "sequence", "kind", "actor_id", "actor_name_snapshot", "task_id", "source_application_id", "operation_generation", "operation_user_id", "operation_id", "opinion", "occurred_at"},
		"outbox_events":             {"event_id", "generation", "schema_version", "event_type", "application_id", "task_id", "recipient_id", "source_application_event_id", "occurred_at", "payload", "status", "attempt_count", "available_at", "lease_token", "lease_until", "published_at", "last_error_code", "replay_count", "replayed_at", "created_at", "updated_at"},
		"notification_consumptions": {"generation", "event_id", "recipient_id", "status", "attempt_count", "available_at", "consumed_at", "last_error_code", "created_at", "updated_at"},
		"notifications":             {"id", "generation", "event_id", "recipient_id", "event_type", "application_id", "task_id", "occurred_at", "created_at", "read_at"},
	}
	addSequentialColumns(columns)
	columns["applications"] = append(columns["applications"], "selected_flow_id")
	columns["operations"] = append(columns["operations"], "write_contract")

	return columns
}

func verifySchema(db *gorm.DB) error {
	required := requiredColumns()
	var tables []string
	if err := db.Raw("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND table_name <> 'goose_db_version'").Scan(&tables).Error; err != nil {
		return err
	}
	columns, err := readColumns(db, required)
	if err != nil {
		return err
	}
	var constraints []constraintInfo
	if err := db.Raw("SELECT table_name,constraint_name,constraint_type,enforced FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_type IN ('CHECK','FOREIGN KEY')").Scan(&constraints).Error; err != nil {
		return err
	}
	var indexes []indexInfo
	if err := db.Raw(`SELECT table_name,index_name,MAX(non_unique) AS non_unique,
 GROUP_CONCAT(COALESCE(column_name,'<expression>') ORDER BY seq_in_index SEPARATOR ',') AS column_list
 FROM information_schema.statistics WHERE table_schema=DATABASE() GROUP BY table_name,index_name`).Scan(&indexes).Error; err != nil {
		return err
	}
	return validateSchema(required, tables, columns, constraints, indexes)
}

func validateSchema(required map[string][]string, tables []string, columns []columnInfo, constraints []constraintInfo, indexes []indexInfo) error {
	if len(tables) != len(required) {
		return errors.New("database schema has an unexpected table set")
	}
	for _, table := range tables {
		if _, ok := required[table]; !ok {
			return fmt.Errorf("unexpected table %s", table)
		}
	}
	if err := validateColumns(required, columns); err != nil {
		return err
	}
	for _, c := range columns {
		switch (objectKey{c.TableName, c.ColumnName}) {
		case objectKey{"approval_tasks", "active_application_id"}:
			if !strings.Contains(c.Extra, "STORED GENERATED") || !activeTaskExpression.MatchString(c.GenerationExpression) {
				return errors.New("active task generated column is incomplete")
			}
		case objectKey{"submission_snapshots", "approver_id"}:
			if c.IsNullable != "YES" {
				return errors.New("sequential snapshot shape is incomplete")
			}
		}
	}
	valid := map[objectKey]bool{}
	for _, c := range constraints {
		key := objectKey{c.TableName, c.ConstraintName}
		if strings.HasPrefix(c.ConstraintName, "chk_") {
			valid[key] = c.ConstraintType == "CHECK" && c.Enforced == "YES"
		} else {
			valid[key] = c.ConstraintType == "FOREIGN KEY"
		}
	}
	for _, key := range requiredConstraints {
		if !valid[key] {
			return fmt.Errorf("missing or invalid constraint %s.%s", key.TableName, key.ObjectName)
		}
	}
	actual := map[objectKey]indexInfo{}
	for _, idx := range indexes {
		key := objectKey{idx.TableName, idx.IndexName}
		if key == (objectKey{"approval_tasks", "uq_tasks_application"}) || key == (objectKey{"flows", "uq_flows_business_name"}) {
			return fmt.Errorf("legacy index %s remains installed", idx.IndexName)
		}
		actual[key] = idx
	}
	for _, want := range requiredIndexes {
		if actual[objectKey{want.TableName, want.IndexName}] != want {
			return fmt.Errorf("missing or invalid index %s.%s", want.TableName, want.IndexName)
		}
	}
	return nil
}

func readColumns(db *gorm.DB, required map[string][]string) ([]columnInfo, error) {
	tables := make([]string, 0, len(required))
	for table := range required {
		tables = append(tables, table)
	}
	sort.Strings(tables)
	var columns []columnInfo
	err := db.Raw(`SELECT table_name,column_name,is_nullable,extra,generation_expression
 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN ?`, tables).Scan(&columns).Error
	return columns, err
}

func validateColumns(required map[string][]string, columns []columnInfo) error {
	seen := map[objectKey]int{}
	for _, c := range columns {
		seen[objectKey{c.TableName, strings.ToLower(c.ColumnName)}]++
	}
	for table, names := range required {
		for _, name := range names {
			if seen[objectKey{table, strings.ToLower(name)}] != 1 {
				return fmt.Errorf("schema is incomplete at %s.%s", table, name)
			}
		}
	}
	return nil
}

// CheckRequiredColumns checks just the requested columns using the caller's permissions.
func CheckRequiredColumns(db *gorm.DB, required map[string][]string) error {
	columns, err := readColumns(db, required)
	if err != nil {
		return err
	}
	return validateColumns(required, columns)
}

// CheckNotificationConsumerSchema only checks metadata and columns used by the consumer.
func CheckNotificationConsumerSchema(db *gorm.DB) error {
	var generation string
	if err := db.Raw("SELECT generation FROM environment_meta WHERE singleton_id=1").Row().Scan(&generation); err != nil || generation == "" {
		return errors.New("consumer environment is unavailable")
	}
	required := map[string][]string{
		"outbox_events":              {"event_id", "generation", "schema_version", "event_type", "application_id", "task_id", "recipient_id", "source_application_event_id", "occurred_at", "payload"},
		"notification_consumptions":  {"generation", "event_id", "recipient_id", "status", "attempt_count", "available_at", "consumed_at", "last_error_code", "created_at", "updated_at"},
		"notifications":              {"id", "generation", "event_id", "recipient_id", "event_type", "application_id", "task_id", "occurred_at", "created_at", "read_at"},
		"application_events":         {"id", "kind", "application_id", "task_id", "actor_id", "occurred_at", "operation_generation"},
		"approval_tasks":             {"id", "application_id", "node_id", "approver_id", "status", "result", "created_at", "completed_at"},
		"applications":               {"id", "applicant_id", "status", "completed_at"},
		"submission_snapshots":       {"application_id", "schema_version"},
		"application_step_snapshots": {"application_id", "step_id", "step_order", "approver_id"},
	}
	return CheckRequiredColumns(db, required)
}
