package config

import (
	"strings"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/config/envfile"
)

func TestSharedRedisRuntimeConfig(t *testing.T) {
	for _, fixture := range []struct {
		name         string
		deployment   string
		address      string
		user         string
		flag         string
		wantErr      bool
		wantFeatures bool
	}{
		{name: "missing deployment", address: "127.0.0.1:6379", wantErr: true},
		{name: "uppercase deployment", deployment: "Daily", address: "127.0.0.1:6379", wantErr: true},
		{name: "long deployment", deployment: strings.Repeat("a", 49), address: "127.0.0.1:6379", wantErr: true},
		{name: "credentials without address", user: "app", wantErr: true},
		{name: "without Redis", flag: "true"},
		{name: "invalid switch", flag: "yes", wantErr: true},
		{name: "with Redis", deployment: "test-1", address: "127.0.0.1:6379", flag: "true", wantFeatures: true},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			t.Setenv("FLOWLINE_DB_NAME", "flowline_be_b02_test")
			t.Setenv("FLOWLINE_DB_RUNTIME_USER", "fixture")
			t.Setenv("FLOWLINE_DB_RUNTIME_PASSWORD", "fixture")
			t.Setenv("FLOWLINE_REDIS_ADDR", fixture.address)
			t.Setenv("FLOWLINE_REDIS_USER", fixture.user)
			t.Setenv("FLOWLINE_REDIS_PASSWORD", "")
			t.Setenv("FLOWLINE_DEPLOYMENT_ID", fixture.deployment)
			t.Setenv("STATISTICS_CACHE_ENABLED", fixture.flag)
			t.Setenv("PREVIEW_CONTEXT_ENABLED", fixture.flag)
			t.Setenv("NOTIFICATION_STREAM_ENABLED", fixture.flag)
			cfg, err := Load("", "runtime")
			if (err != nil) != fixture.wantErr {
				t.Fatalf("error = %v, want error %t", err, fixture.wantErr)
			}
			if err == nil && (cfg.StatisticsCacheEnabled != fixture.wantFeatures || cfg.PreviewContextEnabled != fixture.wantFeatures || cfg.NotificationStreamEnabled != fixture.wantFeatures) {
				t.Fatal("Redis feature switches do not match Redis availability")
			}
		})
	}
}

func TestResetRequiresDevelopmentDatabase(t *testing.T) {
	t.Setenv("FLOWLINE_DB_RUNTIME_USER", "runtime")
	t.Setenv("FLOWLINE_DB_RUNTIME_PASSWORD", "fixture")
	t.Setenv("FLOWLINE_DB_RESET_USER", "reset")
	t.Setenv("FLOWLINE_DB_RESET_PASSWORD", "fixture")
	t.Setenv("FLOWLINE_DEMO_PASSWORD", "Aa1_fixture123")
	t.Setenv("FLOWLINE_DEV_RESET_ENABLED", "true")
	t.Setenv("FLOWLINE_DB_NAME", "flowline_live")
	if _, err := Load("", "runtime"); err == nil {
		t.Fatal("reset accepted a database without a development suffix")
	}
	t.Setenv("FLOWLINE_DB_NAME", "flowline_alternative_dev")
	if cfg, err := Load("", "runtime"); err != nil || !cfg.ResetEnabled || cfg.DBName != "flowline_alternative_dev" {
		t.Fatalf("configured development database was rejected: %v", err)
	}
}

func TestResetFallsBackToMigrationAccount(t *testing.T) {
	t.Setenv("FLOWLINE_DB_NAME", "flowline_dev")
	t.Setenv("FLOWLINE_DB_RUNTIME_USER", "runtime")
	t.Setenv("FLOWLINE_DB_RUNTIME_PASSWORD", "fixture")
	t.Setenv("FLOWLINE_DB_MIGRATION_USER", "migrator")
	t.Setenv("FLOWLINE_DB_MIGRATION_PASSWORD", "fixture")
	t.Setenv("FLOWLINE_DB_RESET_USER", "")
	t.Setenv("FLOWLINE_DB_RESET_PASSWORD", "")
	t.Setenv("FLOWLINE_DEMO_PASSWORD", "Aa1_fixture123")
	t.Setenv("FLOWLINE_DEV_RESET_ENABLED", "true")
	cfg, err := Load("", "runtime")
	if err != nil || cfg.ResetDBUser != "migrator" {
		t.Fatalf("reset account = %q, error = %v", cfg.ResetDBUser, err)
	}
	t.Setenv("FLOWLINE_DB_RESET_USER", "legacy_reset")
	t.Setenv("FLOWLINE_DB_RESET_PASSWORD", "fixture")
	if cfg, err = Load("", "runtime"); err != nil || cfg.ResetDBUser != "legacy_reset" {
		t.Fatalf("explicit reset account = %q, error = %v", cfg.ResetDBUser, err)
	}
}

func TestNonLoopbackAddressesAreConfigurable(t *testing.T) {
	t.Setenv("FLOWLINE_DB_NAME", "flowline_dev")
	t.Setenv("FLOWLINE_DB_HOST", "mysql")
	t.Setenv("FLOWLINE_DB_RUNTIME_USER", "runtime")
	t.Setenv("FLOWLINE_DB_RUNTIME_PASSWORD", "fixture")
	t.Setenv("FLOWLINE_HTTP_ADDR", "0.0.0.0:8080")
	t.Setenv("FLOWLINE_REDIS_ADDR", "redis:6379")
	t.Setenv("FLOWLINE_DEPLOYMENT_ID", "compose")
	t.Setenv("FLOWLINE_DEV_RESET_ENABLED", "")
	cfg, err := Load("", "runtime")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MySQLConfig().Addr != "mysql:3306" || cfg.HTTPAddr != "0.0.0.0:8080" || cfg.Redis.Address != "redis:6379" {
		t.Fatalf("addresses = %s %s %s", cfg.MySQLConfig().Addr, cfg.HTTPAddr, cfg.Redis.Address)
	}
	t.Setenv("FLOWLINE_REDIS_ADDR", "redis")
	if _, err := Load("", "runtime"); err == nil {
		t.Fatal("Redis address without a port was accepted")
	}
}

func TestSeedRoleIsRemoved(t *testing.T) {
	t.Setenv("FLOWLINE_DB_NAME", "flowline_dev")
	if _, err := Load("", "seed"); err == nil {
		t.Fatal("seed role should no longer be accepted")
	}
}

func TestConsumerNotificationRedisReadsOwnProfile(t *testing.T) {
	for _, candidate := range []struct {
		name    string
		profile envfile.Values
		enabled bool
	}{
		{"disabled", envfile.Values{"NOTIFICATION_STREAM_ENABLED": "false"}, false},
		{"enabled", envfile.Values{"NOTIFICATION_STREAM_ENABLED": "true", "FLOWLINE_REDIS_ADDR": "127.0.0.1:6391", "FLOWLINE_DEPLOYMENT_ID": "consumer-test"}, true},
	} {
		t.Run(candidate.name, func(t *testing.T) {
			cfg, deployment, enabled, err := ConsumerNotificationRedis(candidate.profile)
			if err != nil || enabled != candidate.enabled {
				t.Fatalf("enabled = %t, error = %v", enabled, err)
			}
			if enabled && (cfg.Address != "127.0.0.1:6391" || deployment != "consumer-test") {
				t.Fatal("consumer did not load its own Redis profile")
			}
		})
	}
}
