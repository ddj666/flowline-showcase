package flow

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

type flowReadRow struct {
	ID, Name                 string
	Enabled                  bool
	ConfigRevision           uint64
	VersionID, VersionFlowID sql.NullString
	VersionNo                sql.NullInt64
	VersionName              sql.NullString
	VersionPublishedAt       sql.NullTime
	VersionAssigneeRule      sql.NullString
}

func (s *FlowService) beginFlowDesign(ctx context.Context, token, generation, flowID string) (*gorm.DB, int, error) {
	if !identifier.ValidFlowID(flowID) {
		return nil, 0, svcshared.ErrReadInvalidInput
	}
	tx, session, err := s.begin(ctx, token, generation)
	if err != nil {
		return nil, 0, err
	}
	fail := func(err error) (*gorm.DB, int, error) { tx.Rollback(); return nil, 0, err }
	if !identity.CanManageFlow(svcshared.Principal(session)) {
		return fail(identity.ErrForbidden)
	}
	schema, err := flowrules.FlowDesignSchema(tx)
	if err != nil {
		return fail(err)
	}
	if _, err := readDesignFlow(tx, flowID, false); err != nil {
		return fail(err)
	}
	return tx, schema, nil
}

func readDesignFlow(tx *gorm.DB, flowID string, lock bool) (flowstore.DesignFlow, error) {
	flow, err := flowstore.ReadDesignFlow(tx, flowID, lock)
	return flow, svcshared.DbErr(err)
}

