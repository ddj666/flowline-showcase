package users

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"slices"
	"sort"
	"strings"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

const approverQualification = "approver"

type qualificationDefinition struct {
	name    string
	column  string
	enabled func(userState) bool
}

var qualificationDefinitions = [...]qualificationDefinition{
	{"applicant", "is_applicant", func(state userState) bool { return state.applicant }},
	{approverQualification, "is_approver", func(state userState) bool { return state.approver }},
	{"flow-admin", "is_flow_admin", func(state userState) bool { return state.flowAdmin }},
}

var (
	ErrInvalidChange         = errors.New("invalid maintenance change")
	ErrInvalidQualifications = errors.New("qualifications must be unique values from applicant, approver, and flow-admin")
	ErrRevisionConflict      = errors.New("maintenance revision conflict")
	ErrApprovalImpactChanged = errors.New("approval impact needs confirmation")
	ErrStorage               = errors.New("maintenance storage unavailable")
)

type UserChange struct {
	UserID                          string
	Active                          *bool
	Qualifications                  *[]string
	ManagerID                       *string
	ExpectedAuthRevision            *uint64
	ExpectedManagerRelationRevision *uint64
	ExpectedApprovalImpact          string
}

type UserResult struct {
	UserID                          string
	Active                          bool
	Qualifications                  []string
	ManagerID                       string
	ManagerRelationRevision         uint64
	AuthRevision                    uint64
	ObservedManagerRelationRevision uint64
	ObservedAuthRevision            uint64
	ProposedManagerRelationRevision uint64
	ProposedAuthRevision            uint64
	Changed                         []string
	AffectedApprovalSteps           []mysqlrepo.UnfinishedApprovalStep
	ApprovalImpact                  string
	Applied                         bool
}

type userState struct {
	id, managerID, account                 string
	active, applicant, approver, flowAdmin bool
	managerRevision, authRevision          uint64
}

func ApplyUserChange(ctx context.Context, db *gorm.DB, change UserChange, apply bool) (UserResult, error) {
	if err := ValidateUserChange(change, apply); err != nil {
		return UserResult{}, ErrInvalidChange
	}
	if db == nil {
		return UserResult{}, ErrStorage
	}
	tx := db.WithContext(ctx).Begin(&sql.TxOptions{Isolation: sql.LevelReadCommitted})
	err := tx.Error
	if err != nil {
		return UserResult{}, ErrStorage
	}
	defer tx.Rollback()
	generation, err := auth.LockEnvironment(tx)
	if err != nil {
		return UserResult{}, ErrStorage
	}
	ids := []string{change.UserID}
	if change.ManagerID != nil && *change.ManagerID != "" {
		ids = append(ids, *change.ManagerID)
	}
	sort.Strings(ids)
	states := make(map[string]userState, len(ids))
	for _, id := range ids {
		state, err := lockUser(ctx, tx, id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return UserResult{}, ErrInvalidChange
			}
			return UserResult{}, ErrStorage
		}
		states[id] = state
	}
	current := states[change.UserID]
	if current.authRevision > domaincmd.MaxSafeInteger || current.managerRevision > domaincmd.MaxSafeInteger {
		return UserResult{}, ErrInvalidChange
	}
	if apply && (*change.ExpectedAuthRevision != current.authRevision || *change.ExpectedManagerRelationRevision != current.managerRevision) {
		return UserResult{}, ErrRevisionConflict
	}
	result := UserResult{UserID: current.id, Active: current.active, Qualifications: qualifications(current), ManagerID: current.managerID,
		ManagerRelationRevision: current.managerRevision, AuthRevision: current.authRevision,
		ObservedManagerRelationRevision: current.managerRevision, ObservedAuthRevision: current.authRevision,
		ProposedManagerRelationRevision: current.managerRevision, ProposedAuthRevision: current.authRevision}
	updates := make(map[string]any, 7)
	authChanged, managerChanged := false, false
	if change.Active != nil && *change.Active != current.active {
		updates["active"] = *change.Active
		result.Active = *change.Active
		result.Changed = append(result.Changed, "active")
		authChanged = true
	}
	if change.Qualifications != nil {
		want := qualificationSet(*change.Qualifications)
		currentSet := qualificationSet(result.Qualifications)
		if !sameSet(want, currentSet) {
			for _, qualification := range qualificationDefinitions {
				updates[qualification.column] = want[qualification.name]
			}
			result.Qualifications = sortedQualifications(want)
			result.Changed = append(result.Changed, "qualifications")
			authChanged = true
		}
	}
	if change.ManagerID != nil {
		if *change.ManagerID != "" {
			manager := states[*change.ManagerID]
			if !manager.active || !manager.approver {
				return UserResult{}, ErrInvalidChange
			}
		}
		if *change.ManagerID != current.managerID {
			if *change.ManagerID == "" {
				updates["manager_id"] = nil
			} else {
				updates["manager_id"] = *change.ManagerID
			}
			result.ManagerID = *change.ManagerID
			result.Changed = append(result.Changed, "manager_id")
			managerChanged = true
		}
	}
	if authChanged {
		if current.authRevision == domaincmd.MaxSafeInteger {
			return UserResult{}, ErrInvalidChange
		}
		result.ProposedAuthRevision++
		updates["auth_revision"] = gorm.Expr("auth_revision + 1")
	}
	if managerChanged {
		if current.managerRevision == domaincmd.MaxSafeInteger {
			return UserResult{}, ErrInvalidChange
		}
		result.ProposedManagerRelationRevision++
		updates["manager_relation_revision"] = gorm.Expr("manager_relation_revision + 1")
	}
	if current.active && current.approver && (!result.Active || !slices.Contains(result.Qualifications, approverQualification)) {
		steps, err := mysqlrepo.ReadUnfinishedApprovalSteps(tx, change.UserID)
		if err != nil {
			return UserResult{}, ErrStorage
		}
		result.AffectedApprovalSteps = steps
		impact, err := domaincmd.CanonicalHash(struct {
			Generation string
			UserID     string
			Steps      []mysqlrepo.UnfinishedApprovalStep
		}{generation, change.UserID, steps})
		if err != nil {
			return UserResult{}, ErrStorage
		}
		result.ApprovalImpact = hex.EncodeToString(impact[:])
		if apply && !strings.EqualFold(change.ExpectedApprovalImpact, result.ApprovalImpact) {
			return result, ErrApprovalImpactChanged
		}
	}
	if apply && len(updates) > 0 {
		if err := mysqlrepo.UpdateMaintenanceUser(tx, change.UserID, updates).Error; err != nil {
			return UserResult{}, ErrStorage
		}
	}
	if apply {
		if err := tx.Commit().Error; err != nil {
			return UserResult{}, ErrStorage
		}
		result.Applied = true
		result.AuthRevision = result.ProposedAuthRevision
		result.ManagerRelationRevision = result.ProposedManagerRelationRevision
	}
	return result, nil
}

