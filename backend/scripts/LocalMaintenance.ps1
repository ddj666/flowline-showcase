#Requires -Version 7.0
[CmdletBinding()]
param(
  [Parameter(Position = 0)][Alias('Action')][ValidateSet('Report', 'CleanLogArchives')][string]$LocalMaintenanceAction = 'Report',
  [Alias('FrontendRoot')][string]$LocalMaintenanceFrontendRoot = (Join-Path $PSScriptRoot '../../frontend'),
  [Alias('BackupPath')][string]$LocalMaintenanceBackupPath = '',
  [Alias('Keep')][ValidateRange(1, [int]::MaxValue)][int]$LocalMaintenanceKeep = 5,
  [Alias('Apply')][switch]$LocalMaintenanceApply
)

# 记录被点源时的脚本目录，供归档保留计划解析两个仓库的默认位置。
$script:LocalMaintenanceScriptRoot = $PSScriptRoot
$script:LocalLogArchiveTimestampFormat = "yyyyMMdd'T'HHmmssfff'Z'"

function Test-LocalLogArchiveBatchName([string]$Name) {
  $match = [regex]::Match($Name, '\A([0-9]{8}T[0-9]{9}Z)-[0-9a-f]{32}\z')
  if (-not $match.Success) { return $false }
  $timestamp = [DateTime]::MinValue
  return [DateTime]::TryParseExact($match.Groups[1].Value, $script:LocalLogArchiveTimestampFormat,
    [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$timestamp)
}

function Save-LocalServiceLogs {
  param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][ValidateSet('api', 'notifications', 'publisher', 'consumer', 'frontend')][string]$Service
  )
  $root = [IO.Path]::GetFullPath($Directory)
  if (-not (Test-Path -LiteralPath $root)) { return }
  $folder = Get-Item -LiteralPath $root -Force -ErrorAction Stop
  if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw '日志目录不是普通目录，未归档或启动程序。'
  }
  $sources = @()
  foreach ($stream in @('stdout', 'stderr')) {
    $file = Join-Path $root "$Service.$stream.log"
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $item = Get-Item -LiteralPath $file -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw '日志路径不是普通文件，未归档或启动程序。'
    }
    $sources += $item
  }
  if ($sources.Count -eq 0) { return }
  $archive = Join-Path $root 'archive'
  if (Test-Path -LiteralPath $archive) {
    $item = Get-Item -LiteralPath $archive -Force -ErrorAction Stop
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw '日志归档目录不是普通目录，未归档或启动程序。'
    }
  }
  $timestamp = [DateTime]::UtcNow.ToString($script:LocalLogArchiveTimestampFormat, [Globalization.CultureInfo]::InvariantCulture)
  $destination = [IO.Path]::GetFullPath((Join-Path $archive ($timestamp + '-' + [guid]::NewGuid().ToString('N'))))
  $prefix = $root.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
  if (-not $destination.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw '日志归档路径超出指定目录。' }
  New-Item -ItemType Directory -Path $destination -ErrorAction Stop | Out-Null
  foreach ($source in $sources) {
    [IO.File]::Move($source.FullName, (Join-Path $destination $source.Name))
  }
  Write-Output "已保留 $Service 上一轮日志：$destination"
}

function Get-LocalLogUsage {
  param([Parameter(Mandatory)][string]$Directory, [Parameter(Mandatory)][string]$Label)
  $current = @(); $archived = @()
  if (Test-Path -LiteralPath $Directory) {
    $folder = Get-Item -LiteralPath $Directory -Force -ErrorAction Stop
    if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '日志统计目录不是普通目录。' }
    $current = @(Get-ChildItem -LiteralPath $Directory -File -Filter '*.log' -ErrorAction Stop | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
    $archive = Join-Path $Directory 'archive'
    if (Test-Path -LiteralPath $archive) {
      $folder = Get-Item -LiteralPath $archive -Force -ErrorAction Stop
      if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '日志归档统计目录不是普通目录。' }
      foreach ($batch in @(Get-ChildItem -LiteralPath $archive -Directory -ErrorAction Stop | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })) {
        $archived += @(Get-ChildItem -LiteralPath $batch.FullName -File -Filter '*.log' -ErrorAction Stop | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
      }
    }
  }
  $files = @($current) + @($archived)
  [pscustomobject]@{
    Scope = $Label; CurrentFiles = $current.Count; ArchivedFiles = $archived.Count
    Bytes = [long](($files | Measure-Object -Property Length -Sum).Sum)
    LatestWriteUtc = $(if ($files.Count) { ($files | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc.ToString('o') } else { '无日志' })
  }
}

