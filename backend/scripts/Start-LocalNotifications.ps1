[CmdletBinding()]
param(
  [switch]$Apply,
  [ValidateRange(1, 65535)][int]$MySqlPort = 3306,
  [ValidateRange(1, 65535)][int]$AmqpPort = 5672,
  [ValidateRange(1, 65535)][int]$HttpPort = 8080,
  [string]$GoExecutable = 'go.exe',
  [string]$ModuleCache = '',
  [string]$BuildCache = '',
  [switch]$Offline,
  [Parameter(DontShow)][IO.FileStream]$LifecycleLock
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'LocalNotificationProcesses.ps1')
. (Join-Path $PSScriptRoot 'LocalMaintenance.ps1')
$repositoryRoot = Resolve-LocalNotificationDirectory (Join-Path $PSScriptRoot '..')
$logsRoot = Join-Path $repositoryRoot 'logs/notification-enable'
$metadataPath = Join-Path $repositoryRoot 'logs/local-notifications.json'
$apiProfile = Join-Path $repositoryRoot '.env'
$workerProfile = Join-Path $repositoryRoot '.env.worker'
$exe = Join-Path $repositoryRoot 'bin/flowline.exe'
$serviceDefinitions = @(
  @{ Name = 'api'; Env = $apiProfile },
  @{ Name = 'notifications'; Env = $workerProfile }
)

function Assert-LocalProfiles {
  foreach ($path in $apiProfile, $workerProfile) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      if ([IO.File]::Exists((Join-Path $repositoryRoot '.env.b02'))) { throw '检测到旧格式配置，请先运行 scripts/Convert-LocalProfiles.ps1 转换。' }
      throw "缺少 $(Split-Path -Leaf $path)。全新环境请先初始化。"
    }
  }
}

function Get-LocalTargets {
  $targetJson = Invoke-WithLocalProfileEnvironment {
    & $exe api --env-file $apiProfile --check-local-targets $workerProfile
    if ($LASTEXITCODE -ne 0) { throw '本地配置校验失败，请检查上方 Go 输出。' }
  }
  $targets = $targetJson | ConvertFrom-Json -ErrorAction Stop
  if ([int]$targets.httpPort -ne $HttpPort) { throw 'API 配置的监听端口与 -HttpPort 不一致。' }
  if ($targets.mySqlPort -ne $MySqlPort) { throw '配置中的 MySQL 端口与 -MySqlPort 不一致。' }
  if ($targets.amqpPort -ne $AmqpPort) { throw '配置中的 RabbitMQ 端口与 -AmqpPort 不一致。' }
  return $targets
}

function Test-TcpPort([string]$HostName, [int]$Port) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $pending = $client.BeginConnect($HostName, $Port, $null, $null)
    if (-not $pending.AsyncWaitHandle.WaitOne(1000)) { return $false }
    $client.EndConnect($pending)
    return $true
  } catch { return $false } finally { $client.Dispose() }
}

function Stop-StartedEntries($Metadata) {
  $allStopped = $true
  foreach ($entry in $Metadata.services) {
    try { Stop-VerifiedLocalNotificationProcess $entry $logsRoot }
    catch {
      $allStopped = $false
      Write-Warning "启动失败后，$($entry.name) 未能停止。请运行 Stop-LocalNotifications.ps1 -Apply。"
    }
  }
  return $allStopped
}

function Start-LocalService($Service) {
  $null = Save-LocalServiceLogs -Directory $logsRoot -Service $Service.Name
  $entry = [pscustomobject]@{
    name = $Service.Name
    command = Get-LocalServiceCommand $Service.Name
    exe = $exe
    envFile = [IO.Path]::GetFullPath($Service.Env)
    pid = $null
    startTimeUtcTicks = $null
    stopFile = Join-Path $logsRoot "$($Service.Name)-stop-$([guid]::NewGuid().ToString('N')).request"
  }
  $process = Start-LocalProfileProcess @{
    FilePath = $entry.exe; ArgumentList = (Get-LocalServiceArguments $entry); WorkingDirectory = $repositoryRoot; WindowStyle = 'Hidden'
    PassThru = $true; RedirectStandardOutput = (Join-Path $logsRoot "$($Service.Name).stdout.log"); RedirectStandardError = (Join-Path $logsRoot "$($Service.Name).stderr.log")
  }
  $entry.pid = $process.Id
  $entry.startTimeUtcTicks = $process.StartTime.ToUniversalTime().Ticks
  return $entry
}

function Wait-ForReady($Metadata) {
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  while ([DateTime]::UtcNow -lt $deadline) {
    foreach ($entry in @($Metadata.services)) {
      if ($null -eq (Get-VerifiedProcess $entry)) { throw "$($entry.name) 已退出，请查看 logs/notification-enable 下的日志。" }
    }
    $workerState = Get-LocalNotificationLogState (Join-Path $logsRoot 'notifications.stderr.log')
    $apiReady = $false
    try { $apiReady = (Invoke-WebRequest -Uri "http://127.0.0.1:$HttpPort/api/ready" -TimeoutSec 1 -UseBasicParsing).StatusCode -eq 200 } catch { }
    if ($apiReady -and $workerState.publisherStarted -and $workerState.retryStarted -and $workerState.subscription -ceq 'subscribed') { return }
    Start-Sleep -Milliseconds 250
  }
  throw '启动等待超过10秒。请分别查看 api 和 notifications 日志，核对数据库连接、消息账号和队列权限。'
}

