//go:build integration

package integrationtest

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	"github.com/ddj666/flowline-showcase/backend/internal/bootstrap"
	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/sessionredis"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/consistency"
	"github.com/ddj666/flowline-showcase/backend/internal/maintenance/seed"
	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	"gorm.io/gorm"
)

const origin = "https://localhost:5189"

type fixture struct {
	origin   string
	db       *sql.DB
	orm      *gorm.DB
	router   http.Handler
	password string
	now      time.Time
}

func openFixture(t *testing.T) fixture {
	t.Helper()
	return openFixtureWithOrigin(t, origin)
}

func openFixtureWithOrigin(t *testing.T, frontendOrigin string) fixture {
	t.Helper()
	schema := os.Getenv("FLOWLINE_IT_SCHEMA")
	serverID := os.Getenv("FLOWLINE_IT_MYSQL_UUID")
	dbPassword := os.Getenv("FLOWLINE_IT_DB_PASSWORD")
	port, portErr := strconv.Atoi(os.Getenv("FLOWLINE_IT_DB_PORT"))
	redisAddress := os.Getenv("FLOWLINE_IT_REDIS_ADDRESS")
	redisPassword := os.Getenv("FLOWLINE_IT_REDIS_PASSWORD")
	redisID := os.Getenv("FLOWLINE_IT_REDIS_RUN_ID")
	host, redisPort, addressErr := net.SplitHostPort(redisAddress)
	rPort, redisPortErr := strconv.Atoi(redisPort)
	suffix, prefixed := strings.CutPrefix(schema, "flowline_it_")
	_, schemaErr := hex.DecodeString(suffix)
	_, redisIDErr := hex.DecodeString(redisID)
	if !prefixed || len(suffix) != 32 || schemaErr != nil || !identifier.ValidUUID(serverID) ||
		portErr != nil || port < 1024 || port > 65535 || port == 3306 || len(dbPassword) < 30 {
		t.Fatal("isolated MySQL configuration required; run scripts/Test-Integration.ps1")
	}
	if addressErr != nil || host != "127.0.0.1" || redisPortErr != nil || rPort < 1024 || rPort > 65535 || rPort == 6379 ||
		len(redisPassword) < 30 || len(redisID) != 40 || redisIDErr != nil {
		t.Fatal("isolated Redis configuration required; run scripts/Test-Integration.ps1")
	}

	ctx := t.Context()
	probe := redis.NewClient(&redis.Options{Addr: redisAddress, Password: redisPassword})
	info, err := probe.Info(ctx, "server").Result()
	_ = probe.Close()
	if err != nil || !strings.Contains("\n"+info, "\nrun_id:"+redisID+"\r\n") {
		t.Fatal("Redis is not the expected isolated instance")
	}
	settings := config.Config{DBHost: "127.0.0.1", DBPort: port, DBName: schema, DBUser: "flowline_it", DBPassword: dbPassword}
	orm, db, err := database.Open(settings.MySQLConfig())
	if err != nil {
		t.Fatal("could not open isolated MySQL")
	}
	t.Cleanup(func() { _ = db.Close() })
	var actualPort int
	if err := db.QueryRowContext(ctx, "SELECT @@port").Scan(&actualPort); err != nil || actualPort != port {
		t.Fatal("MySQL is not listening on the expected fixture port")
	}
	if err := migrations.InstallFresh(ctx, db, migrations.SessionUpgradeTarget{ServerUUID: serverID, Database: schema}); err != nil {
		t.Fatalf("install fresh isolated schema: %v", err)
	}
	password := "FlowlineIT" + suffix[:6]
	if err := seed.Apply(ctx, db, password); err != nil {
		t.Fatalf("seed isolated schema: %v", err)
	}

	store := sessionredis.New(config.RedisConfig{Address: redisAddress, Password: redisPassword}, schema)
	t.Cleanup(func() { _ = store.Close() })
	accessKey, approvalKey := make([]byte, 32), make([]byte, 32)
	rand.Read(accessKey)
	rand.Read(approvalKey)
	gin.SetMode(gin.TestMode)
	router, err := bootstrap.NewHTTP(orm, bootstrap.Options{
		AccessKey: accessKey, ApprovalKey: approvalKey, FrontendOrigin: frontendOrigin,
		LoginLimiter: store, RefreshStore: store, RedisPing: store.Ping,
	})
	if err != nil {
		t.Fatalf("assemble API: %v", err)
	}
	f := fixture{db: db, orm: orm, router: router, origin: frontendOrigin, password: password, now: time.Now().UTC()}
	call[json.RawMessage](t, f, session{}, http.MethodGet, "/api/ready", nil, http.StatusOK)
	return f
}

func auditFixture(t *testing.T, db *sql.DB) {
	t.Helper()
	report, err := consistency.Run(t.Context(), db)
	if err != nil || report.ErrorCount != 0 || report.NeedsRerun {
		t.Fatalf("isolated consistency check: errors=%d rerun=%t findings=%+v error=%v", report.ErrorCount, report.NeedsRerun, report.Findings, err)
	}
	t.Logf("isolated consistency check: %d errors, %d warnings", report.ErrorCount, report.WarningCount)
}

type session struct {
	AccessToken string `json:"accessToken"`
	Generation  string `json:"environmentGeneration"`
}

func (f fixture) login(t *testing.T, account string) session {
	t.Helper()
	result := call[session](t, f, session{}, http.MethodPost, "/api/session/login",
		map[string]string{"account": account, "password": f.password}, http.StatusOK)
	if result.AccessToken == "" || !identifier.ValidUUID(result.Generation) {
		t.Fatalf("login for %s returned no active session", account)
	}
	return result
}

func call[T any](t *testing.T, f fixture, s session, method, path string, body any, status int) T {
	t.Helper()
	_, response := capture(t, f, s, method, path, body, status)
	return decodeResponse[T](t, response)
}

func capture(t *testing.T, f fixture, s session, method, path string, body any, status int) (*http.Request, *httptest.ResponseRecorder) {
	t.Helper()
	var encoded []byte
	if body != nil {
		var err error
		encoded, err = json.Marshal(body)
		if err != nil {
			t.Fatalf("encode %s %s: %v", method, path, err)
		}
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, bytes.NewReader(encoded))
	req.Header.Set("Origin", f.origin)
	req.Header.Set("X-Flowline-Write-Contract", command.MultiFlowWriteContract)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if s.AccessToken != "" {
		req.Header.Set("Authorization", "Bearer "+s.AccessToken)
		req.Header.Set("X-Environment-Generation", s.Generation)
	}
	response := httptest.NewRecorder()
	f.router.ServeHTTP(response, req)
	if response.Code != status {
		var failure apiError
		_ = json.Unmarshal(response.Body.Bytes(), &failure)
		t.Fatalf("%s %s: want %d, got %d (%s)", method, path, status, response.Code, failure.Code)
	}
	return req, response
}

func decodeResponse[T any](t *testing.T, response *httptest.ResponseRecorder) T {
	t.Helper()
	var result T
	if response.Code != http.StatusNoContent {
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
			t.Fatalf("decode HTTP %d response as %T: %v", response.Code, result, err)
		}
	}
	return result
}

type apiError struct {
	Code string `json:"code"`
}

func newID(t *testing.T) string {
	t.Helper()
	id, err := identifier.NewV4()
	if err != nil {
		t.Fatalf("create fixture ID: %v", err)
	}
	return id
}
