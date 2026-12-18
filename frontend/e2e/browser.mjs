import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const origin = process.env.FLOWLINE_BROWSER_ORIGIN
const password = process.env.FLOWLINE_BROWSER_PASSWORD
const output = process.env.FLOWLINE_BROWSER_OUTPUT
if (
  !/^https:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(origin ?? '') ||
  !/^FlowlineIT[0-9a-f]{6}$/.test(password ?? '') ||
  !output
) {
  throw new Error('Run the browser through e2e/Run-Local.ps1')
}

const browser = await chromium.launch({
  executablePath:
    process.env.FLOWLINE_E2E_CHROME ||
    (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
  headless: true,
})

let currentPage,
  step = 'login'
let submissions = 0,
  decisions = 0
async function openAccount(account) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1920, height: 1080 } })
  context.setDefaultTimeout(15_000)
  const page = await context.newPage()
  currentPage = page
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    const path = new URL(request.url()).pathname
    if (path.endsWith('/submit')) submissions++
    if (path.endsWith('/decision')) decisions++
  })
  await page.goto(origin + '/login')
  await page.getByLabel('账号', { exact: true }).fill(account)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/dashboard')
  return page
}

async function checkDialogKeyboard(page, trigger, dialog, confirmButton) {
  const close = dialog.getByRole('button', { name: '关闭', exact: true })
  const waitForFocus = (locator) => locator.and(page.locator(':focus')).waitFor({ state: 'attached' })
  await confirmButton.focus()
  await page.keyboard.press('Tab')
  await waitForFocus(close)
  await page.keyboard.press('Shift+Tab')
  await waitForFocus(confirmButton)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await waitForFocus(trigger)
  await trigger.click()
}

