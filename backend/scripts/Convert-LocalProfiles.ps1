[CmdletBinding()]
param(
  [switch]$Apply,
  [string]$Root = (Split-Path -Parent $PSScriptRoot)
)
# 把旧格式的四份配置（.env.b02、.env.publisher、.env.consumer、.env.replay）合并为 .env 和 .env.worker。
# 只改写配置文件，不改数据库账号：原来每个后台程序的独立账号以覆盖项的形式保留。
# 旧文件移到 .env.legacy-<时间>/ 目录，可以直接移回恢复。

$ErrorActionPreference = 'Stop'
$Root = [IO.Path]::GetFullPath($Root)
$legacyNames = '.env.b02', '.env.publisher', '.env.consumer', '.env.replay'

function Read-Profile([string]$Name) {
  $path = Join-Path $Root $Name
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "缺少旧配置 $Name。" }
  $lines = [IO.File]::ReadAllLines($path)
  $values = [ordered]@{}
  foreach ($line in $lines) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
    $separator = $trimmed.IndexOf('=')
    if ($separator -lt 1) { throw "$Name 的格式错误，每行应为 KEY=VALUE。" }
    $values[$trimmed.Substring(0, $separator).Trim()] = $trimmed.Substring($separator + 1).Trim()
  }
  return @{ Lines = $lines; Values = $values }
}

function Get-Required($Settings, [string]$Name, [string]$Key) {
  $value = $Settings.Values[$Key]
  if ([string]::IsNullOrEmpty($value)) { throw "$Name 缺少 $Key。" }
  return $value
}

function Write-PrivateText([string]$Path, [string[]]$Lines) {
  $text = ($Lines -join "`n") + "`n"
  [IO.File]::WriteAllText($Path, $text, [Text.UTF8Encoding]::new($false))
  # 与安装器相同：去掉继承权限，只允许当前用户访问。
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & icacls.exe $Path /inheritance:r /grant:r "*${sid}:F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "无法设置 $Path 的访问权限。" }
}

foreach ($name in '.env', '.env.worker') {
  if (Test-Path -LiteralPath (Join-Path $Root $name)) { throw "$name 已存在，说明已经转换过或是新安装，未做任何修改。" }
}
$api = Read-Profile '.env.b02'
$publisher = Read-Profile '.env.publisher'
$consumer = Read-Profile '.env.consumer'
$replay = Read-Profile '.env.replay'
$auxiliaryValues = @{}
$auxPath = Join-Path $Root '.env.b02.auxiliary'
if (Test-Path -LiteralPath $auxPath -PathType Leaf) {
  $auxiliaryValues = (Read-Profile '.env.b02.auxiliary').Values
}

$featureKeys = 'STATISTICS_CACHE_ENABLED', 'PREVIEW_CONTEXT_ENABLED', 'NOTIFICATION_STREAM_ENABLED'
$features = @{}
foreach ($key in $featureKeys) {
  $features[$key] = $api.Values[$key]
  if (-not $features[$key]) { $features[$key] = $auxiliaryValues[$key] }
  if ($key -eq 'NOTIFICATION_STREAM_ENABLED' -and -not $features[$key]) { $features[$key] = $consumer.Values[$key] }
  if ($features[$key] -and $features[$key] -cnotin @('true', 'false')) { throw "$key 必须为 true 或 false。" }
}

$workerAddress = $consumer.Values['FLOWLINE_REDIS_ADDR']
# 地址与凭证成组选取。已有认证地址时，原凭证的空值也保留。
$redis = @{
  Address  = $api.Values['FLOWLINE_REDIS_ADDR']
  User     = $api.Values['FLOWLINE_REDIS_USER']
  Password = $api.Values['FLOWLINE_REDIS_PASSWORD']
}
if (-not $redis.Address) {
  $auxiliary = $auxiliaryValues
  if ($api.Values['FLOWLINE_AUX_REDIS_ADDR'] -or
      (-not $auxiliaryValues['FLOWLINE_AUX_REDIS_ADDR'] -and
       ($api.Values['FLOWLINE_AUX_REDIS_USER'] -or $api.Values['FLOWLINE_AUX_REDIS_PASSWORD']))) {
    $auxiliary = $api.Values
  }
  $redis = @{
    Address  = $auxiliary['FLOWLINE_AUX_REDIS_ADDR']
    User     = $auxiliary['FLOWLINE_AUX_REDIS_USER']
    Password = $auxiliary['FLOWLINE_AUX_REDIS_PASSWORD']
  }
  if (-not $redis.Address) {
    if ($workerAddress -and -not $redis.User -and -not $redis.Password) {
      $redis = @{
        Address  = $workerAddress
        User     = $consumer.Values['FLOWLINE_REDIS_USER']
        Password = $consumer.Values['FLOWLINE_REDIS_PASSWORD']
      }
      if ($redis.User -or $redis.Password) {
        Write-Warning '旧配置只有后台 Redis 地址。请核对 API 配置里的 Redis 账号有登录限流和会话所需权限。'
      }
    } elseif ($features.Values -ccontains 'true') {
      $redis.Address = '127.0.0.1:6380'
    }
  }
}

