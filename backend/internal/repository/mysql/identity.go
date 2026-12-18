package mysql

import (
	"database/sql"
	"time"

	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func ReadLoginCredentials(db *gorm.DB, account string) (model.UserRecord, error) {
	var record model.UserRecord
	err := db.Model(&model.UserRecord{}).Select("id,password_hash,active").Where("account=?", account).Take(&record).Error
	return record, database.RecordReadError(err)
}

// ReadEnvironmentGeneration reads the singleton environment record without locking it.
func ReadEnvironmentGeneration(db *gorm.DB) (string, error) {
	return readEnvironmentGeneration(db)
}

func LockEnvironmentGeneration(db *gorm.DB) (string, error) {
	return readEnvironmentGeneration(db, clause.Locking{Strength: "SHARE"})
}

func LockEnvironmentGenerationForUpdate(db *gorm.DB) (string, error) {
	return readEnvironmentGeneration(db, clause.Locking{Strength: "UPDATE"})
}

func readEnvironmentGeneration(db *gorm.DB, locks ...clause.Expression) (string, error) {
	var record model.EnvironmentRecord
	err := db.Model(&model.EnvironmentRecord{}).Select("generation").Where("singleton_id=?", 1).Clauses(locks...).Take(&record).Error
	return record.Generation, database.RecordReadError(err)
}

// 以下加锁方法使用调用方事务，不自行提交或改变身份加锁顺序。
func LockLoginUser(db *gorm.DB, account string) (model.UserRecord, error) {
	var record model.UserRecord
	err := db.Model(&model.UserRecord{}).Select("id,password_hash,name,department,active,is_applicant,is_approver,is_flow_admin").Where("account=?", account).Clauses(clause.Locking{Strength: "SHARE"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

func InsertSession(db *gorm.DB, values map[string]any) *gorm.DB {
	return db.Model(&model.SessionRecord{}).Create(values)
}

// 只定位不可变用户ID，不在这里锁定或确认会话有效性。
func ReadSessionUserID(db *gorm.DB, sessionID string) (string, error) {
	var record model.SessionRecord
	err := db.Model(&model.SessionRecord{}).Select("user_id").Where("id=?", sessionID).Take(&record).Error
	return record.UserID, database.RecordReadError(err)
}

func LockAuthOperation(db *gorm.DB, generation, userID, operationID string) error {
	var record model.OperationRecord
	err := db.Model(&model.OperationRecord{}).Select("operation_id").Where("generation=? AND user_id=? AND operation_id=?", generation, userID, operationID).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&record).Error
	return database.RecordReadError(err)
}

func LockSession(db *gorm.DB, sessionID string, exclusive bool) (model.SessionRecord, error) {
	var record model.SessionRecord
	strength := "SHARE"
	if exclusive {
		strength = "UPDATE"
	}
	err := db.Model(&model.SessionRecord{}).Select("id,user_id,generation,channel,expires_at,revoked_at").Where("id=?", sessionID).Clauses(clause.Locking{Strength: strength}).Take(&record).Error
	return record, database.RecordReadError(err)
}

func ReadUserManagerID(db *gorm.DB, userID string) (sql.NullString, error) {
	var record model.UserRecord
	err := db.Model(&model.UserRecord{}).Select("manager_id").Where("id=?", userID).Take(&record).Error
	return record.ManagerID, database.RecordReadError(err)
}

func LockSubmissionUser(db *gorm.DB, userID string) (model.UserRecord, error) {
	var record model.UserRecord
	err := db.Model(&model.UserRecord{}).Select("account,name,department,active,is_applicant,is_approver,is_flow_admin,manager_id").Where("id=?", userID).Clauses(clause.Locking{Strength: "SHARE"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

func RevokeSession(db *gorm.DB, sessionID string, now time.Time) *gorm.DB {
	return db.Model(&model.SessionRecord{}).Where("id=? AND revoked_at IS NULL", sessionID).UpdateColumn("revoked_at", now)
}

func LockIdentityUser(db *gorm.DB, userID string) (model.UserRecord, error) {
	var record model.UserRecord
	err := db.Model(&model.UserRecord{}).Select("account,name,department,active,is_applicant,is_approver,is_flow_admin").Where("id=?", userID).Clauses(clause.Locking{Strength: "SHARE"}).Take(&record).Error
	return record, database.RecordReadError(err)
}

// LEFT JOIN 无主管时仍返回用户行，主管字段保持NULL。
func ReadProfileManager(db *gorm.DB, userID string) (ProfileManagerRecord, error) {
	var record ProfileManagerRecord
	err := db.Model(&model.UserRecord{}).Table("users AS u").Select("m.id AS id,m.name AS name,m.department AS department").Joins("LEFT JOIN users m ON m.id=u.manager_id").Where("u.id=?", userID).Take(&record).Error
	return record, err
}

type ProfileManagerRecord struct {
	ID         sql.NullString
	Name       sql.NullString
	Department sql.NullString
}
