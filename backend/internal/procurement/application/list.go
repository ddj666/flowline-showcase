// 申请详情和列表查询，在只读事务中校验可见性并组装提交快照。
package application

import (
	"context"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/summary"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
)

// Applications 分页查询当前用户可见的申请列表，按范围（本人/部门/组织）过滤，
// 并附带可选的部门下拉值。所有过滤条件在仓储层拼接为参数化 SQL。
func (s *ApplicationService) Applications(ctx context.Context, token, generation string, f domainread.ApplicationFilter) (domainread.ApplicationPage, error) {
	page, size, err := svcshared.ValidatePage(f.Page, f.PageSize)
	if err != nil {
		return domainread.ApplicationPage{}, err
	}
	f.Page, f.PageSize = page, size
	if !svcshared.ValidateText(f.Department, 100) || (f.Decision != "" && !svcshared.OneOf(f.Decision, "approved", "rejected")) || !svcshared.ValidateText(f.Keyword, 100) || (f.Status != "" && !svcshared.OneOf(f.Status, "draft", "pending", "approved", "rejected")) {
		return domainread.ApplicationPage{}, svcshared.ErrReadInvalidInput
	}
	field := f.DateField
	if field == "" {
		field = "updatedAt"
	}
	dateCol, ok := procstore.ApplicationDateColumn(field)
	if !ok {
		return domainread.ApplicationPage{}, svcshared.ErrReadInvalidInput
	}
	start, end, err := svcshared.DateRange(f.FromDate, f.ToDate)
	if err != nil {
		return domainread.ApplicationPage{}, err
	}
	tx, session, err := s.begin(ctx, token, generation)
	if err != nil {
		return domainread.ApplicationPage{}, err
	}
	defer tx.Rollback()
	p := svcshared.Principal(session)
	// 读取范围（本人/部门/组织）由身份域统一计算，SQL 谓词只用其结果。
	scope, err := identity.ApplicationReadScope(p, f.Scope)
	if err != nil {
		return domainread.ApplicationPage{}, err
	}
	clause, args := procstore.ApplicationListPredicate(scope, p.ID, f, dateCol, start, end)
	for _, dateFilter := range []struct{ field, from, to string }{{"submittedAt", f.SubmittedFrom, f.SubmittedTo}, {"completedAt", f.CompletedFrom, f.CompletedTo}} {
		lo, hi, e := svcshared.DateRange(dateFilter.from, dateFilter.to)
		if e != nil {
			return domainread.ApplicationPage{}, e
		}
		extra, extraArgs, ok := procstore.ApplicationDateRangeClause(dateFilter.field, lo, hi)
		if !ok {
			return domainread.ApplicationPage{}, svcshared.ErrReadInvalidInput
		}
		clause += extra
		args = append(args, extraArgs...)
	}
	var total int64
	if err = procstore.ApplicationListCount(tx, scope, f, clause, args, &total).Error; err != nil {
		return domainread.ApplicationPage{}, svcshared.ErrReadStorageUnavailable
	}
	// 请求页码超出末页时回落到最后一页；总数 0 时固定回到第 1 页。
	page = svcshared.ClampPage(page, size, total)
	updated, err := database.ReadDatabaseTime(tx)
	if err != nil {
		return domainread.ApplicationPage{}, svcshared.ErrReadStorageUnavailable
	}
	records, err := procstore.ApplicationListRows(tx, scope, f, clause, args, dateCol, size, page)
	if err != nil {
		return domainread.ApplicationPage{}, svcshared.ErrReadStorageUnavailable
	}
	items, err := summary.BuildApplicationSummaries(tx, records)
	if err != nil {
		return domainread.ApplicationPage{}, err
	}
	// Keep inline options for older clients. New clients fetch them independently.
	var departments []string
	if scope == "organization" && !f.OmitDepartments {
		if departments, err = procstore.ReadOrganizationApplicationDepartments(tx); err != nil {
			return domainread.ApplicationPage{}, svcshared.ErrReadStorageUnavailable
		}
	}
	if err = tx.Commit().Error; err != nil {
		return domainread.ApplicationPage{}, svcshared.ErrReadStorageUnavailable
	}
	return domainread.ApplicationPage{PageMeta: domainread.PageMeta{Total: total, Page: page, PageSize: size, DataUpdatedAt: updated.UTC()}, Items: items, Departments: departments}, nil
}

// OrganizationDepartments supplies the same filter options independently of pagination.
func (s *ApplicationService) OrganizationDepartments(ctx context.Context, token, generation string) ([]string, error) {
	tx, session, err := s.begin(ctx, token, generation)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := identity.ApplicationReadScope(svcshared.Principal(session), "organization"); err != nil {
		return nil, err
	}
	departments, err := procstore.ReadOrganizationApplicationDepartments(tx)
	if err != nil || tx.Commit().Error != nil {
		return nil, svcshared.ErrReadStorageUnavailable
	}
	return departments, nil
}
