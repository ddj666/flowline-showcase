package account

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

type PublicUser struct {
	ID             string   `json:"id"`
	Account        string   `json:"account"`
	Name           string   `json:"name"`
	Department     string   `json:"department"`
	Active         bool     `json:"active"`
	Qualifications []string `json:"qualifications"`
}

type Session struct {
	SessionID             string     `json:"sessionId"`
	EnvironmentGeneration string     `json:"environmentGeneration"`
	User                  PublicUser `json:"user"`
}

var (
	ErrInvalidInput       = errors.New("invalid input")
	ErrUnauthenticated    = errors.New("unauthenticated")
	ErrEnvironmentReset   = errors.New("environment reset")
	ErrStorageUnavailable = errors.New("storage unavailable")
	ErrLockWaitTimeout    = errors.New("database lock wait timeout")
	ErrFactsChanged       = errors.New("authorization facts changed")
)

const MaxPasswordLength = 18

// 登录密码不去除空白或截断，按Unicode字符限制长度。
func ValidPassword(value string) bool {
	return value != "" && utf8.ValidString(value) && utf8.RuneCountInString(value) <= MaxPasswordLength
}

func ValidDemoPassword(value string) bool {
	return ValidPassword(value) && utf8.RuneCountInString(value) >= 12
}

type Principal struct {
	ID             string
	Active         bool
	Qualifications []string
}

type Application struct {
	ApplicantID     string
	Status          string
	TaskApproverIDs []string
}

func (p Principal) Has(qualification string) bool {
	if !p.Active || p.ID == "" {
		return false
	}
	for _, item := range p.Qualifications {
		if item == qualification {
			return true
		}
	}
	return false
}

func CanViewApplication(p Principal, application Application) bool {
	if !p.Active || p.ID == "" || !validApplicationStatus(application.Status) {
		return false
	}
	if p.Has("applicant") && p.ID == application.ApplicantID {
		return true
	}
	if application.Status == "draft" {
		return false
	}
	if CanReadOrganizationDetails(p) {
		return true
	}
	if p.Has("approver") {
		for _, approverID := range application.TaskApproverIDs {
			if p.ID == approverID {
				return true
			}
		}
	}
	return false
}

func CanEditDraft(p Principal, ownerID, status string, expectedRevision, currentRevision uint64) bool {
	return p.Has("applicant") && p.ID != "" && p.ID == ownerID && status == "draft" && expectedRevision == currentRevision
}

func ApplicationReadScope(p Principal, requested string) (string, error) {
	if !p.Active {
		return "", ErrUnauthenticated
	}
	if p.ID == "" {
		return "", ErrUnauthenticated
	}
	scope := strings.TrimSpace(requested)
	if scope != "" && scope != "mine" && scope != "organization" {
		return "", ErrInvalidInput
	}
	if scope == "" {
		switch {
		case p.Has("applicant"):
			return "mine", nil
		case CanReadOrganizationDetails(p):
			return "organization", nil
		default:
			return "", ErrForbidden
		}
	}
	switch scope {
	case "mine":
		if p.Has("applicant") {
			return scope, nil
		}
	case "organization":
		if CanReadOrganizationDetails(p) {
			return scope, nil
		}
	}
	return "", ErrForbidden
}

func CanReadStatistics(p Principal) bool {
	return p.Active && p.ID != ""
}

func CanReadOrganizationDetails(p Principal) bool {
	return p.Has("flow-admin")
}

func CanManageFlow(p Principal) bool {
	return p.Has("flow-admin")
}

func validApplicationStatus(status string) bool {
	return status == "draft" || status == "pending" || status == "approved" || status == "rejected"
}

var ErrForbidden = errors.New("forbidden")

// 会话过期与刷新失败由领域层维护；基础设施与业务层共用同一错误值，errors.Is 的判断结果不变。
var (
	ErrTemporarilyUnavailable = errors.New("session dependency is unavailable")
	ErrRefreshOutcomeUnknown  = errors.New("refresh outcome is unknown")
	ErrRefreshSessionGone     = errors.New("refresh session is no longer valid")
	ErrRefreshReuse           = errors.New("rotated refresh token was used again")
)

// RefreshRateLimit 表示刷新被限流及建议的重试间隔。
type RefreshRateLimit struct{ RetryAfter time.Duration }

func (*RefreshRateLimit) Error() string { return "refresh rate limit exceeded" }
