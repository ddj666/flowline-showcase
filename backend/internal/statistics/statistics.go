package statistics

import (
	"context"
	"database/sql"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/businessdate"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func (s *StatisticsService) readOverviewFromDB(ctx context.Context, token, generation string, days int) (domainread.Statistics, error) {
	tx, sess, err := s.begin(ctx, token, generation)
	if err != nil {
		return domainread.Statistics{}, err
	}
	defer tx.Rollback()
	if !identity.CanReadStatistics(svcshared.Principal(sess)) {
		return domainread.Statistics{}, identity.ErrForbidden
	}
	out, err := readOverview(tx, s.now().UTC().Truncate(time.Microsecond), days)
	if err != nil {
		return domainread.Statistics{}, err
	}
	if err = tx.Commit().Error; err != nil {
		return domainread.Statistics{}, svcshared.ErrReadStorageUnavailable
	}
	out.CanViewApplications = identity.CanReadOrganizationDetails(svcshared.Principal(sess))
	return out, nil
}

func readOverview(tx *gorm.DB, now time.Time, days int) (domainread.Statistics, error) {
	out := domainread.Statistics{Days: days, DailyTrend: make([]domainread.Daily, 0, days), DataUpdatedAt: now}
	counts, err := countApplicationsByStatus(tx)
	if err != nil {
		return domainread.Statistics{}, svcshared.ErrReadStorageUnavailable
	}
	for _, count := range counts {
		out.SubmittedTotal += count.Total
		switch count.Status {
		case "pending":
			out.CurrentCounts.Pending = count.Total
		case "approved":
			out.CurrentCounts.Approved = count.Total
		case "rejected":
			out.CurrentCounts.Rejected = count.Total
		}
	}
	start, end := businessdate.Bounds(now, days)
	rangeCounts, err := countSubmittedStatusInRange(tx, start.UTC(), end.UTC())
	if err != nil {
		return domainread.Statistics{}, svcshared.ErrReadStorageUnavailable
	}
	for _, count := range rangeCounts {
		switch count.Status {
		case "pending":
			out.RangeCounts.Pending = count.Total
		case "approved":
			out.RangeCounts.Approved = count.Total
		case "rejected":
			out.RangeCounts.Rejected = count.Total
		}
	}
	trend, err := readDailyApprovalTrend(tx, start.UTC(), end.UTC())
	if err != nil {
		return domainread.Statistics{}, svcshared.ErrReadStorageUnavailable
	}
	dailyMap := map[string]*domainread.Daily{}
	for _, count := range trend {
		key := count.Date.Format("2006-01-02")
		d := dailyMap[key]
		if d == nil {
			d = &domainread.Daily{Date: key}
			dailyMap[key] = d
		}
		if count.Status == "approved" {
			d.ApprovedCount = count.Total
		} else if count.Status == "rejected" {
			d.RejectedCount = count.Total
		}
	}
	for i := 0; i < days; i++ {
		key := start.AddDate(0, 0, i).Format("2006-01-02")
		if d := dailyMap[key]; d != nil {
			out.DailyTrend = append(out.DailyTrend, *d)
		} else {
			out.DailyTrend = append(out.DailyTrend, domainread.Daily{Date: key})
		}
	}
	return out, nil
}

// 统计沿用调用方只读事务，聚合表达式保留原统计口径。
func countApplicationsByStatus(db *gorm.DB) ([]applicationStatusCount, error) {
	var records []applicationStatusCount
	err := db.Model(&model.ApplicationRecord{}).Select("status,COUNT(*) AS total").Where("status IN ?", []string{"pending", "approved", "rejected"}).Group("status").Find(&records).Error
	return records, err
}

func readDailyApprovalTrend(db *gorm.DB, start, end time.Time) ([]dailyApprovalCount, error) {
	var records []dailyApprovalCount
	dateExpression := "DATE(CONVERT_TZ(completed_at,'+00:00','+08:00'))"
	err := db.Model(&model.ApplicationRecord{}).Select(dateExpression+" AS date,status,COUNT(*) AS total").
		Where("status IN ? AND completed_at>=? AND completed_at<?", []string{"approved", "rejected"}, start, end).
		Group(dateExpression + ",status").Order(dateExpression).Find(&records).Error
	return records, err
}

// countSubmittedStatusInRange groups current states by submission date, excluding drafts.
func countSubmittedStatusInRange(db *gorm.DB, start, end time.Time) ([]applicationStatusCount, error) {
	var records []applicationStatusCount
	err := db.Model(&model.ApplicationRecord{}).Select("status,COUNT(*) AS total").Where("status IN ? AND submitted_at>=? AND submitted_at<?", []string{"pending", "approved", "rejected"}, start, end).Group("status").Find(&records).Error
	return records, err
}

type applicationStatusCount struct {
	Status string
	Total  int64
}

type dailyApprovalCount struct {
	Date   time.Time
	Status string
	Total  int64
}

