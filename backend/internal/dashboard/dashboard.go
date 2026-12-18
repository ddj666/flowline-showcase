package dashboard

import (
	"context"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement/summary"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func (s *DashboardService) Dashboard(ctx context.Context, token, generation string) (domainread.Dashboard, error) {
	if s == nil {
		return domainread.Dashboard{}, svcshared.ErrReadStorageUnavailable
	}
	tx, sess, err := svcshared.BeginReadTransaction(ctx, s.db, s.auth, token, generation)
	if err != nil {
		return domainread.Dashboard{}, err
	}
	defer tx.Rollback()
	var d domainread.Dashboard
	d.RecentApplications = []domainread.ApplicationSummary{}
	d.TodoTasks = []domainread.Task{}
	p := svcshared.Principal(sess)
	if p.Has("applicant") {
		clause, args := procstore.ApplicationListPredicate("mine", p.ID, domainread.ApplicationFilter{}, "a.updated_at", nil, nil)
		counts, err := readApplicantCounts(tx, p.ID)
		if err != nil {
			return domainread.Dashboard{}, svcshared.ErrReadStorageUnavailable
		}
		d.MyApplicationCount, d.MyDraftCount, d.MyPendingCount = counts.Total, counts.Drafts, counts.Pending
		rows, e := procstore.ApplicationListRows(tx, "mine", domainread.ApplicationFilter{}, clause, args, "a.updated_at", 5, 1)
		if e != nil {
			return domainread.Dashboard{}, svcshared.ErrReadStorageUnavailable
		}
		d.RecentApplications, e = summary.BuildApplicationSummaries(tx, rows)
		if e != nil {
			return domainread.Dashboard{}, e
		}

	}
	if p.Has("approver") {
		counts, err := readApproverCounts(tx, p.ID)
		if err != nil {
			return domainread.Dashboard{}, svcshared.ErrReadStorageUnavailable
		}
		d.MyTodoCount, d.MyDoneCount = counts.Todo, counts.Done
		clause, args := procstore.TaskListPredicate(p.ID, domainread.TaskFilter{Tab: "todo"}, "t.created_at", nil, nil)
		rows, e := procstore.ReadTaskList(tx, clause, args, "t.created_at", 5, 1, false)
		if e != nil {
			return domainread.Dashboard{}, svcshared.ErrReadStorageUnavailable
		}
		d.TodoTasks, e = summary.BuildTaskSummaries(tx, rows)
		if e != nil {
			return domainread.Dashboard{}, e
		}

	}
	if err = tx.Commit().Error; err != nil {
		return domainread.Dashboard{}, svcshared.ErrReadStorageUnavailable
	}
	return d, nil
}

// DashboardService读取本人工作台，使用共享只读事务。
type DashboardService struct {
	db   *gorm.DB
	auth *auth.Service
}

func NewDashboardService(db *gorm.DB, sessions *auth.Service) *DashboardService {
	return &DashboardService{db: db, auth: sessions}
}

func Dashboard(reads DashboardReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) { return reads.Dashboard(ctx, t, g) })
}

type DashboardReader interface {
	Dashboard(context.Context, string, string) (domainread.Dashboard, error)
}

// 工作台计数沿用调用方事务和个人范围。
func readApplicantCounts(db *gorm.DB, userID string) (applicantCounts, error) {
	var counts applicantCounts
	err := db.Model(&model.ApplicationRecord{}).
		Select("COUNT(*) AS total,COALESCE(SUM(status='draft'),0) AS drafts,COALESCE(SUM(status='pending'),0) AS pending").
		Where("applicant_id=?", userID).Scan(&counts).Error
	return counts, err
}

func readApproverCounts(db *gorm.DB, userID string) (approverCounts, error) {
	var counts approverCounts
	err := db.Model(&model.ApprovalTaskRecord{}).
		Select("COALESCE(SUM(status='todo'),0) AS todo,COALESCE(SUM(status='done'),0) AS done").
		Where("approver_id=?", userID).Scan(&counts).Error
	return counts, err
}

// 同一身份的工作台状态计数，每组来自一次聚合读取。
type applicantCounts struct {
	Total   int64
	Drafts  int64
	Pending int64
}

type approverCounts struct {
	Todo int64
	Done int64
}
