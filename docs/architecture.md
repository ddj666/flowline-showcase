# Flowline 架构

**更新日期** 2026-12-17。补充 Android 预览与 pnpm 工作区边界。设计依据、数据约束与异常场景见[技术设计说明](technical-design.md)，环境准备与运行命令见[开发指南](development.md)。

Flowline 采用前后端分离的**模块化单体架构**。采购、流程、审批和统计共用一个 Go API 和一个 MySQL 业务库。通知交付在独立后台进程运行。采购提交可以在一个数据库事务里同时写入申请、待办和待发事件，页面无需等待消息代理确认。

| 想了解什么 | 从这里开始 |
| --- | --- |
| 哪些进程在运行，依赖谁 | [业务与服务](#业务与服务) |
| 页面与源码分别放在哪里 | [项目结构](#项目结构)、[页面与业务分工](#页面与业务分工) |
| 从页面追踪一次请求 | [从提交按钮到数据库](#从提交按钮到数据库) |
| 页面刷新、切换账号和写入恢复 | [状态与缓存](#状态与缓存)、[采购写入和结果恢复](#采购写入和结果恢复) |
| 修改字段、流程规则或通知时要看哪些地方 | [源码导航](#源码导航) |

## 业务与服务

采购流程可以保存草稿、发布版本并配置 1 至 5 个顺序审批步骤。申请提交时选择一套已发布流程。申请人与审批人用同一份业务记录查看进度，审批人只处理分配给自己的任务。

```mermaid
flowchart LR
    web["React 页面"] --> vite["Vite HTTPS 代理"]
    vite --> api["Go API"]
    api --> mysql["MySQL"]
    api --> redis["Redis"]
    subgraph notifications["Go 通知后台（一个进程）"]
        publisher["发布循环"]
        consumer["消费循环"]
        retry["失败重试循环"]
    end
    mysql --> publisher
    publisher --> rabbit["RabbitMQ"]
    rabbit --> consumer
    consumer --> mysql
    mysql <-->|到期失败记录| retry
    consumer -. 可选实时提示 .-> redis
    redis -. 通知提示 .-> api
```

图中 Vite 表示本地开发环境。站内通知的正文通过 HTTP 读取，SSE 只负责提醒浏览器重新查询。浏览器不直接连接 MySQL、Redis 或 RabbitMQ。

### 启动入口与进程边界

| 运行单元 | 入口与生命周期 | 负责的工作 |
| --- | --- | --- |
| 浏览器应用 | [main.tsx](../frontend/src/main.tsx) 挂载 React，[app-routes.tsx](../frontend/src/app/router/app-routes.tsx) 按地址加载页面 | 展示数据、保存输入、发起请求、按原编号确认结果 |
| Android 开发预览 | [Expo Router 导航栈](../mobile/src/app/_layout.tsx)，由 Metro 提供 JS 包 | 服务状态页通过 Metro 读取 Go 的三个公开探针，示例仍使用本地数据 |
| API 进程 | [main.go](../backend/cmd/flowline/main.go) 分派 `api`，由 [runtime.go](../backend/cmd/flowline/runtime.go) 启动 | 接受 HTTP 和 SSE 请求，执行业务规则，提交数据库事务 |
| 通知进程 | 同一程序的 `notifications` 命令，见 [notifications.go](../backend/cmd/flowline/notifications.go) | 发布、消费和数据库重试并行运行。任一循环异常退出时，进程取消其他循环并报告错误 |
| 一次性命令 | 同一程序的 `initialize`、`demo`、`check-consistency`、`replay-notifications`、`contract-export` | 初始化、演示数据与用户维护、数据核对、原事件重投、契约导出。执行完成后退出 |

日常启动脚本运行两个 Go 进程。命令行也支持 `publish-notifications` 和 `consume-notifications` 分别启动后台角色。两种角色共享事件格式和数据库，分别使用各自的消息代理配置。合并运行减少了日常需要管理的进程数，代价是后台异常退出时发布和消费可能一起暂停。此时已经提交的业务记录仍可查询。

## 项目结构

以下目录树标出主要业务文件。省略重复的样式、测试用例和生成样例，文件名均相对于所在目录。

```text
flowline/
├── README.md                       项目入口、启动顺序与文档导航
├── pnpm-workspace.yaml             声明 Web、Android 和共享包路径
├── pnpm-lock.yaml                  两端共用依赖锁
├── docker-compose.yml              本地 MySQL、Redis 和 RabbitMQ
├── scripts/
│   ├── Use-Android.ps1             设置当前终端 JDK 与 SDK
│   ├── Local.ps1                   统一启停与状态查询
│   └── Check-Contract.ps1          契约同步检查入口
├── frontend/                       React 浏览器应用
├── mobile/                         Expo Android 客户端
├── backend/                        Go 程序、迁移与维护脚本
├── docs/
│   ├── architecture.md             架构与代码定位
│   ├── technical-design.md         数据、协议、事务及技术依据
│   ├── development.md              环境、运行、诊断与维护
│   └── 前后端文件结构与职责.md       逐文件用途及常用入口
└── .github/workflows/              持续集成配置
```

### 前端

```text
frontend/
├── package.json                    依赖与 pnpm 命令
├── vite.config.ts                  本地 HTTPS、请求代理和构建选项
├── scripts/sync-contract.mjs       同步后端契约与响应样例
├── e2e/                            浏览器业务场景入口
└── src/
    ├── main.tsx                    React 挂载、主题与查询客户端
    ├── app/
    │   ├── router/
    │   │   ├── page-config.ts      路径、标题、菜单归属和资格要求
    │   │   ├── app-routes.tsx      懒加载、路由参数、列表重建和错误界面
    │   │   ├── ShellRoute.tsx      会话确认与受保护页面
    │   │   └── NavigationRuntime.tsx  导航过程与资源加载提示
    │   ├── layout/                 导航、应用外壳、待确认操作面板
    │   └── theme.ts                组件主题
    ├── features/
    │   ├── account/                登录与个人资料
    │   ├── dashboard/              本人计数、最近申请和待办
    │   ├── applications/
    │   │   ├── api/                草稿、提交、列表、详情请求和返回校验
    │   │   ├── list/               本人申请筛选、分页和行操作
    │   │   ├── purchase-form/      编辑、保存、确认提交和恢复
    │   │   ├── detail/             申请内容、审批步骤和时间线
    │   │   ├── contract.ts         表单字段规则与输入转换
    │   │   └── recovery.ts         申请操作的恢复处理
    │   ├── approvals/
    │   │   ├── tasks/              待办与已办列表
    │   │   └── decision/           审批意见、确认动作、结果恢复
    │   ├── flows/
    │   │   ├── list/               流程管理、启停和版本查看入口
    │   │   └── designer/           编辑历史、人员选择、保存和发布
    │   ├── statistics/
    │   │   ├── overview/           统计面板、查询与图表
    │   │   └── organization-applications/  组织明细和筛选
    │   └── notifications/          通知面板、已读、补查和实时提示
    ├── shared/
    │   ├── http/、session/         请求、读取版本、身份和会话刷新
    │   ├── query/、recovery/       查询键、缓存失效、原操作查询和本地记录
    │   ├── contract/               自动生成的接口定义和同步样例
    │   ├── adapters/、types/       跨页面的数据转换与共享类型
    │   ├── components/、charts/    通用列表、状态展示、图表容器
    │   └── hooks/、navigation/、utils/  列表交互、地址和格式处理
    └── styles/                     全局变量、基础排版与跨页面样式
```

页面专用样式和组件放在对应业务目录。例如流程管理在 [FlowsPage.tsx](../frontend/src/features/flows/list/FlowsPage.tsx) 组合列表和操作，布局与窄屏规则在 [Flows.module.css](../frontend/src/features/flows/list/Flows.module.css)。多个页面使用的分页、密度切换和表格展示见 [ListPresentation.tsx](../frontend/src/shared/components/ListPresentation.tsx)。

### 后端

```text
backend/
├── go.mod                          Go 模块与库版本
├── cmd/flowline/
│   ├── main.go                     唯一命令分派入口
│   ├── runtime.go                  API 运行与停止
│   ├── notifications.go            通知角色、并发循环与关闭协调
│   ├── maintenance.go              维护参数、执行与结果输出
│   └── contract_export.go          导出 JSON 和 TypeScript 契约
├── internal/
│   ├── bootstrap/、router/          组装服务、绑定路由与中间件
│   ├── controller/、jsoncheck/      HTTP 公共处理、JSON 结构检查
│   ├── contract/、dto/             错误码、操作状态与响应表示
│   ├── account/                    身份认证、令牌、会话、资料
│   ├── flow/                       流程命令、版本、启停和专用查询
│   ├── procurement/
│   │   ├── application/            草稿、明细、详情、选择流程与审批预览
│   │   ├── submission/             确认提交与执行事务
│   │   ├── approval/               任务读取、决定与步骤推进
│   │   ├── history/                申请事件和通知来源
│   │   ├── summary/                批量组装申请与任务摘要
│   │   └── store/                  采购专用 SQL、锁与持久化
│   ├── dashboard/、statistics/      个人摘要、组织统计与概览缓存
│   ├── operation/                  操作登记、结果回放、查询与终结
│   ├── notification/               发布、消费、补偿、站内查询及 SSE
│   ├── domain/                     领域规则、命令、快照与查询结果结构
│   ├── model/、repository/mysql/   表映射与跨业务数据库操作
│   ├── service/shared/             事务、有限重试与服务错误
│   ├── config/、infrastructure/    配置、数据库、消息、日志和生命周期
│   ├── maintenance/                安装、种子、重置、账号和一致性核对
│   └── integrationtest/            集成场景和后端契约样例
├── db/migrations/                  建库基线、升级迁移及查询索引
└── scripts/                        本地安装、后台进程与日志维护
```

## 页面与业务分工

[页面声明](../frontend/src/app/router/page-config.ts)定义六个主菜单。侧栏按当前账号资格展示入口，进入页面时再次检查资格。详情页供多种身份共用，API 再按资源检查可见范围。

| 来源与页面地址 | 用户要完成的动作 | 完成后的去向或结果 |
| --- | --- | --- |
| 登录 `/login` | 确认账号身份 | 返回允许的原地址，默认进入工作台 |
| 工作台 `/dashboard` | 看本人申请与待办摘要 | 查看全部，或打开指定申请和当前任务 |
| 我的申请 `/applications` | 按状态与日期找到本人申请 | 从 `/applications/new` 新建，在 `/applications/:id/edit` 继续编辑 |
| 申请详情 `/applications/:id` | 查看快照、步骤、意见与时间线 | 从待办进入时可处理本人当前任务，从组织明细进入时保留统计菜单归属 |
| 审批中心 `/tasks` | 查待办或已办 | 预览申请或带任务编号打开详情，审批成功后可继续处理下一条待办 |
| 流程管理 `/flows` | 选择流程、查看版本、启停 | 在 `/flows/new` 新建，在 `/flows/:id/designer` 编辑和发布，返回列表核对编号后单独启停 |
| 数据统计 `/statistics` | 查看状态、趋势和耗时 | 有管理资格时进入 `/statistics/applications`，按统计条件查看明细 |
| 个人信息 `/profile` | 核对本人资料和资格 | 通过导航继续工作，账号维护由后端维护命令处理 |
| 顶部通知与待确认面板 | 查通知、标记已读、核对未确认操作 | 通知重读服务端记录，待确认操作按原编号查询或显式终结 |

### 列表与详情之间的跳转

- [我的申请](../frontend/src/features/applications/list/useApplicationsListController.ts)把已应用的条件、页码和每页条数写入地址。打开记录时保存列表位置，返回时按来源恢复。草稿进入编辑页，已提交记录进入详情。
- [审批中心](../frontend/src/features/approvals/tasks/TasksPage.tsx)支持在列表内预览。办理时携带任务编号，详情页按当前任务和用户资格展示操作。处理下一条待办需要再次确认决定。
- [统计明细](../frontend/src/features/statistics/organization-applications/useOrganizationListController.ts)分别保留总览、分布和耗时的时间范围。清除趋势条件保留关键词和部门，重置会清除列表筛选。
- [通知铃铛](../frontend/src/features/notifications/NotificationBell.tsx)按事件生成详情地址。任务通知附带任务编号，最终结果通知打开申请。标为已读是独立操作。

## 从提交按钮到数据库

| 顺序 | 阅读位置 | 这一层解决的问题 |
| --- | --- | --- |
| 1 | [表单控制器](../frontend/src/features/applications/purchase-form/usePurchaseFormController.ts) | 组织编辑器、表单状态和保存、提交、恢复三组动作，输入变化时使旧确认失效 |
| 2 | [提交动作](../frontend/src/features/applications/purchase-form/submission-actions.ts) 与 [确认数据](../frontend/src/features/applications/purchase-form/submission.ts) | 保存当前草稿，读审批预览，记录用户核对过的内容 |
| 3 | [写入客户端](../frontend/src/shared/recovery/write-client.ts) 与 [提交接口](../frontend/src/features/applications/api/submission.ts) | 记录操作编号，发送修订号与审批依据，校验成功回执 |
| 4 | [HTTP 路由](../backend/internal/router/router.go) 与 [提交入口](../backend/internal/procurement/submission/submit.go) | 确定身份和请求字段，登记规范化命令，识别已执行的请求 |
| 5 | [提交执行](../backend/internal/procurement/submission/execution.go) 与 [预览依据](../backend/internal/procurement/application/preview/approval.go) | 在事务内复核申请和参与者，保存审批步骤、首个任务、事件及回执 |
| 6 | [查询刷新](../frontend/src/shared/query/invalidation.ts) 与 [通知发布](../backend/internal/notification/publisher/run.go) | 申请人页面重读结果，通知后台独立向审批人投递消息 |

## 状态与缓存

| 状态存放位置 | 保存什么 | 生命周期与失效方式 |
| --- | --- | --- |
| URL | 列表筛选、分页、详情来源和任务编号 | 指定列表按地址重新挂载，浏览器返回时按查询参数重建视图 |
| React 表单及 Zustand | 编辑中的字段、流程设计器、当前会话和导航提示 | 输入变化更新本地状态，保存确认后按服务端数据更新 |
| TanStack Query | 工作台、列表、详情、任务和统计等查询结果 | 业务键包含用户、环境代次和登录轮次。失去权限时清理对应缓存 |
| IndexedDB | 结果待确认的写入及恢复所需输入 | 页面刷新后仍可按当前身份读取，核对原操作后按业务处理 |
| MySQL | 已提交的业务状态、审批记录、操作结果和通知 | 以事务提交为准，浏览器和临时缓存均可重读 |

[查询键](../frontend/src/shared/query/keys.ts)区分账号和环境，[失效规则](../frontend/src/shared/query/invalidation.ts)决定写入后哪些查询需要更新。保存草稿影响本人列表、工作台和对应详情。提交或审批还影响组织列表、待办、已办和统计。流程变更涉及流程列表、版本与采购选项。刷新失败时保留已确认的业务结果，页面可以重试读取。

## 采购写入和结果恢复

草稿保存使用修订号，只有明细内容或顺序变化时才替换明细。提交时重新核对草稿修订、环境代次、审批依据和用户资格。通过后在同一事务内提交申请，固定采购内容、流程版本和审批步骤快照，创建首个任务并写入业务事件。金额的接口单位为分，业务日期按北京时间计算。

审批请求重新核对任务归属和当前步骤。通过时推进下一步，最后一步通过后完成申请。任一步驳回后结束审批。

受保护的写入通过 `operationId` 关联结果。同一环境、同一用户以同一编号发送相同命令，可读取首次结果。相同编号携带不同命令时返回冲突。前端将结果未知的操作保存在 IndexedDB，恢复时先查询原操作。提交确认页的临时预览只恢复页面，实际提交仍走服务端校验。

前后端共用请求版本、读修订号和错误码约定。后端维护真实 HTTP 响应样例，前端生成镜像。检查入口见[接口契约](development.md#接口契约)。

## 登录和 Redis

Access JWT 最长 5 分钟，浏览器只在内存持有。刷新令牌由 `HttpOnly`、`Secure`、`SameSite=Strict` Cookie 携带，路径按会话区分，会话最长 8 小时。独立登录的标签页各自拥有会话，复制同一会话时通过 Web Locks 协调刷新。旧页重载会释放锁，接手页面还要等待当前会话的短时轮换标记消失。MySQL 负责会话撤销、账号状态和业务资格。

| Redis 前缀或频道 | 用途 |
| --- | --- |
| `flowline:<部署标识>:auth:login:` | 按账号与来源组合、账号和来源记登录限流 |
| `flowline:<部署标识>:auth:refresh:` | 保存刷新令牌摘要、轮换记录和会话到期时间 |
| `flowline:<部署标识>:auth:refresh-source:` | 记录刷新来源限流 |
| `flowline:<部署标识>:cache:v1:statistics:overview:` | 可选的近 7 天或 30 天统计概览缓存，最多复用 30 秒 |
| `flowline:<部署标识>:temp:v1:preview:` | 可选的 5 分钟提交确认上下文 |
| `flowline:<部署标识>:notifications:v1` | 可选的 Pub/Sub 通知提示频道 |

新登录和刷新依赖 Redis。已签发且未过期的 JWT 继续由 MySQL 校验。统计缓存故障时回查 MySQL，确认页恢复失败时回到草稿，通知提示中断时前端通过通知接口补查。

## 通知交付

1. 采购和审批事务把业务变更与待发布事件一起写入 MySQL。
2. 通知后台的发布循环领取待发事件，发送到 RabbitMQ，并按发布结果更新记录。
3. 消费循环按环境代次、事件和接收人去重写入通知。启用实时提示时，入库后向 Redis 发布提示。失败重试循环从 MySQL 读取到期记录，RabbitMQ 重连期间继续工作。
4. API 按已认证的接收人与环境代次转发 SSE。通知面板关闭时，浏览器只读取未读数。打开时读取分页列表，列表结果同时更新未读数。前台还定期补查。通知正文保存在 MySQL。


## 源码导航

| 问题 | 首先查看 | 关联位置 |
| --- | --- | --- |
| 为什么没有菜单或直接访问被拒绝 | [页面资格](../frontend/src/app/router/page-config.ts) 与 [会话外壳](../frontend/src/app/router/ShellRoute.tsx) | [服务端权限规则](../backend/internal/domain/account/identity.go) 和具体业务的归属校验 |
| 采购金额或数量限制在哪里定义 | [采购规则](../backend/internal/domain/application/submission.go) | [契约导出](../backend/cmd/flowline/contract_export.go)、[同步脚本](../frontend/scripts/sync-contract.mjs)、[前端金额处理](../frontend/src/shared/utils/money.ts) |
| 为什么审批预览与提交结果不一致 | [预览依据](../backend/internal/procurement/application/preview/approval.go) | [提交锁内复核](../backend/internal/procurement/submission/execution.go) 与 [流程发布](../backend/internal/flow/design_write.go) |
| 写入后页面仍在等待 | [待确认面板](../frontend/src/app/layout/usePendingOperations.ts) | [操作查询](../backend/internal/operation/operation.go)、[登记和回执](../backend/internal/operation/record/record.go) |
| 待办存在却没有新通知 | [业务事件](../backend/internal/procurement/history/events.go) | [发布领取](../backend/internal/notification/publisher/store.go)、[消费入库](../backend/internal/notification/consumer/store.go)、[通知补查](../frontend/src/features/notifications/queries.ts) |
| 统计图与明细数量不同 | [统计聚合](../backend/internal/statistics/statistics.go) | [明细筛选](../backend/internal/procurement/store/applications.go) 与 [指标定义](technical-design.md#82-统计口径) |

回到[项目入口](../README.md)查启动顺序。[逐文件目录树](前后端文件结构与职责.md)列出每个文件的用途。核对完整清单时，在仓库根目录执行 `git -c core.quotePath=false ls-files`。
