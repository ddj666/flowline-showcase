// 申请和任务摘要的批量组装，保持提交快照事实。
package summary

import (
	"database/sql"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// ApplicationSummary 把申请摘要行转换为读模型，时间统一转 UTC。
func ApplicationSummary(record procstore.ApplicationSummaryRecord) domainread.ApplicationSummary {
	x := domainread.ApplicationSummary{Approvers: []domainread.SummaryApprover{}}
	x.ID, x.ApplicationNo = record.ID, record.ApplicationNo.String
	x.Applicant.ID, x.Applicant.Name, x.Applicant.Department = record.ApplicantID, record.ApplicantName, record.ApplicantDepartment
	x.Status, x.Revision = record.Status, record.Revision
	x.Title, x.Amount = database.NullableString(record.Title), database.NullableString(record.Amount)
	x.CreatedAt, x.UpdatedAt = record.CreatedAt.UTC(), record.UpdatedAt.UTC()
	x.SubmittedAt, x.CompletedAt = nullableTime(record.SubmittedAt), nullableTime(record.CompletedAt)
	return x
}

// SubmittedFlowSelection verifies the saved version and uses the submitted names for display.
func SubmittedFlowSelection(selectedID *string, fixed snapshot.SequentialFlow, version flowstore.DesignVersion) (*domainread.FlowSelection, error) {
	if fixed.ID == "" || fixed.FlowID == "" || fixed.VersionNo < 1 || fixed.ID != version.ID || fixed.FlowID != version.FlowID ||
		uint64(fixed.VersionNo) != uint64(version.VersionNo) || (selectedID != nil && *selectedID != fixed.FlowID) {
		return nil, svcshared.ErrReadStorageUnavailable
	}
	displayVersion := SelectedFlowVersion(version)
	return &domainread.FlowSelection{
		SelectedFlowID: &fixed.FlowID,
		SelectedFlow: &domainread.SelectedFlow{
			ID: fixed.FlowID, Name: fixed.Name, Description: fixed.Description, Availability: "available",
			Version: &displayVersion,
		},
	}, nil
}

func SelectedFlowVersion(version flowstore.DesignVersion) domainread.SelectedFlowVersion {
	return domainread.SelectedFlowVersion{ID: version.ID, VersionNo: version.VersionNo, PublishedAt: version.PublishedAt.UTC()}
}

func DraftSelectedFlow(version flowstore.DesignVersion, enabled bool) (domainread.SelectedFlow, error) {
	values, err := flowrules.PublishedDesignValues(version)
	if err != nil {
		return domainread.SelectedFlow{}, err
	}
	availability := "available"
	if !enabled {
		availability = "disabled"
	}
	displayVersion := SelectedFlowVersion(version)
	return domainread.SelectedFlow{
		ID: version.FlowID, Name: values.Name, Description: values.Description,
		Availability: availability, Version: &displayVersion,
	}, nil
}

func summaryAmount(x *domainread.ApplicationSummary) error {
	if x.Amount == nil {
		return nil
	}
	parts := strings.Split(*x.Amount, ".")
	if len(parts) != 2 || len(parts[1]) != 2 {
		return svcshared.ErrReadStorageUnavailable
	}
	whole, e := strconv.ParseInt(parts[0], 10, 64)
	if e != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	fraction, e := strconv.ParseInt(parts[1], 10, 64)
	if e != nil || whole < 0 || whole > 99999999 || fraction < 0 || fraction > 99 {
		return svcshared.ErrReadStorageUnavailable
	}
	cents := whole*100 + fraction
	x.AmountCents = &cents
	return nil
}

// BuildApplicationSummaries converts and enriches a page in its original order.
func BuildApplicationSummaries(tx *gorm.DB, records []procstore.ApplicationSummaryRecord) ([]domainread.ApplicationSummary, error) {
	items := make([]domainread.ApplicationSummary, 0, len(records))
	for _, record := range records {
		items = append(items, ApplicationSummary(record))
	}
	if err := enrichListSummaries(tx, items); err != nil {
		return nil, err
	}
	return items, nil
}

// 每页共享快照、版本与节点读取，循环内不再执行SQL。
func enrichListSummaries(tx *gorm.DB, items []domainread.ApplicationSummary) error {
	if len(items) == 0 {
		return nil
	}
	ids, pending := []string{}, []string{}
	for _, item := range items {
		ids = append(ids, item.ID)
		if item.Status == "pending" {
			pending = append(pending, item.ID)
		}
	}
	rows, err := procstore.ReadListSelections(tx, ids)
	if err != nil || len(rows) != len(items) {
		return svcshared.ErrReadStorageUnavailable
	}
	byID := map[string]procstore.ListSelectionRecord{}
	versionIDs := []string{}
	for _, row := range rows {
		byID[row.ID] = row
		if row.VersionID != nil {
			versionIDs = append(versionIDs, *row.VersionID)
		}
	}
	versions, err := flowstore.ReadListVersions(tx, versionIDs)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	byVersion := map[string]flowstore.DesignVersion{}
	for _, v := range versions {
		byVersion[v.ID] = v
	}
	nodes, err := procstore.ReadListCurrentNodes(tx, pending)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	byNode := map[string]procstore.ListCurrentNode{}
	for _, node := range nodes {
		if _, exists := byNode[node.ApplicationID]; exists {
			return svcshared.ErrReadStorageUnavailable
		}
		byNode[node.ApplicationID] = node
	}
	draftVersions := make(map[string]domainread.SelectedFlow)
	for i := range items {
		x := &items[i]
		if err = summaryAmount(x); err != nil {
			return err
		}
		row, ok := byID[x.ID]
		if !ok {
			return svcshared.ErrReadStorageUnavailable
		}
		x.FlowSelection = &domainread.FlowSelection{SelectedFlowID: row.SelectedFlowID}
		if x.Status == "draft" && row.VersionID == nil {
			// 草稿允许尚未选择/发布流程，此时只返回选择 ID，不返回流程详情。
			continue
		}
		if row.VersionID == nil {
			return svcshared.ErrReadStorageUnavailable
		}
		v, ok := byVersion[*row.VersionID]
		if !ok {
			return svcshared.ErrReadStorageUnavailable
		}
		if x.Status == "draft" {
			if row.SelectedFlowID == nil || v.FlowID != *row.SelectedFlowID {
				return svcshared.ErrReadStorageUnavailable
			}
			selected, decoded := draftVersions[v.ID]
			if !decoded {
				selected, err = DraftSelectedFlow(v, true)
				if err != nil {
					return err
				}
				draftVersions[v.ID] = selected
			}
			if !row.FlowEnabled {
				selected.Availability = "disabled"
			}
			x.SelectedFlow = &selected
			continue
		}
		var snap struct {
			Flow     snapshot.SequentialFlow         `json:"flow"`
			Steps    []snapshot.ApprovalStepSnapshot `json:"steps"`
			Approver snapshot.PersonSnapshot         `json:"approver"`
		}
		if json.Unmarshal(row.Payload, &snap) != nil {
			return svcshared.ErrReadStorageUnavailable
		}
		x.FlowSelection, err = SubmittedFlowSelection(row.SelectedFlowID, snap.Flow, v)
		if err != nil {
			return err
		}
		SetApprovers(x, snap.Steps, snap.Approver)
		if node, active := byNode[x.ID]; active {
			x.CurrentNode = "直属主管审批"
			if node.StepName != nil {
				x.CurrentNode = *node.StepName
			}
			if node.ApproverName != nil {
				x.CurrentApproverName = *node.ApproverName
			} else if len(snap.Steps) == 0 && node.ApproverID != "" && node.ApproverID == snap.Approver.ID {
				x.CurrentApproverName = snap.Approver.Name
			}
		}
	}
	return nil
}

// SetApprovers preserves step order. IDs are used only for counting, never added to the list response.
func SetApprovers(x *domainread.ApplicationSummary, steps []snapshot.ApprovalStepSnapshot, legacy snapshot.PersonSnapshot) {
	x.Approvers = make([]domainread.SummaryApprover, 0, len(steps))
	names := make([]string, 0, len(steps))
	ids := map[string]struct{}{}
	add := func(person snapshot.PersonSnapshot) {
		if strings.TrimSpace(person.Name) == "" {
			return
		}
		x.Approvers = append(x.Approvers, domainread.SummaryApprover{Name: person.Name})
		names = append(names, person.Name)
		ids[person.ID] = struct{}{}
	}
	if len(steps) == 0 {
		add(legacy)
	}
	for _, step := range steps {
		add(step.Approver)
	}
	x.ApproverNames = strings.Join(names, "、")
	x.ApproverCount = len(ids)
}

// BuildTaskSummaries adds step and application summaries for a page of tasks.
func BuildTaskSummaries(tx *gorm.DB, records []model.ApprovalTaskRecord) ([]domainread.Task, error) {
	items := make([]domainread.Task, 0, len(records))
	for _, record := range records {
		items = append(items, TaskFromRecord(record))
	}
	if err := EnrichTaskSteps(tx, items); err != nil {
		return nil, err
	}
	if err := enrichListTasks(tx, items); err != nil {
		return nil, err
	}
	return items, nil
}

// enrichListTasks 按申请去重后批量补齐任务关联的申请摘要，避免 N+1 查询。
func enrichListTasks(tx *gorm.DB, items []domainread.Task) error {
	ids := []string{}
	seen := map[string]bool{}
	for _, item := range items {
		if !seen[item.ApplicationID] {
			seen[item.ApplicationID] = true
			ids = append(ids, item.ApplicationID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := procstore.ReadListApplicationSummaries(tx, ids)
	if err != nil || len(rows) != len(ids) {
		return svcshared.ErrReadStorageUnavailable
	}
	summaries, err := BuildApplicationSummaries(tx, rows)
	if err != nil {
		return err
	}
	byID := map[string]*domainread.ApplicationSummary{}
	for i := range summaries {
		byID[summaries[i].ID] = &summaries[i]
	}
	for i := range items {
		items[i].Application = byID[items[i].ApplicationID]
		if items[i].Application == nil {
			return svcshared.ErrReadStorageUnavailable
		}
	}
	return nil
}

func nullableTime(v sql.NullTime) *time.Time {
	if !v.Valid {
		return nil
	}
	x := v.Time.UTC()
	return &x
}

// TaskFromRecord 把数据库任务行转换为读模型，时间统一转换为 UTC。
func TaskFromRecord(record model.ApprovalTaskRecord) domainread.Task {
	completedAt := record.CompletedAt
	if completedAt != nil {
		value := completedAt.UTC()
		completedAt = &value
	}
	return domainread.Task{
		ID: record.ID, ApplicationID: record.ApplicationID, ApproverID: record.ApproverID,
		Status: record.Status, Result: record.Result, Opinion: record.Opinion,
		CreatedAt: record.CreatedAt.UTC(), CompletedAt: completedAt,
	}
}

// EnrichTaskSteps 批量补齐任务的步骤元数据，任一行缺失都视为数据不一致。
func EnrichTaskSteps(tx *gorm.DB, tasks []domainread.Task) error {
	if len(tasks) == 0 {
		return nil
	}
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil || schema != migrations.CurrentSchema {
		return svcshared.ErrReadStorageUnavailable
	}
	ids := make([]string, 0, len(tasks))
	for _, task := range tasks {
		ids = append(ids, task.ID)
	}
	metadata, err := procstore.ReadTaskStepMetadata(tx, ids)
	if err != nil || len(metadata) != len(tasks) {
		return svcshared.ErrReadStorageUnavailable
	}
	byID := make(map[string]procstore.TaskStepMetadata, len(metadata))
	for _, row := range metadata {
		byID[row.ID] = row
	}
	for i := range tasks {
		row, exists := byID[tasks[i].ID]
		if !exists {
			return svcshared.ErrReadStorageUnavailable
		}
		tasks[i].StepID, tasks[i].StepOrder, tasks[i].StepName = row.StepID, row.StepOrder, row.StepName
	}
	return nil
}
