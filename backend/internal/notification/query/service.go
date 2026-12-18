// service.go 是通知查询与已读标记服务：列表按会话用户与 generation 过滤，
// 标记已读幂等。关键不变量：查询永远限定 recipientId=当前用户 + 当前代次；
// 重复标记已读视为成功，而通知不存在或不属于本人返回 ErrNotFound。
package query

import (
	"context"
	"errors"

	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// 查询层对外暴露的三类错误：参数非法、目标不存在/不可见、存储不可用。
var (
	ErrInvalidInput       = errors.New("invalid input")
	ErrNotFound           = errors.New("not found")
	ErrStorageUnavailable = errors.New("storage unavailable")
)

// Service 是通知读取与已读标记服务。
type Service struct {
	db       *gorm.DB
	sessions *auth.Service
}

// NewService 用数据库句柄与鉴权服务构造通知查询服务。
func NewService(db *gorm.DB, sessions *auth.Service) *Service {
	return &Service{db: db, sessions: sessions}
}

// List 返回当前用户的通知分页，并附带全部未读数。
func (s *Service) List(ctx context.Context, token, generation string, filter notification.Filter) (notification.Page, error) {
	// 先校验分页，避免接受超大 page 造成巨大 offset。
	if svcshared.ValidatePageForOffset(filter.Page, filter.PageSize) != nil {
		return notification.Page{}, ErrInvalidInput
	}
	if s == nil || s.db == nil || s.sessions == nil {
		return notification.Page{}, ErrStorageUnavailable
	}
	// 只读可重复读事务：列表与计数必须来自同一快照。
	tx, identity, err := svcshared.BeginReadOnlyTransaction(ctx, s.db, s.sessions, token, generation)
	if errors.Is(err, svcshared.ErrReadStorageUnavailable) {
		return notification.Page{}, ErrStorageUnavailable
	}
	if err != nil {
		return notification.Page{}, err
	}
	defer tx.Rollback()
	// 未读数固定按「全部未读」统计，不受当前筛选条件影响。
	unread := true
	unreadCount, err := countNotifications(tx, identity.EnvironmentGeneration, identity.User.ID, &unread)
	if err != nil {
		return notification.Page{}, ErrStorageUnavailable
	}
	total := unreadCount
	if filter.Unread == nil || !*filter.Unread {
		total, err = countNotifications(tx, identity.EnvironmentGeneration, identity.User.ID, filter.Unread)
		if err != nil {
			return notification.Page{}, ErrStorageUnavailable
		}
	}
	records, err := readNotificationPage(tx, identity.EnvironmentGeneration, identity.User.ID, filter.Unread, filter.PageSize, (filter.Page-1)*filter.PageSize)
	if err != nil {
		return notification.Page{}, ErrStorageUnavailable
	}
	items := make([]notification.Item, 0, filter.PageSize)
	for _, record := range records {
		item := notification.Item{ID: record.ID, EventType: record.EventType, ApplicationID: record.ApplicationID, TaskID: record.TaskID, OccurredAt: record.OccurredAt.UTC(), ReadAt: record.ReadAt}
		if item.ReadAt != nil {
			readAt := item.ReadAt.UTC()
			item.ReadAt = &readAt
		}
		items = append(items, item)
	}
	if err := tx.Commit().Error; err != nil {
		return notification.Page{}, ErrStorageUnavailable
	}
	return notification.Page{Items: items, Page: filter.Page, PageSize: filter.PageSize, Total: total, UnreadCount: unreadCount}, nil
}

// UnreadCount reads only the badge count for the authenticated recipient.
func (s *Service) UnreadCount(ctx context.Context, token, generation string) (int64, error) {
	if s == nil || s.db == nil || s.sessions == nil {
		return 0, ErrStorageUnavailable
	}
	tx, identity, err := svcshared.BeginReadOnlyTransaction(ctx, s.db, s.sessions, token, generation)
	if errors.Is(err, svcshared.ErrReadStorageUnavailable) {
		return 0, ErrStorageUnavailable
	}
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	unread := true
	count, err := countNotifications(tx, identity.EnvironmentGeneration, identity.User.ID, &unread)
	if err != nil || tx.Commit().Error != nil {
		return 0, ErrStorageUnavailable
	}
	return count, nil
}

// MarkRead 幂等地把指定通知标记为已读；已读时影响 0 行仍视为成功。
func (s *Service) MarkRead(ctx context.Context, token, generation, id string) error {
	if s == nil || s.db == nil || s.sessions == nil {
		return ErrStorageUnavailable
	}
	tx := s.db.WithContext(ctx).Begin()
	err := tx.Error
	if err != nil {
		return ErrStorageUnavailable
	}
	defer tx.Rollback()
	identity, err := s.sessions.AuthenticateTx(tx, token, generation)
	if err != nil {
		return err
	}
	result := markNotificationRead(tx, id, identity.EnvironmentGeneration, identity.User.ID)
	if result.Error != nil {
		return ErrStorageUnavailable
	}
	affected := result.RowsAffected
	if affected == 0 {
		// 影响 0 行有两种可能：已读过（视为成功）或不存在/不属于本人（404）。
		exists, err := notificationExists(tx, id, identity.EnvironmentGeneration, identity.User.ID)
		if err != nil {
			return ErrStorageUnavailable
		}
		if !exists {
			return ErrNotFound
		}
	}
	if err = tx.Commit().Error; err != nil {
		return ErrStorageUnavailable
	}
	return nil
}

// 以下方法使用调用方事务，始终按环境代次及收件人限定范围。
func countNotifications(db *gorm.DB, generation, recipientID string, unread *bool) (int64, error) {
	var total int64
	err := db.Model(&model.NotificationRecord{}).Where(notificationPredicate(unread), generation, recipientID).Count(&total).Error
	return total, err
}

func readNotificationPage(db *gorm.DB, generation, recipientID string, unread *bool, pageSize, offset int) ([]model.NotificationRecord, error) {
	var records []model.NotificationRecord
	err := db.Model(&model.NotificationRecord{}).Select("id,event_type,application_id,task_id,occurred_at,read_at").
		Where(notificationPredicate(unread), generation, recipientID).Order("occurred_at DESC,id DESC").Limit(pageSize).Offset(offset).Find(&records).Error
	return records, err
}

func markNotificationRead(db *gorm.DB, id, generation, recipientID string) *gorm.DB {
	return db.Model(&model.NotificationRecord{}).Where("id=? AND generation=? AND recipient_id=?", id, generation, recipientID).UpdateColumn("read_at", notificationReadTime())
}

// 更新零行可能表示原记录已读，单独检查本人记录是否存在。
func notificationExists(db *gorm.DB, id, generation, recipientID string) (bool, error) {
	var record model.NotificationRecord
	err := db.Model(&model.NotificationRecord{}).Select("id").Where("id=? AND generation=? AND recipient_id=?", id, generation, recipientID).Take(&record).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	return err == nil, err
}

func notificationReadTime() clause.Expr {
	return gorm.Expr("COALESCE(read_at,GREATEST(created_at,UTC_TIMESTAMP(6)))")
}

func notificationPredicate(unread *bool) string {
	where := "generation=? AND recipient_id=?"
	if unread != nil {
		if *unread {
			where += " AND read_at IS NULL"
		} else {
			where += " AND read_at IS NOT NULL"
		}
	}
	return where
}