func (s *FlowService) FlowDraft(ctx context.Context, token, generation, flowID string) (readmodel.ManagedFlowDraft, error) {
	tx, _, err := s.beginFlowDesign(ctx, token, generation, flowID)
	if err != nil {
		return readmodel.ManagedFlowDraft{}, err
	}
	defer tx.Rollback()
	row, err := flowstore.ReadDesignDraft(tx, flowID, false)
	if err != nil {
		return readmodel.ManagedFlowDraft{}, svcshared.DbErr(err)
	}
	values, err := designDraftValues(row)
	if err != nil {
		return readmodel.ManagedFlowDraft{}, err
	}
	for i, step := range values.Steps {
		if step.Assignee != nil && step.Assignee.Type == workflow.SpecifiedUser && step.Assignee.UserID == nil {
			values.Steps[i].Assignee = nil
		}
	}
	availability, err := designAvailability(tx, values.Steps, false)
	if err != nil {
		return readmodel.ManagedFlowDraft{}, svcshared.ErrReadStorageUnavailable
	}
	result := readmodel.ManagedFlowDraft{FlowID: flowID, DraftRevision: row.Revision, Values: values,
		UpdatedAt: row.UpdatedAt.UTC(), UpdatedBy: row.UpdatedBy, AssigneeAvailability: availability}
	if tx.Commit().Error != nil {
		return readmodel.ManagedFlowDraft{}, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}

func designDraftValues(row flowstore.DesignDraft) (workflow.Values, error) {
	var definition workflow.Definition
	if json.Unmarshal(row.Definition, &definition) != nil || definition.SchemaVersion != 2 {
		return workflow.Values{}, svcshared.ErrReadStorageUnavailable
	}
	values, fields := workflow.NormalizeDraft(workflow.Values{Name: row.Name, Description: row.Description, Steps: definition.Steps})
	if len(fields) != 0 {
		return workflow.Values{}, svcshared.ErrReadStorageUnavailable
	}
	hash, err := values.Content().Hash()
	if err != nil || !domaincmd.EqualHash(hash[:], row.ContentHash) {
		return workflow.Values{}, svcshared.ErrReadStorageUnavailable
	}
	return values, nil
}

func designAvailability(tx *gorm.DB, steps []workflow.Step, lock bool) ([]readmodel.AssigneeAvailability, error) {
	ids := []string{}
	seen := map[string]bool{}
	for _, step := range steps {
		if step.Assignee != nil && step.Assignee.Type == workflow.SpecifiedUser && step.Assignee.UserID != nil && !seen[*step.Assignee.UserID] {
			id := *step.Assignee.UserID
			seen[id] = true
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	people, err := flowstore.ReadDesignPeople(tx, ids, lock)
	if err != nil {
		return nil, err
	}
	byID := map[string]flowstore.DesignPerson{}
	for _, person := range people {
		byID[person.ID] = person
	}
	result := make([]readmodel.AssigneeAvailability, 0, len(ids))
	for _, step := range steps {
		if step.Assignee == nil || step.Assignee.Type != workflow.SpecifiedUser || step.Assignee.UserID == nil {
			continue
		}
		id := *step.Assignee.UserID
		person, found := byID[id]
		reason := ""
		if !found {
			reason = "notFound"
		} else if !person.Active {
			reason = "inactive"
		} else if !person.IsApprover {
			reason = "notApprover"
		}
		result = append(result, readmodel.AssigneeAvailability{StepID: step.ID, UserID: id, Name: person.Name, Department: person.Department, Available: reason == "", Reason: reason})
	}
	return result, nil
}

func (s *FlowService) ApproverCandidates(ctx context.Context, token, generation, flowID, keyword string, page, size int) (readmodel.ApproverCandidatePage, error) {
	keyword = strings.TrimSpace(keyword)
	if err := svcshared.ValidatePageForOffset(page, size); err != nil || !svcshared.ValidateText(keyword, 100) || strings.IndexByte(keyword, 0) >= 0 {
		return readmodel.ApproverCandidatePage{}, svcshared.ErrReadInvalidInput
	}
	tx, _, err := s.beginCandidateRead(ctx, token, generation, flowID)
	if err != nil {
		return readmodel.ApproverCandidatePage{}, err
	}
	defer tx.Rollback()
	var rows []flowstore.DesignPerson
	result := readmodel.ApproverCandidatePage{Items: []readmodel.ApproverCandidate{}}
	if err := flowstore.ReadDesignCandidates(tx, keyword, page, size, &rows, &result.Total); err != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	for _, row := range rows {
		result.Items = append(result.Items, readmodel.ApproverCandidate{ID: row.ID, Name: row.Name, Department: row.Department, Available: true})
	}
	result.Page, result.PageSize, result.DataUpdatedAt = page, size, s.now().UTC()
	if tx.Commit().Error != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}

func (s *FlowService) ManagedFlowVersion(ctx context.Context, token, generation, flowID, versionID string) (readmodel.ManagedFlowVersion, error) {
	if !identifier.ValidUUID(versionID) {
		return readmodel.ManagedFlowVersion{}, svcshared.ErrReadInvalidInput
	}
	tx, _, err := s.beginFlowDesign(ctx, token, generation, flowID)
	if err != nil {
		return readmodel.ManagedFlowVersion{}, err
	}
	defer tx.Rollback()
	row, err := flowstore.ReadDesignVersion(tx, flowID, versionID)
	if err != nil {
		return readmodel.ManagedFlowVersion{}, svcshared.DbErr(err)
	}
	result, err := managedVersion(row, true)
	if err != nil {
		return result, err
	}
	if tx.Commit().Error != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}

func (s *FlowService) ManagedFlowVersions(ctx context.Context, token, generation, flowID string, page, size int) (readmodel.ManagedFlowVersionPage, error) {
	if err := svcshared.ValidatePageForOffset(page, size); err != nil {
		return readmodel.ManagedFlowVersionPage{}, svcshared.ErrReadInvalidInput
	}
	tx, _, err := s.beginFlowDesign(ctx, token, generation, flowID)
	if err != nil {
		return readmodel.ManagedFlowVersionPage{}, err
	}
	defer tx.Rollback()
	var rows []flowstore.DesignVersion
	result := readmodel.ManagedFlowVersionPage{Items: []readmodel.ManagedFlowVersion{}}
	if flowstore.ReadDesignVersions(tx, flowID, page, size, &rows, &result.Total) != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	for _, row := range rows {
		version, err := managedVersion(row, false)
		if err != nil {
			return result, err
		}
		result.Items = append(result.Items, version)
	}
	result.Page, result.PageSize, result.DataUpdatedAt = page, size, s.now().UTC()
	if tx.Commit().Error != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}

func managedVersion(row flowstore.DesignVersion, includeSteps bool) (readmodel.ManagedFlowVersion, error) {
	values, err := flowrules.PublishedDesignValues(row)
	if err != nil {
		return readmodel.ManagedFlowVersion{}, err
	}
	result := readmodel.ManagedFlowVersion{ID: row.ID, FlowID: row.FlowID, VersionNo: row.VersionNo, Name: values.Name,
		Description: values.Description, AssigneeRule: row.AssigneeRule, SchemaVersion: row.DefinitionSchemaVersion,
		PublishedBy: row.PublishedBy, PublishedAt: row.PublishedAt.UTC()}
	if includeSteps {
		result.Steps = values.Steps
	}
	return result, nil
}

func designLookupError(err error) error {
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, svcshared.ErrReadNotFound) {
		return svcshared.ServiceError("NOT_FOUND", "流程或草稿不存在", 404, false, "", "")
	}
	return err
}

type ManagedFlowSummary struct {
	domainread.ReadFlowSummary
	DraftName        string    `json:"draftName"`
	DraftDescription string    `json:"draftDescription"`
	DraftRevision    uint64    `json:"draftRevision"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

type ManagedFlowPage struct {
	Items    []ManagedFlowSummary `json:"items"`
	Total    int64                `json:"total"`
	Page     int                  `json:"page"`
	PageSize int                  `json:"pageSize"`
}

func (s *FlowService) ManagedFlows(ctx context.Context, token, generation, keyword, status string, page, size int) (ManagedFlowPage, error) {
	keyword = strings.TrimSpace(keyword)
	if status == "" {
		status = "all"
	}
	if (status != "all" && status != "enabled" && status != "disabled") || !svcshared.ValidateText(keyword, 100) || strings.IndexByte(keyword, 0) >= 0 {
		return ManagedFlowPage{}, svcshared.ErrReadInvalidInput
	}
	if err := svcshared.ValidatePageForOffset(page, size); err != nil {
		return ManagedFlowPage{}, svcshared.ErrReadInvalidInput
	}
	tx, _, err := s.beginCandidateRead(ctx, token, generation, "")
	if err != nil {
		return ManagedFlowPage{}, err
	}
	defer tx.Rollback()
	var rows []struct {
		Summary          flowReadRow `gorm:"embedded"`
		DraftName        string
		DraftDescription string
		DraftRevision    uint64
		UpdatedAt        time.Time
	}
	result := ManagedFlowPage{Items: []ManagedFlowSummary{}, Page: page, PageSize: size}
	if flowstore.ReadManagedFlows(tx, keyword, status, page, size, &rows, &result.Total) != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	for _, r := range rows {
		row := r.Summary
		summary := domainread.ReadFlowSummary{ID: row.ID, Name: row.Name, Enabled: row.Enabled, ConfigRevision: row.ConfigRevision}
		if row.VersionID.Valid {
			summary.LatestVersion = &domainread.ReadFlowVersion{ID: row.VersionID.String, FlowID: row.VersionFlowID.String, VersionNo: int(row.VersionNo.Int64), Name: row.VersionName.String, PublishedAt: row.VersionPublishedAt.Time.UTC(), AssigneeRule: row.VersionAssigneeRule.String}
		}
		result.Items = append(result.Items, ManagedFlowSummary{ReadFlowSummary: summary, DraftName: r.DraftName, DraftDescription: r.DraftDescription, DraftRevision: r.DraftRevision, UpdatedAt: r.UpdatedAt.UTC()})
	}
	if tx.Commit().Error != nil {
		return result, svcshared.ErrReadStorageUnavailable
	}
	return result, nil
}
