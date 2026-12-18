package dto

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
)

// HTTP 响应的金额与容器结构；字段名和 JSON 标记是接口契约。

type ApplicationSummaryJSON struct {
	*readmodel.FlowSelection
	ID                  string                      `json:"id"`
	ApplicationNo       string                      `json:"applicationNo"`
	Applicant           snapshot.PersonSnapshot     `json:"applicant"`
	Status              string                      `json:"status"`
	Revision            uint64                      `json:"revision"`
	Title               *string                     `json:"title"`
	AmountCents         *int64                      `json:"amountCents"`
	CurrentNode         string                      `json:"currentNode"`
	CurrentApproverName string                      `json:"currentApproverName,omitempty"`
	Approvers           []readmodel.SummaryApprover `json:"approvers"`
	ApproverCount       int                         `json:"approverCount"`
	ApproverNames       string                      `json:"approverNames"`
	CreatedAt           time.Time                   `json:"createdAt"`
	UpdatedAt           time.Time                   `json:"updatedAt"`
	SubmittedAt         *time.Time                  `json:"submittedAt"`
	CompletedAt         *time.Time                  `json:"completedAt"`
}

type LineJSON struct {
	LineID         string  `json:"lineId"`
	Name           *string `json:"name"`
	Spec           *string `json:"spec"`
	Unit           *string `json:"unit"`
	Quantity       *int    `json:"quantity"`
	UnitPriceCents *int64  `json:"unitPriceCents"`
	SubtotalCents  *int64  `json:"subtotalCents"`
}

type ValuesJSON struct {
	Title       *string    `json:"title"`
	Purpose     *string    `json:"purpose"`
	NeedDate    *string    `json:"needDate"`
	Remarks     *string    `json:"remarks"`
	AmountCents *int64     `json:"amountCents"`
	Lines       []LineJSON `json:"lines"`
}

type TaskJSON struct {
	readmodel.Task
	Application *ApplicationSummaryJSON `json:"application,omitempty"`
}

type SequentialSnapshotJSON struct {
	snapshot.SequentialSubmissionSnapshot
	Values ValuesJSON `json:"values"`
}

type DetailJSON struct {
	readmodel.ApplicationDetail
	Application        ApplicationSummaryJSON  `json:"application"`
	Values             ValuesJSON              `json:"values"`
	Tasks              []TaskJSON              `json:"tasks"`
	SequentialSnapshot *SequentialSnapshotJSON `json:"sequentialSnapshot,omitempty"`
}

type ApplicationPageJSON struct {
	readmodel.ApplicationPage
	Items []ApplicationSummaryJSON `json:"items"`
}

type TaskPageJSON struct {
	readmodel.TaskPage
	Items []TaskJSON `json:"items"`
}

type DashboardJSON struct {
	readmodel.Dashboard
	RecentApplications []ApplicationSummaryJSON `json:"recentApplications"`
	TodoTasks          []TaskJSON               `json:"todoTasks"`
}

// 响应类型只替换金额及其容器，不改变领域对象、快照或原操作内容。