function Get-LogArchiveRetentionPlan {
  param(
    [Parameter(Mandatory)][ValidateRange(1, [int]::MaxValue)][int]$Keep,
    [string]$BackendRoot = '',
    [string]$FrontendRoot = ''
  )
  $scriptRoot = $script:LocalMaintenanceScriptRoot
  if ([string]::IsNullOrWhiteSpace($BackendRoot) -or [string]::IsNullOrWhiteSpace($FrontendRoot)) {
    if ([string]::IsNullOrWhiteSpace($scriptRoot)) { throw '维护脚本目录未初始化，无法定位日志归档。' }
    if ([string]::IsNullOrWhiteSpace($BackendRoot)) { $BackendRoot = [IO.Path]::GetFullPath((Join-Path $scriptRoot '..')) }
    if ([string]::IsNullOrWhiteSpace($FrontendRoot)) { $FrontendRoot = [IO.Path]::GetFullPath((Join-Path $scriptRoot '../../frontend')) }
  }
  $targets = @(
    [pscustomobject]@{ Label = '后端'; Archive = [IO.Path]::GetFullPath((Join-Path $BackendRoot 'logs/notification-enable/archive')) }
    [pscustomobject]@{ Label = '前端'; Archive = [IO.Path]::GetFullPath((Join-Path $FrontendRoot 'logs/local-project/archive')) }
  )
  $plan = @()
  foreach ($target in $targets) {
    if (-not (Test-Path -LiteralPath $target.Archive)) { continue }
    $folder = Get-Item -LiteralPath $target.Archive -Force -ErrorAction Stop
    if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '日志归档目录不是普通目录。' }
    $batches = @(Get-ChildItem -LiteralPath $target.Archive -Directory -Force -ErrorAction Stop |
      Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and (Test-LocalLogArchiveBatchName $_.Name) } |
      Sort-Object Name -Descending)
    foreach ($batch in @($batches | Select-Object -Skip $Keep)) {
      $bytes = [long]0
      $files = @(Get-ChildItem -LiteralPath $batch.FullName -File -Recurse -Force -ErrorAction Stop |
        Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
      foreach ($file in $files) { $bytes += [long]$file.Length }
      $plan += [pscustomobject]@{
        Path   = $batch.FullName
        Bytes  = $bytes
        Reason = ('{0}日志归档超出最近保留的 {1} 批' -f $target.Label, $Keep)
      }
    }
  }
  return @($plan)
}

function Remove-LocalLogArchivePlan {
  param(
    [Parameter(Mandatory)]$Plan,
    [Parameter(Mandatory)][string]$BackendRoot,
    [Parameter(Mandatory)][string]$FrontendRoot,
    [Parameter(Mandatory)][ref]$ExitCode
  )
  $archiveRoots = @(
    [IO.Path]::GetFullPath((Join-Path $BackendRoot 'logs/notification-enable/archive'))
    [IO.Path]::GetFullPath((Join-Path $FrontendRoot 'logs/local-project/archive'))
  )
  $currentLogFiles = @()
  foreach ($directory in @(
      (Join-Path $BackendRoot 'logs/notification-enable')
      (Join-Path $FrontendRoot 'logs/local-project'))) {
    if (-not (Test-Path -LiteralPath $directory)) { continue }
    foreach ($file in @(Get-ChildItem -LiteralPath $directory -File -Filter '*.log' -Force -ErrorAction Stop)) {
      $currentLogFiles += [IO.Path]::GetFullPath($file.FullName)
    }
  }

  $deleted = 0
  $released = [long]0
  $failures = @()
  foreach ($item in $plan) {
    try {
      if ([string]::IsNullOrWhiteSpace($item.Path)) { throw '归档路径为空' }
      $candidate = [IO.Path]::GetFullPath($item.Path)
      if (-not (Test-Path -LiteralPath $candidate)) { throw '归档目录已不存在' }
      $entry = Get-Item -LiteralPath $candidate -Force -ErrorAction Stop
      if (-not $entry.PSIsContainer) { throw '归档目标不是目录' }
      if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '归档目标不是普通目录' }
      if (-not (Test-LocalLogArchiveBatchName $entry.Name)) { throw '归档目标名称与日志归档批次格式不符' }
      $full = [IO.Path]::GetFullPath($entry.FullName)
      $parent = Split-Path -Parent $full
      $insideArchive = $false
      foreach ($root in $archiveRoots) {
        if ([string]::Equals($parent, $root, [StringComparison]::OrdinalIgnoreCase)) { $insideArchive = $true; break }
      }
      if (-not $insideArchive) { throw '归档目标不在 logs/<服务>/archive 之下' }
      $archive = Get-Item -LiteralPath $parent -Force -ErrorAction Stop
      if (-not $archive.PSIsContainer -or ($archive.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw '日志归档目录不是普通目录'
      }
      foreach ($logFile in $currentLogFiles) {
        if ([string]::Equals($full, $logFile, [StringComparison]::OrdinalIgnoreCase)) { throw '归档目标与当前日志文件重合' }
      }
    } catch {
      $failures += ('跳过 {0}：{1}' -f $item.Path, $_.Exception.Message)
      continue
    }
    try {
      Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction Stop
      $deleted++
      $released += [long]$item.Bytes
      Write-Output "已删除归档：$full"
    } catch {
      $failures += ('删除失败 {0}：{1}' -f $full, $_.Exception.Message)
    }
  }
  foreach ($failure in $failures) { Write-Error $failure -ErrorAction Continue }
  Write-Output ('实际删除 {0} 个归档目录，释放 {1} 字节。' -f $deleted, $released)
  $ExitCode.Value = if ($failures.Count -gt 0) { 1 } else { 0 }
}

