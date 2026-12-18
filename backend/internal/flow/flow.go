package flow

import (
	"context"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

func (s *FlowService) beginCandidateRead(ctx context.Context, token, generation, flowID string) (*gorm.DB, int, error) {
	if flowID != "" {
		return s.beginFlowDesign(ctx, token, generation, flowID)
	}
	tx, session, err := s.begin(ctx, token, generation)
	if err != nil {
		return nil, 0, err
	}
	if !identity.CanManageFlow(svcshared.Principal(session)) {
		tx.Rollback()
		return nil, 0, identity.ErrForbidden
	}
	schema, err := flowrules.FlowDesignSchema(tx)
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}
	return tx, schema, nil
}

func (s *FlowService) beginDesignCommand(ctx context.Context, token, generation string, c domaincmd.FlowDesignCommand) (*gorm.DB, int, error) {
	if c.Action == domaincmd.CreateFlowAction {
		return s.beginCandidateRead(ctx, token, generation, "")
	}
	return s.beginFlowDesign(ctx, token, generation, c.TargetID)
}

// FlowService owns workflow reads, drafts, publication and status transactions.
// Shared operation records and error handling are provided by service/shared.
type FlowService struct {
	db   *gorm.DB
	auth *auth.Service
	now  func() time.Time
}

func NewFlowService(db *gorm.DB, sessions *auth.Service) *FlowService {
	return &FlowService{db: db, auth: sessions, now: time.Now}
}

func (s *FlowService) begin(ctx context.Context, token, generation string) (*gorm.DB, auth.Session, error) {
	if s == nil {
		return nil, auth.Session{}, svcshared.ErrReadStorageUnavailable
	}
	return svcshared.BeginReadTransaction(ctx, s.db, s.auth, token, generation)
}
