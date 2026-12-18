package sessionredis

import (
	"context"
	"crypto/subtle"
	"errors"
	"time"

	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/redis/go-redis/v9"
)

func (s *Store) refreshKey(sessionID string) string { return s.keyPrefix + "refresh:" + sessionID }

func (s *Store) CheckRefreshSource(ctx context.Context, source string) (time.Duration, error) {
	key := s.keyPrefix + "refresh-source:" + keyDigest(source)
	return s.checkRate(ctx, []string{key}, 60, 60000)
}

const createRefresh = `
local key = KEYS[1]
local deadline = tonumber(ARGV[2])
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
if deadline <= now or redis.call('EXISTS', key) ~= 0 then return 0 end
redis.call('HSET', key, 'current', ARGV[1], 'deadline', ARGV[2], 'count', '0', 'windowUntil', '0')
redis.call('PEXPIREAT', key, ARGV[2])
return 1`

func (s *Store) Create(ctx context.Context, id, digest string, expiresAt time.Time) error {
	created, err := s.client.Eval(ctx, createRefresh, []string{s.refreshKey(id)}, digest, expiresAt.UnixMilli()).Int64()
	if err != nil || created != 1 {
		return identitydomain.ErrTemporarilyUnavailable
	}
	return nil
}

// One script compares and changes the digest without extending the key's expiration.
// Responses are status plus Redis time on success or milliseconds to wait when limited.
const rotateRefresh = `
local key = KEYS[1]
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local record = redis.call('HMGET', key, 'current', 'deadline', 'count', 'windowUntil')
if not record[1] or tonumber(record[2]) <= now then return {0, 0} end
local old = ARGV[1]
local used = 'used:' .. old
if redis.call('HEXISTS', key, used) == 1 then
  redis.call('HSET', key, 'current', '')
  return {2, 0}
end
if record[1] ~= old then return {1, 0} end
local count = tonumber(record[3])
local windowUntil = tonumber(record[4])
if now >= windowUntil then
  windowUntil = now + 60000
  count = 0
end
if count >= 12 then return {3, windowUntil - now} end
redis.call('HSET', key, used, '1', 'current', ARGV[2], 'count', count + 1, 'windowUntil', windowUntil)
return {4, now}`

func (s *Store) Rotate(ctx context.Context, id, oldDigest, newDigest string) (time.Time, error) {
	// A failed probe is distinguishable from a lost response to the write.
	conn := s.client.Conn()
	defer conn.Close()
	if err := conn.Ping(ctx).Err(); err != nil || ctx.Err() != nil {
		return time.Time{}, identitydomain.ErrTemporarilyUnavailable
	}
	result, err := conn.Eval(ctx, rotateRefresh, []string{s.refreshKey(id)}, oldDigest, newDigest).Int64Slice()
	if err != nil || len(result) != 2 {
		return time.Time{}, identitydomain.ErrRefreshOutcomeUnknown
	}
	switch result[0] {
	case 0:
		return time.Time{}, identitydomain.ErrRefreshSessionGone
	case 1:
		return time.Time{}, identitydomain.ErrUnauthenticated
	case 2:
		return time.Time{}, identitydomain.ErrRefreshReuse
	case 3:
		if result[1] > 0 && result[1] <= 60000 {
			return time.Time{}, &identitydomain.RefreshRateLimit{RetryAfter: time.Duration(result[1]) * time.Millisecond}
		}
	case 4:
		if result[1] > 0 {
			return time.UnixMilli(result[1]).UTC(), nil
		}
	}
	return time.Time{}, identitydomain.ErrRefreshOutcomeUnknown
}

func (s *Store) MatchesCurrent(ctx context.Context, id, digest string) (bool, error) {
	current, err := s.client.HGet(ctx, s.refreshKey(id), "current").Result()
	if errors.Is(err, redis.Nil) {
		return false, nil
	}
	if err != nil {
		return false, identitydomain.ErrTemporarilyUnavailable
	}
	return subtle.ConstantTimeCompare([]byte(current), []byte(digest)) == 1, nil
}

func (s *Store) Remove(ctx context.Context, id string) error {
	return s.client.Del(ctx, s.refreshKey(id)).Err()
}
