// 在调用方事务内写审批事件并登记通知，不自行提交。
package history

import (
	"database/sql"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

// Event and outbox writes share the business transaction and operation identity.
func AppendExecutionEvent(tx *gorm.DB, appID string, sequence uint64, taskID, kind, eventType, recipientID string, user auth.PublicUser, generation, operationID string, opinion *string, now time.Time) error {
	id, err := identifier.NewV4()
	if err != nil {
		return err
	}
	if err = procstore.InsertApplicationTaskEvent(tx, id, appID, sequence, kind, user.ID, user.Name, taskID, generation, user.ID, operationID, opinion, now).Error; err != nil {
		return err
	}
	// 内部步骤激活事件没有通知类型，只写事件表，不产生 outbox 记录。
	if eventType == "" {
		return nil
	}
	eventID, err := identifier.NewV4()
	if err != nil {
		return err
	}
	return mysqlrepo.EnqueueNotificationTx(tx, notification.Event{SchemaVersion: 2, EventID: eventID, Generation: generation, EventType: eventType, ApplicationID: appID, TaskID: taskID, RecipientID: recipientID, OccurredAt: now.UTC().Format("2006-01-02T15:04:05.000000Z"), SourceApplicationEventID: id})
}

func CanViewApplication(tx *gorm.DB, principal identity.Principal, id, owner, status string) (bool, error) {
	application := identity.Application{ApplicantID: owner, Status: status}
	if identity.CanViewApplication(principal, application) {
		return true, nil
	}
	if status == "draft" || !principal.Has("approver") {
		return false, nil
	}
	approvers, err := procstore.ReadApplicationTaskOwners(tx, id)
	if err != nil {
		return false, err
	}
	application.TaskApproverIDs = approvers
	return identity.CanViewApplication(principal, application), nil
}

func ReadTimeline(tx *gorm.DB, principal identity.Principal, id string) ([]domainread.ApplicationEvent, error) {
	records, err := procstore.ReadApplicationEvents(tx, id)
	if err != nil {
		return nil, svcshared.ErrReadStorageUnavailable
	}
	out := make([]domainread.ApplicationEvent, 0, len(records))
	for _, record := range records {
		event := domainread.ApplicationEvent{Sequence: record.Sequence, Kind: record.Kind, ActorName: record.ActorNameSnapshot, Opinion: database.NullableString(record.Opinion), OccurredAt: record.OccurredAt.UTC(), OperationID: record.OperationID}
		if record.Kind == "copied" && record.SourceApplicationID != nil {
			sourceID := *record.SourceApplicationID
			source, err := procstore.ReadApplicationOwnerState(tx, sourceID)
			if err == nil {
				visible, err := CanViewApplication(tx, principal, sourceID, source.ApplicantID, source.Status)
				if err != nil {
					return nil, svcshared.ErrReadStorageUnavailable
				}
				if visible {
					event.SourceApplicationID = record.SourceApplicationID
				}
			} else if !errors.Is(err, sql.ErrNoRows) {
				return nil, svcshared.ErrReadStorageUnavailable
			}
		}
		out = append(out, event)
	}
	return out, nil
}

func AppendDraftEvent(tx *gorm.DB, applicationID string, sequence uint64, kind string, user auth.PublicUser, generation, userID, operationID string, source *string, now time.Time) error {
	id, err := identifier.NewV4()
	if err != nil {
		return err
	}
	return procstore.InsertApplicationEvent(tx, model.ApplicationEventRecord{
		ID: id, ApplicationID: applicationID, Sequence: sequence, Kind: kind,
		ActorID: user.ID, ActorNameSnapshot: user.Name, SourceApplicationID: source,
		OperationGeneration: generation, OperationUserID: userID, OperationID: operationID, OccurredAt: now,
	}).Error
}