func ValidateUserChange(change UserChange, apply bool) error {
	if change.Qualifications != nil && !validQualifications(*change.Qualifications) {
		return ErrInvalidQualifications
	}
	if !validID(change.UserID) || change.Active == nil && change.Qualifications == nil && change.ManagerID == nil {
		return ErrInvalidChange
	}
	if change.ManagerID != nil && *change.ManagerID != "" && (!validID(*change.ManagerID) || *change.ManagerID == change.UserID) {
		return ErrInvalidChange
	}
	if impact := change.ExpectedApprovalImpact; impact != "" {
		if len(impact) != 64 {
			return ErrInvalidChange
		}
		if _, err := hex.DecodeString(impact); err != nil {
			return ErrInvalidChange
		}
	}
	if apply && (change.ExpectedAuthRevision == nil || change.ExpectedManagerRelationRevision == nil) {
		return ErrInvalidChange
	}
	if change.ExpectedAuthRevision != nil && *change.ExpectedAuthRevision > domaincmd.MaxSafeInteger ||
		change.ExpectedManagerRelationRevision != nil && *change.ExpectedManagerRelationRevision > domaincmd.MaxSafeInteger {
		return ErrInvalidChange
	}
	return nil
}

func lockUser(ctx context.Context, tx *gorm.DB, id string) (userState, error) {
	record, err := mysqlrepo.LockMaintenanceUser(tx.WithContext(ctx), id)
	return userState{id: record.ID, account: record.Account, active: record.Active,
		applicant: record.IsApplicant, approver: record.IsApprover, flowAdmin: record.IsFlowAdmin,
		managerID: record.ManagerID.String, managerRevision: record.ManagerRelationRevision, authRevision: record.AuthRevision}, err
}

func validID(value string) bool {
	return value != "" && len(value) <= 64 && strings.TrimSpace(value) == value
}

func validQualifications(values []string) bool {
	seen := map[string]bool{}
	for _, value := range values {
		if seen[value] || !slices.ContainsFunc(qualificationDefinitions[:], func(definition qualificationDefinition) bool { return definition.name == value }) {
			return false
		}
		seen[value] = true
	}
	return true
}

func qualifications(state userState) []string {
	items := make([]string, 0, len(qualificationDefinitions))
	for _, definition := range qualificationDefinitions {
		if definition.enabled(state) {
			items = append(items, definition.name)
		}
	}
	return items
}

func qualificationSet(items []string) map[string]bool {
	set := make(map[string]bool, len(items))
	for _, item := range items {
		set[item] = true
	}
	return set
}

func sortedQualifications(set map[string]bool) []string {
	items := make([]string, 0, len(set))
	for _, definition := range qualificationDefinitions {
		if set[definition.name] {
			items = append(items, definition.name)
		}
	}
	return items
}

func sameSet(left, right map[string]bool) bool {
	if len(left) != len(right) {
		return false
	}
	for item := range left {
		if !right[item] {
			return false
		}
	}
	return true
}
