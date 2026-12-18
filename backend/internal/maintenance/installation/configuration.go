// 安装输入校验、连接配置及本地环境文件内容。
package installation

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/go-sql-driver/mysql"
)

const (
	DefaultHTTPPort     = 8080
	DefaultDatabaseName = "flowline_dev"
	DefaultAccountHost  = "127.0.0.1"
)

// accountHostPattern 限制账号主机只能是主机名、IP 或 MySQL 通配符 %，它会被拼进 SQL。
var accountHostPattern = regexp.MustCompile(`^[A-Za-z0-9.%_-]{1,255}$`)

// Request 是安装请求：端口、输出目录、管理员口令与是否启用重置。
// DatabaseName 和 AccountHost 留空时分别使用 flowline_dev 和 127.0.0.1；
// MySQL 运行在容器里时，宿主机连接看到的不是 127.0.0.1，需要把 AccountHost 设为 %。
type Request struct {
	MySQLPort           int    `json:"mysqlPort"`
	HTTPPort            int    `json:"httpPort"`
	ExpectedDataDir     string `json:"expectedDataDir"`
	OutputRoot          string `json:"outputRoot"`
	AdminPassword       string `json:"adminPassword"`
	ManagementURL       string `json:"managementURL"`
	BrokerAdminUser     string `json:"brokerAdminUser"`
	BrokerAdminPassword string `json:"brokerAdminPassword"`
	AMQPPort            int    `json:"amqpPort"`
	EnableReset         bool   `json:"enableReset"`
	DatabaseName        string `json:"databaseName"`
	AccountHost         string `json:"accountHost"`
}

func (r Request) amqpAddress() string { return net.JoinHostPort("127.0.0.1", strconv.Itoa(r.AMQPPort)) }

// withDefaults 补齐可选字段。
func (r Request) withDefaults() Request {
	if r.DatabaseName == "" {
		r.DatabaseName = DefaultDatabaseName
	}
	if r.AccountHost == "" {
		r.AccountHost = DefaultAccountHost
	}
	return r
}

func (r Request) target() target { return target{schema: r.DatabaseName, host: r.AccountHost} }

// Validate 校验管理地址必须是回环 HTTP、端口合法、输出目录为本地绝对路径，
// 且非默认 MySQL 端口时必须给出精确数据目录。调用前先执行 withDefaults。
func (r Request) Validate() error {
	if !config.ValidDatabaseName(r.DatabaseName) {
		return errors.New("database name must contain 1 to 64 lowercase letters, digits or underscores")
	}
	if !accountHostPattern.MatchString(r.AccountHost) {
		return errors.New("account host must be a host name, an IP address or %")
	}
	if r.EnableReset && !strings.HasSuffix(r.DatabaseName, "_dev") && !strings.HasSuffix(r.DatabaseName, "_test") {
		return errors.New("development reset requires a database name ending in _dev or _test")
	}
	u, err := url.Parse(r.ManagementURL)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return errors.New("management URL must be an explicit loopback HTTP endpoint")
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil || port < 1 || port > 65535 {
		return errors.New("management port is required")
	}
	if r.MySQLPort < 1 || r.MySQLPort > 65535 || r.AMQPPort < 1 || r.AMQPPort > 65535 || r.HTTPPort < 1 || r.HTTPPort > 65535 {
		return errors.New("invalid installation ports")
	}
	if r.HTTPPort == r.MySQLPort || r.HTTPPort == r.AMQPPort || r.HTTPPort == port {
		return errors.New("API port must differ from the MySQL and RabbitMQ ports")
	}
	if r.MySQLPort != 3306 && r.ExpectedDataDir == "" {
		return errors.New("non-default MySQL port requires the exact expected data directory")
	}
	if !filepath.IsAbs(r.OutputRoot) || strings.HasPrefix(r.OutputRoot, `\\`) {
		return errors.New("output root must be an absolute local directory")
	}
	if strings.TrimSpace(r.BrokerAdminUser) == "" || r.BrokerAdminPassword == "" {
		return errors.New("RabbitMQ administrator credentials are required")
	}
	return nil
}