async function scenario(applicant, manager, kind) {
  const reject = kind === 'reject'
  const lost = kind === 'recover'
  const expected = reject ? 'rejected' : 'approved'
  const title = '隔离采购 ' + kind
  const reason = '请补充采购清单'
  const before = [submissions, decisions]
  currentPage = applicant
  step = kind + '-submit'
  await applicant.goto(origin + '/applications/new')
  await applicant.getByLabel('申请标题', { exact: true }).fill(title)
  await applicant.getByLabel('采购用途', { exact: true }).fill('验证采购提交、审批和最终状态')
  const dateField = applicant.getByLabel('预计需求日期', { exact: true })
  await dateField.fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10))
  await dateField.press('Enter')
  await applicant.getByLabel('第1行物品名称', { exact: true }).fill('打印纸')
  await applicant.getByLabel('第1行单位', { exact: true }).fill('包')
  await applicant.getByLabel('第1行单价', { exact: true }).fill('12.30')
  await applicant.getByRole('combobox', { name: '审批流程', exact: true }).click()
  await applicant.getByText('默认采购审批 · v1 · procurement-default', { exact: true }).click()
  const submitTrigger = applicant.getByRole('button', { name: '下一步，确认审批', exact: true })
  await submitTrigger.click()
  const confirmation = applicant.getByRole('dialog', { name: '确认提交审批' })
  await confirmation.getByText('演示直属主管', { exact: false }).first().waitFor()
  const submitConfirm = confirmation.getByRole('button', { name: '确认提交', exact: true })
  await checkDialogKeyboard(applicant, submitTrigger, confirmation, submitConfirm)
  const [submit] = await Promise.all([
    applicant.waitForResponse(
      (response) => response.request().method() === 'POST' && /\/applications\/[^/]+\/submit$/.test(response.url()),
    ),
    submitConfirm.click(),
  ])
  assert.equal(submit.status(), 200)
  const submitted = await submit.json()
  assert.equal(submitted.status, 'pending')
  await applicant.waitForURL((url) => url.pathname === '/applications/' + submitted.applicationId)
  await applicant.getByText('审批中', { exact: true }).first().waitFor()

  step = kind + '-permissions'
  const buttons = { name: /^(通\s*过|驳\s*回)$/ }
  assert.equal(await applicant.getByRole('button', buttons).count(), 0)
  currentPage = manager
  step = kind + '-open-task'
  await manager.goto(origin + '/tasks?tab=todo&page=1&pageSize=10')
  const address = manager.url()
  await manager.getByRole('link', { name: new RegExp('去处理 ' + title) }).click()
  await manager.waitForURL((u) => u.pathname === '/applications/' + submitted.applicationId)
  const trigger = manager.getByRole('button', { name: reject ? /^驳\s*回$/ : /^通\s*过$/ })
  await trigger.click()
  const dialog = manager.getByRole('dialog', { name: reject ? '驳回申请' : '通过申请' })
  const confirm = dialog.getByRole('button', { name: reject ? '确认驳回' : '确认通过' })
  if (reject) {
    await confirm.click()
    const field = dialog.getByLabel('驳回原因', { exact: true })
    await field.and(manager.locator(':focus')).waitFor()
    assert.equal(decisions, before[1])
    await field.fill(reason)
  } else await checkDialogKeyboard(manager, trigger, dialog, confirm)
  step = kind + '-decision'
  if (lost) {
    let operation,
      committed = false
    let offline = true
    await manager.route('**/operations/*', (route) => (offline && committed ? route.abort('failed') : route.continue()))
    await manager.route(
      '**/tasks/*/decision',
      async (route) => {
        operation = route.request().postDataJSON().operationId
        const response = await route.fetch({ maxRetries: 0 })
        committed = response.status() === 200 && (await response.json()).applicationStatus === expected
        await route.abort('failed')
      },
      { times: 1 },
    )
    await Promise.all([
      manager.waitForEvent('requestfailed', (request) => request.url().endsWith('/decision')),
      confirm.click(),
    ])
    const pending = manager.getByRole('heading', { name: '审批结果待确认' })
    await pending.waitFor()
    assert(committed && operation)
    assert.equal(await manager.getByRole('button', buttons).count(), 0)
    offline = false
    step = 'recover-receipt'
    const [receipt] = await Promise.all([
      manager.waitForResponse(
        (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/operations/' + operation,
      ),
      manager.getByRole('button', { name: '查询原操作' }).click(),
    ])
    assert.equal(receipt.status(), 200)
    await pending.waitFor({ state: 'hidden' })
  } else {
    const [decision] = await Promise.all([
      manager.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/decision')),
      confirm.click(),
    ])
    assert.equal(decision.status(), 200)
    assert.equal((await decision.json()).applicationStatus, expected)
  }
  step = kind + '-return'
  await manager.getByRole('link', { name: '返回审批中心' }).first().click()
  await manager.waitForURL(address)
  await manager.getByLabel('任务搜索').waitFor()
  currentPage = applicant
  step = kind + '-readback'
  const [read] = await Promise.all([
    applicant.waitForResponse(
      (r) =>
        r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/applications/' + submitted.applicationId,
    ),
    applicant.reload(),
  ])
  const detail = await read.json()
  assert.equal(detail.application.status, expected)
  assert.equal(detail.tasks.filter((task) => task.result).length, 1)
  await applicant
    .getByText(reject ? '已驳回' : '已通过', { exact: true })
    .first()
    .waitFor()
  if (reject) await applicant.getByText(reason, { exact: false }).first().waitFor()
  assert.deepEqual([submissions - before[0], decisions - before[1]], [1, 1])
  console.log('PASS', kind, 'submit=1 decision=1 signed=1')
}
try {
  const applicant = await openAccount('applicant')
  const manager = await openAccount('manager')
  for (const kind of ['approve', 'reject', 'recover']) await scenario(applicant, manager, kind)
} catch (error) {
  // 仅输出固定步骤和结构截图，不保存凭证、请求体、申请文本或浏览器跟踪包。
  const type = error.name === 'TimeoutError' ? 'timeout' : 'check failed'
  writeFileSync(join(output, 'failure.json'), JSON.stringify({ step, type, submissions, decisions }))
  if (currentPage)
    await currentPage
      .screenshot({
        path: join(output, 'failure.png'),
        timeout: 3000,
        mask: [currentPage.locator('input,textarea,select,[contenteditable],img,canvas,svg,video,iframe')],
        maskColor: '#cbd5e1',
        style:
          '*,*::before,*::after,*::placeholder {transition:none!important;animation:none!important;color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;background-image:none!important}',
      })
      .catch(() => {})
  console.error('Error: Browser scenario ' + step + ': ' + type)
  process.exitCode = 1
} finally {
  await browser.close()
}
