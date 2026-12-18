package command

import (
	"encoding/json"
	"time"

	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
)

type DraftRequest struct {
	WriteContract       string
	SelectionProvided   bool
	SelectedFlowID      *string
	OperationID         string
	ExpectedRevision    uint64
	SourceApplicationID *string
	Values              draftvalues.Input
}

type DraftResult struct {
	*readmodel.FlowSelection
	ApplicationID   string `json:"applicationId"`
	ApplicationNo   string `json:"applicationNo"`
	Revision        uint64 `json:"revision"`
	Status          string `json:"status"`
	OperationStatus string `json:"operationStatus"`
}

type SubmitRequest struct {
	WriteContract    string `json:"-"`
	OperationID      string `json:"operationId"`
	ExpectedRevision uint64 `json:"expectedRevision"`
	ApprovalBasis    string `json:"approvalBasis"`
}

type SubmitResult struct {
	// SnapshotSchemaVersion 仅用于原样重放已有提交回执。
	SnapshotSchemaVersion int       `json:"snapshotSchemaVersion,omitempty"`
	ApplicationID         string    `json:"applicationId"`
	ApplicationNo         string    `json:"applicationNo"`
	Revision              uint64    `json:"revision"`
	Status                string    `json:"status"`
	TaskID                string    `json:"taskId"`
	SubmittedAt           time.Time `json:"submittedAt"`
	OperationStatus       string    `json:"operationStatus"`
}

type DecisionRequest struct {
	OperationID string  `json:"operationId"`
	Result      string  `json:"result"`
	Opinion     *string `json:"opinion"`
}

type DecisionResult struct {
	StepID                 string     `json:"stepId,omitempty"`
	ApplicationCompletedAt *time.Time `json:"applicationCompletedAt,omitempty"`
	NextTaskID             *string    `json:"nextTaskId,omitempty"`
	TaskID                 string     `json:"taskId"`
	ApplicationID          string     `json:"applicationId"`
	ApplicationRevision    uint64     `json:"applicationRevision,omitempty"`
	Result                 string     `json:"result"`
	ApplicationStatus      string     `json:"applicationStatus"`
	CompletedAt            time.Time  `json:"completedAt"`
	OperationStatus        string     `json:"operationStatus"`
}

// 单主管结果按原字段输出，多步骤结果显式保留空的后续任务与完成时间。
func (r DecisionResult) MarshalJSON() ([]byte, error) {
	type resultAlias DecisionResult
	if r.StepID == "" {
		return json.Marshal(resultAlias(r))
	}
	return json.Marshal(struct {
		resultAlias
		ApplicationCompletedAt *time.Time `json:"applicationCompletedAt"`
		NextTaskID             *string    `json:"nextTaskId"`
	}{resultAlias(r), r.ApplicationCompletedAt, r.NextTaskID})
}
