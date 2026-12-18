package logging_test

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/logging"
)

func TestRefreshReuseEventAndSensitiveFields(t *testing.T) {
	var output bytes.Buffer
	logger := slog.New(logging.NewJSONHandler(&output))
	logger.Warn("refresh_reuse_detected", "mysqlRevoked", true,
		"accessToken", "fake.jwt.value",
		"password", "example-password",
		"authorization", "Bearer example-access",
		"dsn", "example:password@tcp(127.0.0.1:3306)/demo",
	)

	var record map[string]any
	if err := json.Unmarshal(output.Bytes(), &record); err != nil {
		t.Fatalf("decode JSON log: %v", err)
	}
	if record["msg"] != "refresh_reuse_detected" || record["mysqlRevoked"] != true {
		t.Fatalf("want visible refresh reuse event and revocation result: %s", &output)
	}
	for _, field := range []string{"accessToken", "password", "authorization", "dsn"} {
		if record[field] != "[REDACTED]" {
			t.Errorf("expected %s to be redacted", field)
		}
	}
}

func TestSensitiveValuesRedactedButContextRemains(t *testing.T) {
	cases := []struct {
		message string
		leaks   []string
		keeps   []string
	}{
		{
			message: "Bearer example-access",
			leaks:   []string{"example-access"},
			keeps:   []string{"Bearer [REDACTED]"},
		},
		{
			message: "database password is example-password",
			leaks:   []string{"example-password"},
			keeps:   []string{"password is [REDACTED]"},
		},
		{
			message: "dsn example:secret-value@tcp(127.0.0.1:3306)/demo",
			leaks:   []string{"secret-value"},
			keeps:   []string{"@tcp(127.0.0.1:3306)/demo"},
		},
		{
			message: "access token=abc123 for request 7",
			leaks:   []string{"abc123"},
			keeps:   []string{"request 7"},
		},
		{
			message: "refresh token reuse detected for user-1",
			keeps:   []string{"refresh token reuse detected for user-1"},
		},
		{
			message: "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature is invalid",
			leaks:   []string{"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature"},
			keeps:   []string{"is invalid"},
		},
	}
	for _, tc := range cases {
		var output bytes.Buffer
		slog.New(logging.NewJSONHandler(&output)).Warn(tc.message)
		var record struct {
			Message string `json:"msg"`
		}
		if err := json.Unmarshal(output.Bytes(), &record); err != nil {
			t.Fatalf("decode JSON log: %v", err)
		}
		for _, leak := range tc.leaks {
			if strings.Contains(record.Message, leak) {
				t.Errorf("%q leaked sensitive value %q", record.Message, leak)
			}
		}
		for _, keep := range tc.keeps {
			if !strings.Contains(record.Message, keep) {
				t.Errorf("%q lost expected context %q", record.Message, keep)
			}
		}
	}
}
