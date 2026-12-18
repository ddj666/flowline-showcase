#Requires -Version 7.0
[CmdletBinding()]
param(
  [Parameter(Position = 0)][ValidateSet('Start', 'Stop', 'Status')][string]$Action = 'Status',
  [switch]$Apply,
  [switch]$BackendOnly,
  [ValidateSet('Dev', 'Preview')][string]$Mode = 'Dev',
  [string]$BackendRoot = (Join-Path $PSScriptRoot '../backend'),
  [ValidateRange(1, 65535)][int]$Port = 5189,
  [ValidateRange(1, 65535)][int]$HttpPort = 8080,
  [ValidateRange(1, 65535)][int]$MySqlPort = 3306,
  [ValidateRange(1, 65535)][int]$AmqpPort = 5672,
  [string]$NodeExecutable = 'node.exe',
  [string]$GoExecutable = 'go.exe',
  [string]$ModuleCache = '',
  [string]$BuildCache = '',
  [switch]$Offline,
  [ValidateSet('localhost', '127.0.0.1')][string]$FrontendHostName = 'localhost',
  [Parameter(DontShow)][IO.FileStream]$LifecycleLock
)

$ErrorActionPreference = 'Stop'
$BackendRoot = [IO.Path]::GetFullPath($BackendRoot)
$helper = Join-Path $BackendRoot 'scripts/LocalNotificationProcesses.ps1'
if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) {
  throw '找不到配套后端脚本。请核对合仓目录，或用 -BackendRoot 指定后端目录。'
}
. $helper
if ($BackendOnly) {
  if ($Action -ne 'Status') { throw '-BackendOnly 仅用于 Status。' }
  Get-LocalNotificationStatus -RepositoryRoot $BackendRoot -HttpPort $HttpPort | Format-Table -AutoSize -Wrap
  return
}
. (Join-Path $BackendRoot 'scripts/LocalMaintenance.ps1')
$BackendRoot = Resolve-LocalNotificationDirectory $BackendRoot
$webRoot = Resolve-LocalNotificationDirectory (Join-Path $PSScriptRoot '../frontend')
$vite = Join-Path $webRoot 'node_modules/vite/bin/vite.js'
$stateRoot = Join-Path $webRoot 'logs/local-project'
$recordPath = Join-Path $stateRoot 'frontend.json'
$tlsConfigured = [bool]($env:FLOWLINE_TLS_CERT_FILE -and $env:FLOWLINE_TLS_KEY_FILE)
$frontendProtocol = if ($tlsConfigured) { 'https' } else { 'http' }

function Get-ProjectFrontendUrl([string]$Protocol, [string]$RecordedName = $FrontendHostName) {
  if ($Protocol -eq 'https') {
    if (-not $RecordedName) { $RecordedName = 'localhost' }
    return "https://${RecordedName}:$Port"
  }
  return "http://127.0.0.1:$Port"
}

function Read-ProjectFrontendRecord {
  if (-not (Test-Path -LiteralPath $recordPath -PathType Leaf)) { return $null }
  try { $record = Read-LocalJson $recordPath }
  catch { throw '前端回执无法读取或已损坏，请使用创建它的本机账号核对 logs/local-project/frontend.json。' }
  if ([int]$record.version -lt 2 -or
      [string]::IsNullOrWhiteSpace([string]$record.exe) -or [string]::IsNullOrWhiteSpace([string]$record.vite) -or
      [string]::IsNullOrWhiteSpace([string]$record.webRoot) -or
      ($null -ne $record.protocol -and $record.protocol -cnotin @('http', 'https')) -or
      ($record.hostName -and $record.hostName -cnotin @('localhost', '127.0.0.1')) -or
      -not (Test-LocalNotificationPath $record.vite $vite) -or
      -not ([IO.Path]::GetFullPath([string]$record.webRoot)).Equals($webRoot, [StringComparison]::OrdinalIgnoreCase) -or
      [int]$record.port -ne $Port -or [int]$record.httpPort -ne $HttpPort) {
    throw '前端回执不完整，或与当前目录、端口不匹配。请使用原参数核对，不要删除回执后重复启动。'
  }
  if (-not $record.backendRoot -or -not (Test-LocalNotificationPath $record.backendRoot $BackendRoot)) {
    throw '前端回执属于其他后端目录。请使用原 BackendRoot 核对。'
  }
  return $record
}

