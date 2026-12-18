package controller

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/jsoncheck"
	"github.com/gin-gonic/gin"
)

func TestReadCommandObjectMatchesStrictChecks(t *testing.T) {
	nested := func(count int) string {
		return strings.Repeat("[", count) + "0" + strings.Repeat("]", count)
	}
	withValues := func(value string) string { return "{\"values\":" + value + "}" }

	tests := []struct {
		name string
		body string
		ok   bool
	}{
		{"raw fields", " {\"approvalBasis\" : \"a:b\", \"expectedRevision\":9007199254740991} ", true},
		{"depth at limit", withValues(nested(MaxCommandJSONDepth - 1)), true},
		{"depth over limit", withValues(nested(MaxCommandJSONDepth)), false},
		{"duplicate root key", "{\"expectedRevision\":1,\"expectedRevision\":2}", false},
		{"duplicate nested key", withValues("[{\"name\":\"a\",\"name\":\"b\"}]"), false},
		{"unexpected field", "{\"extra\":1}", false},
		{"trailing value", "{} null", false},
	}

	allowed := []string{"approvalBasis", "expectedRevision", "values"}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(test.body))
			ctx.Request.Header.Set("Content-Type", "application/json")

			want, decodeErr := DecodeRequestObject([]byte(test.body), allowed...)
			validationErr := validateJSONSeparately([]byte(test.body), MaxCommandJSONDepth)
			if previousOK := validationErr == nil && decodeErr == nil; previousOK != test.ok {
				t.Fatalf("previous decoder accepted = %v, want %v", previousOK, test.ok)
			}

			got, err := ReadCommandObject(ctx, int64(len(test.body)), allowed...)
			if !test.ok {
				if got != nil || !errors.Is(err, auth.ErrInvalidInput) {
					t.Fatalf("ReadCommandObject() = %v, %v; want nil, ErrInvalidInput", got, err)
				}
				return
			}
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("ReadCommandObject() = %v, %v; want %v", got, err, want)
			}
		})
	}
}

func TestReadCommandObjectKeepsBodyLimit(t *testing.T) {
	const body = "{\"expectedRevision\":1}"
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	ctx.Request.Header.Set("Content-Type", "application/json")

	got, err := ReadCommandObject(ctx, int64(len(body)-1), "expectedRevision")
	if got != nil || !errors.Is(err, auth.ErrInvalidInput) {
		t.Fatalf("ReadCommandObject() = %v, %v; want nil, ErrInvalidInput", got, err)
	}
}

// validateJSONSeparately checks the whole object before the field decoder runs.
func validateJSONSeparately(raw []byte, maxDepth int) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := jsoncheck.ValidateValue(decoder, 0, maxDepth); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return auth.ErrInvalidInput
	}
	return nil
}
