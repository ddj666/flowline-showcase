package summary

import (
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	"testing"
)

func TestSnapshotRoster(t *testing.T) {
	var row readmodel.ApplicationSummary
	a := snapshot.PersonSnapshot{ID: "1", Name: "张、三"}
	b := snapshot.PersonSnapshot{ID: "2", Name: a.Name}
	SetApprovers(&row, []snapshot.ApprovalStepSnapshot{{Approver: a}, {Approver: a}, {Approver: b}}, snapshot.PersonSnapshot{})
	if len(row.Approvers) != 3 || row.ApproverCount != 2 || row.ApproverNames != "张、三、张、三、张、三" {
		t.Fatal(row)
	}
	SetApprovers(&row, nil, a)
	if len(row.Approvers) != 1 || row.ApproverCount != 1 || row.ApproverNames != a.Name {
		t.Fatal(row)
	}
	SetApprovers(&row, nil, snapshot.PersonSnapshot{})
	if row.Approvers == nil || len(row.Approvers) != 0 || row.ApproverCount != 0 || row.ApproverNames != "" {
		t.Fatal(row)
	}
}