# 与后端服务相同：只按进程号、启动时间和程序路径核对 Vite 进程。
function Get-ProjectFrontendProcess($Record) {
  if ($null -eq $Record) { return $null }
  return Get-VerifiedProcess ([pscustomobject]@{ name = 'frontend'; pid = $Record.pid; startTimeUtcTicks = $Record.startTimeUtcTicks; exe = $Record.exe })
}

function Test-ProjectReady([string]$BaseUrl) {
  try {
    $result = Invoke-LocalHttpProbe "$BaseUrl/api/ready"
    return $result.status -eq 200 -and ($result.body | ConvertFrom-Json).status -ceq 'ready'
  } catch { return $false }
}

function Get-ProjectLoginOriginState([string]$Origin) {
  try {
    # 空请求先经过来源校验，再因缺少账号和密码被拒绝，不进入登录限流。
    $result = Invoke-LocalHttpProbe "$Origin/api/session/login" -Method POST -Origin $Origin
    $code = ($result.body | ConvertFrom-Json).code
    if ($result.status -eq 400 -and $code -ceq 'INVALID_INPUT') { return 'allowed' }
    if ($result.status -eq 403 -and $code -ceq 'ORIGIN_NOT_ALLOWED') { return 'rejected' }
  } catch { }
  return 'unknown'
}

function Write-ProjectFrontendRecord($Record) {
  [void][IO.Directory]::CreateDirectory($stateRoot)
  Write-LocalJson $recordPath $Record
}

function Stop-ProjectFrontend($Record) {
  $process = Get-ProjectFrontendProcess $Record
  if ($null -ne $process) {
    Write-Output "正在停止前端，进程号 $($process.Id)…"
    $process.Kill($true)
    if (-not $process.WaitForExit(5000)) { throw '前端未能停止，进程回执已保留。' }
  }
  if (Test-Path -LiteralPath $recordPath -PathType Leaf) { Remove-Item -LiteralPath $recordPath }
}

function Get-ProjectFrontendMode($Record) {
  if ($Record.PSObject.Properties['mode'] -and $Record.mode -eq 'Preview') { return 'Preview' }
  return 'Dev'
}

function Get-ProjectRedisState {
  try {
    $status = Invoke-RestMethod "http://127.0.0.1:$HttpPort/api/status/redis" -TimeoutSec 3 -SkipHttpErrorCheck
    switch ($status.status) {
      'available' { return '已连接' }
      'unavailable' { return '不可用' }
      'not_configured' { return '未配置' }
    }
  } catch { }
  return '无法核对'
}

function Show-ProjectStatus {
  $proxyUrl = $null
  try {
    $record = Read-ProjectFrontendRecord
    $process = Get-ProjectFrontendProcess $record
    if ($null -ne $process) {
      $frontendUrl = Get-ProjectFrontendUrl $record.protocol $record.hostName
      $runningMode = Get-ProjectFrontendMode $record
      [pscustomobject]@{ Service = '前端'; State = '运行中'; Detail = "$frontendUrl，进程号 $($process.Id)，$(if ($runningMode -eq 'Preview') { 'Preview（构建产物）' } else { 'Dev（开发服务器）' })" }
      $proxyUrl = $frontendUrl
    } elseif (Test-LocalListeningPort $Port) {
      [pscustomobject]@{ Service = '前端'; State = '未接管'; Detail = "端口 $Port 已占用，来源不在当前回执中" }
    } else {
      [pscustomobject]@{ Service = '前端'; State = '未运行'; Detail = 'Start -Apply 可启动当前源码' }
    }
  } catch {
    [pscustomobject]@{ Service = '前端'; State = '无法核对'; Detail = $_.Exception.Message }
  }
  Get-LocalNotificationStatus -RepositoryRoot $BackendRoot -HttpPort $HttpPort
  [pscustomobject]@{ Service = 'Redis'; State = (Get-ProjectRedisState); Detail = '登录、刷新会话和启用的辅助功能' }
  if ($proxyUrl) {
    $proxyState = if (Test-ProjectReady $proxyUrl) { '已就绪' } else { '未就绪' }
    [pscustomobject]@{ Service = '前端代理'; State = $proxyState; Detail = "$proxyUrl/api/ready" }
  } else {
    [pscustomobject]@{ Service = '前端代理'; State = '未核对'; Detail = '当前前端进程身份尚未核对' }
  }
}

if ($Action -eq 'Status') {
  Show-ProjectStatus | Format-Table -AutoSize -Wrap
  return
}

