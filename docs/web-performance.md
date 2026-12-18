# Web 性能实测与复现

2026-12-18，前端专项 F09、F10。对照审批输入和统计页加载布局，保留四页原始测量。数据来自 Windows 本地隔离环境，仅反映本次脚本、数据和设备。

[主实验 180 条样本](web-performance.csv) · [交叉复测 60 条样本](web-performance-cross.csv) · [验收计划](mobile-acceptance.md#前端求职专项)

## 主要发现

- **审批搜索**。输入 7 个字符时，已办表格与筛选草稿原先由同一组件更新，每次按键都会重新构造列和行。将关键字、日期、结果和校验状态放入 [TaskFilters](../frontend/src/features/approvals/tasks/TasksPage.tsx)，[控制器](../frontend/src/features/approvals/tasks/useTasksListController.ts)负责提交条件、URL 和分页。生产包冷导航后输入耗时中位数从 358.1 降至 245.9 ms，热导航后从 350.2 降至 248.4 ms。保留即时输入、回车查询和未提交草稿，不加防抖。
- **统计布局**。Layout Shift 记录指向概览图表行和下方耗时面板。1440 px 视口中，初始卡片组高 128 px，加载后 139 px。图表行从 352 经 392 增至 614 px。第一笔偏移约 0.054，随后约 0.005。[状态卡片](../frontend/src/features/statistics/overview/StatisticsPage.tsx)加载时留出操作行，[面板](../frontend/src/features/statistics/overview/StatisticsPanels.tsx)只保留一份耗时骨架屏，[样式](../frontend/src/features/statistics/overview/Statistics.module.css)按饼图 560 px 容器断点在单列模式下预留图表和明细高度。复查高度为 139 px 和 592 → 616 px。CLS 仍有约 0.00029 的标题区偏移。
- **资源**。采样期只有统计页请求了 EChartCanvas 分块，冷传输约 163.5 kB，热访问约 300 B。工作台和审批中心没有下载该分块。保留当前分包。各页资源条目数没有下降。导航待办数会读取工作台摘要，通知流就绪时会重新核对未读数，未删除这些同步请求。

## 普通生产构建

每个值为 10 轮中位数，括号内为最小至最大值。时间单位为 ms，传输量为浏览器报告的字节数。先运行基线 A，再运行改动版 B。无关页面是观察环境波动的对照。

| 页面及缓存 | LCP A | LCP B | CLS A → B | 条目 A/B | 字节 A → B |
| --- | ---: | ---: | ---: | ---: | ---: |
| 工作台冷 | 548 (400–580) | 554 (408–608) | 0 → 0 | 58/58 | 417017 → 417022 |
| 工作台热 | 504 (360–552) | 506 (360–576) | 0 → 0 | 57/57 | 18254 → 18254 |
| 采购表单冷 | 872 (660–1052) | 852 (576–988) | 0 → 0 | 63/63 | 516620 → 516626 |
| 采购表单热 | 552 (532–588) | 530 (484–544) | 0 → 0 | 62/62 | 19879 → 19879 |
| 已办冷 | 870 (672–1000) | 800 (608–960) | 0 → 0 | 68/68 | 571243 → 571183 |
| 已办热 | 564 (524–644) | 542 (500–652) | 0 → 0 | 67/67 | 33353 → 33353 |
| 统计冷 | 702 (424–760) | 640 (440–788) | 0.058677 → 0.000290 | 70/70 | 701088 → 701174 |
| 统计热 | 362 (336–388) | 400 (376–440) | 0.058677 → 0.000290 | 69/69 | 23055 → 23055 |

| 操作 | 冷 A | 冷 B | 热 A | 热 B |
| --- | ---: | ---: | ---: | ---: |
| 工作台刷新 | 86.4 (72–92.1) | 90.2 (83–102.4) | 87.1 (73.4–91.8) | 90.4 (81–111.3) |
| 申请标题输入 | 271.8 (251.4–342) | 266 (253.9–288.5) | 273.1 (260.6–301.8) | 260 (250.4–266.9) |
| 已办翻页 | 255.1 (231.8–310.2) | 257 (205.1–271) | 260.4 (238.6–319.9) | 235.6 (201.7–271.3) |
| 任务搜索输入 | 358.1 (336.7–401.7) | 245.9 (232.1–274.6) | 350.2 (346.9–379.4) | 248.4 (239–289.8) |
| 回车筛选 | 214 (190.2–245.3) | 202.5 (190.4–252.4) | 214.5 (196.8–251.6) | 201.8 (183.7–271.8) |
| 统计刷新 | 108.7 (103.3–111.1) | 112.7 (109.3–127.3) | 108.9 (105.6–112.1) | 114.4 (108–118) |

## React Profiler

单独构建 react-dom/profiling，在 AppRouter 外记录 Profiler 回调。每次交互前清零，累加该窗口内全部提交的 actualDuration，包含路由、组件库及子树更新。提交次数不等于单个组件执行次数。只对审批列表执行此诊断。

| 操作 | 提交次数 A → B | 渲染总时长 A | 渲染总时长 B |
| --- | ---: | ---: | ---: |
| 翻页 | 15 → 15 | 64.1 (51.5–74.9) | 77.4 (70.8–92.9) |
| 输入 | 21 → 14 | 108.3 (88.9–142.9) | 37.5 (34.3–41.9) |
| 筛选 | 13 → 13 | 62.4 (52.3–71.3) | 74.2 (67.2–106.3) |

## 交叉复测

主实验中统计热 LCP 增加 38 ms，Profiler 翻页和筛选渲染耗时也增加。因此额外按 A、B、B、A 顺序执行，每个批次先做统计页 5 对冷、热导航，再做已办 Profiler 5 轮。同一版本共 10 轮，以下为独立结果，不与主实验合并。

| 指标 | A 中位数及范围 | B 中位数及范围 |
| --- | ---: | ---: |
| 统计冷 LCP / ms | 590 (444–840) | 704 (428–888) |
| 统计热 LCP / ms | 448 (368–532) | 400 (368–424) |
| 统计冷 CLS | 0.058677 (0.058677–0.058677) | 0.000290 (0.000283–0.000290) |
| 统计热 CLS | 0.058677 (0.058677–0.058677) | 0.000290 (0.000290–0.000290) |
| 翻页渲染 / ms | 77.1 (69.6–84.1) | 69.7 (54.5–91.3) |
| 输入渲染 / ms | 124.1 (113.5–154.2) | 36.8 (31.6–39.3) |
| 筛选渲染 / ms | 73.2 (64.5–83.9) | 73.7 (61.5–85.3) |

保留输入局部更新和统计页占位改动。两次输入提交次数均为 21 → 14，统计 CLS 持续降低。翻页、筛选和统计 LCP 没有稳定收益，尤其复测中统计冷 LCP 上升 114 ms。时间窗口、系统负载和渲染时机均可能影响结果，不能确定原因，暂不扩大分包或缓存调整。

## 测量边界

- Windows，Ryzen 5 9600X，Chrome 159.0.8154.108 无头模式，Node 24.15.0，pnpm 12.11.2。1440 × 900，CPU 2 倍减速，CDP 延迟 15 ms、下载 5000000 B/s、上传 2000000 B/s。使用本机 Go 与隔离数据库，测试期间不提交申请、不执行签批。主管 34 条已办、0 条待办，申请人 36 条申请，统计页使用流程管理员。
- 冷导航清除浏览器 HTTP 缓存，保留登录、浏览器进程与系统缓存。热导航在同一上下文经空白页重新打开相同地址，含 HTTP 缓存再验证，不保留上个页面的 React 状态。每五对重新登录，防止单会话一分钟超过 12 次刷新。试跑触发限流的批次已整体排除。
- 页面指定元素可见后再等 650 ms，采样截至此时的 LCP 和 CLS。CLS 排除近期输入，取间隔不足 1 秒且总长不足 5 秒的最大偏移窗口。未覆盖整个访问周期。entries 为导航和资源计时条目，transferred_entries 只统计 transferSize 大于 0 的条目，包含缓存再验证，不含尚未结束的长连接。bytes 为 transferSize 之和，chart_bytes 只计 EChartCanvas。原始表按数值保留至小数点后六位。
- 交互时间从脚本发起动作到完成检查并等待两次动画帧。输入为 CG-2026 七个字符，每键设 20 ms 间隔。审批每页 10 条，从第一页翻至第二页，回车查询后断言回第一页。刷新等待对应接口成功响应。耗时包含自动化开销，不能当作线上 INP、单次按键延迟或纯 CPU 时间。
- 额外回归验证桌面重置、101 字超限拦截、编辑未请求列表、窄屏筛选抽屉取消、查询清空与切换待办。统计页分别在 1440 和 390 px 校验分布明细、趋势展开及文档无横向溢出。105 项 Web 测试、类型检查、lint、格式和生产构建通过。静态入口 gzip 220532 B，预算 225280 B。

## 复现

从开发仓库根目录执行。按[开发指南](development.md)安装依赖并启动隔离 Go 服务。要求 backend/.env 对应同一运行实例，数据库名以 _test 结尾，API 监听 127.0.0.1:8080，前端地址 https://localhost:5189。准备上述角色、至少 11 条可用的已办记录及非空统计数据。设置本机 FLOWLINE_TLS_CERT_FILE 和 FLOWLINE_TLS_KEY_FILE 指向匹配 localhost 的证书和私钥，必要时设置 FLOWLINE_E2E_CHROME。脚本将 Chrome 内的 5189 映射到 127.0.0.1:15529 预览生产构建，不替换开发服务。

基线参数从展示仓库初版 89a8cd8 读取本次变更的五个页面源码文件，依赖和工具与候选版相同，不修改工作树。复现时请保留初版提交。已逐文件比较重建和原测量产物，四份构建各 88 个文件，哈希均一致。每次使用全新批次名和输出目录。

```powershell
$batch = Get-Date -Format 'yyyyMMddHHmmss'
$root = '../.local-backups/f09'
$out = "$root/$batch-results"
New-Item -ItemType Directory -Force ".local-backups/f09/$batch-results" | Out-Null
$PSNativeCommandUseErrorActionPreference = $true
$ErrorActionPreference = 'Stop'
pnpm --dir frontend exec node e2e/build-perf.mjs "A$batch" 89a8cd8
pnpm --dir frontend exec node e2e/build-perf.mjs "B$batch"
$a = "$root/A$batch"
$b = "$root/B$batch"
foreach ($name in 'before','after') {
  $build = if ($name -eq 'before') { $a } else { $b }
  pnpm --dir frontend exec node e2e/web-perf.mjs $build "$out/$name.jsonl" 10
  pnpm --dir frontend exec node e2e/web-perf.mjs "$build-profile" "$out/$name-prof.jsonl" 10
}
pnpm --dir frontend exec node e2e/summarize-perf.mjs $out "$out/main.csv"
$sequence = @($a,$b,$b,$a)
for ($i=0; $i -lt 4; $i++) {
  $build = $sequence[$i]
  pnpm --dir frontend exec node e2e/web-perf.mjs $build "$out/stat$i.jsonl" 5 --statistics
  pnpm --dir frontend exec node e2e/web-perf.mjs "$build-profile" "$out/prof$i.jsonl" 5
}
pnpm --dir frontend exec node e2e/summarize-perf.mjs $out "$out/cross.csv" --cross
pnpm --dir frontend exec node e2e/web-perf.mjs $b "$out/smoke.jsonl" 1 --check
```

[构建脚本](../frontend/e2e/build-perf.mjs) · [测量脚本](../frontend/e2e/web-perf.mjs) · [汇总脚本](../frontend/e2e/summarize-perf.mjs)。仅提交脱敏 CSV，日志和包含资源路径的中间文件留在本地。