// mysqlConfig 固定 UTC 时区、严格 SQL 模式与短超时，避免安装步骤挂起或写入脏数据。
func mysqlConfig(port int, user, password, db string) *mysql.Config {
	c := mysql.NewConfig()
	c.User = user
	c.Passwd = password
	c.Net = "tcp"
	c.Addr = net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	c.DBName = db
	c.ParseTime = true
	c.Loc = time.UTC
	c.Timeout = 5 * time.Second
	c.ReadTimeout = 15 * time.Second
	c.WriteTimeout = 15 * time.Second
	c.Params = map[string]string{"time_zone": "'+00:00'", "sql_mode": "'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY'"}
	return c
}

// APIProfile 和 WorkerProfile 是安装器生成的两份配置文件名。
const (
	APIProfile    = ".env"
	WorkerProfile = ".env.worker"
)

// writeConfigs 生成 API 和后台程序两份配置。Redis 地址由使用者按需补充。
func writeConfigs(r Request, s state) error {
	migrator, runtime, worker := s.Accounts["migration"], s.Accounts["runtime"], s.Accounts["worker"]
	api := strings.Join([]string{
		"FLOWLINE_DB_HOST=127.0.0.1",
		fmt.Sprintf("FLOWLINE_DB_PORT=%d", r.MySQLPort),
		"FLOWLINE_DB_NAME=" + r.DatabaseName,
		"FLOWLINE_DB_RUNTIME_USER=" + runtime.User,
		"FLOWLINE_DB_RUNTIME_PASSWORD=" + runtime.Password,
		"FLOWLINE_DB_MIGRATION_USER=" + migrator.User,
		"FLOWLINE_DB_MIGRATION_PASSWORD=" + migrator.Password,
		fmt.Sprintf("FLOWLINE_HTTP_ADDR=127.0.0.1:%d", r.HTTPPort),
		"FLOWLINE_LOG_PATH=" + filepath.ToSlash(filepath.Join(r.OutputRoot, "logs", "api.log")),
		"FLOWLINE_DEMO_PASSWORD=" + s.DemoPassword,
		"FLOWLINE_APPROVAL_SIGNING_KEY=" + s.SigningKey,
		"FLOWLINE_ACCESS_SIGNING_KEY=" + s.AccessSigningKey,
		fmt.Sprintf("FLOWLINE_DEV_RESET_ENABLED=%t", r.EnableReset),
		"FLOWLINE_DEPLOYMENT_ID=" + s.DeploymentID,
	}, "\n") + "\n"
	if err := privateWrite(filepath.Join(r.OutputRoot, APIProfile), []byte(api), true); err != nil {
		return err
	}
	workers := strings.Join([]string{
		"FLOWLINE_WORKER_DB_HOST=127.0.0.1",
		fmt.Sprintf("FLOWLINE_WORKER_DB_PORT=%d", r.MySQLPort),
		"FLOWLINE_WORKER_DB_NAME=" + r.DatabaseName,
		"FLOWLINE_WORKER_DB_USER=" + worker.User,
		"FLOWLINE_WORKER_DB_PASSWORD=" + worker.Password,
		"FLOWLINE_AMQP_HOST=127.0.0.1",
		fmt.Sprintf("FLOWLINE_AMQP_PORT=%d", r.AMQPPort),
		"FLOWLINE_AMQP_VHOST=" + vhost,
		"FLOWLINE_PUBLISHER_AMQP_USER=" + brokerPublisher,
		"FLOWLINE_PUBLISHER_AMQP_PASSWORD=" + s.BrokerPublisherPassword,
		"FLOWLINE_CONSUMER_AMQP_USER=" + brokerConsumer,
		"FLOWLINE_CONSUMER_AMQP_PASSWORD=" + s.BrokerConsumerPassword,
		"FLOWLINE_DEPLOYMENT_ID=" + s.DeploymentID,
	}, "\n") + "\n"
	return privateWrite(filepath.Join(r.OutputRoot, WorkerProfile), []byte(workers), true)
}
