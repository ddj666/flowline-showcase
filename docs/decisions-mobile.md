# Flowline 移动审批端实施方案

2026-12-17 更新。为降低本地构建和认证延期风险，将加密验证提前到首周，明确跨端会话隔离和第六周缓冲。本文供开发者安排 Windows 本地开发、Android 模拟器调试与验收和求职演示。实际结果以本机验收记录为准。

## 1. 做到什么程度可以投简历

用同一笔采购单完成一段两分钟的演示。申请人在 Web 提交，主管在手机查看金额、明细和签批记录，确认通过。即使手机没收到响应，重启后也能查到原审批结果。申请人回到 Web 重读详情，只看到一条主管签批记录。

| 版本 | 必须交付 | 完成依据 |
| --- | --- | --- |
| 第 1 周技术验证 | 签名 APK 关闭 Metro 后通过 ADB 反向转发访问 HTTPS，重启后可解密测试记录 | [E01 至 E03、A01](mobile-acceptance.md) |
| 第 2 周只读版 | 手机登录、冷启动、退出、并发续期，主管能读取 Web 新提交的本人待办 | A02、A03 和 A04 的只读步骤 |
| 第 3 周基本版 | 真实登录、待办和已办、申请详情、确认通过和驳回、保存待确认操作、手动查询、退出 | A02 至 A07、A10，完成一次跨端录屏 |
| 第 4 周异常恢复 | 原操作补查和终结、账号隔离、站内消息 | A08 至 A12 |
| 第 5 周简历版 | 工作台、签名 APK、双端回归记录、脱敏演示视频 | E01 至 E03、A01 至 A14，按实际完成范围填写简历 |
| 有余量再做 | Android 本地提醒及冷启动跳转、本人申请只读列表、列表性能对比 | 分别通过 B01 至 B03 后再写入成果 |

首版由 Web 承担采购录入、流程发布和组织统计。手机处理审批，流程管理员继续在 Web 管理流程。有审批资格的管理员在手机上仅按本人任务权限处理。暂缓移动新建采购、拍照附件、离线自动提交、厂商远程推送、公网部署、iOS 和上架。现有[路由](../backend/internal/router/router.go)没有附件上传入口，拍照需要另行设计存储、下载权限和清理策略。

**成本假设**　使用现有电脑、Android Emulator 和本机服务，计划不新增付费服务。首次安装需下载 Android SDK、Gradle、Maven 与 npm 依赖。演示时保留电脑服务和 ADB 转发。APK 自带界面代码，发给远程面试官也无法单独访问本机数据，远程展示用脱敏视频。

## 2. 技术选型与成本

