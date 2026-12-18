package flow

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"

	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

func (s *FlowService) createDesignFlow(tx *gorm.DB, userID string, c domaincmd.FlowDesignCommand, now time.Time) (CreateFlowResult, error) {
	result := CreateFlowResult{OperationStatus: "succeeded"}
	availability, err := designAvailability(tx, c.Values.Steps, true)
	if err != nil {
		return result, err
	}
	for _, person := range availability {
		if !person.Available {
			return result, svcshared.DesignFieldError("INVALID_INPUT", "只能新选有效审批人员", 422, []workflow.FieldError{{Field: "values.steps", Code: "unavailable", Message: "指定人员不可用", StepID: person.StepID}})
		}
	}
	id, err := identifier.NewV4()
	if err != nil {
		return result, err
	}

	content := c.Values.Content()
	hash, err := content.Hash()
	if err != nil {
		return result, err
	}
	definition, err := json.Marshal(content.Definition)
	if err != nil {
		return result, err
	}
	if err = flowstore.InsertManagedFlow(tx, map[string]any{"id": id, "business_type": "procurement", "name": c.Values.Name, "enabled": false, "draft_revision": 0, "config_revision": 0, "updated_at": now}); err != nil {
		return result, err
	}
	if err = flowstore.InsertManagedDraft(tx, map[string]any{"flow_id": id, "revision": 0, "name": c.Values.Name, "description": c.Values.Description, "definition": string(definition), "content_hash": hash[:], "updated_by": userID, "updated_at": now}); err != nil {
		return result, err
	}
	result.FlowID = id
	return result, nil
}

func (s *FlowService) saveDesignDraft(tx *gorm.DB, flow flowstore.DesignFlow, userID string, command domaincmd.FlowDesignCommand, now time.Time) (readmodel.SaveFlowDraftResult, error) {
	row, err := flowstore.ReadDesignDraft(tx, flow.ID, true)
	if err != nil {
		return readmodel.SaveFlowDraftResult{}, designLookupError(err)
	}
	if row.Revision != *command.ExpectedRevision {
		return readmodel.SaveFlowDraftResult{}, svcshared.ServiceError("REVISION_CONFLICT", "草稿已被其他管理员修改，请查看最新内容", 409, false, "", "")
	}
	old, err := designDraftValues(row)
	if err != nil {
		return readmodel.SaveFlowDraftResult{}, err
	}
	values := *command.Values
	previous := map[string]workflow.Step{}
	for _, step := range old.Steps {
		previous[step.ID] = step
	}
	var fields []workflow.FieldError
	for i, step := range values.Steps {
		if _, exists := previous[step.ID]; !exists && !identifier.ValidUUID(step.ID) {
			fields = append(fields, workflow.FieldError{Field: fmt.Sprintf("values.steps[%d].id", i), Code: "invalidFormat", Message: "新增步骤必须使用UUID编号", StepID: step.ID})
		}
	}
	availability, err := designAvailability(tx, values.Steps, true)
	if err != nil {
		return readmodel.SaveFlowDraftResult{}, err
	}
	warnings := []readmodel.AssigneeAvailability{}
	for _, person := range availability {
		if person.Available {
			continue
		}
		prior, ok := previous[person.StepID]
		retained := ok && prior.Assignee != nil && prior.Assignee.Type == workflow.SpecifiedUser && prior.Assignee.UserID != nil && *prior.Assignee.UserID == person.UserID
		if retained {
			warnings = append(warnings, person)
			continue
		}
		for i, step := range values.Steps {
			if step.ID == person.StepID {
				fields = append(fields, workflow.FieldError{Field: fmt.Sprintf("values.steps[%d].assignee.userId", i), Code: "unavailable", Message: "只能新选有效且具有审批资格的人员", StepID: step.ID})
			}
		}
	}
	if len(fields) > 0 {
		return readmodel.SaveFlowDraftResult{}, svcshared.DesignFieldError("INVALID_INPUT", "流程草稿配置不合法", 422, fields)
	}
	hash, err := values.Content().Hash()
	if err != nil {
		return readmodel.SaveFlowDraftResult{}, err
	}
	result := readmodel.SaveFlowDraftResult{FlowID: flow.ID, DraftRevision: row.Revision, Warnings: warnings, OperationStatus: "succeeded"}
	if domaincmd.EqualHash(hash[:], row.ContentHash) {
		return result, nil
	}
	if row.Revision >= domaincmd.MaxSafeInteger {
		return result, svcshared.ServiceError("INVALID_STATE", "草稿修订不能继续增加", 409, false, "", "")
	}
	definition, err := json.Marshal(values.Content().Definition)
	if err != nil {
		return result, err
	}
	updated := flowstore.UpdateDesignDraft(tx, flow.ID, row.Revision, map[string]any{"revision": row.Revision + 1,
		"name": values.Name, "description": values.Description, "definition": string(definition), "content_hash": hash[:],
		"updated_by": userID, "updated_at": now})
	if updated.Error != nil {
		return result, updated.Error
	}
	if updated.RowsAffected != 1 {
		return result, errors.New("shared draft update affected an unexpected number of rows")
	}
	result.DraftRevision, result.Changed = row.Revision+1, true
	return result, nil
}

