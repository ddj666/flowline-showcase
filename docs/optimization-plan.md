# Flowline 跨端优化执行计划

2026-12-18 更新交付范围。以 [Web 和 Android 模拟器演示](showcase/README.md)为准。保留 ARM64 构建，下文真机安装、性能基线和对照实验已取消，不计入交付条件。

## 交付目标与顺序

申请人在 Web 提交采购，主管在 Android 模拟器确认通过。服务端提交成功后丢弃响应，主管重启应用，手机按原编号查到结果，Web 只显示一条签批。演示包不依赖 Metro，仍需电脑上的 HTTPS 服务和 ADB 端口转发。

按一人每天 3 至 4 小时估算，共 **8 至 13 个开发日**。假设已有隔离环境、可用的 Android 工具链、签名资料和一台支持 ARM64 的手机。每个阶段独立交付，先保留能重现问题的用例，再改实现。

| 顺序 | 工作量 | 产物 | 完成条件 |
| --- | --- | --- | --- |
| 1. 会话可靠性 | 1 至 2 天 | 身份切换、限流恢复、退出提示和测试 | [S01 至 S05](mobile-acceptance.md#优化专项验收) 及 A02、A03、A11 通过 |
| 2. 真机交付 | 1 至 2 天 | x86_64 和 arm64-v8a 两份签名 APK，开发调试入口 | D01、D02，手机通过 A01、A04、A08 |
| 3. 共享规则 | 2 至 3 天 | 一份生成契约、金额和回执校验、两端样例 | C01、C02 和 A04 至 A11，含 A08N |
| 4. 性能复测 | 2 至 3 天 | 真机数据、对照结论和取舍记录 | B03、P01，保留可复测的结果 |
| 5. 自动检查与演示 | 2 至 3 天 | CI、迁移验证、启动说明和演示视频 | I01、I02、A12 至 A14，最终包通过关键复验 |

依赖顺序为 1 → 2 → 3 → 4 → 5。缺手机时先做 1、3 和 5 的自动检查，真机项保持未测。时间紧时延后开发调试入口和性能改动，保留性能基线。附件上传、本地提醒、远程推送、iOS 和公网部署另行排期，不纳入本轮估算。

## 开始前

1. 在仓库根目录用 PowerShell 7 查看工作区。移动端和共享包如果仍未跟踪，记录 HEAD 时同时保留当前源码、配置和锁文件的本地快照。不要只凭 HEAD 回退，也不要覆盖已有改动。备份排除密钥、口令、构建缓存与测试数据。
2. 按[独立环境复验](development.md#独立环境复验)准备隔离 MySQL、Redis 和 RabbitMQ。已有环境先核对 schema8，schema7 的升级单独在副本演练。初始化命令只对空库执行。开发机和模拟器不得共用日常业务数据作为验收数据。
3. 在本机 `docs/local/acceptance.md` 按[验收清单](mobile-acceptance.md)登记场景、目标版本、设备和预期。每次跑完补实际结果和证据，复验通过后把问题转入 `docs/local/resolved-issues.md`。不记真实凭证、恢复命令原文或设备序列号。

**可立即执行的基线**。已有依赖可直接运行。新检出先在根目录执行 `pnpm install --frozen-lockfile`，按开发指南准备 Go 模块。每条命令成功再继续。

```powershell
git status --short --branch
git rev-parse --short HEAD
node --test "mobile/tests/**/*.test.mjs"
pnpm --dir mobile typecheck
pnpm --dir frontend test:typecheck
pnpm --dir frontend test:run src/shared/session src/features/approvals/decision src/features/notifications
Push-Location backend
try {
    go test -count=1 ./internal/account/... ./internal/router ./db/migrations
} finally {
    Pop-Location
}
```

已知基线为移动端 22 项和 Web 相关 24 项单测。新增测试后数量应增加。Go 输出 `[no test files]` 只能说明包能编译。首次失败先定位是原有失败还是本次引入，记录失败用例，避免把旧问题归给后续变更。

## 1. 先修会话

[会话管理器](../mobile/src/features/sessionManager.ts)接收可替换的请求、存储和时钟依赖。[移动平台适配](../mobile/src/features/session.ts)连接实际网络和凭证存储。保留[读取器测试](../mobile/tests/inbox.test.mjs)，新增[会话集成测试](../mobile/tests/session.test.mjs)。三项分别提交，便于回退。

2026-12-17 S01 至 S05、A02、A03、A11 与 A08N 已按层验证。模拟器使用隔离代理替换续期响应模拟资格减少，不修改数据库角色。冷启动、运行中限流、切号、退出和待确认恢复均有页面记录。删除失败、轮换结果未知、旧响应迟到使用可控替身验证。详细记录仅在本机 docs/local/acceptance.md。

### 1.1 续期后同步身份

- [x] 参照 [Web 资格切换](../frontend/src/shared/session/session-state.ts)比较账号、环境、会话编号和去重排序后的资格。身份不匹配时拒绝新凭证并要求重新登录。仅姓名、部门变化时同步资料。
- [x] 同账号资格变化时，更新凭证和 Zustand 资料，使旧请求失效，丢弃旧权限下的迟到结果。为本地登录增加轮次，切换 [Workspace](../mobile/src/components/Workspace.tsx) 时连同轮次重建导航，避免同一个 sessionId 复用旧详情。清除旧查询缓存，按新资格重新拉取工作台。
- [x] [请求读取器](../mobile/src/features/sessionReader.ts)不得在资格变化后重放原审批。保留加密待确认记录，按用户和环境隔离，只有具备资格时才能恢复。对照 S01 和 A11 检查旧详情、按钮、未读数和迟到响应。

### 1.2 分开处理限流与轮换结果未知

[Go 会话服务](../backend/internal/account/auth/refresh.go)和 [Redis 轮换脚本](../backend/internal/infrastructure/sessionredis/refresh.go)在替换凭证前判断限流。把下表作为移动端冷启动和运行中续期的共同规则。

| 收到的结果 | 凭证与界面 | 后续动作 |
| --- | --- | --- |
| 明确的 401 ACCESS_TOKEN_EXPIRED | 当前轮次共用一次刷新请求 | 身份和资格仍一致，原请求最多重放一次，审批沿用原编号 |
| 刷新端点明确返回 429 REFRESH_RATE_LIMITED | 同一轮次内将轮换前保存的凭证写回安全存储，保存冷却截止时间，提示稍后重试 | 按 [Retry-After](../backend/internal/account/http.go) 等待。期间合并请求，回前台或冷启动也遵守等待时间。期满只允许一次续期，仍限流则交给用户手动重试 |
| 刷新响应丢失、轮换标记未完成、新凭证写入失败 | 提示重新登录，不恢复旧凭证 | 不猜测服务端执行结果，不自动重发审批。重新认证后查询原操作 |
| 会话撤销、环境重置、再次 401 | 清除无效会话与可见缓存 | 返回登录页，旧环境数据不得带入新环境 |

- [x] 发送刷新请求前仍持久化轮换标志。只有明确未轮换且当前会话仍拥有该标志，才可回写原值。退出和账号切换取消冷却定时器，迟到响应不能覆盖新账号。其他无法判定的错误按结果未知处理。
- [x] 使用可控时钟测试并发、连续限流、后台返回和进程重启。不要让多个查询各自启动定时器。冷却结束后的业务写入若已进入待确认，只查询原编号。执行 S02、S03 和 A08N。

### 1.3 让退出结果在登录页可见

- [x] 在 [AccountPanel](../mobile/src/components/AccountPanel.tsx) 之外保存一次性提示。先等在途续期结束，删除本地凭证成功后立即离开账号页面，登录页显示“本机已退出，正在确认服务端状态”。
- [x] 收到 204 后结束提示。超时则显示“本机已退出，服务端撤销尚未确认”。结果绑定退出轮次，若其他账号已登录则忽略。本地清除失败时保持当前账号并允许重试。执行 S04、S05。
- [x] 如会话测试失败，只回退对应处理分支，保留复现用例。不得通过删除加密恢复库、关闭服务端鉴权或放开 Web Origin 检查来通过验收。

## 2. 让真机可以安装和调试

2026-12-18 更新。[构建脚本](../scripts/Build-AndroidDemo.ps1) 支持双架构签名和隔离开发包。D02 已在模拟器复验，D01 的 ARM64 硬件部分待测。先准备[演示证书与 HTTPS](development.md#独立演示包与-https)，确认 Web、API、通知进程已连接隔离环境。手机启用 USB 调试并在设备上授权电脑。先选目标，再做安装操作。

```powershell
./scripts/Use-Android.ps1
adb devices -l
$device = Read-Host '输入列表中已授权的目标设备编号'
if (-not $device -or (adb -s $device get-state) -ne 'device') { throw '设备未就绪' }
$abis = (adb -s $device shell getprop ro.product.cpu.abilist).Trim().Split(',')
$abis
```

- [x] 给构建脚本增加 `-Abi`，仅接收 `x86_64` 和 `arm64-v8a`，默认保持 x86_64。将 [Gradle 架构参数](https://reactnative.dev/docs/build-speed)和签名输出名都改为使用该值，保持现有签名、禁用备份和本地 HTTPS 信任范围。两次构建串行执行，避免共用的未签名产物被覆盖。
- [x] 构建后校验 APK 的 [lib 目录架构](https://developer.android.com/ndk/guides/abis)、应用标识、签名指纹和 SHA-256。检查签名与本机既有测试包一致，冲突时换干净测试设备，保留有待确认记录的旧安装。
- [x] 区分 Expo Go、专用原生开发包和签名演示包。在 [入口](../mobile/src/app/index.tsx)、[服务探测](../mobile/src/app/status.tsx)与 [原生插件](../mobile/plugins/withDemo.js) 中使用同一份构建配置。只有包含 SQLCipher、测试证书和隔离服务配置的自定义开发包才开放联调入口。Expo Go 继续仅提供示例和公开探针。签名包必须在关闭 Metro 后工作。

- [ ] 连接已授权 ARM64 手机后安装，按 A01、A04、A08 核对 HTTPS、单次签批与重启恢复。

在同一终端沿用上面选定的手机。用模拟器时改选目标并把 `$abi` 设为 `x86_64`。ADB 用 [设备编号](https://developer.android.com/tools/adb) 指定安装目标。

```powershell
$abi = 'arm64-v8a'
if ($abi -notin $abis) { throw '目标设备不支持所选架构' }
pwsh -NoProfile -File ./scripts/Build-AndroidDemo.ps1 -Abi $abi
if ($LASTEXITCODE) { throw '构建失败' }
$apk = (Get-Item -LiteralPath ".local-backups/android/Flowline-demo-$abi.apk").FullName
apksigner.bat verify --verbose --print-certs $apk
if ($LASTEXITCODE) { throw '验签失败' }
Get-FileHash -Algorithm SHA256 -LiteralPath $apk
$zip = [System.IO.Compression.ZipFile]::OpenRead($apk)
try {
    $found = @($zip.Entries | Where-Object FullName -Match '^lib/[^/]+/.+\.so$' |
        ForEach-Object { $_.FullName.Split('/')[1] } | Sort-Object -Unique)
    if ($found.Count -ne 1 -or $found[0] -ne $abi) { throw 'APK 原生库架构不符' }
} finally {
    $zip.Dispose()
}
adb -s $device install -r $apk
if ($LASTEXITCODE) { throw '安装失败' }
adb -s $device reverse tcp:5189 tcp:5189
if ($LASTEXITCODE) { throw '端口转发失败' }
adb -s $device shell am start -n com.flowline.mobile.demo/com.flowline.mobile.MainActivity
```

演示结束只移除本次新建的 5189 映射。保留两份包和构建摘要。无法真机安装时保留已验签的模拟器演示包，标注设备限制，不把模拟器结果记为真机通过。

## 3. 统一双端业务规则

2026-12-18 完成双端共享规则迁移。C01、C02 在本地通过，Web 和 Android 模拟器复核六笔隔离申请，合计七条签批。ARM64 硬件验证仍按第二阶段单列。

- [x] [契约同步脚本](../frontend/scripts/sync-contract.mjs) 只管理共享包的 [generated](../packages/flowline-core/src/generated/)。导出 `@flowline/core/contract` 和样例入口，双端读写版本均来自 Go。CI 使用通配符运行所有移动端测试。
- [x] [整数分计算](../packages/flowline-core/src/money.ts) 统一金额范围、单价与数量上限、小计和两位小数。Web 表单保留输入文本解析，两端分别处理空值文案与货币符号。
- [x] [审批命令与业务回执](../packages/flowline-core/src/decision.ts) 校验原任务、申请、决定、完成时间、修订及状态。旧回执未提供修订时按原修订加一确定下限。操作查询先核对原编号、契约和动作。版本不支持时保留记录，提示人工核对。
- [x] [固定样例](../packages/flowline-core/cases.ts) 由 [Web](../frontend/src/features/approvals/decision/parity.test.ts) 和 [Android](../mobile/tests/parity.test.mjs) 各自调用真实适配入口。存储、页面反馈和缓存刷新保持分端实现。

## 4. 先量真机，再决定是否重构列表

[已有低负载对照](mobile-performance.md#低负载验收)里，模拟器候选包和原生对照的总卡顿率分别为 73.71% 和 74.07%。两者很接近。此前的已办进入时间改善不能代表持续滑动流畅度。

- [ ] 基线使用阶段 3 完成后的签名包。固定同一手机、刷新率、电源模式、温度范围、系统版本、服务端数据、分页大小和签名类型。沿用 0 条待办、17 条已办、每页 10 条的场景。先测原生设置页作为环境对照。
- [ ] 每轮强停后冷启动，记录工作台首条可见时间，进入已办、返回后重访、连续滑动两次、翻第二页、打开同单详情返回。滑动坐标按设备尺寸等比调整。预热后按 A、B、B、A 顺序各做 5 轮，共 20 轮。记录每轮卡顿帧、总帧、P95 帧耗时、请求数和内存。用 [Android 帧分析](https://developer.android.com/topic/performance/vitals/render) 与 Perfetto 分辨 JS、UI 绘制和系统合成耗时。
- [ ] 仅在问题可复现时做一个变量的对照。重复请求先查 [taskPage](../mobile/src/features/taskPage.ts) 的键与失效条件，重复渲染先查 [Inbox](../mobile/src/components/Inbox.tsx) 和父组件状态。只有证据指向视图数量时才做虚拟列表实验。若原生对照也异常，固定设备条件重测，不据此决定换库。
- [ ] **建议采用的取舍标准**。功能回归为零，两轮对照的主要指标改善方向一致。若目标为滚动，轮卡顿率中位数相对下降至少 10%，P95 帧耗时、首屏中位耗时和 PSS 中位值各自恶化不超过 5%。基线为零时只要求保持零。这是本轮保留改动的建议条件，不是行业标准。未达标则保留基线，记录原因。不得将相对改善写成稳定 60 FPS。

## 5. 自动检查与交付

### 自动化测试与 CI

2026-12-18 更新。I01 和 I02 已在本地验证，[远端 Actions 全部通过](https://github.com/ddj666/flowline-showcase/actions/workflows/ci.yml)。[复验命令](development.md#双端会话迁移和原生编译)与发布演示分开执行。

- [x] [检查范围](../.github/scripts/check-scope.sh) 与[路径选择回归](../.github/scripts/test-scope.py) 覆盖 Android 构建入口、共享包、Go 契约与会话。移动测试自动发现，汇总检查选中任务是否成功。
- [x] [原生编译](../.github/scripts/check-android.ps1) 使用一次性公证书，核对未签名 APK，签名与真机验证留在本机。
- [x] [双端会话测试](../backend/internal/integrationtest/session_channels_test.go) 复用隔离 MySQL 和 Redis，覆盖双向刷新及退出隔离。
- [x] [迁移测试](../backend/internal/integrationtest/schema8_test.go) 覆盖新装、历史会话、副本升级、中断续跑、错误定义、目标和版本。实际部署仍需验证自己的备份可还原。

### 发布候选回归

从仓库根目录运行。先复跑基线，再按下列步骤核对契约和构建。共享包迁移完成后仍保留相同的检查入口。任何一步失败都先记录并修复，再继续下一项。

```powershell
node ./frontend/scripts/sync-contract.mjs --backend ./backend --check
pnpm --dir frontend lint
pnpm --dir frontend format:check
pnpm --dir frontend test:run
pnpm --dir frontend build:checked
pnpm --dir mobile export:android
```

隔离集成检查要求 Windows 的 MySQL 命令行与服务程序、Docker、Go 和 PowerShell 7 就绪，详见[测试与检查](development.md#测试与检查)。Web 页面或交互受影响时，在构建完成后追加 `pwsh -NoProfile -File ./frontend/e2e/Run-Local.ps1`。

```powershell
Push-Location backend
try {
    go test -count=1 ./internal/operation/... ./internal/procurement/approval/...
    if ($LASTEXITCODE) { throw '审批或恢复单测失败' }
    foreach ($scenario in 'approval','rejection','recovery','contract','sessions','schema8') {
        pwsh -NoProfile -File ./scripts/Test-Integration.ps1 -Scenario $scenario
        if ($LASTEXITCODE) { throw "场景失败 $scenario" }
    }
} finally {
    Pop-Location
}
```

### 最终交付清单

- [ ] 从包含全部新文件的独立检出冻结安装并重建，记录提交号、包名、构建类型、签名指纹、APK 哈希、机型和日期。保留上一份验证过的包，切换版本前先处理未决操作。
- [ ] 用最终候选包在模拟器执行 A14，在手机复验 A01、A04、A05、A07、A08、A10、A11、A12。另以第二审批人复核 A06，以申请人核对 B02，流程管理员在 Web 核对发布版本与签批记录。最后核对 A13 和专项用例结果。
- [ ] 更新 README、AGENTS、开发指南、接口契约说明和逐文件职责。标明各构建实际入口与已验证平台，附脱敏截图、结构图、启动方法、已知限制和[性能数据](mobile-performance.md)。只修改涉及本轮的内容。
- [ ] 按[两分钟演示脚本](mobile-acceptance.md#两分钟演示脚本)录制正常路径与丢响应恢复。用同一个申请号串联 Web 和手机，展示一次有效签批及原操作查询。面试现场准备离线视频，只有连上本机服务才演示真实写入。
- [ ] 简历只使用可复现证据。跨端复用列共享模块和双端测试。可靠性列失效请求、限流和恢复场景。性能列机型、样本量、基线和优化值。未完成的真机、推送和性能目标不写成成果。

**出现以下情况时暂停交付**

发现跨账号数据残留、同任务重复生效、错误回执被当成成功、未决记录丢失、错误签名、凭证进入包或日志、数据库升级无法验证时，先隔离问题版本并复验。仅性能收益不足时撤下候选优化，使用已通过功能回归的基线包。
