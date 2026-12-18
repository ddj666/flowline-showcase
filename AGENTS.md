# Flowline 项目入口

更新于 2026-12-17。区分 Android 预览和签名演示包，补充[跨端优化执行计划](docs/optimization-plan.md)及[专项验收](docs/mobile-acceptance.md#优化专项验收)。

本仓库包含采购审批平台的 React 前端和 Go 后端。默认在本仓库内修改。先从 [README](README.md) 确认角色和操作目标，再按本次任务查阅下表。需求与实现有差异时，列出差异和影响，保留已确认的业务口径。

## 按任务定位

前端功能目录在 [frontend/src/features](frontend/src/features)，后端模块在 [backend/internal](backend/internal)。下表中的目录分别以这两处为起点。

| 要改什么 | 前端 | 后端和核对重点 |
| --- | --- | --- |
| 保存草稿、提交申请 | `applications` | [草稿](backend/internal/procurement/application/application.go)、[提交事务](backend/internal/procurement/submission/execution.go)。核对申请状态、固定的审批步骤和首个待办 |
| 审批通过或驳回 | `approvals` | [审批决策](backend/internal/procurement/approval/decision.go)。核对当前处理人、任务状态、后续待办和申请人看到的结果 |
| 发布或停用流程 | `flows` | `flow`。新申请可选已启用且已发布的流程。已提交申请沿用提交时的版本和审批人员 |
| 写入结果不明、通知异常 | `notifications` 和发起操作的页面 | `operation`、`notification`。先查询原操作。已确认提交但详情读取失败时只重试读取，避免重复提交 |
| 工作台、统计 | `dashboard`、`statistics` | `dashboard`、`statistics`。区分个人摘要与组织汇总，按[技术设计第 8 节](docs/technical-design.md)核对角色、时间范围和统计口径 |

- 查页面、进程和调用关系时读[运行架构](docs/architecture.md)。定位具体文件时读[逐文件职责](docs/前后端文件结构与职责.md)。
- 改写入恢复或通知交付时读技术设计第 6、7 节。改表结构时先读[数据库迁移说明](backend/db/migrations/README.md)。
- 改跨页面流程时，按角色记录入口、允许操作、成功或失败反馈和下一步。采购流程至少核对受影响的申请人、审批人和流程管理员视角。

2026-12-18 统一双端规则。共享包在 [flowline-core](packages/flowline-core/src)，契约变更按[开发指南](docs/development.md#接口契约)从 Go 同步。不要在 generated 下手写文件。金额和审批规则变更同步运行两端 parity 测试。

## 页面与申请列表

前端导航在 [app](frontend/src/app)，共用组件和会话在 [shared](frontend/src/shared)。后端启动入口在 [cmd/flowline](backend/cmd/flowline)。

手机上的申请、任务和组织明细使用卡片。采购表单先预览审批人，确认提交才发起审批。统计图表和明细随内容区宽度调整。

审批中的申请按当前待办和步骤快照显示当前审批人。完整审批名单按提交快照排列。

## 本地运行

在仓库根目录执行 `pnpm install --frozen-lockfile`。Web 和 [Android 客户端](mobile/src/app)共用根锁文件。按[实施方案](docs/decisions-mobile.md)启动模拟器，在 PowerShell 7 执行 `./scripts/Use-Android.ps1` 和 `pnpm android` 进入 [Expo Go 预览](docs/development.md#android-预览)。登录、审批、站内消息和加密恢复使用[签名演示包](docs/development.md#独立演示包与-https)联调。2026-12-18 增加双架构构建。默认 x86_64，ARM64 传入 `-Abi arm64-v8a`，专用开发包另加 `-Development`。2026-12-18 取消真机测试，交付使用[模拟器展示材料](docs/showcase/README.md)。

从仓库根目录用 PowerShell 7 执行 `pwsh -NoProfile -File ./scripts/Local.ps1 Status`。需要启动时先按[开发指南](docs/development.md)核对 MySQL、RabbitMQ、Redis 和 HTTPS 证书，再执行 `pwsh -NoProfile -File ./scripts/Local.ps1 Start -Apply`。登录页为 `https://localhost:5189/login`。

API 与通知进程分别运行。通知异常时分别确认业务写入结果和通知进程状态。初始化脚本仅用于全新环境。保管好本地环境文件、口令和证书私钥，日志与验收记录需脱敏。

## 按改动验收

采购和审批写入验收使用隔离数据。先核对本机流程卡、页面意图和实测记录所在的 `docs/local/acceptance.md` 中的覆盖范围和待办。该目录仅在本地保留。缺少本机记录时，按开发指南的测试与检查章节和本次需求补齐验收场景。按影响选用以下检查。

| 范围 | 工作目录 | 操作 |
| --- | --- | --- |
| Go | `backend/` | `gofmt -l ./cmd ./db ./internal` 应无输出。按需执行 `go build ./cmd/...`、`go vet ./...` 和相关包测试。全量用 `go test ./...` |
| 接口或业务状态 | `backend/` | 使用隔离实例。执行 `pwsh -NoProfile -File ./scripts/Test-Integration.ps1 -Scenario approval`，按场景将参数换为 `rejection`、`recovery`、`reporting`、`contract`、`sessions`、`schema8` 或 `maintenance` |
| React | `frontend/` | 按需运行 `pnpm lint`、`pnpm format:check`、`pnpm test:typecheck`、`pnpm test:run`、`pnpm build:checked` |
| Android | `mobile/` | `pnpm typecheck`、`pnpm export:android`，按[移动端清单](docs/mobile-acceptance.md)验证实际页面和返回操作 |
| 移动组件 | 仓库根目录 | 2026-12-18 增加 F12 交互回归。执行 `pnpm --dir mobile test:components`，同时保留 Node 业务测试和 Android 编译 |
| 浏览器交互 | `frontend/` | 先用 `pnpm build:checked` 更新构建产物，再运行 `pwsh -NoProfile -File ./e2e/Run-Local.ps1`，检查实际操作结果 |

2026-12-18 增加[隔离会话、数据库迁移和 Android 原生编译检查](docs/development.md#双端会话迁移和原生编译)。构建入口或原生插件改动时在根目录运行 `pwsh -NoProfile -File ./.github/scripts/check-android.ps1`。

行为或命令变化时同步对应说明。增删移动源码时同步逐文件职责。验收结果按场景记录，复验通过的问题转入本机 `docs/local/resolved-issues.md`。

2026-12-18 更新[前端验收记录](docs/mobile-acceptance.md#前端求职专项)、[Web 性能报告](docs/web-performance.md)与[跨端演示](docs/showcase/README.md)。

2026-12-18 补充[审批恢复集成测试](mobile/tests/approvalRecovery.test.jsx)、[Web 采购实现](docs/showcase/web-procurement.md)和[六页对照](docs/showcase/README.md#六页对照)。
