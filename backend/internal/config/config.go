package config

import (
	"encoding/hex"
	"errors"
	"net"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config/envfile"
	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"

	mysqldriver "github.com/go-sql-driver/mysql"
)

var databaseNamePattern = regexp.MustCompile(`^[a-z0-9_]{1,64}$`)

func ValidDatabaseName(name string) bool { return databaseNamePattern.MatchString(name) }

type Config struct {
	DBHost, DBName, DBUser, DBPassword, DBRole string
	DBPort                                     int
	HTTPAddr, LogPath                          string
	DemoPassword                               string
	Redis                                      RedisConfig
	DeploymentID                               string
	StatisticsCacheEnabled                     bool
	PreviewContextEnabled                      bool
	NotificationStreamEnabled                  bool
	AccessSigningKey                           []byte
	FrontendOrigin                             string
	ApprovalSigningKey                         []byte
	ResetEnabled                               bool
	ResetDBUser, ResetDBPassword               string
}

func Load(envFile, role string) (Config, error) {
	values := envfile.Values{}
	if envFile != "" {
		loaded, err := envfile.Read(envFile)
		if err != nil {
			switch err {
			case envfile.ErrOpen:
				return Config{}, errors.New("cannot open selected environment file")
			case envfile.ErrFormat:
				return Config{}, errors.New("invalid environment file format")
			default:
				return Config{}, errors.New("cannot read selected environment file")
			}
		}
		values = loaded
	}
	get := values.Get
	port, err := envfile.ParsePort(get("FLOWLINE_DB_PORT"), 3306)
	if err != nil {
		return Config{}, errors.New("invalid database port")
	}
	// 默认只监听本机；需要让其他机器或容器访问时，显式配置为 0.0.0.0:8080 之类的地址。
	addr := envfile.OrDefault(get("FLOWLINE_HTTP_ADDR"), "127.0.0.1:8080")
	_, listenerPort, err := net.SplitHostPort(addr)
	if err != nil {
		return Config{}, errors.New("HTTP listener address is invalid")
	}
	if _, err := envfile.ParsePort(listenerPort, 0); err != nil || listenerPort == "" {
		return Config{}, errors.New("HTTP listener port is invalid")
	}
	role = envfile.OrDefault(role, get("FLOWLINE_DB_ROLE"))
	userKey, passwordKey := "", ""
	switch role {
	case "runtime":
		userKey, passwordKey = "FLOWLINE_DB_RUNTIME_USER", "FLOWLINE_DB_RUNTIME_PASSWORD"
	case "migration":
		userKey, passwordKey = "FLOWLINE_DB_MIGRATION_USER", "FLOWLINE_DB_MIGRATION_PASSWORD"
	default:
		return Config{}, errors.New("database role must be runtime or migration")
	}
	c := Config{DBHost: envfile.OrDefault(get("FLOWLINE_DB_HOST"), "127.0.0.1"), DBPort: port,
		DBName: get("FLOWLINE_DB_NAME"), DBUser: get(userKey), DBPassword: get(passwordKey), DBRole: role,
		HTTPAddr: addr, LogPath: envfile.OrDefault(get("FLOWLINE_LOG_PATH"), filepath.Join("logs", "api.log")), DemoPassword: get("FLOWLINE_DEMO_PASSWORD"),
		ResetDBUser: get("FLOWLINE_DB_RESET_USER"), ResetDBPassword: get("FLOWLINE_DB_RESET_PASSWORD")}
	// 开发重置默认使用迁移账号；已有安装可以继续用 FLOWLINE_DB_RESET_USER 指定独立账号。
	if c.ResetDBUser == "" && c.ResetDBPassword == "" {
		c.ResetDBUser, c.ResetDBPassword = get("FLOWLINE_DB_MIGRATION_USER"), get("FLOWLINE_DB_MIGRATION_PASSWORD")
	}
	if c.DBName == "" || c.DBUser == "" || c.DBPassword == "" {
		return Config{}, errors.New("incomplete database configuration")
	}
	if !ValidDatabaseName(c.DBName) {
		return Config{}, errors.New("database name must contain 1 to 64 lowercase letters, digits or underscores")
	}
	if strings.EqualFold(c.DBUser, "root") {
		return Config{}, errors.New("application commands require a dedicated database account")
	}
	resetEnabled := envfile.OrDefault(get("FLOWLINE_DEV_RESET_ENABLED"), "false")
	if resetEnabled != "true" && resetEnabled != "false" {
		return Config{}, errors.New("FLOWLINE_DEV_RESET_ENABLED must be true or false")
	}
	c.ResetEnabled = resetEnabled == "true" && role == "runtime"
	if c.ResetEnabled {
		if !strings.HasSuffix(c.DBName, "_dev") && !strings.HasSuffix(c.DBName, "_test") {
			return Config{}, errors.New("development reset requires an explicit _dev or _test database")
		}
		if c.ResetDBUser == "" || c.ResetDBPassword == "" || !identitydomain.ValidDemoPassword(c.DemoPassword) || strings.EqualFold(c.ResetDBUser, "root") || strings.EqualFold(c.ResetDBUser, c.DBUser) {
			return Config{}, errors.New("development reset requires a migration or reset account other than the runtime account, and a configured demo password")
		}
	}
	if raw := get("FLOWLINE_APPROVAL_SIGNING_KEY"); raw != "" {
		key, err := hex.DecodeString(raw)
		if err != nil || len(key) != 32 {
			return Config{}, errors.New("invalid approval signing key configuration")
		}
		c.ApprovalSigningKey = key
	}
	if role == "runtime" {
		if err := c.loadSessionInfrastructure(get); err != nil {
			return Config{}, err
		}
		if err := c.loadRedisFeatures(get); err != nil {
			return Config{}, err
		}
	}
	return c, nil
}

func (c Config) MySQLConfig() *mysqldriver.Config {
	return c.mysqlConfig(c.DBUser, c.DBPassword)
}

func (c Config) ResetMySQLConfig() *mysqldriver.Config {
	if !c.ResetEnabled || c.ResetDBUser == "" || c.ResetDBPassword == "" {
		return nil
	}
	return c.mysqlConfig(c.ResetDBUser, c.ResetDBPassword)
}

func (c Config) mysqlConfig(user, password string) *mysqldriver.Config {
	return NewMySQLConfig(DatabaseAddress(c.DBHost, c.DBPort), c.DBName, user, password)
}

// DatabaseAddress keeps local account connections on IPv4 unless an explicit IP is configured.
func DatabaseAddress(host string, port int) string {
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	} else if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}
	return net.JoinHostPort(host, strconv.Itoa(port))
}

func NewMySQLConfig(address, database, user, password string) *mysqldriver.Config {
	cfg := mysqldriver.NewConfig()
	cfg.User, cfg.Passwd, cfg.Net = user, password, "tcp"
	cfg.Addr = address
	cfg.DBName, cfg.ParseTime, cfg.Loc = database, true, time.UTC
	cfg.Params = map[string]string{
		"time_zone":                "'+00:00'",
		"sql_mode":                 "'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY'",
		"innodb_lock_wait_timeout": "3",
		"lock_wait_timeout":        "3",
	}
	cfg.Timeout, cfg.ReadTimeout, cfg.WriteTimeout = 3*time.Second, 5*time.Second, 5*time.Second
	return cfg
}
