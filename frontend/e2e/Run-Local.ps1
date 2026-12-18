#Requires -Version 7.0
[CmdletBinding()]
param([string]$BackendRoot)

$ErrorActionPreference = 'Stop'
$frontend = Split-Path -Parent $PSScriptRoot
if (-not $BackendRoot) {
  $BackendRoot = Join-Path (Split-Path -Parent $frontend) 'backend'
}
$backend = (Resolve-Path -LiteralPath $BackendRoot).Path
$dist = Join-Path $frontend 'dist'
$browser = Join-Path $PSScriptRoot 'browser.mjs'
$runner = Join-Path $backend 'scripts/Test-Integration.ps1'
if (-not (Test-Path -LiteralPath (Join-Path $dist 'index.html'))) { throw 'Run pnpm build in the frontend first.' }
if (-not (Test-Path -LiteralPath (Join-Path $frontend 'node_modules/playwright-core'))) { throw 'Run pnpm install --frozen-lockfile in the repository root first.' }
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) { throw 'The backend integration runner is unavailable.' }

$resultDirectory = Join-Path $frontend 'test-results/flowline-e2e' ([guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($resultDirectory)
& $runner -Scenario browser -BrowserDist $dist -BrowserScript $browser -BrowserOutput $resultDirectory
exit $LASTEXITCODE
