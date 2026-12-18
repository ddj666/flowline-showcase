#!/usr/bin/env bash
set -euo pipefail

frontend=false
mobile=false
android=false
backend=false
contract=false

all_checks() {
  frontend=true
  backend=true
  contract=true
}

changes=$(mktemp)
trap 'rm -f -- "$changes"' EXIT
if [[ -z "${BEFORE:-}" ]] || ! git diff --no-renames --name-only -z "$BEFORE" HEAD >"$changes"; then
  all_checks
  mobile=true
  android=true
else
  while IFS= read -r -d '' path; do
    case "$path" in
      *.md) ;;
      mobile/tests/*) mobile=true ;;
      mobile/*|scripts/Use-Android.ps1|scripts/Build-AndroidDemo.ps1|scripts/android-paths.gradle) mobile=true; android=true ;;
      scripts/Test-MobileSession.mjs|backend/internal/account/*|backend/internal/infrastructure/sessionredis/*|backend/db/migrations/*|backend/cmd/session-upgrade/*) all_checks; mobile=true ;;
      package.json|pnpm-lock.yaml|pnpm-workspace.yaml|packages/*|.github/*) all_checks; mobile=true; android=true ;;
      frontend/scripts/sync-contract.mjs|backend/internal/integrationtest/testdata/contracts/*|backend/internal/contract/*|backend/cmd/flowline/contract_export.go) all_checks; mobile=true; android=true ;;
      frontend/assets/*|frontend/src/styles/*|frontend/src/*.css) frontend=true ;;
      frontend/src/features/*/api/*|frontend/src/features/*/api.ts|frontend/src/shared/*|frontend/scripts/*) all_checks ;;
      frontend/src/features/statistics/overview/charts/TrendChart.tsx|frontend/src/features/statistics/overview/charts/StatusPieChart.tsx|frontend/src/features/statistics/overview/charts/ApprovalTimeChart.tsx) frontend=true ;;
      frontend/src/features/*.ts|frontend/src/features/*.tsx) all_checks ;;
      frontend/package.json|frontend/.gitattributes|frontend/e2e/*) all_checks ;;
      frontend/*) frontend=true ;;
      backend/*.go|backend/db/*|backend/go.mod|backend/go.sum|backend/scripts/*|backend/internal/integrationtest/testdata/*|backend/.gitattributes) all_checks ;;
      backend/*) backend=true ;;
      *) all_checks ;;
    esac
  done <"$changes"
fi

printf 'frontend=%s\nmobile=%s\nbackend=%s\ncontract=%s\nandroid=%s\n' "$frontend" "$mobile" "$backend" "$contract" "$android" >>"$GITHUB_OUTPUT"
