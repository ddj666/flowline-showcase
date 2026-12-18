/* global window, document, innerWidth, requestAnimationFrame */
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { resolve } from 'node:path'
import { createHash, X509Certificate } from 'node:crypto'
import assert from 'node:assert/strict'

const [dir, output, rounds = '10'] = process.argv.slice(2)
assert(Number.isInteger(+rounds) && +rounds > 0)
const mode = process.argv[5]
assert([undefined, '--check', '--statistics'].includes(mode))
const check = mode === '--check'
assert(!check || +rounds === 1)
const profile = dir.endsWith('-profile')
const cfg = parseEnv(readFileSync('../backend/.env', 'utf8'))
assert(cfg.FLOWLINE_DB_NAME.endsWith('_test'))
assert.equal(cfg.FLOWLINE_HTTP_ADDR, '127.0.0.1:8080')
assert(cfg.FLOWLINE_DEMO_PASSWORD)
const origin = cfg.FLOWLINE_FRONTEND_ORIGIN
assert.equal(origin, 'https://localhost:5189')
const cert = readFileSync(process.env.FLOWLINE_TLS_CERT_FILE)
const pin = createHash('sha256')
  .update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' }))
  .digest('base64')
assert(!mode || !profile)
writeFileSync(output, '', { flag: 'wx' })
const server = await preview({
  configFile: false,
  build: { outDir: resolve(dir) },
  preview: {
    host: '127.0.0.1',
    port: 15529,
    strictPort: true,
    https: { cert, key: readFileSync(process.env.FLOWLINE_TLS_KEY_FILE) },
    proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true } },
  },
})
let browser, page
try {
  browser = await chromium.launch({
    executablePath: process.env.FLOWLINE_E2E_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: [
      '--ignore-certificate-errors-spki-list=' + pin,
      '--host-resolver-rules=MAP localhost:5189 127.0.0.1:15529',
      '--no-proxy-server',
    ],
  })
  for (const [account, path] of [
    ['manager', 'tasks?tab=done&page=1&pageSize=10'],
    ['applicant', 'applications/new'],
    ['manager', 'dashboard'],
    ['flow-admin', 'statistics'],
  ]) {
    const route = path.split('?')[0]
    if (mode === '--statistics' && route !== 'statistics') continue
    if (profile && route !== 'tasks') continue
    if (check && !['tasks', 'statistics'].includes(route)) continue
    // 单会话每分钟最多刷新 12 次，每五对冷、热导航重新登录。
    for (let start = 1; start <= +rounds; start += 5) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      page = await ctx.newPage()
      page.setDefaultTimeout(7000)
      const cdp = await ctx.newCDPSession(page)
      await cdp.send('Network.enable')
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 })
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 15,
        downloadThroughput: 5000000,
        uploadThroughput: 2000000,
      })
      let errors = []
      page.on('pageerror', (err) => errors.push(err.name))
      page.on('response', (r) => {
        if (r.status() >= 400)
          errors.push(new URL(r.url()).pathname.replace(/[a-f0-9-]{32,}/gi, ':id') + ' ' + r.status())
      })
      await page.addInitScript(() => {
        window.commits = []
        window.stats = { lcp: 0, cls: 0 }
        let first = -Infinity,
          last = -Infinity,
          sum = 0
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.stats.lcp = e.startTime
        }).observe({ type: 'largest-contentful-paint', buffered: true })
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (e.hadRecentInput) continue
            if (e.startTime - last >= 1000 || e.startTime - first >= 5000) {
              sum = 0
              first = e.startTime
            }
            last = e.startTime
            sum += e.value
            window.stats.cls = Math.max(sum, window.stats.cls)
          }
        }).observe({ type: 'layout-shift', buffered: true })
      })
      await page.goto(origin + '/login')
      await page.getByLabel('账号', { exact: true }).fill(account)
      await page.getByLabel('密码', { exact: true }).fill(cfg.FLOWLINE_DEMO_PASSWORD)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await page.waitForURL('**/dashboard')
      await page.getByRole('heading', { name: '工作台' }).first().waitFor()
      await page.waitForTimeout(500)
      const input = page.getByLabel(route === 'tasks' ? '任务搜索' : '申请标题', { exact: true })
      const next = page.getByRole('button', { name: '下一页' }).first()
      const refresh = page.getByRole('button', { name: /刷\s*新/ }).first()
      for (let round = start; round <= Math.min(+rounds, start + 4); round++)
        for (const cache of profile ? ['profile'] : ['cold', 'warm']) {
          await page.goto('about:blank')
          if (cache === 'cold' || profile) await cdp.send('Network.clearBrowserCache')
          errors = []
          await page.goto(origin + '/' + path)
          if (route === 'tasks') await next.waitFor()
          else if (route === 'applications/new') await input.waitFor()
          else if (route === 'statistics') await page.locator('[aria-label="当前组织申请状态"]').waitFor()
          else await page.locator('a[href="/tasks?tab=todo"]').first().waitFor()
          await page.waitForTimeout(650)
          const stats = await page.evaluate(() => {
            const all = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
            return {
              ...window.stats,
              requests: all.length,
              bytes: all.reduce((n, r) => n + r.transferSize, 0),
              resources: all.map((r) => [new URL(r.name).pathname.replace(/[a-f0-9-]{32,}/gi, ':id'), r.transferSize]),
            }
          })
          assert(stats.lcp > 0)
          const actions = {}
          async function measure(key, run) {
            await page.evaluate(() => {
              window.commits = []
              window.start = performance.now()
            })
            await run()
            actions[key] = await page.evaluate(async () => {
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
              return {
                ms: performance.now() - window.start,
                commits: window.commits.length,
                render: window.commits.reduce((n, v) => n + v[1], 0),
              }
            })
          }
          if (route === 'tasks') {
            await measure('page', async () => {
              await Promise.all([page.waitForResponse((r) => r.url().includes('/api/tasks?') && r.ok()), next.click()])
              await page.waitForURL(/page=2\b/)
              await next.waitFor()
            })
            await page.waitForTimeout(300)
            await input.focus()
            await measure('input', () => input.pressSequentially('CG-2026', { delay: 20 }))
            assert.equal(await input.inputValue(), 'CG-2026')
            await measure('filter', async () => {
              await Promise.all([
                page.waitForResponse((r) => r.url().includes('/api/tasks?') && r.ok()),
                input.press('Enter'),
              ])
              await page.waitForURL(/keyword=CG-2026/)
              await next.waitFor()
            })
            assert(new URL(page.url()).searchParams.get('page') === '1')
            if (profile) assert(actions.input.commits > 0)
          } else if (route === 'applications/new') {
            await input.focus()
            await measure('input', () => input.pressSequentially('CG-2026', { delay: 20 }))
            assert.equal(await input.inputValue(), 'CG-2026')
          } else {
            await measure('refresh', async () => {
              await Promise.all([
                page.waitForResponse((r) => r.url().includes('/api/' + route) && r.ok()),
                refresh.click(),
              ])
            })
          }
          assert.deepEqual(errors, [])
          const record = { chrome: browser.version(), route, round, cache, ...stats, actions }
          appendFileSync(output, JSON.stringify(record) + '\n')
          console.log(route, round, cache, stats.lcp, stats.bytes, JSON.stringify(actions))
        }
      if (check && route === 'statistics') {
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 900 })
          await page.reload()
          await page.getByText('查看趋势明细', { exact: true }).waitFor()
          await page.locator('caption').filter({ hasText: '提交申请的当前状态' }).waitFor()
          await page.getByText('查看趋势明细', { exact: true }).click()
          await page.getByRole('columnheader', { name: '处理日期' }).waitFor()
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
          assert.deepEqual(errors, [])
          console.log('PASS statistics', width)
        }
      }
      if (check && route === 'tasks') {
        const input = page.getByLabel('任务搜索', { exact: true })
        const button = (name) => page.getByRole('button', { name }).first()
        await button(/重\s*置/).click()
        await page.waitForURL((url) => !url.searchParams.has('keyword'))
        await button(/下一页/).waitFor()
        assert.equal(await input.inputValue(), '')
        const address = page.url()
        let calls = 0
        page.on('request', (req) => {
          if (new URL(req.url()).pathname === '/api/tasks') calls++
        })
        await input.fill('字'.repeat(101))
        await input.press('Enter')
        await page.getByText(/搜索关键词不能超过/).waitFor()
        assert.equal(page.url(), address)
        await input.fill('CG-2026')
        await page.setViewportSize({ width: 390, height: 844 })
        await button(/筛\s*选/).click()
        await page.getByRole('dialog').waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        assert.equal(await input.inputValue(), 'CG-2026')
        assert.equal(calls, 0)
        await button(/查\s*询/).click()
        await page.waitForURL(/keyword=CG-2026/)
        await button(/清\s*空/).click()
        await page.waitForURL((url) => !url.searchParams.has('keyword'))
        await page.getByRole('tab', { name: /待我审批/ }).click()
        await page.waitForURL(/tab=todo/)
        assert.equal(await input.inputValue(), '')
        assert.deepEqual(errors, [])
        console.log('PASS desktop reset, validation, draft isolation, mobile drawer, clear, tab')
      }
      await ctx.close()
    }
  }
} catch (e) {
  console.error('Failed route', page?.url().split('?')[0])
  throw e
} finally {
  await browser?.close()
  await server.close()
  // Vite 代理的长连接可能延迟 CLI 退出，报告已同步写入。
  setTimeout(() => process.exit(process.exitCode ?? 0), 250).unref()
}