| 选择 | A · Expo 本地构建，推荐 | B · React Native Community CLI |
| --- | --- | --- |
| 实施方式 | [Expo](https://github.com/expo/expo) + Expo Router + TypeScript，按需生成 Android 工程，参考[官方示例](https://github.com/expo/examples) | 从[社区模板](https://github.com/react-native-community/template)开始，自行配置导航、存储、通知与 Gradle |
| 开发维护 | 中等。用配置插件固化演示证书和签名配置，原生依赖变化后重建 | 较高。直接维护 Android 工程、原生依赖和版本升级差异 |
| Windows 调试 | 可在 Windows [本地构建](https://docs.expo.dev/develop/development-builds/create-a-build/)，不依赖云打包或 Google 推送 | 同样可本地构建，适合需要大量修改原生工程时 |
| 自管内容与风险 | 管好演示证书、签名密钥和 SDK 版本。只手改生成文件会在重新生成时丢失 | 同样要管密钥，另需承担原生 SDK 集成与升级成本 |

选择 A。首版最重要的是把真实审批和异常恢复跑通。只有后续目标厂商 SDK 无法通过 Expo 配置插件稳定集成时，再考虑长期维护原生工程。先用开发构建调试，最终用独立签名的演示包验收。采用 [Expo SQLite 的 SQLCipher 加密](https://docs.expo.dev/versions/latest/sdk/sqlite/#sqlcipher)后需要重新编译原生应用，不能靠 Expo Go 完成验证。

服务端数据沿用 [TanStack Query](https://github.com/TanStack/query)，请求沿用 Axios。页面用 React Native 内置组件、StyleSheet 和 FlatList。简单弹窗和筛选用组件状态，跨页会话可沿用 Zustand。先不引入额外 UI 库和动画库。

下图中虚线表示代码依赖，实线表示运行时通信。共享包随两个客户端分别打包，无须启动额外服务。

```mermaid
flowchart TB
  Web["Web 申请与管理"] -.-> Core["共享 TypeScript 包<br/>契约、校验、回执解析"]
  App["Android 审批端"] -.-> Core
  App --> Local["手机本地<br/>SecureStore 与加密恢复表"]
  App -->|ADB 反向转发 HTTPS| Proxy["电脑 Vite 代理"]
  Web -->|HTTPS| Proxy
  Proxy --> Go["Go API<br/>会话、任务、审批、操作查询"]
  Go --> DB["MySQL"]
  Go --> Redis["Redis"]
  DB -->|待发布事件| Publisher["通知发布"]
  Publisher --> MQ["RabbitMQ"]
  MQ --> Consumer["通知消费"]
  Consumer -->|站内通知| DB
```

## 3. 五周工作清单

每周 5 天、每天 3 至 4 小时，五周可用 75 至 100 小时。工作量初估 87 至 125 小时，第六周可补 15 至 20 小时，仍可能超出预算。每周按已通过的场景重估。优先保住登录、真实审批、加密恢复和签名包。进度落后先取消 B 组，再推迟工作台和消息页。未完成 A12 时演示从待办进入，交付标为基本版。权限、数据一致性和模拟器回归不能省略。

| 时间 | 开发任务 | 当天或阶段结束时能看见的结果 |
| --- | --- | --- |
| D1 | 准备 Android Studio、SDK Platform Tools、适配所选 Expo SDK 的 JDK。安装稳定版 Emulator 和 AOSP 镜像，创建虚拟设备并核对硬件加速。准备隔离服务和证书 | ADB 识别已启动的模拟器，Web 可登录，确认一条首步分给主管的已发布流程 |
| D2 | 在仓库根配置 pnpm 工作区，保留 Web 路径。用 Expo 默认模板创建 `mobile/`，固定依赖，清掉示例路由 | 手机显示 Flowline 启动页。旧 Web 构建和本地启动仍可用 |
| D3 | 配置 ADB 转发、演示证书与服务探测 | 手机读到真实健康状态，能区分接口离线和依赖未就绪 |
| D4 至 D5 | 验证 SecureStore、SQLCipher 和备份规则，构建并验签演示 APK | 关闭 Metro 后仍能打开，重启读回测试记录，错密钥无法读取。完成 E03 和 A01 |
| D6 至 D7 | Go 增加会话来源、移动接口和交叉凭证测试 | 两端各自可刷新、退出。跨端误用被拒绝且原会话仍有效 |
| D8 至 D9 | 手机登录、凭证保管、并发续期、冷启动和退出 | 网络断开、密码错误、登录过期能分别处理。轮换结果不明要求重新登录 |
| D10 | 建共享包，接真实任务分页 | 主管能看到 Web 新提交的本人待办，申请号和金额相符 |
| D11 至 D12 | 接详情，抽取审批意见和回执校验，用已验证的加密库建立恢复表和任务互斥 | 核对流程与人员。相同输入在两端判定一致，无法保存恢复记录时不发送审批 |
| D13 至 D15 | 接入确认弹窗、写入和原操作查询，刷新详情、任务和摘要，验证两级审批、驳回和并发 | 可录制第一版完整演示，结果不明时能手动查询 |
| D16 至 D18 | 实现重启与回前台补查、用户确认终结、清理失败重试、账号隔离 | 注入响应丢失后杀进程，再次进入能恢复。迟到的旧请求不会重复签批 |
| D19 至 D20 | 消息列表、未读数、已读和目标页校验 | 从真实站内通知进入任务，审批后回到原列表。旧通知只能查看当前状态 |
| D21 至 D22 | 工作台、摘要跳转、模拟器体验修正，复验前四周失败项 | 冻结演示范围，确认工作台读失败时仍能查询待确认操作 |
| D23 至 D25 | 隔离回归、重建签名 APK、验签、重装验证、录屏、整理 README 和简历 | 有可重复执行的演示说明、安装包校验值、验收表和 2 至 3 分钟视频 |
| D26 至 D30，按需 | 修复延期项，重跑受影响的验收，重新验签、录屏和核对交付版本 | 按通过的场景交付，不在缓冲周增加功能 |

## 4. 第一个里程碑如何落地

### 4.1 Windows 与 Android 模拟器

Windows 上先核对 Node、pnpm、Go 和 JDK。按 [Expo 的 Windows 环境指南](https://docs.expo.dev/get-started/set-up-your-environment/)准备 Android Studio、SDK Command-line Tools 和 Platform-Tools。优先用项目终端配置 JDK 17 与 ANDROID_HOME，保留其他项目的 Java 设置。按生成工程的 compileSdk、Build Tools、NDK 和 CMake 版本安装对应组件。Expo 58 和 React Native 0.88.2 模板的准备基线为 SDK Platform 37.0、Build Tools 37.0.0、NDK 27.1.12297006 和 CMake 3.30.5。生成工程后再用 Gradle Wrapper 核对。由使用者阅读并接受 SDK 许可。

日常使用 Pixel 7 虚拟设备 `Flowline_API_36`，系统为 Android 16（API 36）AOSP x86_64，不依赖 Google Play。运行镜像与编译平台分开选择。检查 [Windows 模拟器加速](https://developer.android.com/studio/run/emulator-acceleration)，加速不可用时核对 BIOS 虚拟化和 Windows Hypervisor Platform。启用 Windows 功能可能需要重启。首次只在同名设备不存在时运行创建命令，不覆盖已有数据。

```powershell
# PowerShell 7，仓库根目录。只影响当前终端
./scripts/Use-Android.ps1
emulator -accel-check
emulator -list-avds
# 仅首次创建
if ('Flowline_API_36' -notin @(emulator -list-avds)) {
    'no' | avdmanager create avd -n Flowline_API_36 -k 'system-images;android-36;default;x86_64' -d pixel_7
}
# 设备未运行时启动，也可使用 Android Studio 的 Device Manager
Start-Process emulator.exe -ArgumentList '-avd','Flowline_API_36','-no-metrics'
```

[终端脚本](../scripts/Use-Android.ps1)默认查找用户目录下的 Android SDK 和 Flowline 专用 JDK 17，也可传 `-Sdk`、`-Jdk` 和 `-BuildTools`。每次开新终端重新执行。使用便携版时可从 `%LOCALAPPDATA%\Flowline\android-studio\bin\studio64.exe` 打开 Android Studio，选择脚本输出的 SDK 目录。不要用另起的 pwsh 子进程给父终端配置环境。

以[开发指南](development.md)中的独立环境为准。隔离 MySQL、Redis、RabbitMQ 和演示账号。不要对日常数据库运行初始化或重置。下面命令供实施时使用，示例假设独立环境使用默认 HTTPS 端口 5189。端口变化要同步调整转发和 App 的 API 地址。

```powershell
# 等模拟器启动后，在同一终端检查服务与设备
Get-Command node,pnpm,java,adb
pwsh -NoProfile -File ./scripts/Local.ps1 Status
adb devices -l
$device = 'emulator-5554' # 按上一步实际输出修改
adb -s $device emu avd name
adb -s $device shell getprop sys.boot_completed # 预期为 1

# 电脑已启动受信任的 HTTPS 前端和后端后执行
adb -s $device reverse tcp:5189 tcp:5189
adb -s $device reverse --list
# A01 模拟断连时只移除本项目映射，再执行上一条转发命令恢复
# adb -s $device reverse --remove tcp:5189
```

手机请求 `https://localhost:5189/api/health`，再检查 `/api/ready` 和 `/api/status/redis`。利用 [ADB 反向转发](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)和[现有 Vite 代理](../frontend/vite.config.ts)访问 Go。数据库和消息中间件保留回环监听。只在开发模式需要 Metro 时另转发 8081。模拟器重启后重新核对映射。反向转发使客户端继续使用证书中的 localhost 域名。移除映射后冷启动可模拟新连接不可达，A08 仍需在代理端按时机丢弃响应。

按 [Android 网络安全配置](https://developer.android.com/privacy-and-security/security-config)为本地演示变体限定 `localhost` 的信任锚，只引入专用演示 CA 的**公证书**，服务证书必须匹配 localhost。私钥留在电脑。不要关闭 TLS 校验或信任所有用户证书。仅用 debug-overrides 无法覆盖非调试演示包，D5 必须验证签名包。若 Vite 能在电脑访问而手机报错，依次核对模拟器启动状态、映射、服务监听、证书域名和 APK 内信任配置。

### 4.2 工作区和构建

2026-12-17 更新。按 [Expo 工作区指南](https://docs.expo.dev/guides/monorepos/)使用[根包](../package.json)固定 pnpm 和统一锁文件。[工作区](../pnpm-workspace.yaml)包含 `frontend`、`mobile` 和 `packages/flowline-core`。Go 保持独立。移动端采用 Expo 58、React Native 0.88.2 和 Expo Router，入口为 [src/app](../mobile/src/app)。使用 Metro 默认工作区解析。

**首屏流程与页面意图**　访客打开[欢迎页](../mobile/src/app/index.tsx)，点击“查看示例申请”进入[只读详情](../mobile/src/app/example.tsx)，核对虚构的采购明细、合计和审批进度。顶部返回或 Android 返回键均回到欢迎页。两页不读取登录态、不访问业务服务。加载失败先查 Metro 8081 与 ADB 转发，重新打开预览。访客从首页右上角进入服务状态页，自动检查三项服务，异常时可重新检查，返回欢迎页无需登录。Expo Go 使用开发代理，独立包仍需验证 HTTPS。

```powershell
# 根目录。先启动模拟器，预览时保持 Metro 运行
pnpm install --frozen-lockfile
./scripts/Use-Android.ps1
pnpm android
```

2026-12-18 更新。按[开发指南](development.md)使用 -Development 生成原生工程并安装 com.flowline.mobile.dev 调试包。开发者从欢迎页进入加密存储验证页，查看 SQLCipher 版本、随机测试记录和错密钥检查结果。失败时保留原库，可返回重试。此入口仅供原生开发包使用，依赖 Metro。演示包和自定义证书单独验收。

2026-12-17 更新。保留 debug，新增 demoRelease 构建类型，应用 ID 为 com.flowline.mobile.demo。只在演示包中引入本地 CA，禁用明文传输。Gradle 生成未签名中间产物，使用[独立脚本](../scripts/Build-AndroidDemo.ps1)完成签名、验签和哈希计算。签名材料不完整时中止。按[开发指南](development.md)从根目录运行。

```powershell
pwsh -NoProfile -File ./scripts/Build-AndroidDemo.ps1
if ($LASTEXITCODE) { throw '演示包构建失败' }
adb -s $device install -r .local-backups/android/Flowline-demo-x86_64.apk
```
以实际 [Gradle 产物](https://developer.android.com/build/building-cmdline)路径为准，核对 [签名证书指纹](https://developer.android.com/tools/apksigner)。原生配置变化后重新生成并编译。不得将签名私钥、密码或后端环境文件放入应用资源。

### 4.3 首周加密验证

在 Expo 配置插件中启用 `expo-sqlite` 的 `useSQLCipher`，重新生成并编译 Android 工程。只用虚构测试记录，业务恢复表留到第三周。首次创建独立测试库时由系统安全随机源生成密钥，存入 SecureStore。先查 `PRAGMA cipher_version`，再设置密钥并实际读取表。关闭连接、杀进程后重新打开，验证数据一致。另用新连接和错误密钥读取测试库，要求读取失败。单独执行 `PRAGMA key` 不能证明已加密。

按[Android 备份规则](https://developer.android.com/identity/data/autobackup)核对实际文件路径，云备份和设备迁移均排除恢复库及其日志文件，保留 [SecureStore 备份排除](https://docs.expo.dev/versions/latest/sdk/securestore/#android-auto-backup)。已有库缺密钥或无法解密时保留原文件，阻止新审批，提示重新认证并核对服务端任务与签批。禁止自动建空库覆盖或退回明文。重启恢复仅承诺同一安装、密钥可用的情况。卸载或换机后不能承诺找回本地操作编号。

### 4.4 目录和共享边界

| 计划路径 | 责任 |
| --- | --- |
| `mobile/src/app/` | 路由和登录守卫。与模板统一，只留一套路由目录 |
| `mobile/src/features/` | session、dashboard、approvals、notifications、recovery 各自维护页面和交互 |
| `mobile/src/platform/` | 手机凭证、加密数据库、AppState、网络探测、通知点击和 HTTP 实例 |
| `packages/flowline-core/src/` | 单个共享包，按 contract、tasks、decision、operations 分目录。共享类型、解析、校验、请求构造和纯状态判断。金额转换等两端确实共用时再增加 format |
| `frontend/` | 保留 Web 页面、浏览器会话、IndexedDB 和路由。逐个切换到共享函数 |
| `backend/internal/account/`、`router/` | 移动会话 HTTP 适配和路由。审批事务、回执和站内通知继续共用 |

先从[审批 API](../frontend/src/features/approvals/decision/api.ts)提取意见规范化、请求构造、回执解析，再提取[任务摘要](../frontend/src/shared/adapters/task-summary.ts)和[操作结果映射](../frontend/src/shared/recovery/api.ts)。共享请求函数接收两端注入的 HTTP 方法。共享包不得引用 `window`、`@/`、React、Axios 实例或平台存储。两端都通过 `workspace:*` 消费，同一组输入样例跑两端测试。

现有 [Go 契约导出脚本](../frontend/scripts/sync-contract.mjs)生成常量、枚举和样例，没有覆盖所有响应类型。把唯一生成目录迁入共享包的独立 `generated/`，手写解析器放在旁边。保留脚本检查入口，迁移旧导入和样例路径。脚本写入时会清理生成目录内的额外文件。不要把手写源码放入该目录。

工作区改造同步检查 [CI](../.github/workflows/ci.yml)、[变更范围](../.github/scripts/check-scope.sh)、[本地脚本](../scripts/Local.ps1)里 Vite 路径和 Web 构建检查。根目录冻结安装，增加共享包与移动端类型检查和单测。改共享包触发双端及契约检查。保留 Web 的 `pnpm --dir frontend` 用法。实现时同步项目入口、开发指南和逐文件职责。

## 5. 页面意图与接口

2026-12-17 优化加载和失败体验。工作台、审批与消息列表首次加载显示进度，已有数据刷新失败时标注旧结果并提供重试。计数不可用时隐藏角标，工作台不以零代替。审批详情失败时隐藏过时的申请状态，已确认结果与重试入口分开展示，重试只读取详情。消息定时同步不触发下拉动画，翻页后回到列表顶部。

2026-12-17 更新移动导航与摘要。登录后默认工作台，按会话重新创建页面。审批人通过摘要进入待办或已办，点击卡片查看详情。没有待办时展示最近已办。申请人可查看本人申请、审批中和草稿，草稿继续在 Web 编辑。本人申请详情只读。底部“我的”显示当前身份、退出和服务状态。系统返回先关闭详情，再从其他主页面或申请列表回工作台。工作台摘要和加密待确认记录分开读取。

下表路径统一省略 `/api`。四个底部入口为工作台、审批、消息、我的。按资格隐藏无权入口，待确认记录从工作台和对应详情均可进入。所有列表区分首次加载、空数据、读失败和刷新失败。

| 页面与角色 | 请求与操作 | 成功去向和异常 |
| --- | --- | --- |
| 登录、我的，全部用户 | 新增移动会话接口，复用 `GET /session` 读取身份 | 恢复或登录后进入工作台，退出清栈。无权限时回有权页面 |
| 工作台，登录用户 | `GET /dashboard`、`GET /applications?scope=mine`、本地待确认记录 | 摘要跳转到对应列表。摘要失败不阻断原操作查询 |
| 审批中心，审批人 | `GET /tasks?tab=todo&page=1&pageSize=10`，已办用 `done` | 卡片显示申请号、金额、申请人和节点。翻页按 taskId 去重，保留筛选和返回位置 |
| 采购详情，获授权用户 | `GET /applications/:applicationId`，从详情匹配 taskId | 展示采购行、总金额、当前审批人、名单和签批记录。已处理只读，读取失败不开放操作 |
| 确认审批，当前审批人 | `POST /tasks/:taskId/decision` | 显示本人决定及申请最新状态，返回刷新后的列表。结果不明进入待确认 |
| 待确认，本人本环境 | `GET /operations/:operationId`，显式终结用 `POST /operations/:operationId/finalize` | 查原结果、重试读取或清理。无权时不展示旧数据 |
| 消息，通知接收人 | `GET /notifications`、`GET /notifications/unread-count`、`POST /notifications/:id/read` | 任务通知带 taskId 到详情，结果通知看申请。标记失败可重试，不能影响审批结果 |
| 我的申请，申请人，选做 | `GET /applications?scope=mine&page=1&pageSize=10` | 查看个人进度，草稿提示回 Web 继续 |

### 5.1 移动会话接口

现有 [Web 会话](../backend/internal/account/http.go)写入校验 Origin，刷新凭证由 HttpOnly Cookie 传递。[SessionTokens](../backend/internal/account/auth/refresh.go) 已将刷新凭证排除在普通 JSON 之外。保持原约束，在 Go 单独定义移动响应类型，不改通用序列化标签。

| POST 路径 | 输入 | 输出 |
| --- | --- | --- |
| `/api/mobile/session/login` | JSON 中的 account、password | 现有登录响应字段，加 refreshToken |
| `/api/mobile/session/:sessionId/refresh` | JSON 中的 refreshToken | 轮换后的同结构响应 |
| `/api/mobile/session/:sessionId/logout` | 当前访问凭证和显式刷新凭证 | 成功返回 204，失败说明服务端注销尚未确认 |

服务端按登录路由写入会话来源 `web` 或 `android`，不采信客户端声明。[SessionRecord](../backend/internal/model/auth_models.go) 的 channel 对应 schema8。按[迁移说明](../backend/db/migrations/README.md)为既有会话回填 web，新建会话显式赋值。刷新和退出都在服务端查验来源，必须在轮换、重用检测或撤销之前拒绝跨入口凭证，使用访问令牌退出时也要校验。来源不匹配不得消耗或撤销原会话。业务接口继续共用 Bearer 鉴权与任务权限判断。

复用现有登录校验、限流、并发额度、刷新轮换、撤销和会话期限。移动入口只认显式凭证，不读取或写入浏览器刷新 Cookie，限制 JSON 字段及大小，响应禁止缓存。两端都不记录密码、令牌或完整请求体。移动端使用 [SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/) 存会话编号与刷新凭证，短期访问令牌仅在内存。密码不落盘。

2026-12-17 更新。签名演示包在首页冷启动时通过 SecureStore 中的刷新凭证访问移动刷新接口，成功后展示姓名、部门和角色。密码不落盘，访问凭证只保留在内存。恢复失败要求重新登录。共用解析见 [@flowline/core](../packages/flowline-core/src/session.ts)。

2026-12-17 更新。审批人登录后在首页查看本人待办，单页 10 条，按页浏览。下拉并行读取当前页和未读数。列表失败可点击重试，已有结果标明刷新失败。无审批资格的账号仅保留消息入口，不请求审批任务。退出后重新登录切换账号，重新读取对应账号数据。从卡片进入申请详情，当前处理人可确认通过或驳回。

A03 待办与未读数请求携带 Bearer 和 `X-Environment-Generation`，检查 `X-Flowline-Read-Revision`。同一登录轮次的并发过期请求共用一次刷新。只有明确的 `401 ACCESS_TOKEN_EXPIRED` 才在续期后重放一次，继续使用同一读取地址。轮换前保存进行中标志，响应丢失或新凭证保存失败时重新登录，避免反复使用旧凭证。退出、换账号、环境重置时取消查询、清空缓存并丢弃迟到响应。查询键包含会话、环境、用户和资源。退出等待已经开始的轮换完成后再撤销最新凭证。后续审批写入按用户和环境隔离待确认记录。

### 5.2 一次审批的处理顺序

2026-12-17 更新移动审批进度。审批人从待办进入详情，确认通过或驳回，已办可回看。结果不明时保留加密记录。2026-12-17 接入弱网自动恢复。会话恢复后读取同环境同用户的记录，前台查询原操作，手动查询共用同一请求。自动恢复不提交审批、不终结操作。

1. 从详情确认申请仍在审批中，任务为本人待办，账号有审批资格且不是申请人。路径中的 taskId 仅定位任务。服务端在事务内最终复核。金额以分为单位，显示时转换。完整名单取提交快照，当前审批人取活动步骤。
2. 弹窗冻结申请、任务、身份、环境、修订和决定。通过可不填意见，驳回必填。去除首尾空白后按 Unicode 码点计数，最多 500，拒绝空字符。重新读到变化时先让用户重新确认。
3. 按用户、环境和任务互斥。用 `expo-crypto` 生成 UUID。发送前将 operationId、契约版本、任务、申请、修订、原始规范化命令和时间写入加密恢复表。唯一约束阻止同任务并发创建未结束记录。密钥放 SecureStore，打开数据库时检查 `PRAGMA cipher_version` 和密钥可用性。持久化失败就阻止写入，不能退回明文。
4. [审批接口](../backend/internal/procurement/approval/http.go)只接收以下字段。示例值使用占位符。修订和申请编号留在本地做回执校验。

```json
{
  "operationId": "<本次确认生成的 UUID>",
  "result": "rejected",
  "opinion": "请补充设备采购用途"
}
```

5. 通过用 `approved`。收到成功回执核对任务、申请、决定、时间、操作状态和申请修订。若下一步已激活，应显示“本步已通过，等待下一位审批人”。禁用审批请求的自动重试和离线排队。响应丢失或回执不匹配，保留原记录，只查原编号。
6. 重启、切回前台、服务恢复或手动点击时，在身份确认后合并同一编号的查询。前台首次立即查询，失败后按 2、5、15 秒补查三次。若服务健康，停止定时查询，保留手动入口。若健康检查也失败，前台每 15 秒探测一次，恢复后再查原操作。进入后台取消定时任务与在途查询。ADB 通路以实际 API 响应为准。查询失败不代表审批失败。

直接写入的异常按[现有协议](../frontend/src/shared/recovery/protocol.ts)分类。只有匹配原编号且符合协议的明确未登记响应才按未执行处理。操作冲突、缺少权限或状态无法验证时保留记录。下表仅列查询接口的五种状态。

| [原操作状态](technical-design.md#6-写入恢复) | 手机行为 |
| --- | --- |
| `unknown` 或 `pending` | 保留记录，阻止对该任务再次提交。允许查询，绝不按超时自动认定失败 |
| `succeeded` | 验证编号、契约、动作和业务回执，刷新详情、两类任务和工作台。刷新失败只重试读取，清理失败只重试清理 |
| `rejected` | 显示操作被拒绝的原因，重读任务后决定是否可重新操作。审批人主动驳回的成功回执是 `succeeded` 且业务结果为 `rejected` |
| `finalized` | 停止等待，重读详情，仍可处理才允许用户重新确认 |

2026-12-17 补充安全终结。查到同编号的 unknown 或契约一致的 pending 后，详情页显示“终结原操作”。可选择“继续等待”保留记录。明确提示旧请求永久失效且不能撤销既有审批，经用户再次确认后按[终结接口](../backend/internal/operation/http.go)发送 `confirmed: true`、原 contractVersion 和原 command。command 包含 `decideTask`、`POST`、模板路径 `/api/tasks/{taskId}/decision`、targetId、result 和规范化 opinion。终结可能返回先前已成功的结果，按真实回执处理。不得用删除本地记录代替终结。终结与查询互斥，终结响应不明时仅补查原编号。收到匹配的 finalized 后刷新详情，任务仍归本人且允许处理时才恢复审批入口。重新审批必须再次确认，使用新操作编号。

### 5.3 通知如何在大陆 Android 上演示

2026-12-17 接入站内消息。登录后从底部“消息”或工作台未读摘要进入，每页 10 条，可筛选未读。通知只提供事件与标识，详情单号、金额和操作权限以实时申请数据为准。打开未读消息时独立标记已读，也可单独标记，失败可重试。已读状态和数量通过服务端重新读取，未读数量不随本地点击直接扣减。任务消息需匹配本人的审批任务，已结束任务与申请人的结果消息只读。

第一个版本沿用[站内通知链路](technical-design.md#7-通知交付)。手机前台每 30 秒读未读数，回前台或手动刷新时立即补查。打开消息页直接读分页结果中的未读数。任务消息用 applicationId 与 taskId 跳转，登录后重新校验权限。关闭页面时停止列表轮询，进入后台停止全部轮询。

选做 [Android 本地通知](https://docs.expo.dev/versions/latest/sdk/notifications/)。用户授权后，前台同步发现新通知时按通知编号去重，系统栏只显示通用提示。点击后等会话恢复，验证账号和目标，再进入详情。应用关闭时，之前已展示的通知可作为冷启动入口。应用关闭期间新产生的任务要等再次同步才可见。

[FCM 对 Android 设备有 Google Play 环境要求](https://firebase.google.com/docs/cloud-messaging/android/get-started)。当前设备支持情况未确认。若以后确需进程关闭时收到新任务，先确认手机品牌、系统、厂商通道和服务端联网条件，再设计设备绑定、退出解绑、服务端投递和到达率验证。首版不承诺远程送达。

## 6. 交付与简历

按[Android 验收清单](mobile-acceptance.md)留证。交付签名 APK、SHA-256、启动与转发说明、脱敏视频和一张明确区分 Web、手机、共享包及 Go 的架构图。保留构建版本、模拟器型号与镜像版本和失败场景复验记录。简历项目名可用 **Flowline 采购审批平台 · Web 与 Android**。

以下写法仅在对应功能实测后使用。

- 用 React Native、Expo 和 TypeScript 开发 Android 审批端，接入 Go API，实现 Web 提交、手机审批、申请人查看结果的跨端流程。
- 在 pnpm 工作区抽取任务解析、审批意见校验和回执处理，Web 与 Android 共享业务规则，分别适配浏览器会话和原生凭证存储。
- 针对审批已落库但响应丢失的场景，按操作编号加密保存待确认记录，重启后查询原回执，验证连续点击和跨端并发下同一任务只产生一条签批记录。

投前端岗位时优先展示页面、状态管理和恢复机制。投移动端岗位时补充构建、应用生命周期和模拟器调试。有条件再用实体手机复验安装、后台切换和密钥访问。只写已验证的平台和实测性能，区分站内消息、本地提醒与远程推送。
