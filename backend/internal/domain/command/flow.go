package command

import (
	"fmt"

	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
)

type FlowStatusRequest struct {
	OperationID      string `json:"operationId"`
	ExpectedRevision uint64 `json:"expectedRevision"`
	Status           string `json:"status"`
}

type FlowDraftRequest struct {
	OperationID      string          `json:"operationId"`
	ExpectedRevision uint64          `json:"expectedRevision"`
	Values           workflow.Values `json:"values"`
}

type FlowPublishRequest struct {
	OperationID           string `json:"operationId"`
	ExpectedDraftRevision uint64 `json:"expectedDraftRevision"`
}

const FlowStatusPath = "/api/flows/{flowId}/status"

// NewFlowStatusCommand builds the command used for flow status changes and finalization.
func NewFlowStatusCommand(flowID string, revision uint64, status string) NormalizedFlowCommand {
	return NormalizedFlowCommand{Action: FlowStatusAction, Method: "PUT", Path: FlowStatusPath, TargetID: flowID, ExpectedRevision: revision, Status: status}
}

const SaveFlowDraftAction = "saveFlowDraft"

const PublishFlowAction = "publishFlow"

const SaveFlowDraftPath = "/api/flows/{flowId}/draft"

const PublishFlowPath = "/api/flows/{flowId}/publish"

type FlowDesignCommand struct {
	WriteContract         string           `json:"writeContract,omitempty"`
	Action                string           `json:"action"`
	Method                string           `json:"method"`
	Path                  string           `json:"path"`
	TargetID              string           `json:"targetId"`
	ExpectedRevision      *uint64          `json:"expectedRevision,omitempty"`
	ExpectedDraftRevision *uint64          `json:"expectedDraftRevision,omitempty"`
	Values                *workflow.Values `json:"values,omitempty"`
}

func NormalizeSaveFlowCommand(flowID string, request FlowDraftRequest) (FlowDesignCommand, []workflow.FieldError) {
	values, fields := workflow.NormalizeDraft(request.Values)
	if len(fields) != 0 {
		return FlowDesignCommand{}, fields
	}
	revision := request.ExpectedRevision
	return FlowDesignCommand{Action: SaveFlowDraftAction, Method: "PUT", Path: SaveFlowDraftPath, TargetID: flowID, ExpectedRevision: &revision, Values: &values}, nil
}

func PublishFlowCommand(flowID string, revision uint64) FlowDesignCommand {
	return FlowDesignCommand{Action: PublishFlowAction, Method: "POST", Path: PublishFlowPath, TargetID: flowID, ExpectedDraftRevision: &revision}
}

type NormalizedFlowCommand struct {
	Action           string `json:"action"`
	Method           string `json:"method"`
	Path             string `json:"path"`
	TargetID         string `json:"targetId"`
	ExpectedRevision uint64 `json:"expectedRevision"`
	Status           string `json:"status"`
}

const CreateFlowAction = "createFlow"

func NormalizeCreateFlowCommand(input workflow.Values) (FlowDesignCommand, []workflow.FieldError) {
	values, fields := workflow.NormalizeDraft(input)
	for i, step := range values.Steps {
		if !identifier.ValidUUID(step.ID) {
			fields = append(fields, workflow.FieldError{Field: fmt.Sprintf("values.steps[%d].id", i), Code: "invalidFormat", Message: "新增步骤必须使用UUID编号", StepID: step.ID})
		}
	}
	if len(fields) > 0 {
		return FlowDesignCommand{}, fields
	}
	return FlowDesignCommand{WriteContract: MultiFlowWriteContract, Action: CreateFlowAction, Method: "POST", Path: "/api/flows", Values: &values}, nil
}

const FlowStatusAction = "updateFlowStatus"
