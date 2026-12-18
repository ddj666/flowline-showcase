package record

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// NullableTarget 把空字符串目标转成 SQL NULL，避免空串与 NULL 两种语义混用。
func NullableTarget(target string) any {
	if target == "" {
		return nil
	}
	return target
}

// WithOperationID 返回附加了操作 ID 的错误副本，不修改调用方持有的原错误。
func WithOperationID(err error, operationID string) error {
	var operationErr *svcshared.Error
	if errors.As(err, &operationErr) {
		copy := *operationErr
		copy.OperationID = operationID
		return &copy
	}
	return err
}

// ReplayLockedOperation 读取已加锁操作的结果，并校验动作、目标与可见性，
// 供重放路径直接返回首次结果；驳回操作返回其错误体而非结果体。
func ReplayLockedOperation(tx *gorm.DB, session auth.Session, record model.OperationRecord, operationID, expectedAction, expectedTarget string) ([]byte, error) {
	status := record.Status
	action, target := record.Action, OperationTarget(record.TargetID)
	result, failure := record.Result, record.Error
	if action != expectedAction || target != expectedTarget {
		return nil, svcshared.ServiceError("OPERATION_CONFLICT", "Operation ID was already used with a different command", 409, false, operationID, status)
	}
	visible, err := OperationResultVisible(tx, session, action, target, status, result, record.Error)
	if err != nil {
		return nil, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
	}
	if !visible {
		return nil, svcshared.ServiceError("FORBIDDEN", "Current permission does not allow viewing this operation result", 403, false, operationID, "")
	}
	if status == "rejected" {
		return failure, nil
	}
	return result, nil
}

// OperationRecord carries persisted idempotency state. Prior is the terminal
// result or rejection body returned to the command coordinator.
type OperationRecord struct {
	UserID    string `json:"-"`
	Status    string `json:"-"`
	InputHash []byte `json:"-"`
	Result    []byte `json:"-"`
	Rejection []byte `json:"-"`
	Prior     []byte `json:"-"`
}

// loadOperationRecord reads the operation row under the caller's existing lock
// position. Authorization and result visibility remain with the caller.
func LoadOperationRecord(tx *gorm.DB, generation, userID, operationID string) (OperationRecord, error) {
	saved, err := mysqlrepo.LockOperationRecord(tx, generation, userID, operationID)
	if err != nil {
		return OperationRecord{}, err
	}
	return OperationRecord{InputHash: saved.InputHash, Status: saved.Status, Result: saved.Result, Rejection: saved.Error}, nil
}

// insertPendingOperation shares only the identical row insert. Its caller keeps
// ownership of authentication, authorization, retry policy, and transaction.
func InsertPendingOperation(tx *gorm.DB, generation, userID, operationID, action string, target any, hash []byte, now time.Time) error {
	values := map[string]any{
		"generation": generation, "user_id": userID, "operation_id": operationID, "action": action, "target_id": target,
		"input_hash": hash, "status": "pending", "http_status": nil, "result": nil, "error": nil, "created_at": now, "updated_at": now,
	}
	values["write_contract"] = domaincmd.MultiFlowWriteContract
	return mysqlrepo.InsertPendingOperation(tx, values).Error
}

// writeRejectedOperation writes an already encoded action-specific rejection
// through the caller's transaction. It deliberately never commits.
func writeRejectedOperation(tx *gorm.DB, generation, userID, operationID string, status int, body []byte, now time.Time) error {
	updated := mysqlrepo.UpdatePendingOperation(tx, generation, userID, operationID, map[string]any{"status": "rejected", "http_status": status, "result": nil, "error": body, "updated_at": now})
	if updated.Error != nil {
		return updated.Error
	}
	if updated.RowsAffected != 1 {
		return errors.New("operation rejection update affected an unexpected number of rows")
	}

	return nil
}

