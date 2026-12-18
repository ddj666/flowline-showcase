package controller

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
)

func Parameters(c *gin.Context, allowed ...string) (url.Values, error) {
	q, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil {
		return nil, auth.ErrInvalidInput
	}
	names := Fields(allowed...)
	for name, values := range q {
		if !names[name] || len(values) != 1 {
			return nil, auth.ErrInvalidInput
		}
	}
	return q, nil
}

func PositiveInteger(value string) (int, error) {
	if value == "" || value[0] < '1' || value[0] > '9' {
		return 0, auth.ErrInvalidInput
	}
	for _, ch := range value {
		if ch < '0' || ch > '9' {
			return 0, auth.ErrInvalidInput
		}
	}
	result, err := strconv.Atoi(value)
	if err != nil {
		return 0, auth.ErrInvalidInput
	}
	return result, nil
}

func Pagination(q url.Values) (int, int, error) {
	page, size := 1, 10
	var err error
	if value, exists := q["page"]; exists {
		page, err = PositiveInteger(value[0])
		if err != nil {
			return 0, 0, err
		}
	}
	if value, exists := q["pageSize"]; exists {
		size, err = PositiveInteger(value[0])
		if err != nil {
			return 0, 0, err
		}
	}
	if err := svcshared.ValidatePageForOffset(page, size); err != nil {
		return 0, 0, auth.ErrInvalidInput
	}
	return page, size, nil
}

func BearerToken(c *gin.Context) (string, error) {
	values := c.Request.Header.Values("Authorization")
	if len(values) != 1 {
		return "", auth.ErrUnauthenticated
	}
	parts := strings.Fields(values[0])
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) > auth.MaxAccessTokenLength {
		return "", auth.ErrUnauthenticated
	}
	return parts[1], nil
}

const checkedSessionHeadersKey = "flowline.checked-session-headers"

type sessionHeaders struct {
	token      string
	generation string
}

// ValidateAccessHeaders records parsed headers only after validating the access token.
func ValidateAccessHeaders(c *gin.Context, tokens *auth.AccessTokens) error {
	token, generation, err := parseSessionHeaders(c)
	if err != nil {
		return err
	}
	if err := tokens.ValidateRequest(token, generation); err != nil {
		return err
	}
	c.Set(checkedSessionHeadersKey, sessionHeaders{token: token, generation: generation})
	return nil
}

func SessionHeaders(c *gin.Context) (string, string, error) {
	if value, ok := c.Get(checkedSessionHeadersKey); ok {
		if headers, ok := value.(sessionHeaders); ok {
			return headers.token, headers.generation, nil
		}
	}
	return parseSessionHeaders(c)
}

func parseSessionHeaders(c *gin.Context) (string, string, error) {
	token, err := BearerToken(c)
	if err != nil {
		return "", "", err
	}
	generations := c.Request.Header.Values("X-Environment-Generation")
	if len(generations) != 1 || !identifier.ValidUUID(generations[0]) {
		return "", "", auth.ErrInvalidInput
	}
	return token, generations[0], nil
}

func WriteContract(c *gin.Context) (string, error) {
	values, exists := c.Request.Header["X-Flowline-Write-Contract"]
	if !exists {
		return "", nil
	}
	if len(values) != 1 || values[0] != domaincmd.MultiFlowWriteContract {
		return "", &svcshared.Error{Code: "CONTRACT_VERSION_UNSUPPORTED", Message: "请刷新后使用当前写入契约", HTTPStatus: 409}
	}
	return values[0], nil
}

func WorkflowPagination(q url.Values) (int, int, error) {
	if _, provided := q["pageSize"]; !provided {
		q.Set("pageSize", "20")
	}
	return Pagination(q)
}

// WorkflowSearchPage parses the keyword and pagination used by workflow option lists.
func WorkflowSearchPage(c *gin.Context) (string, int, int, error) {
	q, err := Parameters(c, "q", "page", "pageSize")
	if err != nil {
		return "", 0, 0, err
	}
	page, size, err := WorkflowPagination(q)
	if err != nil {
		return "", 0, 0, err
	}
	return q.Get("q"), page, size, nil
}

// ParseOperationID reads the UUID shared by write requests.
func ParseOperationID(raw json.RawMessage) (string, error) {
	var id string
	if json.Unmarshal(raw, &id) != nil || !identifier.ValidUUID(id) {
		return "", auth.ErrInvalidInput
	}
	return id, nil
}

func ParseRevision(raw json.RawMessage) (uint64, error) {
	if len(raw) == 0 {
		return 0, auth.ErrInvalidInput
	}
	for _, c := range raw {
		if c < '0' || c > '9' {
			return 0, auth.ErrInvalidInput
		}
	}
	value, err := strconv.ParseUint(string(raw), 10, 64)
	if err != nil || value > domaincmd.MaxSafeInteger {
		return 0, auth.ErrInvalidInput
	}
	return value, nil
}