function Show-LocalMaintenanceReport([string]$FrontendRoot, [string]$BackupPath) {
  $repositoryRoot = [IO.Path]::GetFullPath((Join-Path $script:LocalMaintenanceScriptRoot '..'))
  Write-Output '只读维护报告，不读取日志或备份内容，不删除文件，不连接数据库或消息服务。'
  @(
    Get-LocalLogUsage -Directory (Join-Path $repositoryRoot 'logs/notification-enable') -Label '后端'
    Get-LocalLogUsage -Directory (Join-Path ([IO.Path]::GetFullPath($FrontendRoot)) 'logs/local-project') -Label '前端'
  ) | Format-Table -AutoSize -Wrap
  if ([string]::IsNullOrWhiteSpace($BackupPath)) {
    Write-Output '备份未核对：可用 -BackupPath 指定当前 SQL 备份。'
  } else {
    $backup = Get-Item -LiteralPath $BackupPath -Force -ErrorAction Stop
    if ($backup.PSIsContainer -or ($backup.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $backup.Extension -ine '.sql') {
      throw '请指定普通 SQL 备份文件，不使用目录或链接。'
    }
    [pscustomobject]@{ Backup = $backup.FullName; Bytes = $backup.Length; LastWriteUtc = $backup.LastWriteTimeUtc.ToString('o') } | Format-List
    Write-Output '这里只核对文件大小和修改时间，尚未验证备份内容、数据库归属或恢复能力。'
  }
  Write-Output '消息失败只读预览入口（请在后端目录手动执行，不会由本报告执行）：'
  Write-Output '.\bin\flowline.exe replay-notifications --env-file .\.env.worker'
  Write-Output '实际重投需按预览中的 kind、event-id、generation、expected-replay-count 指定原事件，再使用 --apply。'
  Write-Output '历史日志不自动删除。释放空间前先保留所需排障材料；数据库恢复须先在独立环境验证。'
}

function Invoke-LocalLogArchiveCleanup([string]$FrontendRoot, [int]$Keep, [switch]$Apply, [ref]$ExitCode) {
  $repositoryRoot = [IO.Path]::GetFullPath((Join-Path $script:LocalMaintenanceScriptRoot '..'))
  $frontendRepositoryRoot = [IO.Path]::GetFullPath($FrontendRoot)
  $plan = @(Get-LogArchiveRetentionPlan -Keep $Keep -BackendRoot $repositoryRoot -FrontendRoot $frontendRepositoryRoot)
  Write-Output "日志归档保留计划：保留最近 $Keep 批，超出 $($plan.Count) 个归档目录。"
  if ($plan.Count -eq 0) { Write-Output '没有可清理的日志归档。'; return }
  $plan | Format-Table Path, Bytes, Reason -AutoSize -Wrap
  if (-not $Apply) {
    Write-Output '只读预览，未删除任何文件。确认后加 -Apply 删除上述目录。'
    return
  }

  Remove-LocalLogArchivePlan -Plan $plan -BackendRoot $repositoryRoot -FrontendRoot $frontendRepositoryRoot -ExitCode $ExitCode
}

# 点源时只提供公共函数，直接调用时才执行维护动作。
if ($MyInvocation.InvocationName -ne '.') {
  $ErrorActionPreference = 'Stop'
  if ($LocalMaintenanceAction -eq 'Report') {
    if ($LocalMaintenanceApply) { throw '-Apply 仅用于 CleanLogArchives。' }
    Show-LocalMaintenanceReport $LocalMaintenanceFrontendRoot $LocalMaintenanceBackupPath
  } else {
    $exitCode = 0
    Invoke-LocalLogArchiveCleanup -FrontendRoot $LocalMaintenanceFrontendRoot -Keep $LocalMaintenanceKeep -Apply:$LocalMaintenanceApply -ExitCode ([ref]$exitCode)
    exit $exitCode
  }
}
