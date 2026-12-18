// 采购流程选择，集中选项查询、选择校验及当前或提交时的流程摘要。
package application

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/summary"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

func sameSelection(a, b *string) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

// selectFlow 解析并校验申请要选的流程：必须存在、已启用且已发布；
// previous 是草稿原先的选择，允许保留一个已下线的旧选择而不强制重选。
func selectFlow(tx *gorm.DB, id, previous *string) (*readmodel.FlowSelection, error) {
	result := &readmodel.FlowSelection{SelectedFlowID: id}
	if id == nil {
		return result, nil
	}
	flow, err := flowstore.ReadFlowForSelection(tx, *id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, svcshared.ServiceError("NOT_FOUND", "采购流程不存在", 404, false, "", "")
	}
	if err != nil {
		return nil, err
	}
	if (!flow.Enabled || flow.LatestVersionID == nil) && !sameSelection(id, previous) {
		e := svcshared.ServiceError("INVALID_INPUT", "请选择已启用且已发布的采购流程", 422, false, "", "")
		e.FieldErrors = []draftvalues.FieldError{{Field: "selectedFlowId", Code: "unavailable", Message: "流程当前不可用"}}
		return nil, e
	}
	result.SelectedFlow, err = selectedFlowSummary(tx, flow)
	return result, err
}

func selectedFlowSummary(tx *gorm.DB, flow flowstore.DesignFlow) (*readmodel.SelectedFlow, error) {
	if flow.LatestVersionID == nil {
		return nil, nil
	}
	version, err := flowstore.ReadDesignVersion(tx, flow.ID, *flow.LatestVersionID)
	if err != nil {
		return nil, err
	}
	selected, err := summary.DraftSelectedFlow(version, flow.Enabled)
	if err != nil {
		return nil, err
	}
	return &selected, nil
}

func draftFlowSelection(tx *gorm.DB, id string) (*readmodel.FlowSelection, error) {
	selected, err := procstore.ReadSelectedFlowID(tx, id)
	if err != nil {
		return nil, err
	}
	result := &readmodel.FlowSelection{SelectedFlowID: selected}
	if selected == nil {
		return result, nil
	}
	flow, err := flowstore.ReadDesignFlow(tx, *selected, false)
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	result.SelectedFlow, err = selectedFlowSummary(tx, flow)
	return result, err
}

// ProcurementFlowOption 是可被申请人选中的采购流程选项，带当前配置修订号。
type ProcurementFlowOption struct {
	ID             string                        `json:"id"`
	Name           string                        `json:"name"`
	Description    string                        `json:"description"`
	ConfigRevision uint64                        `json:"configRevision"`
	Version        readmodel.SelectedFlowVersion `json:"version"`
}

// ProcurementFlowPage 是流程选项的分页结果。
type ProcurementFlowPage struct {
	Items    []ProcurementFlowOption `json:"items"`
	Total    int64                   `json:"total"`
	Page     int                     `json:"page"`
	PageSize int                     `json:"pageSize"`
}

// ProcurementFlowOptions 返回已发布且启用的采购流程，供申请人选择。
// 只有具备申请资格的账号可读，且要求数据库已升级到顺序审批模式。
func (s *ApplicationService) ProcurementFlowOptions(ctx context.Context, token, generation, keyword string, page, size int) (ProcurementFlowPage, error) {
	keyword = strings.TrimSpace(keyword)
	if err := svcshared.ValidatePageForOffset(page, size); err != nil || !svcshared.ValidateText(keyword, 100) || strings.IndexByte(keyword, 0) >= 0 {
		return ProcurementFlowPage{}, svcshared.ErrReadInvalidInput
	}
	tx, session, err := s.begin(ctx, token, generation)
	if err != nil {
		return ProcurementFlowPage{}, err
	}
	defer tx.Rollback()
	// 权限校验点：流程选项只对具备申请人资格的账号开放。
	if !svcshared.Principal(session).Has("applicant") {
		return ProcurementFlowPage{}, identity.ErrForbidden
	}
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil {
		return ProcurementFlowPage{}, err
	}
	if schema != migrations.CurrentSchema {
		return ProcurementFlowPage{}, procurement.MultiFlowUnavailable()
	}
	result := ProcurementFlowPage{Items: []ProcurementFlowOption{}, Page: page, PageSize: size}
	var rows []flowstore.ProcurementOption
	if err = flowstore.ReadProcurementOptions(tx, keyword, page, size, &rows, &result.Total); err != nil {
		return result, err
	}
	for _, version := range rows {
		values, err := flowrules.PublishedDesignValues(version.DesignVersion)
		if err != nil {
			return result, err
		}
		result.Items = append(result.Items, ProcurementFlowOption{ID: version.FlowID, Name: values.Name, Description: values.Description, ConfigRevision: version.ConfigRevision, Version: summary.SelectedFlowVersion(version.DesignVersion)})
	}
	if tx.Commit().Error != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}
