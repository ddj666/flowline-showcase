// 采购审批预览入口，复用提交使用的执行计划。
package application

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	approval "github.com/ddj666/flowline-showcase/backend/internal/procurement/application/preview"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// SequentialApprovalPreview 为可提交草稿计算预览，并尝试登记临时恢复上下文。
func (s *ApplicationService) SequentialApprovalPreview(ctx context.Context, token, generation, appID string, remember bool) (readmodel.SequentialApprovalPreview, error) {
	out, session, err := s.readApprovalPreview(ctx, token, generation, appID)
	if err == nil && remember && s.contexts != nil && out.CanSubmit {
		out.PreviewContextID = s.contexts.create(ctx, session, out, s.now())
	}
	return out, err
}

func (s *ApplicationService) readApprovalPreview(ctx context.Context, token, generation, appID string) (readmodel.SequentialApprovalPreview, auth.Session, error) {
	var empty readmodel.SequentialApprovalPreview
	if !identifier.ValidUUID(appID) {
		return empty, auth.Session{}, svcshared.ErrReadInvalidInput
	}
	if s == nil || s.db == nil || s.auth == nil || s.approval == nil {
		return empty, auth.Session{}, svcshared.ErrReadStorageUnavailable
	}
	// 审批依据与草稿在同一个只读快照内计算。
	tx := s.db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if tx.Error != nil {
		return empty, auth.Session{}, svcshared.ErrReadStorageUnavailable
	}
	defer tx.Rollback()
	session, err := s.auth.AuthenticateTx(tx, token, generation)
	if err != nil {
		return empty, auth.Session{}, svcshared.MapAuthError(err, "", "")
	}
	out, err := s.approvalPreviewInTx(tx, session, appID)
	if err != nil {
		return empty, auth.Session{}, err
	}
	if tx.Commit().Error != nil {
		return empty, auth.Session{}, svcshared.ErrReadStorageUnavailable
	}
	return out, session, nil
}

func (s *ApplicationService) approvalPreviewInTx(tx *gorm.DB, session auth.Session, appID string) (readmodel.SequentialApprovalPreview, error) {
	var out readmodel.SequentialApprovalPreview
	if !svcshared.Principal(session).Has("applicant") {
		return out, svcshared.ServiceError("FORBIDDEN", "需要申请人资格", 403, false, "", "")
	}
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil {
		return out, svcshared.ErrReadStorageUnavailable
	}
	if schema != migrations.CurrentSchema {
		return out, svcshared.ServiceError("FLOW_EXECUTION_UNAVAILABLE", "顺序审批数据库尚未就绪", 409, false, "", "")
	}
	application, err := procstore.ReadExecutionApplication(tx, appID)
	if errors.Is(err, sql.ErrNoRows) {
		return out, svcshared.ErrReadNotFound
	}
	if err != nil {
		return out, svcshared.ErrReadStorageUnavailable
	}
	owner, status, revision := application.ApplicantID, application.Status, application.Revision
	if owner != session.User.ID {
		if status == "draft" {
			return out, svcshared.ErrReadNotFound
		}
		return out, svcshared.ServiceError("FORBIDDEN", "只能预览自己的申请", 403, false, "", "")
	}
	if !application.ApplicationNo.Valid {
		return out, svcshared.ErrReadStorageUnavailable
	}
	if status != "draft" {
		return out, svcshared.ServiceError("INVALID_STATE", "只有草稿可以预览提交", 409, false, "", "")
	}
	now := s.now().UTC()
	plan, err := approval.ReadExecutionPlan(tx, owner, appID, session.EnvironmentGeneration, revision, now, false, nil)
	if err != nil {
		return out, svcshared.ErrReadStorageUnavailable
	}
	values, err := approval.LoadSavedSubmissionValues(tx, appID)
	if err != nil {
		return out, svcshared.ErrReadStorageUnavailable
	}
	out = readmodel.SequentialApprovalPreview{ApplicationID: appID, ApplicationRevision: revision, Steps: plan.Steps, Reasons: plan.Reasons, FieldErrors: draftvalues.ValidateSubmissionAt(values, now)}
	out.FlowSelection, err = draftFlowSelection(tx, appID)
	if err != nil {
		return out, svcshared.ErrReadStorageUnavailable
	}
	// 审批依据摘要的算法版本，客户端需原样回传，避免旧版摘要被误当有效。
	out.ApprovalBasisVersion = "v3"
	out.CanSubmit = len(out.Reasons) == 0 && len(out.FieldErrors) == 0
	if out.CanSubmit {
		basis, e := s.approval.SignMultiFlow(plan.Facts)
		if e != nil {
			return out, svcshared.ErrReadStorageUnavailable
		}
		out.ApprovalBasis = &basis
	}
	return out, nil
}

const previewContextLifetime = 5 * time.Minute
const previewRedisBudget = 50 * time.Millisecond

type PreviewContextStore interface {
	Lookup(context.Context, string) ([]byte, error)
	SavePreview(context.Context, string, []byte, time.Time) (bool, error)
}

