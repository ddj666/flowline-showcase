package mysql

import (
	"time"

	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 终结操作沿用调用方事务和原加锁顺序，不自行提交。
func LockOperationForFinalize(db *gorm.DB, generation, userID, operationID string) (model.OperationRecord, error) {
	return readOperationFields(db, generation, userID, operationID, "action,target_id,input_hash,status,result,error,write_contract", true)
}

func InsertFinalizedOperation(db *gorm.DB, generation, userID, operationID, action string, target any, hash []byte, createdAt, updatedAt time.Time, contractVersion string) *gorm.DB {
	values := map[string]any{
		"generation": generation, "user_id": userID, "operation_id": operationID,
		"action": action, "target_id": target, "input_hash": hash, "status": "finalized",
		"http_status": 200, "result": nil, "error": nil, "created_at": createdAt, "updated_at": updatedAt,
	}
	values["write_contract"] = contractVersion
	return db.Model(&model.OperationRecord{}).Create(values)
}

func FinalizePendingOperation(db *gorm.DB, now time.Time, generation, userID, operationID string) *gorm.DB {
	return UpdatePendingOperation(db, generation, userID, operationID, map[string]any{
		"status": "finalized", "http_status": 200, "result": nil, "error": nil, "updated_at": now,
	})
}

// 以下方法使用调用方事务，不自行提交；锁的位置由调用方决定。
func LockOperationRecord(db *gorm.DB, generation, userID, operationID string) (model.OperationRecord, error) {
	return readOperationFields(db, generation, userID, operationID, "action,target_id,input_hash,status,result,error", true)
}

func InsertPendingOperation(db *gorm.DB, values map[string]any) *gorm.DB {
	return db.Model(&model.OperationRecord{}).Create(values)
}

func UpdatePendingOperation(db *gorm.DB, generation, userID, operationID string, values map[string]any) *gorm.DB {
	return db.Model(&model.OperationRecord{}).Where("generation=? AND user_id=? AND operation_id=? AND status='pending'", generation, userID, operationID).UpdateColumns(values)
}

// 结果读取使用调用方事务，权限规则由 Service 判断。
func ReadOperationResult(db *gorm.DB, generation, userID, operationID string) (model.OperationRecord, error) {
	return readOperationFields(db, generation, userID, operationID, "action,target_id,status,result,error,write_contract", false)
}

// readOperationFields keeps the identity predicate common while the caller chooses its projection and lock.
func readOperationFields(db *gorm.DB, generation, userID, operationID, fields string, lock bool) (model.OperationRecord, error) {
	var record model.OperationRecord
	query := db.Model(&model.OperationRecord{}).Select(fields).Where("generation=? AND user_id=? AND operation_id=?", generation, userID, operationID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	err := query.Take(&record).Error
	return record, database.RecordReadError(err)
}

// CompletePendingOperation persists a successful result in the caller's transaction.
func CompletePendingOperation(db *gorm.DB, generation, userID, operationID string, httpStatus int, result []byte, now time.Time) *gorm.DB {
	return UpdatePendingOperation(db, generation, userID, operationID, map[string]any{
		"status": "succeeded", "http_status": httpStatus, "result": result, "error": nil, "updated_at": now,
	})
}
