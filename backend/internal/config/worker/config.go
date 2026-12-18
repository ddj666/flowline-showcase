// Package worker 读取通知发布、消费与重投程序的环境配置。
//
// 发布、消费和人工重投共用一份 .env.worker：
//   - 数据库：FLOWLINE_WORKER_DB_HOST、_PORT、_NAME、_USER、_PASSWORD。
//     已有安装为每个程序保留了独立账号时，可以用 FLOWLINE_PUBLISHER_DB_USER/_PASSWORD、
//     FLOWLINE_CONSUMER_DB_USER/_PASSWORD、FLOWLINE_REPLAY_DB_USER/_PASSWORD 覆盖账号。
//   - RabbitMQ：FLOWLINE_AMQP_HOST、_PORT、_VHOST 共用；
//     发布和消费各用 FLOWLINE_PUBLISHER_AMQP_USER/_PASSWORD、FLOWLINE_CONSUMER_AMQP_USER/_PASSWORD。
package worker

import (
	"errors"
	"strings"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/ddj666/flowline-showcase/backend/internal/config/envfile"

	mysqldriver "github.com/go-sql-driver/mysql"
)

// Config 是发布端与消费端的环境配置。
type Config struct {
	DB              *mysqldriver.Config
	AMQPHost        string
	AMQPPort        int
	AMQPUser        string
	AMQPPassword    string
	AMQPVirtualHost string
}

// NotificationProfile 为通知命令保留一次读取的配置，两边仍分别解析账号。
type NotificationProfile struct{ values envfile.Values }

func ReadNotificationProfile(path string) (NotificationProfile, error) {
	if strings.TrimSpace(path) == "" {
		return NotificationProfile{}, errors.New("an explicit notification environment file is required")
	}
	values, err := envfile.Read(path)
	if err != nil {
		return NotificationProfile{}, err
	}
	return NotificationProfile{values: values}, nil
}

func (p NotificationProfile) Publisher() (Config, error) {
	return p.role("publisher", true)
}

func (p NotificationProfile) Consumer() (Config, error) {
	return p.role("consumer", true)
}

func (p NotificationProfile) ConsumerRedis() (config.RedisConfig, string, bool, error) {
	return config.ConsumerNotificationRedis(p.values)
}

// Replay parses only the database configuration for manual replay.
func (p NotificationProfile) Replay() (*mysqldriver.Config, error) {
	cfg, err := p.role("replay", false)
	return cfg.DB, err
}

func (p NotificationProfile) role(role string, withAMQP bool) (Config, error) {
	get := p.values.Get
	prefix := "FLOWLINE_" + strings.ToUpper(role) + "_"

	dbHost := envfile.OrDefault(get("FLOWLINE_WORKER_DB_HOST"), "127.0.0.1")
	dbPort, err := envfile.ParsePort(get("FLOWLINE_WORKER_DB_PORT"), 3306)
	if err != nil {
		return Config{}, errors.New("invalid " + role + " database port")
	}
	dbName := get("FLOWLINE_WORKER_DB_NAME")
	dbUser, dbPassword := get(prefix+"DB_USER"), get(prefix+"DB_PASSWORD")
	if dbUser == "" && dbPassword == "" {
		dbUser, dbPassword = get("FLOWLINE_WORKER_DB_USER"), get("FLOWLINE_WORKER_DB_PASSWORD")
	}
	if !config.ValidDatabaseName(dbName) || dbUser == "" || dbPassword == "" || strings.EqualFold(dbUser, "root") {
		return Config{}, errors.New(role + " requires a database name and a non-root database account")
	}

	dbConfig := config.NewMySQLConfig(config.DatabaseAddress(dbHost, dbPort), dbName, dbUser, dbPassword)

	cfg := Config{DB: dbConfig}
	if !withAMQP {
		return cfg, nil
	}
	amqpPort, err := envfile.ParsePort(get("FLOWLINE_AMQP_PORT"), 5672)
	if err != nil {
		return Config{}, errors.New("invalid " + role + " broker port")
	}
	amqpUser, amqpPassword := get(prefix+"AMQP_USER"), get(prefix+"AMQP_PASSWORD")
	if amqpUser == "" || amqpPassword == "" {
		return Config{}, errors.New(role + " broker credentials are required")
	}
	cfg.AMQPHost = envfile.OrDefault(get("FLOWLINE_AMQP_HOST"), "127.0.0.1")
	cfg.AMQPPort = amqpPort
	cfg.AMQPUser = amqpUser
	cfg.AMQPPassword = amqpPassword
	cfg.AMQPVirtualHost = envfile.OrDefault(get("FLOWLINE_AMQP_VHOST"), "/")
	return cfg, nil
}
