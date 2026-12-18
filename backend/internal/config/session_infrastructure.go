package config

import (
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strconv"

	"github.com/ddj666/flowline-showcase/backend/internal/config/envfile"
)

type RedisConfig struct {
	Address  string
	Username string
	Password string
}

var deploymentPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,47}$`)

func loadRedis(get func(string) string) (RedisConfig, string, error) {
	address := get("FLOWLINE_REDIS_ADDR")
	username := get("FLOWLINE_REDIS_USER")
	password := get("FLOWLINE_REDIS_PASSWORD")
	if address != "" {
		if !validRedisAddress(address) {
			return RedisConfig{}, "", errors.New("FLOWLINE_REDIS_ADDR must be host:port")
		}
	} else if username != "" || password != "" {
		return RedisConfig{}, "", errors.New("Redis credentials require an address")
	}
	deployment := get("FLOWLINE_DEPLOYMENT_ID")
	if (address != "" || deployment != "") && !deploymentPattern.MatchString(deployment) {
		return RedisConfig{}, "", errors.New("FLOWLINE_DEPLOYMENT_ID must contain 1 to 48 lowercase letters, digits, underscores or hyphens, starting with a letter or digit")
	}
	return RedisConfig{Address: address, Username: username, Password: password}, deployment, nil
}

func (c *Config) loadSessionInfrastructure(get func(string) string) error {
	redisConfig, deployment, err := loadRedis(get)
	if err != nil {
		return err
	}
	c.Redis, c.DeploymentID = redisConfig, deployment
	origin := envfile.OrDefault(get("FLOWLINE_FRONTEND_ORIGIN"), "https://localhost:5189")
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || origin != "https://"+u.Host {
		return errors.New("frontend origin must be an HTTPS origin without a path")
	}
	c.FrontendOrigin = origin
	if raw := get("FLOWLINE_ACCESS_SIGNING_KEY"); raw != "" {
		key, err := hex.DecodeString(raw)
		if err != nil || len(key) != 32 || subtle.ConstantTimeCompare(key, c.ApprovalSigningKey) == 1 {
			return errors.New("invalid access signing key configuration")
		}
		c.AccessSigningKey = key
	}
	return nil
}

func redisFeatureFlag(get func(string) string, name string) (bool, error) {
	switch get(name) {
	case "", "false":
		return false, nil
	case "true":
		return true, nil
	default:
		return false, errors.New(name + " must be true or false")
	}
}

func (c *Config) loadRedisFeatures(get func(string) string) error {
	for _, feature := range []struct {
		name    string
		enabled *bool
	}{
		{"STATISTICS_CACHE_ENABLED", &c.StatisticsCacheEnabled},
		{"PREVIEW_CONTEXT_ENABLED", &c.PreviewContextEnabled},
		{"NOTIFICATION_STREAM_ENABLED", &c.NotificationStreamEnabled},
	} {
		enabled, err := redisFeatureFlag(get, feature.name)
		if err != nil {
			return err
		}
		*feature.enabled = enabled && c.Redis.Address != ""
	}
	return nil
}

// ConsumerNotificationRedis uses the worker profile, which may specify a publish-only Redis account.
func ConsumerNotificationRedis(values envfile.Values) (RedisConfig, string, bool, error) {
	enabled, err := redisFeatureFlag(values.Get, "NOTIFICATION_STREAM_ENABLED")
	if err != nil || !enabled {
		return RedisConfig{}, "", false, err
	}
	cfg, deployment, err := loadRedis(values.Get)
	return cfg, deployment, cfg.Address != "", err
}

// validRedisAddress 只要求 host:port 格式；默认部署填本机地址，容器或远程部署可以填主机名。
func validRedisAddress(address string) bool {
	host, port, err := net.SplitHostPort(address)
	number, portErr := strconv.Atoi(port)
	return err == nil && host != "" && portErr == nil && number >= 1 && number <= 65535
}
