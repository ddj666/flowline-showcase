[CmdletBinding()]
param([switch]$Apply, [Parameter(DontShow)][IO.FileStream]$LifecycleLock)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'LocalNotificationProcesses.ps1')
$repositoryRoot = Resolve-LocalNotificationDirectory (Join-Path $PSScriptRoot '..')
$logsRoot = Join-Path $repositoryRoot 'logs/notification-enable'
$metadataPath = Join-Path $repositoryRoot 'logs/local-notifications.json'
$foregroundPath = Join-Path $repositoryRoot 'logs/local-api-foreground.json'

$owned = $null
try {
  if ($Apply) {
    if ($null -eq $LifecycleLock) { $owned = Enter-LocalNotificationLifecycleLock $metadataPath; $LifecycleLock = $owned }
    Assert-LocalLifecycleHandle $LifecycleLock $repositoryRoot
  }
  $background = Read-LocalServiceReceipt $metadataPath
  $foreground = Read-LocalServiceReceipt $foregroundPath
  $entries = @(
    Get-VerifiedServiceEntries $background.services $repositoryRoot | ForEach-Object { $_.Entry }
    Get-VerifiedServiceEntries $foreground.services $repositoryRoot -Foreground | ForEach-Object { $_.Entry }
  )
  if (-not $Apply) {
    Write-Output '当前为停止预览。加 -Apply 停止以下进程。'
    foreach ($entry in $entries) { Write-Output "$($entry.name) 进程号 $($entry.pid)" }
    return
  }
  # 先停 API。统一后台收到一次停止请求，旧布局仍依次停止发布和消费。
  foreach ($entry in ($entries | Sort-Object { switch ($_.name) { 'api' { 0 }; 'publisher' { 1 }; default { 2 } } })) {
    Write-Output "正在停止 $($entry.name)，进程号 $($entry.pid)…"
    Stop-VerifiedLocalNotificationProcess $entry $logsRoot
  }
  foreach ($path in @($metadataPath, $foregroundPath)) {
    if ([IO.File]::Exists($path)) { Remove-Item -LiteralPath $path }
  }
  Write-Output '回执中登记的本地服务均已停止。'
} finally {
  if ($null -ne $owned) { $owned.Dispose() }
}
