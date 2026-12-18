// 申请详情在只读事务中校验可见性并组装提交快照。
package application

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/history"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/summary"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// Application 返回单个申请的完整详情：主体信息、明细、任务、事件与顺序审批快照。
// 在只读事务内完成组装；可见性规则在此集中判定。
func (s *ApplicationService) Application(ctx context.Context, token, generation, id string) (domainread.ApplicationDetail, error) {
	if !identifier.ValidUUID(id) {
		return domainread.ApplicationDetail{}, svcshared.ErrReadInvalidInput
	}
	tx, sess, err := s.begin(ctx, token, generation)
	if err != nil {
		return domainread.ApplicationDetail{}, err
	}
	defer tx.Rollback()
	var x domainread.ApplicationDetail
	record, err := procstore.ReadApplicationDetailSummary(tx, id)
	if err != nil {
		return domainread.ApplicationDetail{}, svcshared.DbErr(err)
	}
	x.Application = summary.ApplicationSummary(record.ApplicationSummaryRecord)
	principal := svcshared.Principal(sess)
	visible, err := history.CanViewApplication(tx, principal, id, record.CurrentOwnerID, x.Application.Status)
	if err != nil {
		return domainread.ApplicationDetail{}, svcshared.ErrReadStorageUnavailable
	}
	if !visible {
		if x.Application.Status == "draft" {
			return domainread.ApplicationDetail{}, svcshared.ErrReadNotFound
		}
		return domainread.ApplicationDetail{}, identity.ErrForbidden
	}
	payload, err := procstore.ReadApplicationSnapshotPayload(tx, id)
	if x.Application.Status == "draft" {
		if !errors.Is(err, sql.ErrNoRows) {
			return domainread.ApplicationDetail{}, svcshared.ErrReadStorageUnavailable
		}
		err = readDraftDetail(tx, id, &x)
	} else {
		if err != nil {
			return domainread.ApplicationDetail{}, svcshared.ErrReadStorageUnavailable
		}
		err = readSequentialDetail(tx, id, payload, &x)
	}
	if err != nil {
		return domainread.ApplicationDetail{}, err
	}
	x.Tasks, err = readTasks(tx, id)
	if err != nil {
		return domainread.ApplicationDetail{}, err
	}
	x.Events, err = history.ReadTimeline(tx, principal, id)
	if err != nil {
		return domainread.ApplicationDetail{}, err
	}
	if err = tx.Commit().Error; err != nil {
		return domainread.ApplicationDetail{}, svcshared.ErrReadStorageUnavailable
	}
	return x, nil
}

func readDraftDetail(tx *gorm.DB, id string, x *domainread.ApplicationDetail) error {
	selection, err := draftFlowSelection(tx, id)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	x.Application.FlowSelection = selection
	x.Values = domainread.Values{Title: x.Application.Title, Amount: x.Application.Amount, Lines: make([]domainread.Line, 0)}
	values, err := procstore.ReadApplicationValues(tx, id)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	x.Values.Purpose, x.Values.Remarks = database.NullableString(values.Purpose), database.NullableString(values.Remarks)
	if values.NeedDate.Valid {
		v := values.NeedDate.Time.Format("2006-01-02")
		x.Values.NeedDate = &v
	}
	lines, err := procstore.ReadApplicationLines(tx, id)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	for _, record := range lines {
		l := domainread.Line{LineID: record.LineID, Name: database.NullableString(record.Name), Spec: database.NullableString(record.Spec), Unit: database.NullableString(record.Unit)}
		qty, price := record.Quantity, record.UnitPriceCents
		if qty.Valid {
			v := int(qty.Int64)
			l.Quantity = &v
		}
		l.UnitPrice = money(price)
		if qty.Valid && price.Valid {
			v := draftvalues.FormatCents(qty.Int64 * price.Int64)
			l.Subtotal = &v
		}
		x.Values.Lines = append(x.Values.Lines, l)
	}
	return nil
}

