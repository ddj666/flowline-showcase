[CmdletBinding()]
param(
  [switch]$Apply,
  [int]$MySQLPort = 3306,
  [ValidateRange(1, 65535)][int]$HttpPort = 8080,
  [string]$ExpectedDataDir = '',
  [string]$OutputRoot = (Split-Path -Parent $PSScriptRoot),
  [string]$ManagementURL = 'http://127.0.0.1:15672',
  [int]$AMQPPort = 5672,
  [string]$BrokerAdminUser = 'flowline',
  [switch]$EnableDevelopmentReset,
  [ValidatePattern('^[a-z0-9_]{1,64}$')][string]$DatabaseName = 'flowline_dev',
  # MySQL 运行在容器里时填 %：宿主机连进容器时，MySQL 看到的来源地址不是 127.0.0.1。
  [ValidatePattern('^[A-Za-z0-9.%_-]{1,255}$')][string]$AccountHost = '127.0.0.1',
  [string]$GoExecutable = 'go.exe'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$schemaVersion = 8
Write-Output "Flowline new environment initialization: MySQL 9.x, schema $schemaVersion, RabbitMQ notifications."
Write-Output "Target: MySQL 127.0.0.1:$MySQLPort/$DatabaseName (accounts @'$AccountHost'); API 127.0.0.1:$HttpPort; RabbitMQ $ManagementURL; output $OutputRoot"
Write-Output 'Creates absent resources only. Existing databases, accounts and local profiles cause a refusal.'
if (-not $Apply) {
  Write-Output 'Preview only. No build, connection, credential prompt or resource change was made.'
  Write-Output 'With -Apply: preflight, database/roles, migrations, complete privileges, private profiles/key, seed, broker topology, verification.'
  return
}
if ($MySQLPort -ne 3306 -and [string]::IsNullOrWhiteSpace($ExpectedDataDir)) { throw 'An isolated port requires the exact expected MySQL data directory.' }
$statePath = Join-Path $OutputRoot 'logs/installation/state.json'
$receiptPath = Join-Path $OutputRoot 'logs/notification-enable/ready.json'
$apiProfilePath = Join-Path $OutputRoot '.env'
$workerProfilePath = Join-Path $OutputRoot '.env.worker'
if ((Test-Path -LiteralPath $receiptPath -PathType Leaf) -and
    (Test-Path -LiteralPath $apiProfilePath -PathType Leaf) -and
    (Test-Path -LiteralPath $workerProfilePath -PathType Leaf)) {
  try {
    $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json -AsHashtable
  } catch { $receipt = $null }
  if ($receipt -is [System.Collections.IDictionary] -and $receipt['completed'] -is [bool] -and $receipt['completed']) {
    throw 'Installation is complete. Use normal startup for this environment.'
  }
}
if (Test-Path -LiteralPath $statePath) {
  throw "Installation could not be confirmed as complete. Preserve existing files and inspect '$statePath' before starting services or retrying."
}
foreach ($path in @($apiProfilePath, $workerProfilePath, $receiptPath) + @(
  '.env.b02', '.env.publisher', '.env.consumer', '.env.replay' | ForEach-Object { Join-Path $OutputRoot $_ }
)) {
  if (Test-Path -LiteralPath $path) { throw "Existing file '$path' blocks initialization. Verify the existing environment before starting services or retrying." }
}
$goPath = (Get-Command $GoExecutable -ErrorAction Stop).Source
$mysqlSecure = Read-Host 'Enter local MySQL root password (not saved)' -AsSecureString
$brokerSecure = Read-Host 'Enter local RabbitMQ administrator password (not saved)' -AsSecureString
$mysqlPointer = [IntPtr]::Zero
$brokerPointer = [IntPtr]::Zero
$request = $null
try {
  $mysqlPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($mysqlSecure)
  $brokerPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($brokerSecure)
  $request = @{
    mysqlPort = $MySQLPort; httpPort = $HttpPort; expectedDataDir = $ExpectedDataDir; outputRoot = [IO.Path]::GetFullPath($OutputRoot)
    adminPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($mysqlPointer)
    managementURL = $ManagementURL; amqpPort = $AMQPPort; brokerAdminUser = $BrokerAdminUser
    brokerAdminPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($brokerPointer)
    enableReset = [bool]$EnableDevelopmentReset
    databaseName = $DatabaseName; accountHost = $AccountHost
  }
  $start = [Diagnostics.ProcessStartInfo]::new($goPath)
  $start.WorkingDirectory = $repositoryRoot
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  foreach ($argument in 'run','./cmd/flowline','initialize','--apply') { $start.ArgumentList.Add($argument) }
  foreach ($key in @($start.Environment.Keys)) {
    if ($key -like 'FLOWLINE_*' -or $key -eq 'MYSQL_PWD') { [void]$start.Environment.Remove($key) }
  }
  $process = [Diagnostics.Process]::Start($start)
  try {
    $process.StandardInput.WriteLine(($request | ConvertTo-Json -Compress))
    $process.StandardInput.Close()
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw 'Initialization stopped. Preserve private installation state and inspect its phase; do not rerun blindly.' }
  } finally { $process.Dispose() }
} finally {
  if ($mysqlPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($mysqlPointer) }
  if ($brokerPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($brokerPointer) }
  if ($null -ne $request) { $request.Clear() }
  $mysqlSecure.Dispose(); $brokerSecure.Dispose()
}
Write-Output 'Initialization complete. Passwords are in the private .env and .env.worker profiles; they were not printed.'
Write-Output "Nothing was started. Start services with scripts/Start-LocalNotifications.ps1 -Apply -MySqlPort $MySQLPort -AmqpPort $AMQPPort -HttpPort $HttpPort."