func (s *StatisticsService) StatisticsDurations(ctx context.Context, token, generation string, days, page, size int) (domainread.ApprovalDurationPage, error) {
	if (days != 7 && days != 30) || page < 1 || (size != 5 && size != 10 && size != 20 && size != 50) {
		return domainread.ApprovalDurationPage{}, svcshared.ErrReadInvalidInput
	}
	tx, session, err := s.begin(ctx, token, generation)
	if err != nil {
		return domainread.ApprovalDurationPage{}, err
	}
	defer tx.Rollback()
	if !identity.CanReadStatistics(svcshared.Principal(session)) {
		return domainread.ApprovalDurationPage{}, identity.ErrForbidden
	}
	now := s.now().UTC()
	start, end := businessdate.Bounds(now, days)
	rows, err := readApprovalVersionGroupPage(tx, start.UTC(), end.UTC(), page, size)
	if err != nil {
		return domainread.ApprovalDurationPage{}, svcshared.ErrReadStorageUnavailable
	}
	var total int64
	if len(rows) > 0 {
		total = rows[0].Total
	}
	page = svcshared.ClampPage(page, size, total)
	out := domainread.ApprovalDurationPage{PageMeta: domainread.PageMeta{Total: total, Page: page, PageSize: size, DataUpdatedAt: now}, Days: days, Groups: []domainread.Group{}}
	for _, row := range rows {
		out.Groups = append(out.Groups, approvalGroup(row))
	}
	if tx.Commit().Error != nil {
		return domainread.ApprovalDurationPage{}, svcshared.ErrReadStorageUnavailable
	}
	return out, nil
}

func completedApplicationStatistics(db *gorm.DB, start, end time.Time) *gorm.DB {
	return db.Model(&model.ApplicationRecord{}).Table("applications a").
		Where("a.status IN ? AND a.submitted_at IS NOT NULL AND a.completed_at>=? AND a.completed_at<?", []string{"approved", "rejected"}, start, end)
}

// 先按版本聚合，版本名称只读取一次。窗口函数同时计算总数和稳定序号，越界请求取末页。
func readApprovalVersionGroupPage(db *gorm.DB, start, end time.Time, page, size int) ([]approvalGroupSummary, error) {
	groups := completedApplicationStatistics(db, start, end).
		Joins("JOIN submission_snapshots ss ON ss.application_id=a.id").
		Select("ss.version_id, COUNT(*) AS sample_count, AVG(TIMESTAMPDIFF(MICROSECOND,a.submitted_at,a.completed_at)/1000000.0) AS average_duration_seconds").Group("ss.version_id")
	ranked := db.Table("(?) AS g", groups).Joins("JOIN flow_versions v ON v.id=g.version_id").
		Select("v.flow_id,v.name_snapshot AS flow_name,v.id AS flow_version_id,v.version_no,g.sample_count,g.average_duration_seconds,COUNT(*) OVER () AS total,ROW_NUMBER() OVER (ORDER BY v.flow_id,v.version_no,v.id) AS rn")
	var rows []approvalGroupSummary
	err := db.Table("(?) AS ranked", ranked).Where("(rn-1) DIV ? = LEAST(?, (total-1) DIV ?)", size, page-1, size).Order("rn").Find(&rows).Error
	return rows, err
}

type approvalGroupSummary struct {
	Total                  int64
	FlowID                 string
	FlowName               string
	FlowVersionID          string
	VersionNo              int
	SampleCount            int64
	AverageDurationSeconds sql.NullFloat64
}

func approvalGroup(row approvalGroupSummary) domainread.Group {
	g := domainread.Group{FlowID: row.FlowID, FlowName: row.FlowName, FlowVersionID: row.FlowVersionID, VersionNo: row.VersionNo, SampleCount: row.SampleCount}
	if row.AverageDurationSeconds.Valid {
		v := row.AverageDurationSeconds.Float64
		g.AverageDurationSeconds = &v
	}
	return g
}

// StatisticsService读取组织统计与耗时分页，使用共享只读事务。
type StatisticsService struct {
	db       *gorm.DB
	auth     *auth.Service
	now      func() time.Time
	overview *OverviewCache
}

func NewStatisticsService(db *gorm.DB, sessions *auth.Service, overview *OverviewCache) *StatisticsService {
	return &StatisticsService{db: db, auth: sessions, now: time.Now, overview: overview}
}

func (s *StatisticsService) begin(ctx context.Context, token, generation string) (*gorm.DB, auth.Session, error) {
	if s == nil {
		return nil, auth.Session{}, svcshared.ErrReadStorageUnavailable
	}
	return svcshared.BeginReadTransaction(ctx, s.db, s.auth, token, generation)
}

func Statistics(reads StatisticsReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		q, err := controller.Parameters(c, "days", "section", "page", "pageSize", "refresh")
		if err != nil {
			return nil, err
		}
		days, err := controller.PositiveInteger(q.Get("days"))
		if err != nil {
			return nil, err
		}
		section := q.Get("section")
		if q.Has("refresh") && (section != "overview" || q.Get("refresh") != "true") {
			return nil, svcshared.ErrReadInvalidInput
		}
		switch section {
		case "duration":
			page, err := controller.PositiveInteger(q.Get("page"))
			if err != nil {
				return nil, err
			}
			size, err := controller.PositiveInteger(q.Get("pageSize"))
			if err != nil {
				return nil, err
			}
			return reads.StatisticsDurations(ctx, t, g, days, page, size)
		case "overview":
			if q.Has("page") || q.Has("pageSize") {
				return nil, svcshared.ErrReadInvalidInput
			}
			return reads.StatisticsOverview(ctx, t, g, days, q.Has("refresh"))
		default:
			return nil, svcshared.ErrReadInvalidInput
		}
	})
}

type StatisticsReader interface {
	StatisticsOverview(context.Context, string, string, int, bool) (domainread.Statistics, error)
	StatisticsDurations(context.Context, string, string, int, int, int) (domainread.ApprovalDurationPage, error)
}
