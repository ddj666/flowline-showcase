// 操作结果服务装配及事务入口。
package operation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// OperationService queries original outcomes and handles explicit finalization.
// It does not replay purchase or approval writes.
type OperationService struct {
	db   *gorm.DB
	auth *auth.Service
}

// NewOperationService 用给定数据库连接与鉴权服务构造操作查询/定稿服务。
func NewOperationService(db *gorm.DB, sessions *auth.Service) *OperationService {
	return &OperationService{db: db, auth: sessions}
}

// Get 只读查询一条操作的最终状态；结果可见性会按操作类型再做一次校验。
// 记录不存在时返回 status=unknown，客户端可据此继续轮询。
func (s *OperationService) Get(ctx context.Context, token, generation, operationID string) (domaincmd.OperationState, error) {
	if s == nil || s.db == nil || s.auth == nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	if token == "" || !identifier.ValidUUID(generation) || !identifier.ValidUUID(operationID) {
		return domaincmd.OperationState{}, svcshared.ServiceError("INVALID_INPUT", "Invalid operation query", 400, false, operationID, "")
	}
	// 操作状态是单行读取，ReadCommitted 足够，不需要快照级隔离。
	tx := s.db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted, ReadOnly: true})
	err := tx.Error
	if err != nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	defer tx.Rollback()
	session, err := s.auth.AuthenticateTx(tx, token, generation)
	if err != nil {
		return domaincmd.OperationState{}, svcshared.MapAuthError(err, operationID, "")
	}
	state := domaincmd.OperationState{Status: "unknown", OperationID: operationID}
	record, err := mysqlrepo.ReadOperationResult(tx, generation, session.User.ID, operationID)
	if errors.Is(err, sql.ErrNoRows) {
		// 尚未登记的操作视为 unknown 而非 404，避免客户端过早判定失败。
		if err := tx.Commit().Error; err != nil {
			return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
		}
		return state, nil
	}
	if err != nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	action, target, status := record.Action, operationrecord.OperationTarget(record.TargetID), record.Status
	result, opError := record.Result, record.Error
	// 已终结的操作在返回结果前复查可见性；未终结的只回状态，不暴露结果内容。
	if status == "succeeded" || status == "rejected" {
		allowed, accessErr := operationrecord.OperationResultVisible(tx, session, action, target, status, result, opError)
		if accessErr != nil {
			return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
		}
		if !allowed {
			return domaincmd.OperationState{}, svcshared.ServiceError("FORBIDDEN", "Current permission does not allow viewing this operation result", 403, false, operationID, "")
		}
	}
	if record.WriteContract != nil {
		state.ContractVersion = *record.WriteContract
	}

	state.Status = status
	switch status {
	case "succeeded":
		state.Action = action
		state.Result = append(json.RawMessage(nil), result...)
	case "rejected":
		state.Action = action
		state.Error = append(json.RawMessage(nil), opError...)
	case "pending", "finalized":
	default:
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation state is invalid", 503, true, operationID, "")
	}
	if err := tx.Commit().Error; err != nil {
		return domaincmd.OperationState{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	return state, nil
}
