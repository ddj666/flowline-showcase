#Requires -Version 7.0
param(
    [ValidateSet('all', 'approval', 'rejection', 'recovery', 'reporting', 'contract', 'sessions', 'schema8', 'browser', 'maintenance')]
    [string]$Scenario = 'all',
    [switch]$UpdateContract,
    [string]$BrowserDist,
    [string]$BrowserScript,
    [string]$BrowserOutput
)

$ErrorActionPreference = 'Stop'
if ($UpdateContract -and $Scenario -ne 'contract') { throw '-UpdateContract requires -Scenario contract' }
$backend = Split-Path -Parent $PSScriptRoot
$browserEnv = @{}
if ($Scenario -eq 'browser') {
    if (-not $BrowserDist -or -not $BrowserScript -or -not $BrowserOutput) {
        throw '-Scenario browser requires -BrowserDist, -BrowserScript and -BrowserOutput'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $BrowserDist 'index.html') -PathType Leaf) -or
        -not (Test-Path -LiteralPath $BrowserScript -PathType Leaf) -or
        -not (Test-Path -LiteralPath $BrowserOutput -PathType Container)) {
        throw 'Browser scenario requires a frontend build, browser script and output directory'
    }
    $browserEnv = @{
        FLOWLINE_BROWSER_DIST = (Resolve-Path -LiteralPath $BrowserDist).Path
        FLOWLINE_BROWSER_SCRIPT = (Resolve-Path -LiteralPath $BrowserScript).Path
        FLOWLINE_BROWSER_OUTPUT = (Resolve-Path -LiteralPath $BrowserOutput).Path
    }
} elseif ($BrowserDist -or $BrowserScript -or $BrowserOutput) {
    throw 'Browser paths require -Scenario browser'
}
$server = (Get-Command mysqld.exe -ErrorAction Stop).Source
$mysqlBin = Split-Path -Parent $server
$mysql = Join-Path $mysqlBin 'mysql.exe'
$admin = Join-Path $mysqlBin 'mysqladmin.exe'
$mysqlBase = Split-Path -Parent $mysqlBin
$docker = (Get-Command docker.exe -ErrorAction Stop).Source
$go = (Get-Command go.exe -ErrorAction Stop).Source

$runID = [Guid]::NewGuid().ToString('N')
$schema = "flowline_it_$runID"
$root = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$fixture = Join-Path $root "flowline-it-$runID"
$data = Join-Path $fixture 'mysql'
$init = Join-Path $fixture 'init.sql'
$client = Join-Path $fixture 'client.cnf'
$owner = Join-Path $fixture 'owner.cnf'
$password = 'IT_' + [Guid]::NewGuid().ToString('N')
$rootPassword = 'IT_' + [Guid]::NewGuid().ToString('N')
$redisPassword = 'IT_' + [Guid]::NewGuid().ToString('N')
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$mysqlPort = $listener.LocalEndpoint.Port
$listener.Stop()
$mysqld = $null
$redisID = ''
$dbVerified = $false
$testExit = 1
$previousEnv = @{}

