#!/usr/bin/env bash
set -euo pipefail

test_list=$(go test -tags=integration -list '^TestProcurementIntegration$' ./internal/integrationtest)
if ! grep -Fxq TestProcurementIntegration <<< "$test_list"; then
  printf '%s\n' "$test_list" >&2
  printf '%s\n' 'Could not find TestProcurementIntegration.' >&2
  exit 1
fi

run_id=$(openssl rand -hex 16)
mysql_container="flowline-contract-mysql-$run_id"
redis_container="flowline-contract-redis-$run_id"
schema="flowline_it_$run_id"
mysql_password=$(openssl rand -hex 24)
root_password=$(openssl rand -hex 24)
redis_password=$(openssl rand -hex 24)
test_log=$(mktemp)

cleanup() {
  docker rm -f "$redis_container" "$mysql_container" >/dev/null 2>&1 || true
  rm -f -- "$test_log"
}
trap cleanup EXIT

docker run --detach --name "$mysql_container" \
  --publish 127.0.0.1:3307:3307 \
  --env MYSQL_ROOT_PASSWORD="$root_password" --env MYSQL_DATABASE="$schema" \
  --env MYSQL_USER=flowline_it --env MYSQL_PASSWORD="$mysql_password" \
  mysql:9.7 --port=3307 --mysqlx=0 >/dev/null
docker run --detach --name "$redis_container" \
  --publish 127.0.0.1:6380:6379 redis:7.4-alpine \
  redis-server --save '' --appendonly no --requirepass "$redis_password" >/dev/null

# TCP readiness excludes the MySQL image's temporary socket-only initialization server.
mysql_uuid=''
redis_run_id=''
for ((attempt=0; attempt<90; attempt++)); do
  mysql_uuid=$(docker exec -e MYSQL_PWD="$mysql_password" "$mysql_container" mysql \
    --protocol=TCP -h 127.0.0.1 -P 3307 -u flowline_it -D "$schema" \
    --connect-timeout=1 --batch --skip-column-names -e 'SELECT @@server_uuid' 2>/dev/null || true)
  redis_run_id=$(docker exec -e REDISCLI_AUTH="$redis_password" "$redis_container" \
    redis-cli --raw INFO server 2>/dev/null |
    tr -d '\r' | sed -nE 's/^run_id:([0-9a-f]{40})$/\1/p' || true)
  if [[ "$mysql_uuid" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ &&
        "$redis_run_id" =~ ^[0-9a-f]{40}$ ]]; then
    break
  fi
  sleep 1
done
if [[ ! "$mysql_uuid" =~ ^[0-9a-f-]{36}$ || ! "$redis_run_id" =~ ^[0-9a-f]{40}$ ]]; then
  printf '%s\n' 'Could not confirm isolated MySQL and Redis identity.' >&2
  exit 1
fi

export FLOWLINE_IT_DB_PORT=3307 FLOWLINE_IT_SCHEMA="$schema" FLOWLINE_IT_DB_PASSWORD="$mysql_password"
export FLOWLINE_IT_MYSQL_UUID="$mysql_uuid" FLOWLINE_IT_REDIS_ADDRESS=127.0.0.1:6380
export FLOWLINE_IT_REDIS_PASSWORD="$redis_password" FLOWLINE_IT_REDIS_RUN_ID="$redis_run_id"
go test -tags=integration -count=1 -timeout=3m \
  -run '^TestProcurementIntegration$/^(contract|sessions|schema8)$' -v ./internal/integrationtest | tee "$test_log"

for scenario in sessions sessions/web-first sessions/android-first \
  schema8 schema8/fresh schema8/upgrade schema8/resume schema8/invalid schema8/target schema8/version \
  contract contract/approval-preview contract/submit-success contract/submit-conflict contract/operation-pending; do
  if ! grep -Eq "^[[:space:]]*--- PASS: TestProcurementIntegration/$scenario \(" "$test_log"; then
    printf 'Missing passing integration test: TestProcurementIntegration/%s\n' "$scenario" >&2
    exit 1
  fi
done