$deployment = $api.Values['FLOWLINE_DEPLOYMENT_ID']
if (-not $deployment) { $deployment = $auxiliaryValues['FLOWLINE_DEPLOYMENT_ID'] }
$workerDeployment = $consumer.Values['FLOWLINE_DEPLOYMENT_ID']
if (-not $deployment) { $deployment = $workerDeployment }
if ($redis.Address -and -not $deployment) { $deployment = [guid]::NewGuid().ToString('N') }
if ($deployment -and $deployment -cnotmatch '^[a-z0-9][a-z0-9_-]{0,47}$') {
  throw 'FLOWLINE_DEPLOYMENT_ID 必须以小写字母或数字开头，并由 1 到 48 个小写字母、数字、下划线或连字符组成。'
}

$workerRedis = $redis
if ($redis.Address -and $workerAddress -eq $redis.Address) {
  if ($workerDeployment -and $deployment -cne $workerDeployment) {
    throw '同一 Redis 上的 API 与后台程序使用不同的 FLOWLINE_DEPLOYMENT_ID，请统一后再转换。'
  }
  if ($consumer.Values.Contains('FLOWLINE_REDIS_USER') -or $consumer.Values.Contains('FLOWLINE_REDIS_PASSWORD')) {
    $workerRedis = @{
      Address  = $redis.Address
      User     = $consumer.Values['FLOWLINE_REDIS_USER']
      Password = $consumer.Values['FLOWLINE_REDIS_PASSWORD']
    }
  }
} elseif ($workerAddress -and $features['NOTIFICATION_STREAM_ENABLED'] -ceq 'true') {
  Write-Warning '后台通知将改用 API 的 Redis。若使用 ACL，请确认该地址上的后台账号有通知发布权限。'
}

function Get-RedisProfileLines($Settings) {
  if ($deployment) { "FLOWLINE_DEPLOYMENT_ID=$deployment" }
  if (-not $Settings.Address) { return }
  "FLOWLINE_REDIS_ADDR=$($Settings.Address)"
  if ($Settings.User) { "FLOWLINE_REDIS_USER=$($Settings.User)" }
  if ($Settings.Password) { "FLOWLINE_REDIS_PASSWORD=$($Settings.Password)" }
}

# 三个后台程序必须连同一个库和同一个 RabbitMQ，否则无法共用一份配置。
$database = @{}
foreach ($entry in @(@{ Profile = $publisher; Name = '.env.publisher'; Prefix = 'FLOWLINE_PUBLISHER_DB_' },
                     @{ Profile = $consumer; Name = '.env.consumer'; Prefix = 'FLOWLINE_CONSUMER_DB_' },
                     @{ Profile = $replay; Name = '.env.replay'; Prefix = 'FLOWLINE_REPLAY_DB_' })) {
  foreach ($field in 'HOST', 'PORT', 'NAME') {
    $value = $entry.Profile.Values[$entry.Prefix + $field]
    if ([string]::IsNullOrEmpty($value)) { $value = @{ HOST = '127.0.0.1'; PORT = '3306'; NAME = '' }[$field] }
    if ($database.ContainsKey($field) -and $database[$field] -cne $value) { throw "三个后台程序的数据库 $field 不一致，无法合并。" }
    $database[$field] = $value
  }
}
if ($database.NAME -cne (Get-Required $api '.env.b02' 'FLOWLINE_DB_NAME')) { throw 'API 与后台程序使用的库名不一致，无法合并。' }
$broker = @{
  HOST = $publisher.Values['FLOWLINE_AMQP_HOST']; PORT = $publisher.Values['FLOWLINE_AMQP_PORT']; VHOST = $publisher.Values['FLOWLINE_AMQP_VHOST']
}
foreach ($field in 'HOST', 'PORT', 'VHOST') {
  $consumerValue = $consumer.Values['FLOWLINE_CONSUMER_AMQP_' + $field]
  if ($consumerValue -and $broker[$field] -and $consumerValue -cne $broker[$field]) { throw "发布和消费的 RabbitMQ $field 不一致，无法合并。" }
  if (-not $broker[$field]) { $broker[$field] = $consumerValue }
}

