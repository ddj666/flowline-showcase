import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'

const entryBudgetBytes = 220 * 1024
let outputDirectory

// 模块检查和体积统计沿用同一套静态依赖遍历。
function staticEntries(graph) {
  const entries = Object.entries(graph).filter(([, record]) => record.isEntry)
  if (entries.length === 0) throw new Error('首屏预算检查找不到构建入口。')

  const visited = new Set()
  const pending = entries.map(([key]) => key)
  for (const key of pending) {
    if (visited.has(key)) continue
    const record = graph[key]
    if (!record) throw new Error('首屏入口依赖缺失：' + key)
    visited.add(key)
    pending.push(...(record.imports ?? []))
  }
  return [...visited].map((key) => graph[key])
}

await build({
  build: { manifest: true },
  plugins: [
    {
      name: 'flowline-entry-chart-check',
      configResolved(config) {
        outputDirectory = resolve(config.root, config.build.outDir)
      },
      generateBundle(_options, bundle) {
        for (const chunk of staticEntries(bundle)) {
          for (const id of Object.keys(chunk.modules)) {
            const path = id.replaceAll('\\', '/')
            if (path.endsWith('/src/shared/charts/EChartCanvas.tsx') || path.includes('/node_modules/echarts/')) {
              this.error('ECharts 进入首屏静态依赖：' + chunk.fileName + '。')
            }
          }
        }
      },
    },
  ],
})

const manifest = JSON.parse(readFileSync(resolve(outputDirectory, '.vite/manifest.json'), 'utf8'))
const assets = new Set(
  staticEntries(manifest)
    .flatMap((entry) => [entry.file, ...(entry.css ?? [])])
    .filter((file) => /\.(?:js|css)$/.test(file)),
)

let gzipBytes = 0
for (const file of assets) {
  gzipBytes += gzipSync(readFileSync(resolve(outputDirectory, file)), { level: 9 }).length
}
const summary =
  assets.size + ' 个静态 JS/CSS 文件，gzip level 9 共 ' + gzipBytes + ' 字节，预算 ' + entryBudgetBytes + ' 字节。'
if (gzipBytes > entryBudgetBytes) throw new Error('首屏入口超过体积预算。' + summary)
console.log('首屏入口预算通过。' + summary)
