package readmodel

import (
	"time"

	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
)

type SummaryApprover struct {
	Name string `json:"name"`
}

type ApplicationSummary struct {
	AmountCents         *int64            `json:"amountCents"`
	CurrentNode         string            `json:"currentNode"`
	CurrentApproverName string            `json:"currentApproverName,omitempty"`
	Approvers           []SummaryApprover `json:"approvers"`
	ApproverCount       int               `json:"approverCount"`
	ApproverNames       string            `json:"approverNames"`

	*FlowSelection
	ID            string                  `json:"id"`
	ApplicationNo string                  `json:"applicationNo"`
	Applicant     snapshot.PersonSnapshot `json:"applicant"`
	Status        string                  `json:"status"`
	Revision      uint64                  `json:"revision"`
	Title         *string                 `json:"title"`
	Amount        *string                 `json:"amount"`
	CreatedAt     time.Time               `json:"createdAt"`
	UpdatedAt     time.Time               `json:"updatedAt"`
	SubmittedAt   *time.Time              `json:"submittedAt"`
	CompletedAt   *time.Time              `json:"completedAt"`
}

type ApplicationPage struct {
	PageMeta
	Items       []ApplicationSummary `json:"items"`
	Departments []string             `json:"departments,omitempty"`
}

type ApplicationFilter struct {
	Scope, Keyword, Status, FromDate, ToDate, DateField                          string
	Department, SubmittedFrom, SubmittedTo, CompletedFrom, CompletedTo, Decision string
	Page, PageSize                                                               int
	OmitDepartments                                                              bool
}

type Line struct {
	LineID    string  `json:"lineId"`
	Name      *string `json:"name"`
	Spec      *string `json:"spec"`
	Unit      *string `json:"unit"`
	Quantity  *int    `json:"quantity"`
	UnitPrice *string `json:"unitPrice"`
	Subtotal  *string `json:"subtotal"`
}

type Values struct {
	Title    *string `json:"title"`
	Purpose  *string `json:"purpose"`
	NeedDate *string `json:"needDate"`
	Remarks  *string `json:"remarks"`
	Amount   *string `json:"amount"`
	Lines    []Line  `json:"lines"`
}

// ValuesFromSnapshot converts the submitted values while preserving nil and empty line lists.
func ValuesFromSnapshot(value snapshot.SubmittedValues) Values {
	out := Values{Title: &value.Title, Purpose: &value.Purpose, NeedDate: &value.NeedDate, Remarks: value.Remarks, Amount: &value.Amount}
	if value.Lines != nil {
		out.Lines = make([]Line, len(value.Lines))
		for i, line := range value.Lines {
			out.Lines[i] = Line{LineID: line.LineID, Name: &line.Name, Spec: line.Spec, Unit: &line.Unit, Quantity: &line.Quantity, UnitPrice: &line.UnitPrice, Subtotal: &line.Subtotal}
		}
	}
	return out
}

type ApplicationEvent struct {
	Sequence            uint64    `json:"sequence"`
	Kind                string    `json:"kind"`
	ActorName           string    `json:"actorName"`
	Opinion             *string   `json:"opinion"`
	OccurredAt          time.Time `json:"occurredAt"`
	OperationID         string    `json:"operationId"`
	SourceApplicationID *string   `json:"sourceApplicationId,omitempty"`
}

type ApplicationDetail struct {
	SequentialSnapshot *snapshot.SequentialSubmissionSnapshot `json:"sequentialSnapshot,omitempty"`
	ApprovalSteps      []ApprovalStepProgress                 `json:"approvalSteps,omitempty"`
	Application        ApplicationSummary                     `json:"application"`
	Values             Values                                 `json:"values"`
	Tasks              []Task                                 `json:"tasks"`
	Events             []ApplicationEvent                     `json:"events"`
}

type SequentialApprovalPreview struct {
	*FlowSelection
	PreviewContextID     string                          `json:"previewContextId,omitempty"`
	ApprovalBasisVersion string                          `json:"approvalBasisVersion,omitempty"`
	ApplicationID        string                          `json:"applicationId"`
	ApplicationRevision  uint64                          `json:"applicationRevision"`
	Steps                []snapshot.ApprovalStepSnapshot `json:"steps"`
	CanSubmit            bool                            `json:"canSubmit"`
	Reasons              []workflow.SubmissionBlocker    `json:"reasons"`
	FieldErrors          []draftvalues.FieldError        `json:"fieldErrors,omitempty"`
	ApprovalBasis        *string                         `json:"approvalBasis"`
}
