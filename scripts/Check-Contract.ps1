#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath (Join-Path $root 'frontend')
try {
    & node ./scripts/sync-contract.mjs --backend (Join-Path $root 'backend') --check
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