$backendStart = Join-Path $BackendRoot 'scripts/Start-LocalNotifications.ps1'
$backendStop = Join-Path $BackendRoot 'scripts/Stop-LocalNotifications.ps1'
if (-not $Apply) {
  Write-Output "当前为 $Action 预览，不启动、构建或停止程序。确认目标后加 -Apply。"
  Write-Output "前端目录 $webRoot，地址 $(Get-ProjectFrontendUrl $frontendProtocol)，API 端口 $HttpPort"
  if ($Mode -eq 'Preview' -and $Action -eq 'Start') { Write-Output '将先执行 pnpm build，再以 vite preview 启动构建产物。' }
  if ($Action -eq 'Start') {
    $preview = @{ MySqlPort = $MySqlPort; AmqpPort = $AmqpPort; HttpPort = $HttpPort }
    & $backendStart @preview
  } else {
    $record = Read-ProjectFrontendRecord
    $process = Get-ProjectFrontendProcess $record
    if ($null -ne $process) { Write-Output "前端进程号 $($process.Id)。" }
    & $backendStop
  }
  return
}

$ownedLock = $null
$frontendLock = $null
$startedFrontend = $false
try {
  $frontendLock = Enter-LocalNotificationLifecycleLock $recordPath
  $record = Read-ProjectFrontendRecord
  $process = Get-ProjectFrontendProcess $record
  if ($null -eq $LifecycleLock) {
    $ownedLock = Enter-LocalNotificationLifecycleLock (Join-Path $BackendRoot 'logs/local-notifications.json')
    $LifecycleLock = $ownedLock
  }
  Assert-LocalLifecycleHandle $LifecycleLock $BackendRoot
  if ($Action -eq 'Stop') {
    # 后端先预览核对，再停止前端及后端；实际停止仍由后端脚本再次核对。
    & $backendStop
    Stop-ProjectFrontend $record
    & $backendStop -Apply -LifecycleLock $LifecycleLock
    Write-Output '本入口登记的前后端程序已停止。MySQL、RabbitMQ 和 Redis 由各自的入口管理。'
    if (Test-LocalListeningPort $Port) { Write-Warning "前端端口 $Port 仍被其他来源占用，未结束该进程。" }
    return
  }

  if ($tlsConfigured) {
    foreach ($path in @($env:FLOWLINE_TLS_CERT_FILE, $env:FLOWLINE_TLS_KEY_FILE)) {
      if (-not [IO.Path]::IsPathFullyQualified($path) -or -not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw 'HTTPS 证书与私钥需要使用存在的本地文件绝对路径。'
      }
    }
  } else {
    throw '请先配置可受信任的本地 HTTPS 证书和私钥。'
  }
  if ($null -ne $process -and (Get-ProjectFrontendUrl $record.protocol $record.hostName) -ne (Get-ProjectFrontendUrl $frontendProtocol)) {
    throw '运行中的前端使用不同的协议。请先停止该进程，再按当前 HTTPS 配置启动。'
  }
  if ($null -ne $process) {
    $runningMode = Get-ProjectFrontendMode $record
    if ($runningMode -ne $Mode) {
      throw "运行中的前端为 $runningMode 模式。请先停止该进程，再启动 $Mode 模式。"
    }
  }
  if ($null -eq $process -and (Test-LocalListeningPort $Port)) { throw "前端端口 $Port 已被其他来源占用。请先核对原终端或进程，不能重复启动。" }
  if (-not (Test-Path -LiteralPath $vite -PathType Leaf)) { throw '缺少前端依赖，请先在仓库根目录执行 pnpm install --frozen-lockfile。' }
  $node = Get-Command $NodeExecutable -ErrorAction SilentlyContinue
  if ($null -eq $node) { throw '找不到 Node.js，请安装并加入 PATH，或用 -NodeExecutable 指定。' }
  if ($null -eq $process -and $Mode -eq 'Preview') {
    $pnpm = Get-Command 'pnpm' -ErrorAction SilentlyContinue
    if ($null -eq $pnpm) { throw 'Preview 模式需要 pnpm 执行生产构建，请安装或加入 PATH。' }
    Write-Output 'Preview 模式：先执行 pnpm build…'
    Push-Location $webRoot
    try {
      & $pnpm.Source build
      if ($LASTEXITCODE -ne 0) { throw '前端生产构建失败，未启动 Preview。' }
    } finally { Pop-Location }
  }
  $start = @{ Apply = $true; MySqlPort = $MySqlPort; AmqpPort = $AmqpPort; HttpPort = $HttpPort; GoExecutable = $GoExecutable; LifecycleLock = $LifecycleLock }
  if ($ModuleCache) { $start.ModuleCache = $ModuleCache }
  if ($BuildCache) { $start.BuildCache = $BuildCache }
  if ($Offline) { $start.Offline = $true }
  & $backendStart @start

  if ($null -eq $process) {
    Save-LocalServiceLogs -Directory $stateRoot -Service frontend
    if ($null -ne $record) {
      Move-Item -LiteralPath $recordPath -Destination "$recordPath.expired-$([guid]::NewGuid().ToString('N'))"
      Write-Output '前端旧回执已保留，正在启动当前源码。'
    }
    $record = [pscustomobject]@{ name = 'frontend'; version = 4; webRoot = $webRoot; backendRoot = $BackendRoot; vite = $vite; exe = $node.Source; pid = $null; startTimeUtcTicks = $null; port = $Port; httpPort = $HttpPort; protocol = $frontendProtocol; hostName = $FrontendHostName; mode = $Mode }
    [void][IO.Directory]::CreateDirectory($stateRoot)
    $hadTarget = Test-Path Env:VITE_API_TARGET
    $originalTarget = $env:VITE_API_TARGET
    try {
      $env:VITE_API_TARGET = "http://127.0.0.1:$HttpPort"
      $arguments = @(('"{0}"' -f $vite)) + $(if ($Mode -eq 'Preview') { @('preview') } else { @() }) + @('--host', '127.0.0.1', '--port', [string]$Port, '--strictPort')
      $process = Start-Process -FilePath $node.Source -ArgumentList $arguments -WorkingDirectory $webRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $stateRoot 'frontend.stdout.log') -RedirectStandardError (Join-Path $stateRoot 'frontend.stderr.log')
    } finally {
      if ($hadTarget) { $env:VITE_API_TARGET = $originalTarget } else { Remove-Item Env:VITE_API_TARGET -ErrorAction SilentlyContinue }
    }
    $record.pid = $process.Id
    $record.startTimeUtcTicks = $process.StartTime.ToUniversalTime().Ticks
    $startedFrontend = $true
    Write-ProjectFrontendRecord $record
  } else { Write-Output '前端已在运行，复用已核对的进程。' }

  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  $frontendUrl = Get-ProjectFrontendUrl $frontendProtocol
  do {
    if ($null -eq (Get-ProjectFrontendProcess $record)) { throw '前端已退出，请查看 logs/local-project/frontend.stderr.log。' }
    if (Test-ProjectReady $frontendUrl) {
      $redisState = Get-ProjectRedisState
      Write-Output "前端及 API 代理已就绪：$frontendUrl"
      if ($redisState -ne '已连接') {
        Write-Warning "认证 Redis 状态为$redisState。请核对后端 Redis 配置与服务，确认可用后再登录。"
      }
      $origin = ([uri]$frontendUrl).GetLeftPart([UriPartial]::Authority)
      $originState = Get-ProjectLoginOriginState $origin
      if ($originState -eq 'rejected') {
        Write-Warning "API 拒绝登录来源 $origin。请在 backend/.env 中设置 FLOWLINE_FRONTEND_ORIGIN=$origin，再执行 Stop -Apply 和 Start -Apply，并沿用本次启动的端口等参数。"
      } elseif ($originState -eq 'unknown') {
        Write-Warning "无法核对登录来源 $origin。请查看 API 日志并核对 FLOWLINE_FRONTEND_ORIGIN。"
      } elseif ($redisState -eq '已连接') {
        Write-Output "认证 Redis 已连接。登录地址：$frontendUrl/login"
      }
      return
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  throw '前端代理20秒内未就绪。请检查前端日志、API 状态和端口参数。'
} catch {
  if ($Action -eq 'Start') {
    if ($startedFrontend) {
      try { Stop-ProjectFrontend $record }
      catch { Write-Warning '本次前端未能清理，回执已保留，请先用 Status 核对。' }
    }
    Write-Warning '启动未完成；后端可能仍在运行，可用 Status 查看或 Stop -Apply 停止。'
  }
  throw
} finally {
  if ($null -ne $ownedLock) { $ownedLock.Dispose() }
  if ($null -ne $frontendLock) { $frontendLock.Dispose() }
}