// LockAndCheckOperation 锁定操作行并校验输入哈希，返回当前状态供重放判定；
// 已定稿的操作不可再执行，直接以 409 拒绝。
func LockAndCheckOperation(tx *gorm.DB, generation, userID, operationID string, hash [32]byte) (model.OperationRecord, error) {
	saved, err := mysqlrepo.LockOperationRecord(tx, generation, userID, operationID)
	if err != nil {
		return model.OperationRecord{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation record is unavailable", 503, true, operationID, "pending")
	}
	got, status := saved.InputHash, saved.Status
	// 哈希不一致说明客户端用同一操作 ID 提交了不同内容，按冲突拒绝而非重放。
	if !domaincmd.EqualHash(got, hash[:]) {
		return model.OperationRecord{}, svcshared.ServiceError("OPERATION_CONFLICT", "Operation ID was already used with a different command", 409, false, operationID, status)
	}
	if status == "finalized" {
		return saved, svcshared.ServiceError("OPERATION_PENDING", "Operation was finalized and cannot be executed", 409, false, operationID, status)
	}
	return saved, nil
}

// OperationTarget 把可空的目标 ID 解引用为空字符串。
func OperationTarget(target *string) string {
	if target == nil {
		return ""
	}
	return *target
}

// OperationResultVisible 复核原操作发起人的当前动作资格及目标归属。
func OperationResultVisible(tx *gorm.DB, session auth.Session, action, target, status string, result, rejection []byte) (bool, error) {
	principal := svcshared.Principal(session)
	switch action {
	case domaincmd.FlowStatusAction, domaincmd.SaveFlowDraftAction, domaincmd.PublishFlowAction, domaincmd.CreateFlowAction:
		return identity.CanManageFlow(principal), nil
	case domaincmd.DecisionAction:
		if !principal.Has("approver") {
			return false, nil
		}
		task, err := procstore.ReadDecisionTaskAssignment(tx, target)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return err == nil && task.ApproverID == principal.ID, err
	case domaincmd.CreateDraftAction, domaincmd.UpdateDraftAction, domaincmd.SubmitAction:
		if !principal.Has("applicant") {
			return false, nil
		}
	default:
		return false, nil
	}

	applicationID := target
	if action == domaincmd.CreateDraftAction {
		var values struct {
			ApplicationID string `json:"applicationId"`
		}
		if status == "rejected" {
			return true, nil
		}
		if err := json.Unmarshal(result, &values); err != nil {
			return false, err
		}
		applicationID = values.ApplicationID
	}
	if action == domaincmd.UpdateDraftAction && status == "rejected" {
		var failure struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal(rejection, &failure); err != nil {
			return false, err
		}
		// NOT_FOUND is the same resource-free rejection for a missing or private draft.
		if failure.Code == "NOT_FOUND" {
			return true, nil
		}
	}
	application, err := procstore.ReadApplicationOwnerState(tx, applicationID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil && application.ApplicantID == principal.ID, err
}

// PendingSpec 描述一次待执行操作登记的业务差异。公共事务顺序固定为：
// 开事务 → 鉴权 → 资格检查 → 锁定并读取操作行 → 哈希冲突判定 → 业务归属检查
// → 重放已有结果或插入 pending → 提交。各业务的资格、归属、可见性和错误文案以回调提供。
// 调用方保留自身的重试策略与最终错误覆盖规则。
type PendingSpec struct {
	Now         func() time.Time
	DB          *gorm.DB
	Sessions    *auth.Service
	Token       string
	Generation  string
	OperationID string
	Action      string
	Target      any
	Hash        [32]byte

	// RequireQualification 在鉴权后、读取操作行前执行。
	RequireQualification func(session auth.Session) error
	// Authorize 在锁定操作行并完成哈希判定后执行，用于业务归属检查。
	Authorize func(tx *gorm.DB, session auth.Session, existing OperationRecord) error
	// Visible 只对既有 succeeded/rejected 记录调用；nil 表示重放不做可见性检查。
	Visible func(tx *gorm.DB, session auth.Session, existing OperationRecord) (bool, error)
	// VisibleDenied 是可见性检查失败时返回的业务错误。
	VisibleDenied func() error
	// ContractCheck 在确认没有既有记录、插入 pending 前执行。
	ContractCheck func(tx *gorm.DB) error

	// 以下字段保留各入口原有的错误文案；为 nil 时使用默认文案。
	BeginError        func(err error) error
	LoadError         func(err error) error
	ReplayCommitError func(status string) error
	// RetryRolledBackAuth 为 true 时，可重试的鉴权回滚先返回原始错误。
	RetryRolledBackAuth bool
	retryFailure        func(error)
}

func storageUnavailableError(operationID string) *svcshared.Error {
	return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Storage unavailable", 503, true, operationID, "")
}

// RegisterPending 在一个独立事务内完成鉴权、资格与归属检查、幂等判定和 pending 登记。
// 已存在同一 operationId 且哈希一致时返回可重放状态；哈希不同按冲突拒绝。
func RegisterPending(ctx context.Context, spec PendingSpec) (OperationRecord, error) {
	tx, err := svcshared.BeginOperationTransaction(ctx, spec.DB)
	if err != nil {
		if spec.BeginError != nil {
			return OperationRecord{}, spec.BeginError(err)
		}
		return OperationRecord{}, storageUnavailableError(spec.OperationID)
	}
	defer func() { _ = tx.Rollback().Error }()
	session, authErr := spec.Sessions.AuthenticateOperationTx(tx, spec.Token, spec.Generation, spec.OperationID)
	if authErr != nil {
		mapped := svcshared.MapAuthError(authErr, spec.OperationID, "")
		if spec.RetryRolledBackAuth && svcshared.RetryableRolledBackWrite(authErr) {
			if spec.retryFailure != nil {
				spec.retryFailure(mapped)
			}
			return OperationRecord{}, authErr
		}
		return OperationRecord{}, mapped
	}
	if spec.RequireQualification != nil {
		if err := spec.RequireQualification(session); err != nil {
			return OperationRecord{}, err
		}
	}
	existing, lookupErr := LoadOperationRecord(tx, spec.Generation, session.User.ID, spec.OperationID)
	if lookupErr != nil && !errors.Is(lookupErr, sql.ErrNoRows) {
		if spec.LoadError != nil {
			return OperationRecord{}, spec.LoadError(lookupErr)
		}
		return OperationRecord{}, lookupErr
	}
	if lookupErr == nil && !domaincmd.EqualHash(existing.InputHash, spec.Hash[:]) {
		return OperationRecord{}, svcshared.ServiceError("OPERATION_CONFLICT", "Operation ID was already used with a different command", 409, false, spec.OperationID, existing.Status)
	}
	if spec.Authorize != nil {
		if err := spec.Authorize(tx, session, existing); err != nil {
			return OperationRecord{}, err
		}
	}
	if lookupErr == nil {
		if (existing.Status == "succeeded" || existing.Status == "rejected") && spec.Visible != nil {
			allowed, visibleErr := spec.Visible(tx, session, existing)
			if visibleErr != nil {
				return OperationRecord{}, storageUnavailableError(spec.OperationID)
			}
			if !allowed {
				return OperationRecord{}, spec.VisibleDenied()
			}
		}
		if err := tx.Commit().Error; err != nil {
			if spec.ReplayCommitError != nil {
				return OperationRecord{}, spec.ReplayCommitError(existing.Status)
			}
			return OperationRecord{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown", 503, true, spec.OperationID, "")
		}
		if existing.Status == "pending" {
			return OperationRecord{UserID: session.User.ID, Status: existing.Status}, nil
		}
		prior := existing.Rejection
		if existing.Status == "succeeded" {
			prior = existing.Result
		}
		return OperationRecord{UserID: session.User.ID, Status: existing.Status, Prior: prior}, nil
	}
	if spec.ContractCheck != nil {
		if err := spec.ContractCheck(tx); err != nil {
			return OperationRecord{}, err
		}
	}
	now := spec.Now().UTC().Truncate(time.Microsecond)
	if err := InsertPendingOperation(tx, spec.Generation, session.User.ID, spec.OperationID, spec.Action, spec.Target, spec.Hash[:], now); err != nil {
		if spec.retryFailure != nil {
			spec.retryFailure(storageUnavailableError(spec.OperationID))
		}
		return OperationRecord{}, err
	}
	if err := tx.Commit().Error; err != nil {
		return OperationRecord{}, svcshared.ServiceError("STORAGE_UNAVAILABLE", "Operation outcome is unknown; query the original operation ID", 503, true, spec.OperationID, "")
	}
	return OperationRecord{UserID: session.User.ID, Status: "pending"}, nil
}

// PersistSuccess 只写入当前事务内的 pending 行。返回同一份 JSON 供流程命令解码。
func PersistSuccess(tx *gorm.DB, generation, userID, operationID string, status int, result any, now time.Time) ([]byte, error) {
	raw, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	updated := mysqlrepo.CompletePendingOperation(tx, generation, userID, operationID, status, raw, now.UTC().Truncate(time.Microsecond))
	if updated.Error != nil {
		return nil, updated.Error
	}
	if updated.RowsAffected != 1 {
		return nil, errors.New("operation success update affected an unexpected number of rows")
	}
	return raw, nil
}

//flowline:error-forward stored code|rejection.Code|shared.Error
func PersistRejection(tx *gorm.DB, generation, userID, operationID string, rejection *svcshared.Error, now time.Time) error {
	if len(rejection.FieldErrors) > 0 && len(rejection.StepFieldErrors) > 0 {
		return errors.New("ambiguous operation field errors")
	}
	requestID, err := identifier.NewV4()
	if err != nil {
		return err
	}
	body := map[string]any{"code": rejection.Code, "message": rejection.Message, "retryable": rejection.Retryable, "httpStatus": rejection.HTTPStatus,
		"requestId": requestID, "operationId": operationID, "operationStatus": "rejected"}
	if len(rejection.FieldErrors) > 0 {
		body["fieldErrors"] = rejection.FieldErrors
	}
	if len(rejection.StepFieldErrors) > 0 {
		body["fieldErrors"] = rejection.StepFieldErrors
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	return writeRejectedOperation(tx, generation, userID, operationID, rejection.HTTPStatus, raw, now.UTC().Truncate(time.Microsecond))
}

// RejectOperationInTx 仅用于拒绝后立即提交的分支。
func RejectOperationInTx(now func() time.Time, tx *gorm.DB, generation, userID, operationID string, rejection *svcshared.Error) error {
	if err := PersistRejection(tx, generation, userID, operationID, rejection, now()); err != nil {
		return err
	}
	if tx.Commit().Error != nil {
		return svcshared.ServiceError("STORAGE_UNAVAILABLE", "操作结果待确认，请查询原操作", 503, true, operationID, "")
	}
	copy := *rejection
	copy.OperationID, copy.OperationStatus = operationID, "rejected"
	return &copy
}

//flowline:error-forward ServiceError|body.Code|stored operation rejection
func StoredRejection(raw []byte, operationID string) error {
	var body struct {
		Code        string                   `json:"code"`
		Message     string                   `json:"message"`
		Retryable   bool                     `json:"retryable"`
		HTTPStatus  int                      `json:"httpStatus"`
		FieldErrors []draftvalues.FieldError `json:"fieldErrors"`
	}
	if err := json.Unmarshal(raw, &body); err != nil || body.Code == "" {
		return svcshared.ServiceError("STORAGE_UNAVAILABLE", "Stored operation error is invalid", 503, true, operationID, "rejected")
	}
	status := 409
	if body.HTTPStatus >= 400 && body.HTTPStatus <= 499 {
		status = body.HTTPStatus
	} else if body.Code == "INVALID_INPUT" {
		status = 400
	} else if body.Code == "NOT_FOUND" {
		status = 404
	} else if body.Code == "FORBIDDEN" {
		status = 403
	}
	err := svcshared.ServiceError(body.Code, body.Message, status, body.Retryable, operationID, "rejected")
	err.FieldErrors = body.FieldErrors
	var detailed struct {
		FieldErrors []workflow.FieldError `json:"fieldErrors"`
	}
	if json.Unmarshal(raw, &detailed) == nil {
		for _, field := range detailed.FieldErrors {
			if field.StepID != "" {
				err.FieldErrors = nil
				err.StepFieldErrors = detailed.FieldErrors
				break
			}
		}
	}
	return err
}

// RetryableOperationRegistration also allows an insert racing with the same operation.
func RetryableOperationRegistration(err error) bool {
	var known *svcshared.Error
	return !errors.As(err, &known) && (svcshared.DuplicateKeyError(err) || svcshared.RetryableTransactionError(err))
}

// RegisterPendingWithRetry applies retries to registration only. Business callbacks
// and the final error from the most recent attempt still belong to that attempt.
func RegisterPendingWithRetry(ctx context.Context, spec PendingSpec) (OperationRecord, error) {
	var record OperationRecord
	var finalFailure error
	spec.retryFailure = func(err error) { finalFailure = err }
	err := svcshared.RetryWrite(ctx, func() error {
		finalFailure = nil
		var attemptErr error
		record, attemptErr = RegisterPending(ctx, spec)
		return attemptErr
	}, RetryableOperationRegistration)
	if err != nil && finalFailure != nil {
		err = finalFailure
	}
	return record, err
}