$worker = @(
  "FLOWLINE_WORKER_DB_HOST=$($database.HOST)",
  "FLOWLINE_WORKER_DB_PORT=$($database.PORT)",
  "FLOWLINE_WORKER_DB_NAME=$($database.NAME)",
  "FLOWLINE_PUBLISHER_DB_USER=$(Get-Required $publisher '.env.publisher' 'FLOWLINE_PUBLISHER_DB_USER')",
  "FLOWLINE_PUBLISHER_DB_PASSWORD=$(Get-Required $publisher '.env.publisher' 'FLOWLINE_PUBLISHER_DB_PASSWORD')",
  "FLOWLINE_CONSUMER_DB_USER=$(Get-Required $consumer '.env.consumer' 'FLOWLINE_CONSUMER_DB_USER')",
  "FLOWLINE_CONSUMER_DB_PASSWORD=$(Get-Required $consumer '.env.consumer' 'FLOWLINE_CONSUMER_DB_PASSWORD')",
  "FLOWLINE_REPLAY_DB_USER=$(Get-Required $replay '.env.replay' 'FLOWLINE_REPLAY_DB_USER')",
  "FLOWLINE_REPLAY_DB_PASSWORD=$(Get-Required $replay '.env.replay' 'FLOWLINE_REPLAY_DB_PASSWORD')"
)
foreach ($field in 'HOST', 'PORT', 'VHOST') { if ($broker[$field]) { $worker += "FLOWLINE_AMQP_$field=$($broker[$field])" } }
$worker += @(
  "FLOWLINE_PUBLISHER_AMQP_USER=$(Get-Required $publisher '.env.publisher' 'FLOWLINE_AMQP_USER')",
  "FLOWLINE_PUBLISHER_AMQP_PASSWORD=$(Get-Required $publisher '.env.publisher' 'FLOWLINE_AMQP_PASSWORD')",
  "FLOWLINE_CONSUMER_AMQP_USER=$(Get-Required $consumer '.env.consumer' 'FLOWLINE_CONSUMER_AMQP_USER')",
  "FLOWLINE_CONSUMER_AMQP_PASSWORD=$(Get-Required $consumer '.env.consumer' 'FLOWLINE_CONSUMER_AMQP_PASSWORD')"
)
$worker += @(Get-RedisProfileLines $workerRedis)
if ($features['NOTIFICATION_STREAM_ENABLED']) {
  $worker += "NOTIFICATION_STREAM_ENABLED=$($features['NOTIFICATION_STREAM_ENABLED'])"
}

# 重写 Redis 设置，避免旧配置中的空行值盖住转换后的值。
$dropped = 'FLOWLINE_DB_SEED_USER', 'FLOWLINE_DB_SEED_PASSWORD', 'FLOWLINE_DB_ROLE'
$rewritten = $dropped + $featureKeys + @(
  'FLOWLINE_DEPLOYMENT_ID', 'FLOWLINE_REDIS_ADDR', 'FLOWLINE_REDIS_USER', 'FLOWLINE_REDIS_PASSWORD',
  'FLOWLINE_AUX_REDIS_ADDR', 'FLOWLINE_AUX_REDIS_USER', 'FLOWLINE_AUX_REDIS_PASSWORD'
)
$apiLines = @($api.Lines | Where-Object {
  $key = ($_ -split '=', 2)[0].Trim()
  $rewritten -notcontains $key
})
$apiLines += @(Get-RedisProfileLines $redis)
foreach ($key in $featureKeys) {
  if ($features[$key]) { $apiLines += "$key=$($features[$key])" }
}

$legacyDirectory = Join-Path $Root (".env.legacy-" + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
if (-not $Apply) {
  Write-Output '当前为预览，未修改任何文件。确认后加 -Apply。'
  Write-Output "将生成 $(Join-Path $Root '.env')：整理 Redis 设置，保存其余 API 配置。"
  Write-Output "将生成 $(Join-Path $Root '.env.worker')：库 $($database.NAME)@$($database.HOST):$($database.PORT)，三个后台程序沿用各自的数据库账号。"
  Write-Output "旧配置将移到 $legacyDirectory。"
  Write-Output '数据库和 RabbitMQ 账号都不会改动。请先停止服务，转换后再启动。'
  return
}
Write-PrivateText (Join-Path $Root '.env') $apiLines
Write-PrivateText (Join-Path $Root '.env.worker') $worker
New-Item -ItemType Directory -Path $legacyDirectory | Out-Null
foreach ($name in $legacyNames) { Move-Item -LiteralPath (Join-Path $Root $name) -Destination $legacyDirectory }
if (Test-Path -LiteralPath (Join-Path $Root '.env.b02.auxiliary')) { Move-Item -LiteralPath (Join-Path $Root '.env.b02.auxiliary') -Destination $legacyDirectory }
Write-Output "已生成 .env 和 .env.worker，旧配置已移到 $legacyDirectory。"
Write-Output '恢复方法：删除新生成的两份文件，再把该目录里的文件移回原处。'