func (s *FlowService) publishDesign(tx *gorm.DB, flow flowstore.DesignFlow, userID string, command domaincmd.FlowDesignCommand, now time.Time) (readmodel.PublishFlowResult, error) {
	revision := *command.ExpectedDraftRevision
	result := readmodel.PublishFlowResult{FlowID: flow.ID, SourceDraftRevision: revision, Enabled: flow.Enabled,
		ConfigRevision: flow.ConfigRevision, OperationStatus: "succeeded"}
	receipt, err := flowstore.ReadDesignReceipt(tx, flow.ID, revision)
	if err == nil {
		result.VersionID, result.VersionNo, result.Outcome, result.PublishedAt = receipt.VersionID, receipt.VersionNo, receipt.Outcome, receipt.PublishedAt.UTC()
		return result, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return result, err
	}
	draft, err := flowstore.ReadDesignDraft(tx, flow.ID, true)
	if err != nil {
		return result, designLookupError(err)
	}
	if draft.Revision != revision {
		return result, svcshared.ServiceError("REVISION_CONFLICT", "待发布草稿已变化，请重新查看并确认", 409, false, "", "")
	}
	values, err := designDraftValues(draft)
	if err != nil {
		return result, err
	}
	if fields := workflow.PublicationFields(values); len(fields) > 0 {
		return result, svcshared.DesignFieldError("INVALID_INPUT", "发布前请补齐流程配置", 422, fields)
	}
	availability, err := designAvailability(tx, values.Steps, true)
	if err != nil {
		return result, err
	}
	var fields []workflow.FieldError
	for _, person := range availability {
		if !person.Available {
			for i, step := range values.Steps {
				if step.ID == person.StepID {
					fields = append(fields, workflow.FieldError{Field: fmt.Sprintf("values.steps[%d].assignee.userId", i), Code: "unavailable", Message: "该步骤指定人员当前不可审批", StepID: step.ID})
				}
			}
		}
	}
	if len(fields) > 0 {
		return result, svcshared.DesignFieldError("FLOW_ASSIGNEE_UNAVAILABLE", "指定审批人员状态已变化", 409, fields)
	}
	hash, err := values.Content().Hash()
	if err != nil {
		return result, err
	}
	result.Outcome = "published"
	if flow.LatestVersionID != nil {
		current, err := flowstore.ReadDesignVersion(tx, flow.ID, *flow.LatestVersionID)
		if err != nil {
			return result, err
		}
		published, err := flowrules.PublishedDesignValues(current)
		if err != nil {
			return result, err
		}
		currentHash, err := published.Content().Hash()
		if err != nil {
			return result, err
		}
		if domaincmd.EqualHash(hash[:], currentHash[:]) {
			result.VersionID, result.VersionNo, result.PublishedAt, result.Outcome = current.ID, current.VersionNo, current.PublishedAt.UTC(), "unchanged"
		}
	}
	if result.Outcome == "published" {
		if flow.ConfigRevision >= domaincmd.MaxSafeInteger {
			return result, svcshared.ServiceError("INVALID_STATE", "流程配置修订不能继续增加", 409, false, "", "")
		}
		number, err := flowstore.DesignMaxVersion(tx, flow.ID)
		if err != nil {
			return result, err
		}
		if number >= math.MaxUint32 {
			return result, svcshared.ServiceError("INVALID_STATE", "发布版本号不能继续增加", 409, false, "", "")
		}
		_, err = flowrules.FlowDesignSchema(tx)
		if err != nil {
			return result, err
		}
		id, err := identifier.NewV4()
		if err != nil {
			return result, err
		}
		definition, err := json.Marshal(values.Content().Definition)
		if err != nil {
			return result, err
		}
		result.VersionID, result.VersionNo, result.PublishedAt = id, uint32(number+1), now
		inserted := flowstore.InsertDesignVersion(tx, map[string]any{"id": id, "flow_id": flow.ID, "version_no": result.VersionNo,
			"name_snapshot": values.Name, "description_snapshot": values.Description, "graph_snapshot": string(definition), "assignee_rule": "sequential",
			"definition_schema_version": 2, "content_hash": hash[:], "published_by": userID, "published_at": result.PublishedAt})
		if inserted.Error != nil {
			return result, inserted.Error
		}
		updated := flowstore.UpdateDesignHead(tx, flow.ID, flow.ConfigRevision, map[string]any{"name": values.Name,
			"latest_version_id": id, "config_revision": flow.ConfigRevision + 1, "updated_at": result.PublishedAt})
		if updated.Error != nil {
			return result, updated.Error
		}
		if updated.RowsAffected != 1 {
			return result, errors.New("published flow head update did not affect one row")
		}
		result.ConfigRevision++
	}
	stored := flowstore.InsertDesignReceipt(tx, map[string]any{"flow_id": flow.ID, "draft_revision": revision, "version_id": result.VersionID,
		"content_hash": hash[:], "outcome": result.Outcome, "confirmed_by": userID, "confirmed_at": now})
	if stored.Error != nil {
		return result, stored.Error
	}
	return result, nil
}
