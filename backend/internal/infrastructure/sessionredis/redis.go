package sessionredis

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/redis/go-redis/v9"
)

type Store struct {
	client    *redis.Client
	keyPrefix string
}

func New(cfg config.RedisConfig, deployment string) *Store {
	return &Store{keyPrefix: "flowline:" + deployment + ":auth:", client: redis.NewClient(&redis.Options{
		Addr: cfg.Address, Username: cfg.Username, Password: cfg.Password,
		Protocol: 2, DialTimeout: time.Second, ReadTimeout: time.Second, WriteTimeout: time.Second,
		PoolTimeout: time.Second, MaxRetries: -1, ContextTimeoutEnabled: true,
	})}
}

func (s *Store) Close() error { return s.client.Close() }

func (s *Store) Ping(ctx context.Context) error { return s.client.Ping(ctx).Err() }

// Each counter has a fixed window starting at its first admitted attempt.
// Rejected attempts neither extend the window nor create additional keys.
const loginWindow = `
local wait = 0
for i, key in ipairs(KEYS) do
  local count = tonumber(redis.call('GET', key) or '0')
  if count >= tonumber(ARGV[i]) then
    local ttl = redis.call('PTTL', key)
    if ttl < 0 then return redis.error_reply('invalid login counter expiration') end
    wait = math.max(wait, ttl, 1)
  end
end
if wait > 0 then return wait end
for _, key in ipairs(KEYS) do
  if redis.call('INCR', key) == 1 then
    redis.call('PEXPIRE', key, ARGV[#KEYS + 1])
  end
end
return 0`

func (s *Store) loginKeys(account, source string) []string {
	// The account column is ASCII with ascii_bin collation and space padding.
	account = strings.TrimRight(account, " ")
	prefix := s.keyPrefix + "login:"
	return []string{
		prefix + "pair:" + keyDigest(account) + ":" + keyDigest(source),
		prefix + "account:" + keyDigest(account),
		prefix + "source:" + keyDigest(source),
	}
}

func keyDigest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func (s *Store) CheckLogin(ctx context.Context, account, source string) (time.Duration, error) {
	return s.checkRate(ctx, s.loginKeys(account, source), 10, 15, 60, 60000)
}

func (s *Store) checkRate(ctx context.Context, keys []string, args ...any) (time.Duration, error) {
	wait, err := s.client.Eval(ctx, loginWindow, keys, args...).Int64()
	if err != nil || wait < 0 || wait > 60000 {
		return 0, errors.New("authentication rate limit unavailable")
	}
	return time.Duration(wait) * time.Millisecond, nil
}
