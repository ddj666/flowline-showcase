// permissions.go 定义安装器创建的数据库账号与授权语句。
//
// 全新安装只建三个账号：
//   - migration：建表、写种子数据，开启开发重置时也由它执行重置；
//   - runtime：API 使用，按表和列授予业务所需权限；
//   - worker：通知发布、消费、重投三个后台程序共用。
package installation

import (
	"strings"
)

// users 是全新安装使用的账号名。
var users = map[string]string{
	"migration": "flowline_migrator",
	"runtime":   "flowline_runtime",
	"worker":    "flowline_worker",
}

// roles 是安装器按顺序创建的账号角色。
var roles = []string{"migration", "runtime", "worker"}

// target 描述一次安装的库名与账号主机，所有授权语句都限定在这个库。
type target struct {
	schema string
	host   string
}

// account 返回带主机部分的 SQL 账号字面量。
func (t target) account(role string) string { return "'" + users[role] + "'@'" + t.host + "'" }
func (t target) table(name string) string   { return "`" + t.schema + "`.`" + name + "`" }

// schemaGrant 返回库级授权对象；未开启 partial_revokes 时需要转义库名中的通配符。
func (t target) schemaGrant(partialRevokes bool) string {
	name := t.schema
	if !partialRevokes {
		name = strings.ReplaceAll(name, "_", `\_`)
	}
	return "`" + name + "`.*"
}

// migrationGrants 在迁移前执行，只给迁移账号库级全部权限。
func (t target) migrationGrants(partialRevokes bool) []string {
	return []string{"GRANT ALL PRIVILEGES ON " + t.schemaGrant(partialRevokes) + " TO " + t.account("migration")}
}

// applicationGrants 在迁移完成、表已存在后执行，给 runtime 和 worker 授予最小权限。
func (t target) applicationGrants() []string {
	var sql []string
	add := func(role, privilege, name string) {
		sql = append(sql, "GRANT "+privilege+" ON "+t.table(name)+" TO "+t.account(role))
	}

	// runtime：读取业务表，写入会话、申请、审批和通知事件。
	for _, name := range []string{"goose_db_version", "environment_meta", "users", "sessions", "flows", "flow_versions", "applications", "application_lines", "submission_snapshots", "approval_tasks", "operations", "application_events", "outbox_events", "notifications", "flow_drafts", "flow_publish_receipts", "application_step_snapshots"} {
		add("runtime", "SELECT", name)
	}
	for _, name := range []string{"sessions", "flows", "flow_versions", "flow_drafts", "flow_publish_receipts", "applications", "application_lines", "submission_snapshots", "application_step_snapshots", "approval_tasks", "operations", "application_events", "outbox_events"} {
		add("runtime", "INSERT", name)
	}
	// 列级 UPDATE 只覆盖草稿内容和业务状态；快照、事件等历史表不授予 UPDATE。
	for name, columns := range map[string]string{
		"sessions":       "revoked_at",
		"flows":          "enabled,config_revision,updated_at,name,latest_version_id",
		"flow_drafts":    "revision,name,description,definition,content_hash,updated_by,updated_at",
		"applications":   "application_no,revision,title,purpose,need_date,remarks,amount_cents,updated_at,status,submitted_at,completed_at,selected_flow_id",
		"operations":     "status,http_status,result,error,updated_at",
		"approval_tasks": "status,result,opinion,completed_at,actor_name_snapshot",
		"notifications":  "read_at",
	} {
		add("runtime", "UPDATE ("+columns+")", name)
	}
	add("runtime", "DELETE", "application_lines")
	add("runtime", "REFERENCES", "notification_consumptions")

	// worker：发布、消费、重投三个程序所需权限的并集。
	for _, name := range []string{"goose_db_version", "environment_meta", "outbox_events", "notification_consumptions"} {
		add("worker", "SELECT", name)
	}
	add("worker", "UPDATE (status,attempt_count,available_at,lease_token,lease_until,published_at,last_error_code,updated_at,replay_count,replayed_at)", "outbox_events")
	add("worker", "UPDATE (status,attempt_count,available_at,consumed_at,last_error_code,updated_at)", "notification_consumptions")
	add("worker", "INSERT", "notifications")
	add("worker", "INSERT", "notification_consumptions")
	// 消费程序核对通知来源时只读取这些列。
	for name, columns := range map[string]string{
		"application_events":         "id,kind,application_id,task_id,actor_id,occurred_at,operation_generation",
		"approval_tasks":             "id,application_id,node_id,approver_id,status,result,created_at,completed_at",
		"applications":               "id,applicant_id,status,completed_at",
		"submission_snapshots":       "application_id,schema_version",
		"application_step_snapshots": "application_id,step_id,step_order,approver_id",
	} {
		add("worker", "SELECT ("+columns+")", name)
	}
	return sql
}
