import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 输出列只取数值和固定的页面名，不导出地址、会话或请求参数。
const [dir, target, mode] = process.argv.slice(2)
const cross = mode === '--cross'
const pages = cross ? ['tasks', 'statistics'] : ['tasks', 'applications/new', 'dashboard', 'statistics']
const actions = ['page', 'input', 'filter', 'refresh']
const lines = [
  [
    'version',
    'route',
    'cache',
    'round',
    'lcp_ms',
    'cls',
    'entries',
    'transferred_entries',
    'bytes',
    'chart_bytes',
    ...actions.flatMap((key) => [key + '_ms', key + '_commits', key + '_render_ms']),
  ],
]
const results = new Map()
const versions = ['before', 'after']
let chrome
for (const version of versions) {
  for (const profile of [false, true]) {
    const blocks = version === 'before' ? [0, 3] : [1, 2]
    const files = cross ? blocks.map((i) => (profile ? 'prof' : 'stat') + i) : [version + (profile ? '-prof' : '')]
    const batch = files.flatMap((file, block) => {
      const rows = readFileSync(join(dir, file + '.jsonl'), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))
      assert.equal(rows.length, cross ? (profile ? 5 : 10) : profile ? 10 : 80)
      return rows.map((row) => ({ ...row, round: row.round + block * 5 }))
    })
    for (const row of batch) {
      chrome ??= row.chrome
      assert.equal(row.chrome, chrome)
      const { route, cache, round, resources } = row
      assert(pages.includes(route) && Number.isInteger(round) && round >= 1 && round <= 10)
      assert(profile ? cache === 'profile' && route === 'tasks' : ['warm', 'cold'].includes(cache))
      if (cross && !profile) assert.equal(route, 'statistics')
      const key = [version, route, cache, round].join(':')
      assert(!results.has(key))
      const values = [
        row.lcp,
        row.cls,
        row.requests,
        resources.filter(([, bytes]) => bytes > 0).length,
        row.bytes,
        resources.filter(([path]) => path.includes('EChartCanvas-')).reduce((n, [, bytes]) => n + bytes, 0),
      ]
      for (const action of actions) {
        const recorded = row.actions[action]
        const expected =
          route === 'tasks' ? action !== 'refresh' : action === (route === 'applications/new' ? 'input' : 'refresh')
        assert.equal(Boolean(recorded), expected)
        values.push(recorded?.ms, profile ? recorded?.commits : undefined, profile ? recorded?.render : undefined)
      }
      assert(values.every((v) => v === undefined || Number.isFinite(v)))
      results.set(key, values)
      lines.push([version, route, cache, round, ...values.map((v) => (v === undefined ? '' : Number(v.toFixed(6))))])
    }
  }
}
writeFileSync(target, lines.map((r) => r.join(',')).join('\n') + '\n', { flag: 'wx' })
console.log(chrome)
for (const route of pages)
  for (const cache of route === 'tasks' ? (cross ? ['profile'] : ['cold', 'warm', 'profile']) : ['cold', 'warm']) {
    const samples = versions.map((version) =>
      Array.from({ length: 10 }, (_, i) => results.get([version, route, cache, i + 1].join(':'))),
    )
    function summary(values) {
      const sorted = values.sort((a, b) => a - b)
      const digits = sorted[9] < 1 ? 6 : 1
      const fmt = (v) => Number(v.toFixed(digits))
      return fmt((sorted[4] + sorted[5]) / 2) + ' (' + fmt(sorted[0]) + '–' + fmt(sorted[9]) + ')'
    }
    console.log(route, cache)
    for (const [idx, name] of lines[0].slice(4).entries()) {
      if (samples[0][0][idx] === undefined || (cache === 'profile' && idx < 6)) continue
      console.log(name, ...samples.map((rows) => summary(rows.map((values) => values[idx]))))
    }
  }
