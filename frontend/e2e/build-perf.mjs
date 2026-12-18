import { execFileSync } from 'node:child_process'
import { build } from 'vite'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
// 只写入全新的性能实验目录，避免覆盖日常 dist 和历史样本。
if (!/^[A-Za-z0-9_-]+$/.test(process.argv[2] ?? '')) throw Error('请提供新批次名')
const out = resolve('../.local-backups/f09', process.argv[2])
mkdirSync(resolve('../.local-backups/f09'), { recursive: true })
mkdirSync(out)
mkdirSync(out + '-profile')
// 可选的基线仅替换本轮改变的五个源文件，不切换分支或改写工作区。
const revision = process.argv[3]
const baseline = new Map()
if (revision) {
  if (!/^[0-9a-f]{7,40}$/.test(revision)) throw Error('基线参数必须是提交哈希')
  for (const file of [
    'approvals/tasks/TasksPage.tsx',
    'approvals/tasks/useTasksListController.ts',
    'statistics/overview/Statistics.module.css',
    'statistics/overview/StatisticsPage.tsx',
    'statistics/overview/StatisticsPanels.tsx',
  ]) {
    const path = 'src/features/' + file
    baseline.set(
      resolve(path).replaceAll('\\', '/'),
      execFileSync('git', ['show', revision + ':frontend/' + path], { encoding: 'utf8' }),
    )
  }
}
const sources = { name: 'comparison-sources', enforce: 'pre', load: (id) => baseline.get(id) }
for (const profile of [false, true]) {
  await build({
    logLevel: 'warn',
    build: { outDir: out + (profile ? '-profile' : ''), emptyOutDir: false },
    plugins: [sources],
    ...(profile
      ? {
          resolve: { alias: { 'react-dom/client': 'react-dom/profiling' } },
          plugins: [
            sources,
            {
              name: 'measure-commits',
              enforce: 'pre',
              transform(code, id) {
                if (id.endsWith('/src/main.tsx'))
                  return (
                    "import { Profiler } from 'react';\n" +
                    code.replace(
                      '<AppRouter />',
                      '<Profiler id="app" onRender={(_,phase,duration)=>window.commits.push([phase,duration])}><AppRouter /> </Profiler>',
                    )
                  )
              },
            },
          ],
        }
      : {}),
  })
}
