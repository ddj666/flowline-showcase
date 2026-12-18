package command

import (
	"encoding/json"
)

const (
	MultiFlowWriteContract = "go-api-multiflow-v1"
)

type FinalizeRequest struct {
	ContractVersion string          `json:"contractVersion"`
	Confirmed       bool            `json:"confirmed"`
	Command         OriginalCommand `json:"command"`
}

type OriginalCommand struct {
	SelectedFlowID        *string         `json:"selectedFlowId,omitempty"`
	SelectionProvided     bool            `json:"-"`
	WriteContract         string          `json:"writeContract,omitempty"`
	Action                string          `json:"action"`
	Method                string          `json:"method"`
	Path                  string          `json:"path"`
	TargetID              *string         `json:"targetId"`
	ExpectedRevision      *uint64         `json:"expectedRevision,omitempty"`
	ExpectedDraftRevision *uint64         `json:"expectedDraftRevision,omitempty"`
	Values                json.RawMessage `json:"values,omitempty"`
	SourceApplicationID   *string         `json:"sourceApplicationId,omitempty"`
	ApprovalBasis         string          `json:"approvalBasis,omitempty"`
	Result                string          `json:"result,omitempty"`
	Opinion               *string         `json:"opinion,omitempty"`
	Status                string          `json:"status,omitempty"`
}

type OperationState struct {
	ContractVersion string          `json:"contractVersion,omitempty"`
	Status          string          `json:"status"`
	OperationID     string          `json:"operationId"`
	Action          string          `json:"action,omitempty"`
	Result          json.RawMessage `json:"result,omitempty"`
	Error           json.RawMessage `json:"error,omitempty"`
}