if (-not $Apply) {
  Write-Output '当前为启动预览。核对以下目标后，加 -Apply 构建并启动。'
  Write-Output "API 使用 .env，HTTP 127.0.0.1:$HttpPort；notifications 使用 .env.worker，运行发布、消费和失败重试"
  Write-Output "MySQL 端口 $MySqlPort，RabbitMQ 端口 $AmqpPort"
  Write-Output "日志目录 $logsRoot；进程回执 $metadataPath"
  return
}

$ownedLock = $null
try {
  if ($null -eq $LifecycleLock) { $ownedLock = Enter-LocalNotificationLifecycleLock $metadataPath; $LifecycleLock = $ownedLock }
  Assert-LocalLifecycleHandle $LifecycleLock $repositoryRoot
  if ([IO.File]::Exists((Join-Path $repositoryRoot 'logs/local-api-foreground.json'))) { throw '已有前台 API 在运行，请先通过停止入口停止。' }
  Assert-LocalProfiles

  if (Test-Path -LiteralPath $metadataPath -PathType Leaf) {
    $existing = Read-LocalServiceReceipt $metadataPath
    $liveEntries = @(Get-LocalNotificationLiveEntries $existing $repositoryRoot)
    if (@($liveEntries | Where-Object { -not $_.command -or $_.name -cin @('publisher', 'consumer') }).Count -gt 0) {
      throw '旧布局仍有服务在运行。请先用统一停止入口执行 Stop -Apply，再启动新的通知后台。'
    }
    $liveNames = @($liveEntries.name | Sort-Object -CaseSensitive) -join ','
    $expectedNames = @($serviceDefinitions.Name | Sort-Object -CaseSensitive) -join ','
    if ($liveNames -ceq $expectedNames) {
      Write-Warning '正在复用后端进程。修改 .env 或 .env.worker 后，请先停止再启动（根目录入口使用 Stop -Apply 和 Start -Apply）。'
      Wait-ForReady $existing
      Write-Output 'API 已就绪，通知后台运行中，消费端已订阅。'
      return
    }
    if ($liveEntries.Count -gt 0) { throw '部分服务仍在运行。请先运行 Stop-LocalNotifications.ps1 -Apply，再重新启动。' }
    Move-Item -LiteralPath $metadataPath -Destination "$metadataPath.expired-$([guid]::NewGuid().ToString('N'))"
    Write-Output '旧回执记录的进程均已退出，回执已归档。'
  }

  if (Test-LocalListeningPort $HttpPort) { throw "API 端口 $HttpPort 已被占用。请先核对占用进程，或指定空闲的 -HttpPort 并同步配置。" }
  if (-not (Get-Command $GoExecutable -ErrorAction SilentlyContinue)) { throw '找不到 Go。请安装并加入 PATH，或用 -GoExecutable 指定 go.exe。' }
  Build-LocalFlowline -RepositoryRoot $repositoryRoot -Executable $exe -GoExecutable $GoExecutable -ModuleCache $ModuleCache -BuildCache $BuildCache -Offline:$Offline -LocalToolchain
  $targets = Get-LocalTargets
  if (-not (Test-TcpPort $targets.AmqpHost $AmqpPort)) { throw "无法连接 RabbitMQ $($targets.AmqpHost):$AmqpPort。请先启动 RabbitMQ。" }
  if (-not (Test-TcpPort $targets.MySqlHost $MySqlPort)) { throw "无法连接 MySQL $($targets.MySqlHost):$MySqlPort。请先启动 MySQL。" }

  New-Item -ItemType Directory -Path $logsRoot -Force | Out-Null
  $metadata = [pscustomobject]@{ createdAtUtc = [DateTime]::UtcNow.ToString('o'); services = @() }
  try {
    foreach ($service in $serviceDefinitions) {
      Write-Output "正在启动 $($service.Name)…"
      $metadata.services += Start-LocalService $service
      Write-LocalJson $metadataPath $metadata
    }
    Write-Output '正在等待 API 就绪和通知消费者订阅…'
    Wait-ForReady $metadata
    Write-Output 'API 已就绪，通知后台运行中，消费端已订阅。'
    Write-Output "进程回执 $metadataPath"
    Write-Output "本地日志 $logsRoot"
  } catch {
    if (Stop-StartedEntries $metadata) { Remove-Item -LiteralPath $metadataPath -Force -ErrorAction SilentlyContinue }
    throw
  }
} finally {
  if ($null -ne $ownedLock) { $ownedLock.Dispose() }
}