type PreviewContexts struct {
	store      PreviewContextStore
	deployment string
}

func NewPreviewContexts(store PreviewContextStore, deployment string) *PreviewContexts {
	return &PreviewContexts{store: store, deployment: deployment}
}

type savedPreviewContext struct {
	UserID               string    `json:"userId"`
	SessionID            string    `json:"sessionId"`
	Generation           string    `json:"generation"`
	ApplicationID        string    `json:"applicationId"`
	Revision             uint64    `json:"revision"`
	FlowID               string    `json:"flowId"`
	FlowVersionID        string    `json:"flowVersionId"`
	ApprovalBasis        string    `json:"approvalBasis"`
	ApprovalBasisVersion string    `json:"approvalBasisVersion"`
	CreatedAt            time.Time `json:"createdAt"`
	ExpiresAt            time.Time `json:"expiresAt"`
}

func (c *PreviewContexts) key(generation, contextID string) string {
	return "flowline:" + c.deployment + ":temp:v1:preview:" + generation + ":" + contextID
}

func (c *PreviewContexts) create(ctx context.Context, session auth.Session, preview readmodel.SequentialApprovalPreview, now time.Time) string {
	if preview.ApprovalBasis == nil || preview.FlowSelection == nil || preview.SelectedFlow == nil || preview.SelectedFlow.Version == nil {
		return ""
	}
	var random [16]byte
	rand.Read(random[:])
	id := hex.EncodeToString(random[:])
	now = now.UTC().Truncate(time.Millisecond)
	saved := savedPreviewContext{UserID: session.User.ID, SessionID: session.SessionID, Generation: session.EnvironmentGeneration,
		ApplicationID: preview.ApplicationID, Revision: preview.ApplicationRevision, FlowID: preview.SelectedFlow.ID,
		FlowVersionID: preview.SelectedFlow.Version.ID, ApprovalBasis: *preview.ApprovalBasis, ApprovalBasisVersion: preview.ApprovalBasisVersion,
		CreatedAt: now, ExpiresAt: now.Add(previewContextLifetime)}
	payload, err := json.Marshal(saved)
	if err != nil {
		return ""
	}
	writeCtx, cancel := context.WithTimeout(ctx, previewRedisBudget)
	defer cancel()
	written, err := c.store.SavePreview(writeCtx, c.key(saved.Generation, id), payload, saved.ExpiresAt)
	if err != nil || !written {
		return ""
	}
	return id
}

func (s *ApplicationService) RestoreApprovalPreview(ctx context.Context, token, generation, appID, contextID string) (readmodel.SequentialApprovalPreview, error) {
	var empty readmodel.SequentialApprovalPreview
	if !identifier.ValidUUID(appID) {
		return empty, svcshared.ErrReadInvalidInput
	}
	missing := svcshared.ServiceError("PREVIEW_CONTEXT_NOT_FOUND", "提交确认已失效，请重新预览。", 404, false, "", "")
	if s == nil || s.contexts == nil || len(contextID) != 32 {
		return empty, missing
	}
	if _, err := hex.DecodeString(contextID); err != nil {
		return empty, missing
	}
	session, err := s.auth.Current(ctx, token, generation)
	if err != nil {
		return empty, svcshared.MapAuthError(err, "", "")
	}
	readCtx, cancel := context.WithTimeout(ctx, previewRedisBudget)
	payload, err := s.contexts.store.Lookup(readCtx, s.contexts.key(session.EnvironmentGeneration, contextID))
	cancel()
	if err != nil {
		return empty, svcshared.ServiceError("PREVIEW_CONTEXT_UNAVAILABLE", "暂时无法恢复提交确认，请重新预览。", 503, true, "", "")
	}
	var saved savedPreviewContext
	now := s.now()
	if json.Unmarshal(payload, &saved) != nil || saved.ApplicationID != appID || saved.UserID != session.User.ID ||
		saved.SessionID != session.SessionID || saved.Generation != session.EnvironmentGeneration ||
		saved.CreatedAt.After(now) || !saved.ExpiresAt.Equal(saved.CreatedAt.Add(previewContextLifetime)) || !now.Before(saved.ExpiresAt) {
		return empty, missing
	}
	out, _, err := s.readApprovalPreview(ctx, token, generation, appID)
	if err != nil {
		return empty, err
	}
	if !s.now().Before(saved.ExpiresAt) {
		return empty, missing
	}
	if !out.CanSubmit || out.ApprovalBasis == nil || out.ApplicationRevision != saved.Revision ||
		out.ApprovalBasisVersion != saved.ApprovalBasisVersion || *out.ApprovalBasis != saved.ApprovalBasis ||
		out.FlowSelection == nil || out.SelectedFlow == nil || out.SelectedFlow.Version == nil ||
		out.SelectedFlow.ID != saved.FlowID || out.SelectedFlow.Version.ID != saved.FlowVersionID {
		return empty, svcshared.ServiceError("PREVIEW_CONTEXT_CHANGED", "草稿或审批依据已变化，请重新预览。", 409, false, "", "")
	}
	return out, nil
}
