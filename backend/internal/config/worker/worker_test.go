package worker

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	mysqldriver "github.com/go-sql-driver/mysql"
)

// 测试可能受进程环境影响的全部键；envfile.Values.Get 以进程环境优先。
var workerEnvKeys = []string{
	"FLOWLINE_WORKER_DB_HOST", "FLOWLINE_WORKER_DB_PORT", "FLOWLINE_WORKER_DB_NAME",
	"FLOWLINE_WORKER_DB_USER", "FLOWLINE_WORKER_DB_PASSWORD",
	"FLOWLINE_PUBLISHER_DB_USER", "FLOWLINE_PUBLISHER_DB_PASSWORD",
	"FLOWLINE_CONSUMER_DB_USER", "FLOWLINE_CONSUMER_DB_PASSWORD",
	"FLOWLINE_REPLAY_DB_USER", "FLOWLINE_REPLAY_DB_PASSWORD",
	"FLOWLINE_AMQP_HOST", "FLOWLINE_AMQP_PORT", "FLOWLINE_AMQP_VHOST",
	"FLOWLINE_PUBLISHER_AMQP_USER", "FLOWLINE_PUBLISHER_AMQP_PASSWORD",
	"FLOWLINE_CONSUMER_AMQP_USER", "FLOWLINE_CONSUMER_AMQP_PASSWORD",
}

func base() map[string]string {
	return map[string]string{
		"FLOWLINE_WORKER_DB_NAME":          "flowline_dev",
		"FLOWLINE_WORKER_DB_USER":          "flowline_worker",
		"FLOWLINE_WORKER_DB_PASSWORD":      "db-password",
		"FLOWLINE_AMQP_VHOST":              "flowline",
		"FLOWLINE_PUBLISHER_AMQP_USER":     "publisher-user",
		"FLOWLINE_PUBLISHER_AMQP_PASSWORD": "publisher-password",
		"FLOWLINE_CONSUMER_AMQP_USER":      "consumer-user",
		"FLOWLINE_CONSUMER_AMQP_PASSWORD":  "consumer-password",
	}
}

func isolateEnv(t *testing.T) {
	t.Helper()
	for _, key := range workerEnvKeys {
		if value, ok := os.LookupEnv(key); ok {
			t.Cleanup(func() { _ = os.Setenv(key, value) })
			if err := os.Unsetenv(key); err != nil {
				t.Fatalf("unset %s: %v", key, err)
			}
		}
	}
}

