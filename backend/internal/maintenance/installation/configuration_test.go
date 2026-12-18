package installation

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/config/worker"
)

func TestGeneratedProfilesLoad(t *testing.T) {
	root := t.TempDir()
	r := Request{MySQLPort: 3306, HTTPPort: 8080, AMQPPort: 5672, OutputRoot: root, EnableReset: true}.withDefaults()
	s := state{
		Accounts: map[string]credential{
			"migration": {User: users["migration"], Password: "migration-password"},
			"runtime":   {User: users["runtime"], Password: "runtime-password"},
			"worker":    {User: users["worker"], Password: "worker-password"},
		},
		SigningKey:              strings.Repeat("a", 64),
		AccessSigningKey:        strings.Repeat("b", 64),
		DeploymentID:            "local-" + strings.Repeat("c", 32),
		DemoPassword:            "Aa1_fixture123",
		BrokerPublisherPassword: "publisher-password",
		BrokerConsumerPassword:  "consumer-password",
	}
	if err := writeConfigs(r, s); err != nil {
		t.Fatal(err)
	}
	api, err := config.Load(filepath.Join(root, APIProfile), "runtime")
	if err != nil {
		t.Fatal(err)
	}
	if api.DBName != DefaultDatabaseName || api.DBUser != users["runtime"] || !api.ResetEnabled || api.ResetDBUser != users["migration"] {
		t.Fatalf("api profile = %s %s reset=%t %s", api.DBName, api.DBUser, api.ResetEnabled, api.ResetDBUser)
	}
	if migration, err := config.Load(filepath.Join(root, APIProfile), "migration"); err != nil || migration.DBUser != users["migration"] {
		t.Fatalf("migration profile = %v %v", migration.DBUser, err)
	}
	profile := filepath.Join(root, WorkerProfile)
	workerProfile, err := worker.ReadNotificationProfile(profile)
	if err != nil {
		t.Fatal(err)
	}
	publisher, err := workerProfile.Publisher()
	if err != nil || publisher.DB.User != users["worker"] || publisher.AMQPUser != brokerPublisher || publisher.AMQPVirtualHost != vhost {
		t.Fatalf("publisher profile = %+v %v", publisher, err)
	}
	consumer, err := workerProfile.Consumer()
	if err != nil || consumer.AMQPUser != brokerConsumer {
		t.Fatalf("consumer profile = %+v %v", consumer, err)
	}
	if replay, err := workerProfile.Replay(); err != nil || replay.User != users["worker"] {
		t.Fatalf("replay profile = %v %v", replay, err)
	}
}

func TestGrantsUseTargetSchemaAndHost(t *testing.T) {
	target := target{schema: "flowline_dev", host: "%"}
	statements := append(target.migrationGrants(false), target.applicationGrants()...)
	for _, statement := range statements {
		if !strings.Contains(statement, "@'%'") || !strings.Contains(statement, "flowline") {
			t.Fatalf("statement does not target the requested host and schema: %s", statement)
		}
		if strings.Contains(statement, "b02") || strings.Contains(statement, "b12") || strings.Contains(statement, "b13") {
			t.Fatalf("statement still uses a legacy name: %s", statement)
		}
	}
	if got := target.migrationGrants(false)[0]; !strings.Contains(got, "`flowline\\_dev`.*") {
		t.Fatalf("schema-wide grant must escape wildcards without partial revokes: %s", got)
	}
	var sawWorkerInsert, sawRuntimeDraftUpdate bool
	for _, statement := range statements {
		sawWorkerInsert = sawWorkerInsert || statement == "GRANT INSERT ON `flowline_dev`.`notifications` TO 'flowline_worker'@'%'"
		sawRuntimeDraftUpdate = sawRuntimeDraftUpdate || strings.HasPrefix(statement, "GRANT UPDATE (revision,name,description,definition,content_hash,updated_by,updated_at) ON `flowline_dev`.`flow_drafts` TO 'flowline_runtime'")
	}
	if !sawWorkerInsert || !sawRuntimeDraftUpdate {
		t.Fatalf("expected worker and runtime grants are missing")
	}
}

func TestRequestValidation(t *testing.T) {
	valid := Request{MySQLPort: 3306, HTTPPort: 8080, AMQPPort: 5672, OutputRoot: t.TempDir(),
		ManagementURL: "http://127.0.0.1:15672", BrokerAdminUser: "flowline", BrokerAdminPassword: "secret"}
	if err := valid.withDefaults().Validate(); err != nil {
		t.Fatalf("default request rejected: %v", err)
	}
	for name, mutate := range map[string]func(*Request){
		"invalid database":    func(r *Request) { r.DatabaseName = "Flowline" },
		"injected host":       func(r *Request) { r.AccountHost = "x' OR '1" },
		"reset on live name":  func(r *Request) { r.DatabaseName = "flowline_live"; r.EnableReset = true },
		"non-loopback broker": func(r *Request) { r.ManagementURL = "http://rabbitmq:15672" },
	} {
		t.Run(name, func(t *testing.T) {
			r := valid
			mutate(&r)
			if err := r.withDefaults().Validate(); err == nil {
				t.Fatal("request was accepted")
			}
		})
	}
	withWildcard := valid
	withWildcard.AccountHost = "%"
	if err := withWildcard.withDefaults().Validate(); err != nil {
		t.Fatalf("wildcard account host rejected: %v", err)
	}
}