func readTasks(tx *gorm.DB, id string) ([]domainread.Task, error) {
	records, err := procstore.ReadApplicationTasks(tx, id)
	if err != nil {
		return nil, svcshared.ErrReadStorageUnavailable
	}
	out := make([]domainread.Task, 0, len(records))
	for _, record := range records {
		out = append(out, summary.TaskFromRecord(record))
	}
	if err = summary.EnrichTaskSteps(tx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// readSequentialDetail 把不可变快照与执行步骤行合并为审批进度视图。
// 快照定义审批链的顺序与审批人，步骤行只补充任务与状态；二者必须逐项一致。
func readSequentialDetail(tx *gorm.DB, id string, payload []byte, out *domainread.ApplicationDetail) error {
	var snap snapshot.SequentialSubmissionSnapshot
	if json.Unmarshal(payload, &snap) != nil || snap.SchemaVersion != 2 || len(snap.Steps) < 1 || len(snap.Steps) > 5 {
		return svcshared.ErrReadStorageUnavailable
	}
	selectedID, err := procstore.ReadSelectedFlowID(tx, id)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	version, err := flowstore.ReadDesignVersion(tx, snap.Flow.FlowID, snap.Flow.ID)
	if err != nil {
		return svcshared.ErrReadStorageUnavailable
	}
	out.Application.FlowSelection, err = summary.SubmittedFlowSelection(selectedID, snap.Flow, version)
	if err != nil {
		return err
	}
	rows, err := procstore.ReadExecutionSteps(tx, id)
	if err != nil || len(rows) != len(snap.Steps) {
		return svcshared.ErrReadStorageUnavailable
	}
	summary.SetApprovers(&out.Application, snap.Steps, snapshot.PersonSnapshot{})
	out.SequentialSnapshot = &snap
	out.Application.Applicant = snap.Applicant
	out.Values = domainread.ValuesFromSnapshot(snap.Values)
	if out.Values.Lines == nil {
		out.Values.Lines = []domainread.Line{}
	}
	out.Application.Title, out.Application.Amount = out.Values.Title, out.Values.Amount
	out.ApprovalSteps = make([]domainread.ApprovalStepProgress, 0, len(rows))
	for i, row := range rows {
		fixed := snap.Steps[i]
		// 步骤行必须与快照逐项对齐：StepID、order 与审批人任一不符都视为数据损坏。
		if row.StepID != fixed.StepID || row.Order != i+1 || row.ApproverID != fixed.Approver.ID {
			return svcshared.ErrReadStorageUnavailable
		}
		step := domainread.ApprovalStepProgress{ApprovalStepSnapshot: fixed, TaskID: row.TaskID, State: "waiting", Opinion: row.Opinion, ActivatedAt: row.CreatedAt, CompletedAt: row.CompletedAt}
		if row.TaskID == nil {
			if out.Application.Status != "pending" {
				step.State = "notExecuted"
			}
		} else if row.TaskStatus != nil && *row.TaskStatus == "todo" {
			step.State = "active"
		} else if row.Result != nil {
			step.State = *row.Result
		} else {
			return svcshared.ErrReadStorageUnavailable
		}
		if row.CreatedAt != nil && row.CompletedAt != nil {
			duration := row.CompletedAt.Sub(*row.CreatedAt).Seconds()
			step.DurationSeconds = &duration
		}
		if step.State == "waiting" || step.State == "active" {
			if !row.Active {
				step.Unavailable = "assigneeInactive"
			} else if !row.IsApprover {
				step.Unavailable = "assigneeNotApprover"
			}
		}
		out.ApprovalSteps = append(out.ApprovalSteps, step)
	}
	return nil
}

func money(cents sql.NullInt64) *string {
	if !cents.Valid {
		return nil
	}
	v := draftvalues.FormatCents(cents.Int64)
	return &v
}