func writeEnv(t *testing.T, values map[string]string) string {
	t.Helper()
	keys := make([]string, 0, len(values))
	for key, value := range values {
		if value != "" {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	var builder strings.Builder
	for _, key := range keys {
		builder.WriteString(key + "=" + values[key] + "\n")
	}
	path := filepath.Join(t.TempDir(), ".env.worker")
	if err := os.WriteFile(path, []byte(builder.String()), 0o600); err != nil {
		t.Fatalf("write env file: %v", err)
	}
	return path
}

func with(overrides map[string]string) map[string]string {
	values := base()
	for key, value := range overrides {
		values[key] = value
	}
	return values
}

func TestSharedProfileDefaults(t *testing.T) {
	isolateEnv(t)
	path := writeEnv(t, base())
	publisher, err := testPublisher(path)
	if err != nil {
		t.Fatal(err)
	}
	if publisher.DB.Addr != "127.0.0.1:3306" || publisher.DB.User != "flowline_worker" || publisher.DB.DBName != "flowline_dev" {
		t.Fatalf("publisher database = %s %s %s", publisher.DB.Addr, publisher.DB.User, publisher.DB.DBName)
	}
	if publisher.AMQPHost != "127.0.0.1" || publisher.AMQPPort != 5672 || publisher.AMQPVirtualHost != "flowline" || publisher.AMQPUser != "publisher-user" {
		t.Fatalf("publisher broker = %s:%d %s %s", publisher.AMQPHost, publisher.AMQPPort, publisher.AMQPVirtualHost, publisher.AMQPUser)
	}
	consumer, err := testConsumer(path)
	if err != nil {
		t.Fatal(err)
	}
	if consumer.DB.User != "flowline_worker" || consumer.AMQPUser != "consumer-user" || consumer.AMQPPassword != "consumer-password" {
		t.Fatalf("consumer = %s %s", consumer.DB.User, consumer.AMQPUser)
	}
	replay, err := testReplay(path)
	if err != nil {
		t.Fatal(err)
	}
	if replay.User != "flowline_worker" {
		t.Fatalf("replay user = %s", replay.User)
	}
}

func TestPerProgramAccountOverride(t *testing.T) {
	isolateEnv(t)
	path := writeEnv(t, with(map[string]string{
		"FLOWLINE_CONSUMER_DB_USER":     "legacy_consumer",
		"FLOWLINE_CONSUMER_DB_PASSWORD": "legacy-password",
	}))
	consumer, err := testConsumer(path)
	if err != nil {
		t.Fatal(err)
	}
	if consumer.DB.User != "legacy_consumer" || consumer.DB.Passwd != "legacy-password" {
		t.Fatalf("consumer override ignored: %s", consumer.DB.User)
	}
	publisher, err := testPublisher(path)
	if err != nil || publisher.DB.User != "flowline_worker" {
		t.Fatalf("publisher should keep the shared account: %v %v", publisher.DB, err)
	}
}

func TestRemoteHostsAndLocalhost(t *testing.T) {
	isolateEnv(t)
	path := writeEnv(t, with(map[string]string{
		"FLOWLINE_WORKER_DB_HOST": "mysql", "FLOWLINE_WORKER_DB_PORT": "3307", "FLOWLINE_AMQP_HOST": "rabbitmq",
	}))
	cfg, err := testPublisher(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DB.Addr != "mysql:3307" || cfg.AMQPHost != "rabbitmq" {
		t.Fatalf("remote hosts = %s %s", cfg.DB.Addr, cfg.AMQPHost)
	}
	path = writeEnv(t, with(map[string]string{"FLOWLINE_WORKER_DB_HOST": "localhost"}))
	if cfg, err = testPublisher(path); err != nil || cfg.DB.Addr != "127.0.0.1:3306" {
		t.Fatalf("localhost should resolve to IPv4 loopback: %v %v", cfg.DB, err)
	}
}

func TestRejectedProfiles(t *testing.T) {
	isolateEnv(t)
	for _, fixture := range []struct {
		name     string
		override map[string]string
		load     func(string) error
	}{
		{"missing database name", map[string]string{"FLOWLINE_WORKER_DB_NAME": ""}, loadPublisher},
		{"invalid database name", map[string]string{"FLOWLINE_WORKER_DB_NAME": "Flowline"}, loadPublisher},
		{"root account", map[string]string{"FLOWLINE_WORKER_DB_USER": "root"}, loadReplay},
		{"missing password", map[string]string{"FLOWLINE_WORKER_DB_PASSWORD": ""}, loadReplay},
		{"invalid database port", map[string]string{"FLOWLINE_WORKER_DB_PORT": "70000"}, loadConsumer},
		{"invalid broker port", map[string]string{"FLOWLINE_AMQP_PORT": "0"}, loadConsumer},
		{"missing consumer broker account", map[string]string{"FLOWLINE_CONSUMER_AMQP_USER": ""}, loadConsumer},
		{"missing publisher broker password", map[string]string{"FLOWLINE_PUBLISHER_AMQP_PASSWORD": ""}, loadPublisher},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			if err := fixture.load(writeEnv(t, with(fixture.override))); err == nil {
				t.Fatal("profile was accepted")
			}
		})
	}
	if _, err := testReplay(""); err == nil {
		t.Fatal("empty path was accepted")
	}
}

func TestReplayIgnoresBrokerSettings(t *testing.T) {
	isolateEnv(t)
	path := writeEnv(t, with(map[string]string{
		"FLOWLINE_AMQP_PORT": "", "FLOWLINE_PUBLISHER_AMQP_USER": "", "FLOWLINE_CONSUMER_AMQP_USER": "",
	}))
	if _, err := testReplay(path); err != nil {
		t.Fatalf("replay should not require broker settings: %v", err)
	}
}

func loadPublisher(path string) error { _, err := testPublisher(path); return err }
func loadConsumer(path string) error  { _, err := testConsumer(path); return err }
func loadReplay(path string) error    { _, err := testReplay(path); return err }

func testPublisher(path string) (Config, error) {
	profile, err := ReadNotificationProfile(path)
	if err != nil {
		return Config{}, err
	}
	return profile.Publisher()
}

func testConsumer(path string) (Config, error) {
	profile, err := ReadNotificationProfile(path)
	if err != nil {
		return Config{}, err
	}
	return profile.Consumer()
}

func testReplay(path string) (*mysqldriver.Config, error) {
	profile, err := ReadNotificationProfile(path)
	if err != nil {
		return nil, err
	}
	return profile.Replay()
}
