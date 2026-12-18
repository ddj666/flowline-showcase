// check.go 是数据库一致性审计入口：在只读可重复读快照中执行一组聚合 SQL，
// 产出稳定的不一致清单（只含资源 ID、错误码与固定文案，不含业务值或数据库错误原文）。
// 关键不变量：要求当前数据库结构；检查期间 generation/schema 变化时要求重跑。
package consistency

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	mysqldriver "github.com/go-sql-driver/mysql"
	"gorm.io/gorm"
)

// Finding contains only stable identifiers and a static reason. It never
// includes values from procurement fields or database error messages.
type Finding struct {
	CheckID    string `json:"checkID"`
	ResourceID string `json:"resourceID,omitempty"`
	Code       string `json:"code"`
	Reason     string `json:"reason"`
	Count      int64  `json:"count"`
}

// Report 是一次一致性检查的结果快照，包含 schema/generation 与汇总计数。
type Report struct {
	SchemaVersion int64     `json:"schemaVersion"`
	Generation    string    `json:"generation"`
	SnapshotAt    time.Time `json:"snapshotAt"`
	Findings      []Finding `json:"findings"`
	ErrorCount    int       `json:"errorCount"`
	WarningCount  int       `json:"warningCount"`
	NeedsRerun    bool      `json:"needsRerun"`
}

// check 描述一条审计规则：ID、错误码、固定文案、是否告警以及对应的聚合 SQL。
type check struct {
	id, code, reason string
	warning          bool
	sql              string
}

// Run executes every check in one REPEATABLE READ, read-only snapshot. It
// returns errors for incomplete checks; findings are reported in Report.
func Run(ctx context.Context, db *sql.DB) (Report, error) {
	if db == nil {
		return Report{}, errors.New("consistency database is missing")
	}
	orm, err := database.FromSQLPool(db)
	if err != nil {
		return Report{}, err
	}
	tx := orm.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	err = tx.Error
	if err != nil {
		return Report{}, errors.New("cannot start read-only consistency snapshot")
	}
	defer tx.Rollback()
	// Findings 初始化为空切片，保证 JSON 输出 [] 而不是 null。
	report := Report{Findings: make([]Finding, 0)}
	report.SchemaVersion, err = database.ReadLatestAppliedMigrationVersion(tx)
	if err != nil {
		return Report{}, errors.New("schema version is unavailable")
	}
	// 只支持当前 schema；未知版本直接失败，避免在错误表结构上得出错误结论。
	if report.SchemaVersion != migrations.CurrentSchema {
		return Report{}, errors.New("unsupported schema version")
	}
	report.Generation, err = mysqlrepo.ReadEnvironmentGeneration(tx)
	if err != nil || report.Generation == "" {
		return Report{}, errors.New("environment generation is unavailable")
	}
	if err := tx.Raw(`SELECT UTC_TIMESTAMP(6)`).Row().Scan(&report.SnapshotAt); err != nil {
		return Report{}, errors.New("snapshot timestamp is unavailable")
	}
	for _, c := range checks {
		if err := collect(tx, &report, c); err != nil {
			return report, checkError(c.id, err)
		}
	}
	if err := collectOperationResults(tx, &report); err != nil {
		return report, checkError("operation-result-validation", err)
	}
	if err := collectSequentialSnapshots(tx, &report); err != nil {
		return report, checkError("sequential-snapshots", err)
	}
	if err := collectFlowDefinitions(tx, &report); err != nil {
		return report, checkError("flow-definitions", err)
	}
	if err := collectSequentialOutbox(tx, &report); err != nil {
		return report, checkError("sequential-outbox", err)
	}
	if err := tx.Commit().Error; err != nil {
		return report, errors.New("consistency snapshot did not complete")
	}
	currentGeneration, err := mysqlrepo.ReadEnvironmentGeneration(orm.WithContext(ctx))
	if err != nil {
		return report, errors.New("current environment generation is unavailable")
	}
	currentSchema, err := database.ReadLatestAppliedMigrationVersion(orm.WithContext(ctx))
	if err != nil {
		return report, errors.New("current schema version is unavailable")
	}
	// 快照提交后复核 generation/schema：期间若发生部署，本次结论不可信，需要重跑。
	if currentGeneration != report.Generation || currentSchema != report.SchemaVersion {
		report.NeedsRerun = true
		return report, errors.New("generation or schema changed during consistency check")
	}
	return report, nil
}

// checkError 只暴露检查 ID 与数据库错误码，避免泄露 SQL 细节或业务数据。
func checkError(id string, err error) error {
	var mysqlErr *mysqldriver.MySQLError
	if errors.As(err, &mysqlErr) {
		return fmt.Errorf("consistency check did not complete: %s (database error code %d)", id, mysqlErr.Number)
	}
	return fmt.Errorf("consistency check did not complete: %s", id)
}

// collect 执行单条检查，把每个命中行聚合成一个 Finding；告警规则只计入告警数。
func collect(q *gorm.DB, report *Report, c check) error {
	rows, err := q.Raw(c.sql).Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var count int64
		if err := rows.Scan(&id, &count); err != nil {
			return err
		}
		f := Finding{CheckID: c.id, ResourceID: id, Code: c.code, Reason: c.reason, Count: count}
		report.Findings = append(report.Findings, f)
		if c.warning {
			report.WarningCount++
		} else {
			report.ErrorCount++
		}
	}
	return rows.Err()
}