[void](New-Item -ItemType Directory -Path $fixture)
try {
    & $server --no-defaults --initialize-insecure "--basedir=$mysqlBase" "--datadir=$data" "--log-error=$fixture/initialize.log"
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize isolated MySQL' }
    $uuid = @(Select-String -LiteralPath "$data/auto.cnf" -Pattern '^server-uuid=([0-9a-f-]{36})$')
    if ($uuid.Count -ne 1) { throw 'Missing isolated MySQL server UUID' }
    $serverUUID = $uuid[0].Matches[0].Groups[1].Value
    $exactGrant = '`' + $schema.Replace('_', '\_') + '`'
    @(
        "ALTER USER 'root'@'localhost' IDENTIFIED BY '$rootPassword';"
        "CREATE DATABASE $schema CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
        "CREATE USER 'flowline_it'@'127.0.0.1' IDENTIFIED BY '$password';"
        "GRANT ALL PRIVILEGES ON $exactGrant.* TO 'flowline_it'@'127.0.0.1';"
    ) | Set-Content -LiteralPath $init -Encoding ascii
    @('[client]', 'user=flowline_it', "password=$password", 'host=127.0.0.1', 'protocol=TCP', "port=$mysqlPort") |
        Set-Content -LiteralPath $client -Encoding ascii
    @('[client]', 'user=root', "password=$rootPassword", 'host=127.0.0.1', 'protocol=TCP', "port=$mysqlPort") |
        Set-Content -LiteralPath $owner -Encoding ascii
    $mysqld = Start-Process -FilePath $server -WindowStyle Hidden -PassThru -ArgumentList @(
        '--no-defaults', "--basedir=`"$mysqlBase`"", "--datadir=`"$data`"", "--init-file=`"$init`"",
        "--log-error=`"$fixture/server.log`"", '--bind-address=127.0.0.1', "--port=$mysqlPort", '--mysqlx=0'
    )

    $redisID = [string](& $docker run --detach --pull=never --name "flowline-it-$runID" --label "flowline.isolated-test=$runID" `
        --publish '127.0.0.1::6379' --tmpfs /data redis:7.4-alpine redis-server --save '' --appendonly no --requirepass $redisPassword)
    if ($LASTEXITCODE -ne 0 -or $redisID -notmatch '^[0-9a-f]{64}$') { throw 'Could not start isolated Redis' }
    $redisAddress = [string](& $docker port $redisID '6379/tcp')
    if ($LASTEXITCODE -ne 0 -or $redisAddress -notmatch '^127\.0\.0\.1:[0-9]+$') { throw 'Invalid isolated Redis binding' }

    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if ($mysqld.HasExited) { throw 'Isolated MySQL exited before readiness' }
        $actual = [string](& $mysql "--defaults-file=$client" --connect-timeout=1 --batch --skip-column-names `
            "--database=$schema" '--execute=SELECT @@server_uuid' 2>$null)
        $dbVerified = $LASTEXITCODE -eq 0 -and $actual -ieq $serverUUID
        if ($dbVerified) { break }
        Start-Sleep -Seconds 1
    }
    if (-not $dbVerified) { throw 'Could not verify isolated MySQL server UUID' }
    $redisInfo = & $docker exec --env "REDISCLI_AUTH=$redisPassword" $redisID redis-cli --raw INFO server
    $redisRunID = @($redisInfo | Where-Object { $_ -match '^run_id:[0-9a-f]{40}\s*$' })
    if ($LASTEXITCODE -ne 0 -or $redisRunID.Count -ne 1) { throw 'Could not verify isolated Redis identity' }

    $testEnv = @{
        FLOWLINE_IT_DB_PORT = [string]$mysqlPort
        FLOWLINE_IT_DB_PASSWORD = $password
        FLOWLINE_IT_SCHEMA = $schema
        FLOWLINE_IT_MYSQL_UUID = $serverUUID
        FLOWLINE_IT_REDIS_ADDRESS = $redisAddress
        FLOWLINE_IT_REDIS_PASSWORD = $redisPassword
        FLOWLINE_IT_REDIS_RUN_ID = $redisRunID[0].Substring(7).Trim()
    } + $browserEnv
    foreach ($name in $testEnv.Keys) {
        $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $testEnv[$name])
    }
    $testPattern = '^TestProcurementIntegration$'
    if ($Scenario -ne 'all') { $testPattern += "/^$Scenario`$" }
    Push-Location -LiteralPath $backend
    try {
        if ($Scenario -eq 'browser') {
            $browserPattern = '^TestIsolatedBrowserSuite$'
            $listed = @(& $go test '-tags=integration,browser' -list $browserPattern ./internal/integrationtest)
            if ($LASTEXITCODE -ne 0 -or $listed -cnotcontains 'TestIsolatedBrowserSuite') {
                throw 'The isolated browser test was not found'
            }
            & $go test '-tags=integration,browser' -count=1 -timeout=2m -run $browserPattern -v ./internal/integrationtest
        } elseif ($Scenario -eq 'contract') {
            $testOptions = @()
            if ($UpdateContract) { $testOptions = @('-args', '-update-contract') }
            & $go test -tags=integration -count=1 -timeout=3m -run $testPattern -v ./internal/integrationtest @testOptions
        } else {
            & $go test -tags=integration -count=1 -timeout=90s -run $testPattern -v ./internal/integrationtest
        }
        $testExit = $LASTEXITCODE
    } finally { Pop-Location }
} finally {
    foreach ($name in $previousEnv.Keys) { [Environment]::SetEnvironmentVariable($name, $previousEnv[$name]) }
    if ($redisID -match '^[0-9a-f]{64}$') {
        & $docker rm -f $redisID *> $null
        if ($LASTEXITCODE -ne 0) { $testExit = 1; Write-Warning 'Could not stop the isolated Redis container' }
    }
    if ($null -ne $mysqld -and -not $mysqld.HasExited) {
        if ($dbVerified) { & $admin "--defaults-file=$owner" --connect-timeout=2 shutdown *> $null }
        if (-not $mysqld.WaitForExit(8000)) { $mysqld.Kill(); $mysqld.WaitForExit() }
    }
    $resolved = (Resolve-Path -LiteralPath $fixture).Path
    if ((Split-Path -Parent $resolved) -ne $root.TrimEnd('\', '/') -or (Split-Path -Leaf $resolved) -ne "flowline-it-$runID") {
        throw 'Unexpected fixture cleanup path'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
    Write-Output 'Isolated test data and credentials removed.'
}
exit $testExit