func responseCents(value *string) (*int64, error) {
	if value == nil {
		return nil, nil
	}
	cents, err := decimalCents(*value)
	if err != nil {
		return nil, err
	}
	return &cents, nil
}
func summaryJSON(value readmodel.ApplicationSummary) (ApplicationSummaryJSON, error) {
	cents, err := responseCents(value.Amount)
	return ApplicationSummaryJSON{FlowSelection: value.FlowSelection, ID: value.ID, ApplicationNo: value.ApplicationNo, Applicant: value.Applicant, Status: value.Status, Revision: value.Revision, Title: value.Title, AmountCents: cents, CurrentNode: value.CurrentNode, CurrentApproverName: value.CurrentApproverName, ApproverNames: value.ApproverNames, Approvers: value.Approvers, ApproverCount: value.ApproverCount, CreatedAt: value.CreatedAt, UpdatedAt: value.UpdatedAt, SubmittedAt: value.SubmittedAt, CompletedAt: value.CompletedAt}, err
}
func summariesJSON(items []readmodel.ApplicationSummary) ([]ApplicationSummaryJSON, error) {
	if items == nil {
		return nil, nil
	}
	out := make([]ApplicationSummaryJSON, len(items))
	for i, item := range items {
		value, err := summaryJSON(item)
		if err != nil {
			return nil, err
		}
		out[i] = value
	}
	return out, nil
}
func tasksJSON(items []readmodel.Task) ([]TaskJSON, error) {
	if items == nil {
		return nil, nil
	}
	out := make([]TaskJSON, len(items))
	for i, item := range items {
		out[i] = TaskJSON{Task: item}
		if item.Application != nil {
			app, err := summaryJSON(*item.Application)
			if err != nil {
				return nil, err
			}
			out[i].Application = &app
		}
	}
	return out, nil
}
func formValuesJSON(value readmodel.Values) (ValuesJSON, error) {
	cents, err := responseCents(value.Amount)
	if err != nil {
		return ValuesJSON{}, err
	}
	out := ValuesJSON{Title: value.Title, Purpose: value.Purpose, NeedDate: value.NeedDate, Remarks: value.Remarks, AmountCents: cents}
	if value.Lines == nil {
		return out, nil
	}
	out.Lines = make([]LineJSON, len(value.Lines))
	for i, line := range value.Lines {
		price, err := responseCents(line.UnitPrice)
		if err != nil {
			return ValuesJSON{}, err
		}
		subtotal, err := responseCents(line.Subtotal)
		if err != nil {
			return ValuesJSON{}, err
		}
		out.Lines[i] = LineJSON{LineID: line.LineID, Name: line.Name, Spec: line.Spec, Unit: line.Unit, Quantity: line.Quantity, UnitPriceCents: price, SubtotalCents: subtotal}
	}
	return out, nil
}

// ApplicationMoney 把读模型转换为金额明确的响应结构；未知类型原样返回。
func ApplicationMoney(result any) (any, error) {
	switch value := result.(type) {
	case readmodel.ApplicationPage:
		items, err := summariesJSON(value.Items)
		return ApplicationPageJSON{ApplicationPage: value, Items: items}, err
	case readmodel.TaskPage:
		items, err := tasksJSON(value.Items)
		return TaskPageJSON{TaskPage: value, Items: items}, err
	case readmodel.Dashboard:
		apps, err := summariesJSON(value.RecentApplications)
		if err != nil {
			return nil, err
		}
		tasks, err := tasksJSON(value.TodoTasks)
		return DashboardJSON{Dashboard: value, RecentApplications: apps, TodoTasks: tasks}, err
	case readmodel.ApplicationDetail:
		app, err := summaryJSON(value.Application)
		if err != nil {
			return nil, err
		}
		form, err := formValuesJSON(value.Values)
		if err != nil {
			return nil, err
		}
		tasks, err := tasksJSON(value.Tasks)
		if err != nil {
			return nil, err
		}
		out := DetailJSON{ApplicationDetail: value, Application: app, Values: form, Tasks: tasks}
		if value.SequentialSnapshot != nil {
			form, err := formValuesJSON(readmodel.ValuesFromSnapshot(value.SequentialSnapshot.Values))
			if err != nil {
				return nil, err
			}
			out.SequentialSnapshot = &SequentialSnapshotJSON{SequentialSubmissionSnapshot: *value.SequentialSnapshot, Values: form}
		}
		return out, nil
	default:
		return result, nil
	}
}

func decimalCents(value string) (int64, error) {
	parts := strings.Split(value, ".")
	if len(parts) > 2 || len(parts[0]) == 0 || len(parts[0]) > 8 {
		return 0, fmt.Errorf("invalid money")
	}
	for _, c := range parts[0] {
		if c < '0' || c > '9' {
			return 0, fmt.Errorf("invalid money")
		}
	}
	fraction := "00"
	if len(parts) == 2 {
		if len(parts[1]) < 1 || len(parts[1]) > 2 {
			return 0, fmt.Errorf("invalid money")
		}
		for _, c := range parts[1] {
			if c < '0' || c > '9' {
				return 0, fmt.Errorf("invalid money")
			}
		}
		fraction = parts[1] + strings.Repeat("0", 2-len(parts[1]))
	}
	whole, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		return 0, err
	}
	cents, err := strconv.ParseInt(fraction, 10, 64)
	return whole*100 + cents, err
}
