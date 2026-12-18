package auxiliaryredis

import (
	"context"
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/config"
	"github.com/redis/go-redis/v9"
)

const commandTimeout = 50 * time.Millisecond

type Store struct{ client *redis.Client }

func New(cfg config.RedisConfig) *Store {
	return &Store{client: redis.NewClient(&redis.Options{
		Addr: cfg.Address, Username: cfg.Username, Password: cfg.Password, Protocol: 2,
		DialTimeout: commandTimeout, ReadTimeout: commandTimeout, WriteTimeout: commandTimeout,
		PoolTimeout: commandTimeout, ContextTimeoutEnabled: true, MaxRetries: -1, DialerRetries: 1,
		DisableIdentity: true,
	})}
}

func (s *Store) Close() error { return s.client.Close() }

func (s *Store) Ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	return s.client.Ping(ctx).Err()
}

func (s *Store) Lookup(ctx context.Context, key string) ([]byte, error) {
	value, err := s.client.Get(ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	return value, err
}

func (s *Store) SavePreview(ctx context.Context, key string, value []byte, expiresAt time.Time) (bool, error) {
	result, err := s.client.Do(ctx, "SET", key, value, "NX", "PXAT", expiresAt.UnixMilli()).Text()
	return result == "OK", err
}

const saveNewer = `
local current = redis.pcall('GET', KEYS[1])
if type(current) == 'string' then
  local ok, value = pcall(cjson.decode, current)
  if ok and type(value) == 'table' and type(value.computedAtMicros) == 'number'
      and value.computedAtMicros > tonumber(ARGV[2]) then
    return 0
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'PXAT', ARGV[3])
return 1`

func (s *Store) SaveNewer(ctx context.Context, key string, payload []byte, computedAt, expiresAt time.Time) error {
	return s.client.Eval(ctx, saveNewer, []string{key}, payload, computedAt.UnixMicro(), expiresAt.UnixMilli()).Err()
}
