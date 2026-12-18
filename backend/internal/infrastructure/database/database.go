package database

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	mysqldriver "github.com/go-sql-driver/mysql"
	gormmysql "gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func Open(cfg *mysqldriver.Config) (*gorm.DB, *sql.DB, error) {
	if cfg == nil {
		return nil, nil, errors.New("database configuration is missing")
	}
	connector, err := mysqldriver.NewConnector(cfg)
	if err != nil {
		return nil, nil, errors.New("invalid database connection settings")
	}
	sqldb := sql.OpenDB(connector)
	gdb, err := FromSQLPool(sqldb)
	if err != nil {
		_ = sqldb.Close()
		return nil, nil, errors.New("database pool initialization failed")
	}
	sqldb.SetMaxOpenConns(10)
	sqldb.SetMaxIdleConns(5)
	sqldb.SetConnMaxLifetime(30 * time.Minute)
	sqldb.SetConnMaxIdleTime(5 * time.Minute)
	return gdb, sqldb, nil
}

// FromSQLPool wraps an existing pool without connecting or changing its limits.
// Schema tools and integration drivers reuse this connection-pool entry.
func FromSQLPool(pool *sql.DB) (*gorm.DB, error) {
	if pool == nil {
		return nil, errors.New("database pool is missing")
	}
	return fromConnPool(pool)
}

// FromSQLConnection uses the same SQL session throughout a maintenance transaction.
func FromSQLConnection(conn *sql.Conn) (*gorm.DB, error) {
	return fromConnPool(conn)
}

func fromConnPool(pool gorm.ConnPool) (*gorm.DB, error) {
	return gorm.Open(gormmysql.New(gormmysql.Config{Conn: pool, SkipInitializeWithVersion: true}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent), PrepareStmt: false, DisableAutomaticPing: true})
}

// MigrationRecord 映射 Goose 版本元数据，只读；迁移本身由 db/migrations 执行。
type MigrationRecord struct {
	ID        int64
	VersionID int
	IsApplied bool
}

func (MigrationRecord) TableName() string { return "goose_db_version" }

// ReadMigrationHeadVersion 读取最近一次迁移记录的 schema 版本；迁移未应用时返回 ErrNoRows。
func ReadMigrationHeadVersion(db *gorm.DB) (int, error) {
	row, err := ReadLatestMigration(db)
	if err != nil {
		return 0, RecordReadError(err)
	}
	if !row.IsApplied {
		return 0, sql.ErrNoRows
	}
	return row.VersionID, nil
}

// ReadLatestMigration returns the most recent record, including a down migration.
func ReadLatestMigration(db *gorm.DB) (MigrationRecord, error) {
	var record MigrationRecord
	err := db.Model(&MigrationRecord{}).Select("version_id,is_applied").Order("id DESC").Take(&record).Error
	return record, err
}

// ReadLatestAppliedMigrationVersion returns the version of the newest applied record.
func ReadLatestAppliedMigrationVersion(db *gorm.DB) (int64, error) {
	var record MigrationRecord
	err := db.Model(&MigrationRecord{}).Select("version_id").Where("is_applied=?", true).Order("id DESC").Take(&record).Error
	return int64(record.VersionID), err
}

func CheckReady(ctx context.Context, db *sql.DB) error {
	if db == nil {
		return errors.New("database unavailable")
	}
	orm, err := FromSQLPool(db)
	if err != nil {
		return err
	}
	migration, err := ReadLatestMigration(orm.WithContext(ctx))
	if err != nil || !migrations.SupportedSchema(int64(migration.VersionID)) || !migration.IsApplied {
		return errors.New("database migrations are incomplete")
	}
	if err := verifySchema(orm.WithContext(ctx)); err != nil {
		return err
	}
	nullable, err := migrations.SessionTokenHashNullable(ctx, db)
	if err != nil || !nullable || migrations.VerifySessionChannel(ctx, db) != nil {
		return errors.New("database session structure is incomplete")
	}
	var environment model.EnvironmentRecord
	if err := orm.WithContext(ctx).Model(&model.EnvironmentRecord{}).Select("singleton_id,generation,seed_version").Where("singleton_id=?", 1).Take(&environment).Error; err != nil || environment.SingletonID != 1 || environment.Generation == "" || environment.SeedVersion != "be-b02-v1" {
		return errors.New("fixed initialization data is incomplete")
	}
	return nil
}

func ReadDatabaseTime(db *gorm.DB) (time.Time, error) {
	var record struct {
		DatabaseTime time.Time
	}
	// 数据库时钟表达式不依赖业务表是否有记录。
	err := db.Raw("SELECT UTC_TIMESTAMP(6) AS database_time").Scan(&record).Error
	return record.DatabaseTime, err
}

func RecordReadError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return sql.ErrNoRows
	}
	return err
}

// EscapedLike 转义 LIKE 元字符；配合 ESCAPE '!' 使用，保证关键词按字面匹配。
func EscapedLike(s string) string {
	s = strings.ReplaceAll(s, "!", "!!")
	s = strings.ReplaceAll(s, "%", "!%")
	return strings.ReplaceAll(s, "_", "!_")
}

// TimeFilter 构造半开区间条件 [start, end)，参数统一转 UTC。
func TimeFilter(field string, start, end *time.Time) (string, []any) {
	var clauses []string
	var args []any
	if start != nil {
		clauses = append(clauses, field+" >= ?")
		args = append(args, start.UTC())
	}
	if end != nil {
		clauses = append(clauses, field+" < ?")
		args = append(args, end.UTC())
	}
	return strings.Join(clauses, " AND "), args
}

// NullableString 把可空字符串列转为指针，NULL 对应 nil。
func NullableString(v sql.NullString) *string {
	if !v.Valid {
		return nil
	}
	x := v.String
	return &x
}
