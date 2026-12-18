# 本地启停脚本共用的函数。
# 按回执核对进程号、启动时间、程序路径及统一程序的实际启动参数。

# 路径比较前先解析软链接和目录联接（例如 nvm 的 node 目录），否则同一个文件会被当成两个路径。
function Resolve-LocalNotificationDirectory([string]$Path) {
  if (-not ('FlowApproval.LocalNotificationPaths' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace FlowApproval
{
    public static class LocalNotificationPaths
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(
            string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandle(
            SafeFileHandle handle, StringBuilder path, uint capacity, uint flags);

        public static string ResolveDirectory(string path)
        {
            const uint ShareAll = 7;
            const uint OpenExisting = 3;
            const uint BackupSemantics = 0x02000000;
            using (var handle = CreateFile(path, 0, ShareAll, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero))
            {
                if (handle.IsInvalid)
                    throw new Win32Exception(Marshal.GetLastWin32Error());

                var result = new StringBuilder(512);
                uint length = GetFinalPathNameByHandle(handle, result, (uint)result.Capacity, 0);
                if (length >= result.Capacity)
                {
                    result.EnsureCapacity(checked((int)length + 1));
                    length = GetFinalPathNameByHandle(handle, result, (uint)result.Capacity, 0);
                }
                if (length == 0)
                    throw new Win32Exception(Marshal.GetLastWin32Error());

                string resolved = result.ToString();
                if (resolved.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                    return @"\\" + resolved.Substring(8);
                return resolved.StartsWith(@"\\?\", StringComparison.Ordinal) ? resolved.Substring(4) : resolved;
            }
        }
    }
}
'@
  }
  return [FlowApproval.LocalNotificationPaths]::ResolveDirectory([IO.Path]::GetFullPath($Path))
}

function Test-LocalListeningPort([int]$Port) {
  try { return [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Select-Object -First 1) } catch { return $false }
}

function Test-LocalNotificationPath([string]$Left, [string]$Right) {
  $leftPath = [IO.Path]::GetFullPath($Left)
  $rightPath = [IO.Path]::GetFullPath($Right)
  if ($leftPath.Equals($rightPath, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  if (-not ([IO.Path]::GetFileName($leftPath)).Equals([IO.Path]::GetFileName($rightPath), [StringComparison]::OrdinalIgnoreCase)) { return $false }
  $leftParent = Resolve-LocalNotificationDirectory ([IO.Path]::GetDirectoryName($leftPath))
  $rightParent = Resolve-LocalNotificationDirectory ([IO.Path]::GetDirectoryName($rightPath))
  return $leftParent.Equals($rightParent, [StringComparison]::OrdinalIgnoreCase)
}

# 本地就绪探测。设置了 FLOWLINE_TLS_CERT_FILE 且它是自签证书时，只在本次请求内信任这张证书，
# 不依赖它是否已导入系统信任库；系统和浏览器的信任设置不受影响。
function Invoke-LocalHttpProbe([string]$Url, [ValidateSet('GET','POST')][string]$Method = 'GET', [string]$Origin) {
  $uri = [uri]$Url
  $handler = [Net.Http.SocketsHttpHandler]::new()
  $handler.AllowAutoRedirect = $false
  $handler.UseProxy = $false
  $leaf = $null
  try {
    if ($uri.Scheme -ceq 'https' -and $env:FLOWLINE_TLS_CERT_FILE) {
      $leaf = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem([IO.File]::ReadAllText($env:FLOWLINE_TLS_CERT_FILE))
      if ($leaf.Issuer -ceq $leaf.Subject) {
        $policy = [Security.Cryptography.X509Certificates.X509ChainPolicy]::new()
        $policy.TrustMode = [Security.Cryptography.X509Certificates.X509ChainTrustMode]::CustomRootTrust
        $policy.RevocationMode = [Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
        [void]$policy.CustomTrustStore.Add($leaf)
        $handler.SslOptions.CertificateChainPolicy = $policy
      }
    }
    $client = [Net.Http.HttpClient]::new($handler, $false)
    try {
      $client.Timeout = [TimeSpan]::FromSeconds(3)
      $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($Method), $uri)
      try {
        if ($Method -ceq 'POST') { $request.Content = [Net.Http.StringContent]::new('{}', [Text.Encoding]::UTF8, 'application/json') }
        if ($Origin) { $request.Headers.Add('Origin', $Origin) }
        $response = $client.Send($request)
        try {
          $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
          return @{ status = [int]$response.StatusCode; body = $body }
        } finally { $response.Dispose() }
      } finally { $request.Dispose() }
    } finally { $client.Dispose() }
  } finally {
    $handler.Dispose()
    if ($null -ne $leaf) { $leaf.Dispose() }
  }
}

# 启停锁：同一时间只允许一个启动、停止或维护写入。Go 的维护命令在 Windows 上也会获取这把锁。
function Enter-LocalNotificationLifecycleLock($MetadataPath) {
  $directory = Split-Path -Parent $MetadataPath
  [IO.Directory]::CreateDirectory($directory) | Out-Null
  $lockPath = Join-Path $directory 'local-notifications.lock'
  try {
    return [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  } catch [IO.IOException] {
    if (($_.Exception.GetBaseException().HResult -band 0xffff) -ne 32) { throw }
    throw '已有启停或维护操作正在执行，请等待完成后重试。'
  }
}

function Assert-LocalLifecycleHandle([IO.FileStream]$Handle, [string]$Root) {
  $expected = Join-Path $Root 'logs/local-notifications.lock'
  if ($null -eq $Handle -or $Handle.SafeFileHandle.IsClosed -or -not (Test-LocalNotificationPath $Handle.Name $expected)) {
    throw '当前操作没有持有本安装的启停锁。'
  }
}

function Read-LocalJson([string]$Path) {
  $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::Read -bor [IO.FileShare]::Delete))
  $reader = [IO.StreamReader]::new($stream)
  try { ConvertFrom-Json -InputObject $reader.ReadToEnd() }
  finally { $reader.Dispose() }
}

# 先写临时文件再替换，避免回执写到一半时被其他命令读到。
function Write-LocalJson([string]$Path, $Value) {
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
  $pending = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
  try {
    [IO.File]::WriteAllText($pending, (ConvertTo-Json -InputObject $Value -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
    [IO.File]::Move($pending, $Path, $true)
  } finally {
    if ([IO.File]::Exists($pending)) { Remove-Item -LiteralPath $pending }
  }
}

# 启动 Go 程序前清掉继承的 FLOWLINE_* 变量：进程环境优先于配置文件，残留变量会让程序连错目标。
function Invoke-WithLocalProfileEnvironment([scriptblock]$Action) {
  $inherited = @{}
  Get-ChildItem Env: | Where-Object { $_.Name.StartsWith('FLOWLINE_', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object {
    $inherited[$_.Name] = $_.Value
    Remove-Item "Env:$($_.Name)"
  }
  try { & $Action }
  finally {
    foreach ($key in $inherited.Keys) { Set-Item "Env:$key" $inherited[$key] }
  }
}

function Start-LocalProfileProcess([hashtable]$Options) {
  Invoke-WithLocalProfileEnvironment { Start-Process @Options }
}

function Get-LocalServiceCommand([string]$Name) {
  switch -CaseSensitive ($Name) {
    'api' { return 'api' }
    'notifications' { return 'notifications' }
    'publisher' { return 'publish-notifications' }
    'consumer' { return 'consume-notifications' }
    default { throw '回执包含未知服务。' }
  }
}

function Assert-LocalServiceEntry($Entry, [string]$RepositoryRoot, [bool]$Foreground) {
  $command = Get-LocalServiceCommand $Entry.name
  if ($Foreground -and $command -cne 'api') { throw '前台回执只能登记 API。' }
  if (Test-LocalNotificationPath $Entry.exe (Join-Path $RepositoryRoot 'bin/flowline.exe')) {
    if ($Entry.command -cne $command -or -not $Entry.envFile -or -not $Entry.stopFile) {
      throw '回执中的子命令、配置或停止请求路径无效。'
    }
    return
  }
  # 旧回执仍可查询和停止，便于切换到统一命令。
  $legacy = if ($Foreground) { 'api-foreground.exe' } else { "$command.exe" }
  if ($command -ceq 'notifications' -or $Entry.command -or -not (Test-LocalNotificationPath $Entry.exe (Join-Path $RepositoryRoot "bin/$legacy"))) {
    throw '进程回执中的程序路径不属于当前目录或服务。'
  }
}

function Get-LocalServiceArguments($Entry) {
  return '{0} --env-file "{1}" --stop-file "{2}"' -f $Entry.command, $Entry.envFile, $Entry.stopFile
}

# 回执记录的进程仍在运行，且启动时间和程序路径都对得上时返回该进程，否则返回 $null。
function Get-VerifiedProcess($Entry) {
  if ($null -eq $Entry.pid -or $null -eq $Entry.startTimeUtcTicks) { return $null }
  try { $process = [Diagnostics.Process]::GetProcessById([int]$Entry.pid) }
  catch [ArgumentException] { return $null }
  try {
    if ($process.HasExited -or $process.StartTime.ToUniversalTime().Ticks -ne [long]$Entry.startTimeUtcTicks) { return $null }
    if (-not (Test-LocalNotificationPath $process.Path ([string]$Entry.exe))) { return $null }
    if ([IO.Path]::GetFileName($process.Path) -ieq 'flowline.exe') {
      $commandLine = (Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $process.Id) -ErrorAction Stop).CommandLine
      $match = [regex]::Match([string]$commandLine, '^(?:"[^"]+"|\S+)\s+(?<args>.*)$')
      if (-not $match.Success -or $match.Groups['args'].Value -cne (Get-LocalServiceArguments $Entry)) {
        throw '实际启动参数与回执不一致。'
      }
    }
    return $process
  } catch {
    if ($process.HasExited) { return $null }
    throw "无法核对 $($Entry.name) 的进程身份。请核对启动账号和回执中的参数。"
  }
}

# 先写停止请求文件让程序优雅退出，15 秒内没退出再强制结束。
function Stop-VerifiedLocalNotificationProcess($Entry, $LogsRoot) {
  $process = Get-VerifiedProcess $Entry
  if ($null -eq $process) { return }
  $stopFile = [string]$Entry.stopFile
  if ($stopFile -and -not (Test-LocalNotificationPath (Split-Path -Parent $stopFile) $LogsRoot)) {
    throw '回执里的停止请求文件不在日志目录中，请核对回执。'
  }
  if ($stopFile) {
    New-Item -ItemType File -Path $stopFile -Force | Out-Null
    if (-not $process.WaitForExit(15000)) {
      Write-Warning "$($Entry.name) 15 秒内未退出，正在强制结束。"
    }
  }
  if (-not $process.HasExited) {
    Stop-Process -InputObject $process -Force
    if (-not $process.WaitForExit(5000)) { throw "$($Entry.name) 未能退出，进程回执已保留。" }
  }
  if ($stopFile) { Remove-Item -LiteralPath $stopFile -ErrorAction SilentlyContinue }
}

function Read-LocalServiceReceipt([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
  try {
    $receipt = Read-LocalJson $Path
    if ($null -eq $receipt -or -not $receipt.PSObject.Properties['services'] -or $receipt.services -isnot [array]) {
      throw '进程回执缺少服务列表。'
    }
    return $receipt
  } catch {
    throw "进程回执 $Path 格式损坏，请核对实际进程后再删除它。"
  }
}

function Get-VerifiedServiceEntries($Entries, [string]$RepositoryRoot, [switch]$Foreground) {
  foreach ($entry in $Entries) {
    Assert-LocalServiceEntry $entry $RepositoryRoot ([bool]$Foreground)
    $process = Get-VerifiedProcess $entry
    if ($null -ne $process) {
      [pscustomobject]@{ Entry = $entry; Process = $process }
    }
  }
}

# 返回回执中仍在运行的服务；回执里的程序路径必须是本目录的构建产物。
function Get-LocalNotificationLiveEntries($Metadata, [string]$RepositoryRoot) {
  $entries = @($Metadata.services)
  $names = @($entries | ForEach-Object { [string]$_.name } | Sort-Object)
  if (($names -join ',') -cnotin @('api,notifications', 'api,consumer,publisher')) {
    throw '进程回执的服务列表不完整或重复，请先用停止入口核对。'
  }
  Get-VerifiedServiceEntries $entries $RepositoryRoot | ForEach-Object { $_.Entry }
}

# 状态只读取回执和进程，不启动程序，也不读取配置内容。
function Get-LocalNotificationStatus([string]$RepositoryRoot, [int]$HttpPort = 8080) {
  $metadataPath = Join-Path $RepositoryRoot 'logs/local-notifications.json'
  $metadata = $null
  $readError = $false
  if (Test-Path -LiteralPath $metadataPath -PathType Leaf) {
    try { $metadata = Read-LocalServiceReceipt $metadataPath } catch { $readError = $true }
  }
  $definitions = @(@{ Name = 'api'; Label = 'API' })
  if ($null -ne $metadata -and @($metadata.services | Where-Object { $_.name -cin @('publisher', 'consumer') }).Count -gt 0) {
    $definitions += @{ Name = 'publisher'; Label = '消息发布（旧布局）' }, @{ Name = 'consumer'; Label = '消息消费（旧布局）' }
  } else {
    $definitions += @{ Name = 'notifications'; Label = '通知后台' }
  }
  foreach ($definition in $definitions) {
    $state = '未运行'
    $detail = '没有进程回执，Start -Apply 可以启动'
    if ($readError) {
      $state = '无法核对'
      $detail = '进程回执无法读取'
    } elseif ($null -ne $metadata) {
      $entry = @($metadata.services | Where-Object name -eq $definition.Name) | Select-Object -First 1
      $process = $null
      if ($null -ne $entry) {
        try {
          $process = (Get-VerifiedServiceEntries @($entry) $RepositoryRoot).Process
        } catch {
          $state = '无法核对'
          $detail = '进程回执或实际启动参数不匹配'
        }
      }
      if ($state -eq '无法核对') {
        # 保留核对失败的提示和回执。
      } elseif ($null -eq $process) {
        $detail = '回执中的进程已退出，Start -Apply 可以重新启动'
      } else {
        $state = '运行中'
        $detail = "进程号 $($process.Id)"
        if ($definition.Name -cin @('notifications', 'consumer')) {
          try {
            $workerState = Get-LocalNotificationLogState (Join-Path $RepositoryRoot "logs/notification-enable/$($definition.Name).stderr.log")
            if ($definition.Name -ceq 'notifications') {
              $detail += if ($workerState.publisherStarted) { '；发布循环已启动' } else { '；尚无发布循环启动记录' }
              $detail += if ($workerState.retryStarted) { '；失败重试循环已启动' } else { '；尚无失败重试启动记录' }
            }
            if (-not $workerState.subscription) { $detail += '；尚无订阅记录' }
            elseif ($workerState.subscription -ceq 'subscribed') { $detail += '；消费最近记录为已订阅' }
            else { $detail += '；消费连接已断开，等待重连' }
          } catch { $detail += '；通知日志无法读取' }
        }
      }
    }
    if ($definition.Name -eq 'api' -and $state -ne '运行中') {
      $foregroundPath = Join-Path $RepositoryRoot 'logs/local-api-foreground.json'
      if (Test-Path -LiteralPath $foregroundPath -PathType Leaf) {
        try {
          $entries = @((Read-LocalServiceReceipt $foregroundPath).services)
          if ($entries.Count -ne 1) { throw '前台 API 进程回执无效' }
          $process = (Get-VerifiedServiceEntries $entries $RepositoryRoot -Foreground).Process
          if ($null -ne $process) {
            $state = '前台运行'
            $detail = "进程号 $($process.Id)"
          } elseif ($state -eq '未运行') {
            $detail = '回执中的前台 API 已退出，请先运行 Stop -Apply 清理回执'
          }
        } catch {
          $state = '无法核对'
          $detail = '前台 API 进程回执无法核对'
        }
      }
    }
    [pscustomobject]@{ Service = $definition.Label; State = $state; Detail = $detail }
  }
  $ready = $false
  try { $ready = (Invoke-RestMethod "http://127.0.0.1:$HttpPort/api/ready" -TimeoutSec 2).status -ceq 'ready' } catch { }
  [pscustomobject]@{ Service = 'API 就绪'; State = $(if ($ready) { '已就绪' } else { '未就绪' }); Detail = "http://127.0.0.1:$HttpPort/api/ready" }
}

function Build-LocalFlowline {
  param(
    [string]$RepositoryRoot,
    [string]$Executable,
    [string]$GoExecutable,
    [string]$ModuleCache,
    [string]$BuildCache,
    [switch]$Offline,
    [switch]$LocalToolchain
  )
  $goPath = (Get-Command $GoExecutable -ErrorAction Stop).Source
  $saved = @{}
  foreach ($name in 'GOMODCACHE', 'GOCACHE', 'GOPROXY', 'GOSUMDB', 'GOTOOLCHAIN') { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
  try {
    if ($ModuleCache) { $env:GOMODCACHE = $ModuleCache }
    if ($BuildCache) { $env:GOCACHE = $BuildCache }
    if ($Offline) { $env:GOPROXY = 'off'; $env:GOSUMDB = 'off' }
    if ($LocalToolchain) { $env:GOTOOLCHAIN = 'local' }
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Executable))
    Push-Location -LiteralPath $RepositoryRoot
    try {
      Write-Output '正在构建 flowline.exe…'
      & $goPath build -o $Executable ./cmd/flowline
      if ($LASTEXITCODE -ne 0) { throw 'Flowline 构建失败，请根据上方 Go 输出检查依赖和源码。' }
    } finally { Pop-Location }
  } finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
  }
}

function Get-LocalNotificationLogState([string]$Path) {
  $state = @{ publisherStarted = $false; retryStarted = $false; subscription = '' }
  if (-not [IO.File]::Exists($Path)) { return $state }

  $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  try {
    $reader = [IO.StreamReader]::new($stream)
    while ($null -ne ($line = $reader.ReadLine())) {
      if ($line -cmatch 'notification loop started role=publisher(?:\s|$)') { $state.publisherStarted = $true }
      elseif ($line -cmatch 'notification loop started role=retry(?:\s|$)') { $state.retryStarted = $true }
      elseif ($line -cmatch 'notification consumer (subscribed|disconnected)') { $state.subscription = $Matches[1] }
    }
  } finally {
    if ($null -ne $reader) { $reader.Dispose() } else { $stream.Dispose() }
  }
  return $state
}
