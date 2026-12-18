package approval

import (
	"context"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/summary"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
)

func (s *ApprovalService) Tasks(ctx context.Context, token, generation string, f domainread.TaskFilter) (domainread.TaskPage, error) {
	page, size, err := svcshared.ValidatePage(f.Page, f.PageSize)
	if err != nil {
		return domainread.TaskPage{}, err
	}
	if f.Tab == "" {
		f.Tab = "todo"
	}
	if (f.Result != "" && (!svcshared.OneOf(f.Result, "approved", "rejected") || f.Tab != "done")) || !svcshared.OneOf(f.Tab, "todo", "done") || !svcshared.ValidateText(f.Keyword, 100) {
		return domainread.TaskPage{}, svcshared.ErrReadInvalidInput
	}
	start, end, err := svcshared.DateRange(f.FromDate, f.ToDate)
	if err != nil {
		return domainread.TaskPage{}, err
	}
	dateCol := procstore.TaskDateColumn(f.Tab)
	if s == nil {
		return domainread.TaskPage{}, svcshared.ErrReadStorageUnavailable
	}
	tx, sess, err := svcshared.BeginReadTransaction(ctx, s.db, s.auth, token, generation)
	if err != nil {
		return domainread.TaskPage{}, err
	}
	defer tx.Rollback()
	p := svcshared.Principal(sess)
	if !p.Has("approver") {
		return domainread.TaskPage{}, identity.ErrForbidden
	}
	clause, args := procstore.TaskListPredicate(p.ID, f, dateCol, start, end)
	var total int64
	if err = procstore.TaskListCount(tx, clause, args, &total, f.Keyword != "").Error; err != nil {
		return domainread.TaskPage{}, svcshared.ErrReadStorageUnavailable
	}
	page = svcshared.ClampPage(page, size, total)
	updated, err := database.ReadDatabaseTime(tx)
	if err != nil {
		return domainread.TaskPage{}, svcshared.ErrReadStorageUnavailable
	}
	records, err := procstore.ReadTaskList(tx, clause, args, dateCol, size, page, f.Keyword != "")
	if err != nil {
		return domainread.TaskPage{}, svcshared.ErrReadStorageUnavailable
	}
	items, err := summary.BuildTaskSummaries(tx, records)
	if err != nil {
		return domainread.TaskPage{}, err
	}
	// 无筛选的待办总数已由本次列表计数确认，不再次读取相同计数。
	todoTotal := total
	if f.Tab != "todo" || f.Keyword != "" || start != nil || end != nil {
		todoTotal, err = procstore.CountApproverTasks(tx, p.ID, "todo")
		if err != nil {
			return domainread.TaskPage{}, svcshared.ErrReadStorageUnavailable
		}
	}
	if err = tx.Commit().Error; err != nil {
		return domainread.TaskPage{}, svcshared.ErrReadStorageUnavailable
	}
	return domainread.TaskPage{PageMeta: domainread.PageMeta{Total: total, Page: page, PageSize: size, DataUpdatedAt: updated.UTC()}, Items: items, TodoTotal: todoTotal}, nil
}
