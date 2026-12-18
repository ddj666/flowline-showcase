[CmdletBinding()]
param(
  [string]$EnvironmentFile = (Join-Path (Split-Path -Parent $PSScriptRoot) '.env'),
  [string]$GoExecutable = 'go.exe'
)
# 在前台运行 API，便于调试；不启动通知程序。用 Stop-LocalNotifications.ps1 -Apply 或 Ctrl+C 停止。

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'LocalNotificationProcesses.ps1')
$repositoryRoot = Resolve-LocalNotificationDirectory (Join-Path $PSScriptRoot '..')
$EnvironmentFile = [IO.Path]::GetFullPath($EnvironmentFile)
if (-not (Test-Path -LiteralPath $EnvironmentFile -PathType Leaf)) { throw "找不到 $EnvironmentFile。" }

$metadataPath = Join-Path $repositoryRoot 'logs/local-notifications.json'
$foregroundPath = Join-Path $repositoryRoot 'logs/local-api-foreground.json'
$handle = Enter-LocalNotificationLifecycleLock $metadataPath
$process = $null
try {
  if (Test-Path -LiteralPath $metadataPath -PathType Leaf) { throw '后台服务的回执还在，请先用停止入口停止后台服务。' }
  if (Test-Path -LiteralPath $foregroundPath -PathType Leaf) { throw '已有前台 API 回执，请先用停止入口核对。' }
  $exe = Join-Path $repositoryRoot 'bin/flowline.exe'
  Build-LocalFlowline -RepositoryRoot $repositoryRoot -Executable $exe -GoExecutable $GoExecutable
  $stopFile = Join-Path $repositoryRoot "logs/notification-enable/api-stop-$([guid]::NewGuid().ToString('N')).request"
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $stopFile))
  $entry = @{ name = 'api'; command = 'api'; exe = $exe; envFile = $EnvironmentFile; pid = $null; startTimeUtcTicks = $null; stopFile = $stopFile }
  $process = Start-LocalProfileProcess @{
    FilePath = $exe; ArgumentList = (Get-LocalServiceArguments $entry); WorkingDirectory = $repositoryRoot; NoNewWindow = $true; PassThru = $true
  }
  try {
    $entry.pid = $process.Id
    $entry.startTimeUtcTicks = $process.StartTime.ToUniversalTime().Ticks
    Write-LocalJson $foregroundPath @{ services = @($entry) }
  } catch {
    # 尚未登记时，直接用本次启动返回的进程对象清理。
    try {
      if (-not $process.HasExited) {
        $process.Kill()
        if (-not $process.WaitForExit(5000)) { throw '等待 API 退出超时' }
      }
    } catch {
      Write-Warning "无法确认刚启动的前台 API 已退出，请核对进程号 $($process.Id)。" -WarningAction Continue
    }
    throw
  }
} finally { $handle.Dispose() }

try {
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw "前台 API 已退出，退出码 $($process.ExitCode)。" }
} finally {
  if ($null -ne $process -and $process.HasExited) {
    $cleanupLock = $null
    try { $cleanupLock = Enter-LocalNotificationLifecycleLock $metadataPath } catch { Write-Verbose '其他启停操作正在执行，回执由它处理。' }
    if ($null -ne $cleanupLock) {
      try {
        if (Test-Path -LiteralPath $foregroundPath -PathType Leaf) {
          $saved = Read-LocalJson $foregroundPath
          if (@($saved.services).Count -eq 1 -and $saved.services[0].stopFile -ceq $stopFile) {
            Remove-Item -LiteralPath $foregroundPath
            if ([IO.File]::Exists($stopFile)) { Remove-Item -LiteralPath $stopFile }
          }
        }
      } finally { $cleanupLock.Dispose() }
    }
  }
}
