# Flowline 开发指南

2026-12-17 更新。统一 pnpm 工作区安装流程，补充 Android 预览和验证方法。项目结构及业务规则见[架构说明](architecture.md)，首次运行顺序见[项目首页](../README.md#从源码启动)。

## 开发环境

| 依赖 | 要求 |
| --- | --- |
| Windows、Git、PowerShell | 本地启停和隔离测试使用 `pwsh` 7 |
| Node.js 和 pnpm | Node.js 24，pnpm 使用[根目录 package.json](../package.json) 固定的版本 |
| Go | 使用 [go.mod](../backend/go.mod) 指定的版本 |
| MySQL | 9.x，默认端口 3306，准备 root 账号 |
| RabbitMQ | 启用 Management，默认 AMQP 端口 5672、管理端口 15672。初始化默认使用管理员账号 `flowline`，可用 `-BrokerAdminUser` 改名 |
| Redis | 推荐 6379。登录及刷新必需。使用 `noeviction` 并留出内存余量 |
| 本地 HTTPS | 准备域名为 `localhost` 的 PEM 证书及配对私钥。浏览器需要信任证书；启停脚本的就绪检查会单独信任 `FLOWLINE_TLS_CERT_FILE` 指定的自签证书 |

在仓库根目录执行 `pnpm install --frozen-lockfile`。Web、移动端共用根锁文件。给单个包添加依赖时使用 `pnpm --dir frontend add` 或在 `mobile` 下执行 `pnpm exec expo install` 并指定包名。首次安装需要可访问对应包源。离线安装需提前准备完整的 pnpm 存储和 Go 模块缓存。

### Android 预览

2026-12-18 更新双架构原生开发构建。先按下方独立演示包说明准备本机 CA 公证书和隔离 HTTPS 服务。验证本地存储时使用以下调试包。另需 Build-Tools 36.0.0 与 CMake 3.22.1。Windows 下使用仓库内的 Gradle 初始化脚本缩短 pnpm 依赖的 CMake 编译路径。Expo Go 不包含 SQLCipher。以下命令假设只有 Flowline 模拟器在线，Metro 未运行。已启动 Expo Go 预览时先停止旧 Metro。

```powershell
./scripts/Use-Android.ps1
pnpm install --frozen-lockfile
if (!(Test-Path .local-backups/ninja/bin/ninja.exe)) {
    python -m pip install --no-deps --target .local-backups/ninja ninja==1.13.0
}
pwsh -NoProfile -File ./scripts/Build-AndroidDemo.ps1 -Development
if ($LASTEXITCODE) { throw '开发包构建失败' }
adb -e install -r .local-backups/android/Flowline-development-x86_64.apk
adb -e reverse tcp:5189 tcp:5189
adb -e reverse tcp:8081 tcp:8081
pnpm --dir mobile android:dev
```

用开发包（com.flowline.mobile.dev）连接 http://127.0.0.1:8081，勿填 localhost 明文地址。也可在另一个已配置 ADB 的终端执行以下命令。

```powershell
adb -e shell am start -a android.intent.action.VIEW -d 'exp+flowline://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081' -p com.flowline.mobile.dev
```

仅使用隔离账号和可信本机 Metro。开发包与演示包分别保存凭证和数据库。

在欢迎页点“加密存储验证”。首次写入一条随机示例记录，记录编号后执行 `adb -e shell am force-stop com.flowline.mobile.dev`。保留 Metro，从开发包重新打开同一地址，再次进入验证页。原编号应保持一致。复验期间不要清除应用数据、卸载或回滚模拟器快照。密钥异常时禁止覆盖旧库。只保留脱敏证据。

2026-12-17 补充真实探测。首页右上角打开“服务状态”。若 API 尚未启动，在已配置的 backend 目录另开终端执行 `go run ./cmd/flowline api --env-file .env`。无需启动通知消费。Expo Go 使用默认 8081 转发，Metro 仅代理 GET /flowline/api/health、/flowline/api/ready、/flowline/api/status/redis 至本机 127.0.0.1:8080 的对应 /api 路径。更改代理配置后重启 Metro。独立原生包通过 HTTPS localhost:5189 访问，需配置证书和转发。检查结果是点击时的快照，服务恢复后点“重新检查”。

按[环境说明](decisions-mobile.md#41-windows-与-android-模拟器)准备 Android SDK 和模拟器。模拟器已启动时，在仓库根目录的 PowerShell 7 执行以下命令。

```powershell
./scripts/Use-Android.ps1
adb devices -l
pnpm android
```

仅连接本项目的模拟器时可直接使用上述命令。需要指定设备时，运行 `pnpm mobile`，另开已加载 Android 环境的终端，按实际编号和 Metro 端口执行以下命令。目标设备需安装匹配 SDK 58 的 [Expo Go](https://expo.dev/go)。

```powershell
$device = 'emulator-5554'
adb -s $device reverse tcp:8081 tcp:8081
adb -s $device shell 'am start -W -a android.intent.action.VIEW -d "exp://127.0.0.1:8081?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1" host.exp.exponent'
```

打开“移动采购审批”后进入示例，检查金额与审批进度，返回后仍显示欢迎页。该路径仅使用本地展示数据，预览期间保持 Metro 运行。按 Ctrl+C 停止服务。端口 8081 用于 Metro，5189 留给 Web HTTPS 代理。

#### Android 登录与恢复

2026-12-17 更新。升级旧测试库前按[迁移说明](../backend/db/migrations/README.md)核对实例并备份。重新编译 API 和通知后台。使用下方签名包，在首页输入 manager 和本机演示口令。错密可重试，成功后查看采购部审批人身份。执行 `adb -e shell am force-stop com.flowline.mobile.demo` 后从桌面重新打开，确认显示已恢复登录。退出后重启应回到空表单。退出结果不明时本机仍移除凭证。Expo Go 预览仅开放示例与探针。

在本机 8080 测试 API 运行且使用 backend/.env 的测试库时，根目录执行 `node scripts/Test-MobileSession.mjs`。验证 Web Origin、跨入口拒绝、正常轮换、任务读取和撤销。脚本使用真实演示会话。

#### Android 待办与账号切换

2026-12-17 更新。使用签名演示包与测试环境，启动 API、通知后台和 HTTPS。主管登录后查看首页待办。申请人在 Web 提交单步申请，先核对确认框的审批人为主管。主管端下拉刷新，按申请号比对金额、申请人和节点。退出后换申请人登录，原待办与未读数应消失。角色无审批资格时不加载列表。

在仓库根目录使用 Node 24 运行 `node --test "mobile/tests/**/*.test.mjs"`。真实过期测试需保留登录，不强停应用，等待五分钟后下拉刷新。通过隔离代理核对两个读取返回 401、仅一次刷新、两次重读成功。记录路径类别、时间和状态码，禁止记录凭证。响应丢失测试只在测试代理执行，完成后恢复 5189 映射。

#### 独立演示包与 HTTPS

2026-12-17 增加 A01 复验步骤。沿用上面的 Windows 工具和本地 Ninja。准备专用 CA 签发的 localhost 证书、私钥以及 CA 公证书，分别放到忽略目录 .local-backups/android 下的 localhost.pem、localhost.key 和 res/raw/flowline_ca.pem。更换 CA 后重新构建。启动 8080 上的 Go API，若 5189 没有对应的 Vite 服务，在根目录另开终端执行以下命令。

```powershell
$env:FLOWLINE_TLS_CERT_FILE = (Resolve-Path .local-backups/android/localhost.pem).Path
$env:FLOWLINE_TLS_KEY_FILE = (Resolve-Path .local-backups/android/localhost.key).Path
$env:VITE_API_TARGET = 'http://127.0.0.1:8080'
pnpm --dir frontend exec vite --host 127.0.0.1 --port 5189 --strictPort
```

2026-12-18 更新双架构交付。默认 x86_64，真机使用 `pwsh -NoProfile -File ./scripts/Build-AndroidDemo.ps1 -Abi arm64-v8a`。两次构建串行运行，共用 Gradle 缓存。每个 APK 旁的 .apk.json 记录包名、架构、库数、大小、证书及文件 SHA-256。真机按[设备选择与安装](optimization-plan.md)核对 ABI，使用 adb -s 指定设备并转发 5189。签名冲突时保留原安装和待确认数据。

确认唯一在线模拟器是 Flowline_API_36。停止 Metro 后在根目录执行以下命令。

```powershell
./scripts/Use-Android.ps1
pwsh -NoProfile -File ./scripts/Build-AndroidDemo.ps1
if ($LASTEXITCODE) { throw '构建失败' }
adb -e install -r .local-backups/android/Flowline-demo-x86_64.apk
adb -e reverse tcp:5189 tcp:5189
adb -e shell am start -n com.flowline.mobile.demo/com.flowline.mobile.MainActivity
```

首次自动创建本地演示签名 demo.p12 和 Windows 当前用户加密的口令 demo.dpapi，保管好这两个文件。仅分发签名 APK。原生工程由 Expo 生成，手工修改不会保留。首页右上角打开服务状态，断开 5189 转发后强制停止演示应用并冷启动以排除连接复用，重新检查，再恢复映射复测。离线时仍能浏览示例申请。
在根目录运行 `pnpm --dir mobile typecheck` 和 `pnpm --dir mobile export:android` 检查类型和 Android 打包。导出目录为 `mobile/dist/`，其中的 JS 与资源需要原生应用加载。SQLCipher 和内置演示证书须另行构建。

### 用 Docker 准备 MySQL、Redis 和 RabbitMQ

新机器可以用仓库根目录的 [docker-compose.yml](../docker-compose.yml) 一次起好三个依赖，数据保存在 Docker 卷里。管理员密码只在终端里设置：

```powershell
$env:FLOWLINE_COMPOSE_MYSQL_ROOT_PASSWORD = '<MySQL root 密码>'
$env:FLOWLINE_COMPOSE_RABBITMQ_PASSWORD = '<RabbitMQ 管理员 flowline 的密码>'
docker compose up -d --wait
```

端口被占用时，用 `FLOWLINE_COMPOSE_MYSQL_PORT`、`FLOWLINE_COMPOSE_REDIS_PORT`、`FLOWLINE_COMPOSE_AMQP_PORT`、`FLOWLINE_COMPOSE_RABBITMQ_MANAGEMENT_PORT` 改。MySQL 在容器里也监听同一个端口，初始化时传同样的 `-MySQLPort`。使用非默认端口时再加 `-ExpectedDataDir '/var/lib/mysql/'`。

宿主机连进容器时，MySQL 看到的来源地址不是 `127.0.0.1`，所以初始化要加 `-AccountHost '%'`，让应用账号可以从任意地址登录。端口只绑定在本机回环地址上，外部机器访问不到。

```powershell
pwsh -NoProfile -File ./backend/scripts/Initialize-LocalEnvironment.ps1 -Apply -AccountHost '%'
```

例如 RabbitMQ 的 AMQP 端口改为 5673、管理端口改为 15673。设置前面的管理员密码后，从仓库根目录执行以下命令。最后一条命令适用于尚未初始化的环境。

```powershell
$env:FLOWLINE_COMPOSE_AMQP_PORT = '5673'
$env:FLOWLINE_COMPOSE_RABBITMQ_MANAGEMENT_PORT = '15673'
docker compose up -d --wait
pwsh -NoProfile -File ./backend/scripts/Initialize-LocalEnvironment.ps1 -Apply -AccountHost '%' -ManagementURL 'http://127.0.0.1:15673' -AMQPPort 5673
```

完成 Redis 和 HTTPS 配置后，使用 `pwsh -NoProfile -File ./scripts/Local.ps1 Start -Apply -AmqpPort 5673` 启动。更改 Redis 映射端口时，将 `FLOWLINE_REDIS_ADDR` 更新为实际地址。

`docker compose down` 停止容器并保留数据；加 `-v` 会连数据一起删除。

## 本机配置

初始化生成两份配置，都只允许当前用户读取：

| 文件 | 使用者 |
| --- | --- |
| `backend/.env` | API，以及一致性检查、账号维护、开发重置 |
| `backend/.env.worker` | 通知后台及按需运行的重投命令 |

初始化进度在 `backend/logs/installation/state.json`，安装回执在 `backend/logs/notification-enable/ready.json`。真实配置、密码、证书私钥、数据库备份和运行日志保存在本机。

同名环境变量优先于配置文件。统一启停在启动程序前清掉继承的 `FLOWLINE_*` 变量，并核对两份配置的库名和端口与启动参数一致。

### 数据库账号

全新安装创建三个账号，账号主机由初始化的 `-AccountHost` 决定，默认 `127.0.0.1`：

| 账号 | 用途 | 权限 |
| --- | --- | --- |
| `flowline_migrator` | 建表、写种子数据、账号维护、开发重置 | 本库全部权限 |
| `flowline_runtime` | API | 按表和列授予业务所需权限，见[授权定义](../backend/internal/maintenance/installation/permissions.go) |
| `flowline_worker` | 通知发布、消费、重投 | 只能读写通知相关的表和列 |

库名默认 `flowline_dev`，可用 `-DatabaseName` 指定，只允许小写字母、数字和下划线。

### 旧格式配置的转换

较早的安装有四份配置：`.env.b02`、`.env.publisher`、`.env.consumer`、`.env.replay`，每个后台程序各用一个数据库账号。先停止服务，再在 `backend` 目录转换：

```powershell
pwsh -NoProfile -File ./scripts/Convert-LocalProfiles.ps1
pwsh -NoProfile -File ./scripts/Convert-LocalProfiles.ps1 -Apply
```

第一条预览。转换只改写配置文件：原来的账号以 `FLOWLINE_PUBLISHER_DB_USER` 这类覆盖项保留在 `.env.worker` 里，数据库和 RabbitMQ 都不改动。旧文件移到 `backend/.env.legacy-<时间>/`，删除新生成的两份文件再把旧文件移回原处即可恢复。

转换时优先保留原认证 Redis 的地址和凭证。旧环境只有辅助 Redis 时，转换会使用它。只有后台 Redis 时，应核对其账号也有 API 所需的登录限流和会话权限。缺少部署标识时自动生成，API 和后台配置共用一个标识。通知发布账号使用独立 ACL 时，请在统一的 Redis 上核对发布权限。

### API 配置（`.env`）

| 变量 | 使用处 | 默认或来源 |
| --- | --- | --- |
| `FLOWLINE_DB_HOST` | API、一致性检查、账号维护 | `127.0.0.1` |
| `FLOWLINE_DB_PORT` | 同上 | `3306` |
| `FLOWLINE_DB_NAME` | 同上 | 初始化写入，只允许小写字母、数字和下划线 |
| `FLOWLINE_DB_RUNTIME_USER` | API、一致性检查 | 安装生成的运行账号 |
| `FLOWLINE_DB_RUNTIME_PASSWORD` | API、一致性检查 | 安装生成 |
| `FLOWLINE_DB_MIGRATION_USER` | 账号维护、开发重置 | 安装生成的迁移账号 |
| `FLOWLINE_DB_MIGRATION_PASSWORD` | 账号维护、开发重置 | 安装生成 |
| `FLOWLINE_DB_RESET_USER` | API 开发重置 | 可选。留空时开发重置使用迁移账号 |
| `FLOWLINE_DB_RESET_PASSWORD` | API 开发重置 | 可选，与上一项一起设置 |
| `FLOWLINE_DEV_RESET_ENABLED` | API | `false`。只允许库名以 `_dev` 或 `_test` 结尾时启用 |
| `FLOWLINE_HTTP_ADDR` | API | `127.0.0.1:8080`。需要让其他机器或容器访问时改成 `0.0.0.0:8080` 之类的地址 |
| `FLOWLINE_LOG_PATH` | API | 初始化写入后端日志路径，未设置时为 `logs/api.log` |
| `FLOWLINE_DEMO_PASSWORD` | 演示登录、开发重置 | 安装生成 |
| `FLOWLINE_APPROVAL_SIGNING_KEY` | API | 安装生成。32 字节审批依据签名密钥，表示为十六进制 |
| `FLOWLINE_ACCESS_SIGNING_KEY` | API | 安装生成。32 字节访问令牌签名密钥，表示为十六进制 |
| `FLOWLINE_FRONTEND_ORIGIN` | API | `https://localhost:5189`。换前端地址时设置实际来源，去掉尾部斜杠 |

### 后台程序配置（`.env.worker`）

| 变量 | 使用处 | 默认或来源 |
| --- | --- | --- |
| `FLOWLINE_WORKER_DB_HOST` | 发布、消费和重投 | `127.0.0.1` |
| `FLOWLINE_WORKER_DB_PORT` | 发布、消费和重投 | `3306` |
| `FLOWLINE_WORKER_DB_NAME` | 发布、消费和重投 | 初始化写入，同 API |
| `FLOWLINE_WORKER_DB_USER` | 发布、消费和重投 | 安装生成的 worker 账号 |
| `FLOWLINE_WORKER_DB_PASSWORD` | 发布、消费和重投 | 安装生成 |
| `FLOWLINE_PUBLISHER_DB_USER`、`_PASSWORD` | 发布程序 | 可选，为发布程序单独指定账号。消费和重投分别用 `FLOWLINE_CONSUMER_DB_*`、`FLOWLINE_REPLAY_DB_*` |
| `FLOWLINE_AMQP_HOST` | 发布、消费 | `127.0.0.1` |
| `FLOWLINE_AMQP_PORT` | 发布、消费 | `5672` |
| `FLOWLINE_AMQP_VHOST` | 发布、消费 | 程序默认 `/`，安装写入 `flowline` |
| `FLOWLINE_PUBLISHER_AMQP_USER`、`_PASSWORD` | 发布程序 | 安装生成的 RabbitMQ 发布账号 |
| `FLOWLINE_CONSUMER_AMQP_USER`、`_PASSWORD` | 消费程序 | 安装生成的 RabbitMQ 消费账号 |
| `FLOWLINE_CONSUMER_ENV_FILE` | 消费程序 | 手工运行且未传 `--env-file` 时选用的配置路径 |

### Redis、HTTPS 和代理

| 变量 | 使用处 | 默认或来源 |
| --- | --- | --- |
| `FLOWLINE_REDIS_ADDR` | `.env`；开启提示时也写进 `.env.worker` | 无默认地址，格式为 `主机:端口`，例如 `127.0.0.1:6379` |
| `FLOWLINE_REDIS_USER` | 两份配置各自设置 | 留空时使用默认账号。配置 ACL 时可为消费程序使用单独的发布账号 |
| `FLOWLINE_REDIS_PASSWORD` | 两份配置各自设置 | 按对应 Redis 账号填写 |
| `FLOWLINE_DEPLOYMENT_ID` | 两份配置 | 安装生成相同标识。不同安装使用不同标识，同一安装的两份配置必须一致 |
| `STATISTICS_CACHE_ENABLED` | API | `false`，控制统计概览缓存 |
| `PREVIEW_CONTEXT_ENABLED` | API | `false`，控制提交确认页恢复 |
| `NOTIFICATION_STREAM_ENABLED` | API、消费程序 | `false`。提供实时提示时两份配置都启用 |
| `FLOWLINE_TLS_CERT_FILE` | 启停终端、Vite | 服务器证书 PEM 绝对路径 |
| `FLOWLINE_TLS_KEY_FILE` | 启停终端、Vite | 与证书配对的私钥 PEM 绝对路径 |
| `VITE_API_TARGET` | Vite | `http://127.0.0.1:8080`。统一入口按 `-HttpPort` 设置，单独运行 Vite 时可配置在前端 `.env.local` |

认证 Redis 的状态探测使用 `PING`。使用自定义 ACL 时，API 账号还需能执行 `EVAL`，并读写本安装的 `flowline:<部署标识>:auth:*` 键。限流脚本使用 `GET`、`PTTL`、`INCR` 和 `PEXPIRE`。会话维护使用 `TIME`、`EXISTS`、`HSET`、`PEXPIREAT`、`HMGET`、`HEXISTS`、`HGET` 和 `DEL`。出现 `NOPERM` 时，可按 Redis 报错核对命令和键权限。[Redis ACL 说明](https://redis.io/docs/latest/manual/security/acl/)。

Redis 三个功能开关都依赖已配置的 Redis。统计概览默认查 MySQL。启用缓存后最多复用 30 秒，缓存不可用或手动刷新时直接查 MySQL。消费账号使用独立 ACL 时，应允许发布当前安装的通知频道，并满足客户端连接所需权限。

## 日常启停

根目录的 `scripts/Local.ps1` 是日常前后端启停入口，默认执行 `Status`。启动和停止用 `-Apply` 执行，省略它时预览。

```powershell
pwsh -NoProfile -File ./scripts/Local.ps1 Start -Apply
pwsh -NoProfile -File ./scripts/Local.ps1 Status
pwsh -NoProfile -File ./scripts/Local.ps1 Stop -Apply
```

在仓库外运行时，将 `-File` 后的脚本路径换成绝对路径。默认使用 Vite 开发模式，需要生产构建预览时用 `Start -Mode Preview -Apply`。重复启动会复用仍在运行的进程，修改后端源码、`.env` 或 `.env.worker`，或切换模式时，先执行 `Stop -Apply`，再执行 `Start -Apply`。代理就绪后，启动命令会显示认证 Redis 状态。认证 Redis 已连接且 API 接受当前前端来源时，启动命令会给出登录地址。API 拒绝来源时，会提示在后端配置中更新 `FLOWLINE_FRONTEND_ORIGIN` 并重启。

非默认端口使用 `-Port`、`-HttpPort`、`-MySqlPort`、`-AmqpPort`，并同步相应配置。启停脚本按进程回执里的进程号、启动时间和程序路径识别自己启动的进程。前端日志在 `frontend/logs/local-project`，后端进程回执在 `backend/logs/local-notifications.json`，服务日志在 `backend/logs/notification-enable`。每轮新启动前的旧日志保存在各自的 `archive` 中。

后端构建一次 `flowline.exe`。默认分别运行 `api` 和 `notifications`，记录两个进程和各自的日志。通知后台同时跑发布、消费和数据库失败重试。发布和消费各用自己的数据库连接池和 RabbitMQ 账号，Redis 提示可选。

旧版发布或消费进程仍在运行时，先从根目录执行 `./scripts/Local.ps1 Stop -Apply`，再执行 `./scripts/Local.ps1 Start -Apply`。停止入口能核对新旧回执。

需要单独部署时可在 `backend` 运行以下命令。独立命令与默认通知后台应按部署需求选择。

```powershell
.\bin\flowline.exe notifications --env-file .\.env.worker
.\bin\flowline.exe publish-notifications --env-file .\.env.worker
.\bin\flowline.exe consume-notifications --env-file .\.env.worker
```

发布和消费子命令分别只启动本角色，失败重试随消费运行。

### 独立运行后端

只运行后端时，在 `backend` 目录执行以下命令。只需前台 API 时使用 `Run-LocalApi.ps1`，状态命令会显示前台进程和 API 就绪状态。也可以直接 `go run ./cmd/flowline api --env-file ./.env`，这样启动的进程用原终端停止。

```powershell
pwsh -NoProfile -File ./scripts/Start-LocalNotifications.ps1 -Apply
pwsh -NoProfile -File ../scripts/Local.ps1 Status -BackendOnly
pwsh -NoProfile -File ./scripts/Stop-LocalNotifications.ps1 -Apply
```

### 演示登录

三个演示账号使用同一次安装生成的演示密码。

| 账号 | 资格 |
| --- | --- |
| `applicant` | 新建、保存和提交采购申请，查看本人申请及统计汇总 |
| `manager` | 处理分配给自己的审批任务，查看统计汇总 |
| `flow-admin` | 有申请、审批与流程管理资格，可看组织已提交申请。其直属主管是 `manager` |

不同标签页可分别登录。同一账号的独立登录也各有会话。采购申请的实际审批人取决于发布时的流程配置和提交后的任务归属。

## 测试与检查

后端在 `backend` 目录执行：

```powershell
gofmt -l ./cmd ./db ./internal
go build ./cmd/...
go vet ./...
go test ./...
```

格式检查应无输出。CI 另运行固定版本的 golangci-lint，版本与规则见 [CI 配置](../.github/workflows/ci.yml)。

前端在 `frontend` 目录执行：

```powershell
pnpm lint
pnpm format:check
pnpm test:typecheck
pnpm test:run
pnpm build:checked
```

`build:checked` 检查登录静态入口的 220 KiB gzip 预算及图表按需加载。按改动选择对应检查。

隔离 HTTP 测试从后端运行 `pwsh -NoProfile -File ./scripts/Test-Integration.ps1 -Scenario approval`。可选 `approval`、`rejection`、`recovery`、`reporting`、`contract`、`sessions`、`schema8`、`maintenance`。需要 PATH 中的 MySQL 客户端与服务端，以及本机 Docker 中的 `redis:7.4-alpine`。脚本创建一次性实例并核对目标身份，结束后清理。

### 浏览器与通知检查

在前端目录完成上面的 `pnpm build:checked` 后运行以下命令。仅需生成普通生产包时也可使用 `pnpm build`。

```powershell
pwsh -NoProfile -File ./e2e/Run-Local.ps1
```

运行器读取已有的 `frontend/dist`，修改源码后先重新构建。需要本机 Chrome 和上述隔离测试依赖。默认使用相邻的 `backend`，可通过 `-BackendRoot` 指定目录。本地每轮在 `frontend/test-results/flowline-e2e` 下使用独立目录。失败时记录步骤、错误分类和写入次数，并尽量保存隐藏文字、图片和表单内容的布局截图。

2026-12-18 增加 F11、F12 回归。CI 的 frontend 任务完成生产构建后，在 backend 运行 `bash scripts/test-contract-ci.sh browser`。使用 runner 的 Chrome、一次性 MySQL 和 Redis、Go 临时 HTTPS 服务。浏览器步骤失败时只上传 failure.json 和 failure.png，保留一天。成功时核对三条场景各自的单次提交、单次决策和唯一签批。

仓库根目录执行 `pnpm --dir mobile test:components`。Jest 在 Android 配置下自动发现 mobile/tests 中的 *.test.jsx，使用 React Native Testing Library 渲染组件。原生存储、网络和部分接口解析使用测试替身。业务规则另由 Node 测试覆盖，原生构建独立检查。

| 检查目标 | 执行范围和判定 |
| --- | --- |
| [采购主流程](../frontend/e2e/browser.mjs) | 使用真实 Go API 和隔离 MySQL、Redis。申请人提交，主管通过、驳回或丢失成功响应后查询回执，申请人重读。检查申请人越权返回 403、键盘焦点、返回列表和数据一致性。 |
| [消息传输](../backend/internal/integrationtest/notification_broker_test.go) | 独立的 `brokeracceptance` 用例使用一次性 RabbitMQ，验证消息发布和接收。普通浏览器脚本不启动消息后台。 |
| 跨账号通知与两级审批 | 扩展隔离验收时，在同一隔离库接入真实发布和消费循环，使用专用 RabbitMQ。主管和复核人依次通过任务通知进入同一申请，核对两个任务编号和最终签批记录。 |

界面变更按受影响页面核对。桌面查看表头、金额和分页位置，窄屏检查卡片、弹窗焦点和整页横向溢出。返回列表时核对筛选条件、页码及滚动位置。

### 测试运行器变量

日常通过脚本传值。下表标明手动排查时这些变量由谁读取。

| 变量 | 使用处 | 默认或来源 |
| --- | --- | --- |
| `FLOWLINE_E2E_CHROME` | Playwright 浏览器脚本 | 默认读取 Windows 标准 Chrome 安装位置 |
| `FLOWLINE_IT_SCHEMA` | 隔离 HTTP 夹具 | 脚本生成 `flowline_it_` 及随机后缀 |
| `FLOWLINE_IT_DB_PORT` | 隔离 HTTP 夹具 | 脚本分配的隔离 MySQL 端口 |
| `FLOWLINE_IT_DB_PASSWORD` | 隔离 HTTP 夹具 | 脚本生成的 MySQL 夹具密码 |
| `FLOWLINE_IT_MYSQL_UUID` | 隔离 HTTP 夹具 | 脚本读取的隔离 MySQL 实例 UUID |
| `FLOWLINE_IT_REDIS_ADDRESS` | 隔离 HTTP 夹具 | 脚本分配的回环 Redis 地址 |
| `FLOWLINE_IT_REDIS_PASSWORD` | 隔离 HTTP 夹具 | 脚本生成的 Redis 夹具密码 |
| `FLOWLINE_IT_REDIS_RUN_ID` | 隔离 HTTP 夹具 | 脚本读取的隔离 Redis 实例标识 |
| `FLOWLINE_BROWSER_DIST` | 后端浏览器夹具 | 前端运行器传入 `dist` 目录 |
| `FLOWLINE_BROWSER_SCRIPT` | 后端浏览器夹具 | 前端运行器传入浏览器脚本路径 |
| `FLOWLINE_BROWSER_OUTPUT` | 浏览器夹具与 Playwright | 前端运行器传入截图目录 |
| `FLOWLINE_BROWSER_ORIGIN` | Playwright | 后端夹具生成的本地 HTTPS 来源 |
| `FLOWLINE_BROWSER_PASSWORD` | Playwright | 后端夹具生成的隔离演示密码 |
| `FLOWLINE_CODE_BROKER_PORT` | `brokeracceptance` 测试 | 独立 RabbitMQ 的非 5672 回环端口 |
| `FLOWLINE_CODE_BROKER_USER` | `brokeracceptance` 测试 | 临时 `flowline_code_` 账号 |
| `FLOWLINE_CODE_BROKER_PASSWORD` | `brokeracceptance` 测试 | 临时 RabbitMQ 密码，至少 30 字符 |

## 双端会话、迁移和原生编译

2026-12-18 更新。为防止跨入口刷新、升级中断和原生依赖失配，在仓库根目录分别执行以下检查。隔离集成测试使用临时账号和独立实例，不依赖开发服务器。

```powershell
pwsh -NoProfile -File ./backend/scripts/Test-Integration.ps1 -Scenario sessions
pwsh -NoProfile -File ./backend/scripts/Test-Integration.ps1 -Scenario schema8
node --test "mobile/tests/**/*.test.mjs"
pwsh -NoProfile -File ./.github/scripts/check-android.ps1
```

- `sessions` 测试同一账号的两个独立会话，检查 Web Cookie、Origin、移动 JSON 凭证、交叉刷新和退出、正常轮换、撤销后访问及另一端继续使用。已运行的本机测试服务仍可使用 `scripts/Test-MobileSession.mjs` 做额外联调。
- `schema8` 先核对空库安装，再用隔离实例的会话表与 Goose 登记表副本重建 schema7 条件。测试用例与正式命令共用升级入口。每次恢复原表后再运行后续检查。
- [Android 编译脚本](../.github/scripts/check-android.ps1) 要求已安装工作区依赖和 Android 工具链。脚本生成临时 CA，只将公证书放入独立资源目录，检查 x86_64 未签名 demoRelease 的证书、内嵌 JS 和 SQLite 原生库。与演示签名脚本共用生成工程，请串行执行。可安装包仍按[演示包说明](#独立演示包与-https)生成。
- [CI](../.github/workflows/ci.yml) 由分支推送或手动触发。变更识别任务先在临时 Git 仓库运行 [路径选择回归](../.github/scripts/test-scope.py)。仅改移动测试时运行移动检查，原生插件和构建入口变更还会编译 Android。共享包和 Go 契约变更触发全部任务。契约任务在临时容器中运行 sessions、schema8 和四组 HTTP 快照，核对每个子测试确实执行。汇总要求选中任务成功，未选任务跳过。

## 接口契约

后端维护 [HTTP 响应样例](../backend/internal/integrationtest/testdata/contracts/)，两端从 [共享契约镜像](../packages/flowline-core/src/generated/) 读取版本、限额和操作状态。2026-12-18 统一契约来源。`--write` 会清除 generated 中不属于导出清单的文件，手写样例放在 [cases.ts](../packages/flowline-core/cases.ts)。日常在仓库根目录核对。

```powershell
pwsh -NoProfile -File ./backend/scripts/Test-Integration.ps1 -Scenario contract
node ./frontend/scripts/sync-contract.mjs --backend ./backend --check
```

双端一致性检查分别执行 `pnpm --dir frontend test:run src/features/approvals/decision/parity.test.ts` 和 `node --test mobile/tests/parity.test.mjs`。固定样例覆盖金额上限、空值、任务归属、单步和多步决定、旧回执与未知契约。

有意调整契约时，先用 `-Scenario contract -UpdateContract` 更新后端真实响应样例，再把镜像命令改为 `--write`。提交前重新默认比对，并跑受影响的前端解析和恢复用例。只导出元数据时，从后端执行 `go run ./cmd/flowline contract-export --out <目录>`。CI 在同一个合仓提交核对两端。

## 维护与常见问题

通过根目录入口检查服务，在后端目录执行日志维护。

- MySQL 预检失败时核对大版本（9.x）、端口、数据目录和 root 密码；容器里的 MySQL 记得加 `-AccountHost '%'`。RabbitMQ 管理不可用时核对 Management、端口和管理员权限。
- 初始化成功且两份配置齐全时，使用当前启停入口。全新安装中断时，保留配置和本机安装状态文件，查看状态中的安装阶段后再决定如何处理。
- 日常 `/api/ready` 核对数据库就绪，`/api/status/redis` 查看 Redis。通知异常时查看 `backend/logs/notification-enable/notifications.stderr.log`、RabbitMQ 订阅和队列。通知日志用 `publisher`、`consumer`、`retry` 区分角色。
- 端口占用时从原终端或原入口停止对应程序。核对失败时保留进程回执，以便检查实际 PID 和路径。
- 从后端执行 `pwsh -NoProfile -File ./scripts/LocalMaintenance.ps1 Report` 查看日志占用，可用 `-BackupPath` 查看指定备份的大小和修改时间。恢复能力通过隔离恢复验证。
- 从后端执行 `pwsh -NoProfile -File ./scripts/LocalMaintenance.ps1 CleanLogArchives -Keep 5` 预览日志清理。确认后加 `-Apply` 执行。
- 通知重投先用 `go run ./cmd/flowline replay-notifications --env-file ./.env.worker` 预览。按预览提供 `--kind`、`--event-id`、`--generation`、`--expected-replay-count` 和 `--apply` 重新安排原事件。
- 账号维护用 `go run ./cmd/flowline demo --env-file ./.env maintain-user`，先预览并核对账号修订。停用审批人或移除其审批资格时，查看预览列出的申请编号、标题及受影响步骤。清单同时包含当前待办和后续尚未轮到的步骤。 执行停用或撤销资格时，除账号修订外，还要用 `--expected-approval-impact` 传入预览输出的 `expected_approval_impact`。清单有变化时，命令会显示最新清单和确认值，账号变更等重新确认后再执行。开发重置、账号维护和通知重投使用同库维护锁。日常数据核对可运行 `go run ./cmd/flowline check-consistency --env-file ./.env`。

## 文档维护

- 描述当前如何运行与修改项目。历史提交、日期、测试计数和旧的 CI 结果保存在验收归档或 Git 提交中。
- 同一事实在一个文档中维护，其他位置链接过去。增删或移动文件时同步更新[逐文件职责](前后端文件结构与职责.md)，核对路径和各目录数量。
- 行为或命令改变时，在同一次提交更新对应说明。

## 独立环境复验

1. 在独立检出的仓库根目录执行 `pnpm install --frozen-lockfile`，在 backend 目录执行 `go mod download` 和 `go mod verify`。回到根目录执行 `pnpm --dir frontend build:checked`。
2. 按上文准备独立的 Compose 项目名、空数据卷、回环端口和随机管理员口令。核对镜像版本，缺少时先运行 `docker compose -p <独立项目名> pull`。用 `docker compose -p <独立项目名> up -d --wait`，后续命令沿用相同项目名。先预览初始化，确认端口和目录后才加 `-Apply`。不要复制日常环境的配置、密钥或安装回执。
3. 检查 API 配置的 Redis 地址、前端来源与 HTTPS 证书。根目录运行 `pwsh -NoProfile -File ./scripts/Local.ps1 Start -Mode Preview -Apply`。用同一组 `-Port`、`-HttpPort`、`-MySqlPort`、`-AmqpPort` 参数运行 Start、Status 和 Stop。停止时加 `-Apply`。
4. 申请人提交采购，主管通过，申请人重读详情并检查通知和统计。停服后确认监听端口释放，再停止专用容器。仓库根目录执行 `node ./frontend/scripts/sync-contract.mjs --backend ./backend --check` 核对契约，浏览器自动化另按测试章节执行。

### Android 审批联调

2026-12-17 更新。演示构建通过 Gradle 属性压缩原生库，安装时会解压。复测路径、样本和磁盘差异见[移动性能实测](mobile-performance.md)。

2026-12-17 补充会话可靠性验收。按[专项清单](mobile-acceptance.md#优化专项验收)检查轮换前后资格和退出提示。只有刷新接口明确返回 429、REFRESH_RATE_LIMITED 和有效 Retry-After 时才还原凭证。前台冷却到期自动续期一次，再次受限后待用户重试。后台暂停定时器，回前台按已保存的截止时间继续。会话资格改变会返回工作台，原审批只按操作编号核对。退出后本地身份先清除，登录页提示服务端撤销结果。

2026-12-17 补充跨端签批检查。在根目录运行 `node --test "mobile/tests/**/*.test.mjs"` 和 `pnpm --dir mobile typecheck`。修改共享包导出后重启 Vite，修改原生插件后重建并安装演示 APK。使用隔离测试库，由 Web 申请人提交，按提交快照依次登录各审批人，从待办核对单号和金额，再确认决定。首位驳回时核对后续步骤未执行。回到 Web 申请人详情核对结果。响应中断时从待确认记录查询原操作，已确认成功但详情失败时只重读详情。

2026-12-17 更新自动恢复联调。安装 expo-network 后需重建演示包。按移动验收 A08、A08N 分别验证重启和服务恢复。代理仅在收到成功决定后断开，核对原编号并统计审批请求。保持前台超过 22 秒后，若健康检查仍不可达，每 15 秒再探测。恢复服务后等待自动查询，检查详情和待办。测试结束后恢复原 ADB 映射。

2026-12-17 补充 A09 安全终结联调。仅使用隔离验收任务。让代理在转发前暂存原审批，手机查询得到 unknown 后从详情选择“终结原操作”。先验证“继续等待”，再确认终结。分别在终结事务之后和之前放行原审批。前者应拒绝迟到请求，重新读取后可由本人使用新编号审批。后者应保留已完成的签批。每笔最终只有一条签批，不直接清除手机数据库。

2026-12-17 消息联调。共享包新增导出后重启本地 Vite。先记录主管未读数，Web 申请人提交隔离采购单，主管前台等待一轮同步，打开消息中心，按申请 ID 和时间定位通知，再从详情核对单号、金额、审批人。打开未读消息自动标记，也可仅标记已读。审批后回到消息列表，核对 Web 铃铛和申请人详情。已处理的旧消息不能再次签批。测试已读失败时只拦截通知已读请求，不阻断详情与审批。

2026-12-17 工作台与底部导航联调。安装签名包后用主管核对工作台摘要、审批待办与已办、消息未读角标和我的账号。工作台读取失败时可以单独重试。详情关闭后应回到来源页面。服务状态页用系统返回回到“我的”。切换纯申请人后只显示工作台、消息、我的。核对申请分页、草稿金额和只读进度。摘要只代表个人，未读数与任务数各自取自服务端。
