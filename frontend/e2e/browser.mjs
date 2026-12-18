import assert from 'node:assert/strict'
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
  executablePath: process.env.FLOWLINE_E2E_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
})

async function openAccount(account) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1920, height: 1080 } })
  context.setDefaultTimeout(15_000)
  const page = await context.newPage()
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

try {
  const title = '隔离验收采购主流程'
  const applicant = await openAccount('applicant')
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

  const manager = await openAccount('manager')
  await manager.goto(origin + '/tasks')
  await manager.getByRole('link', { name: new RegExp('去处理 ' + title) }).click()
  const decisionTrigger = manager.getByRole('button', { name: /^通\s*过$/ })
  await decisionTrigger.click()
  const approval = manager.getByRole('dialog', { name: '通过申请' })
  const approveConfirm = approval.getByRole('button', { name: '确认通过' })
  await checkDialogKeyboard(manager, decisionTrigger, approval, approveConfirm)
  const [decision] = await Promise.all([
    manager.waitForResponse(
      (response) => response.request().method() === 'POST' && /\/tasks\/[^/]+\/decision$/.test(response.url()),
    ),
    approveConfirm.click(),
  ])
  assert.equal(decision.status(), 200)
  assert.equal((await decision.json()).applicationStatus, 'approved')
  await applicant.reload()
  await applicant.getByText('已通过', { exact: true }).first().waitFor()
  await applicant.screenshot({ path: join(output, 'approved-purchase.png') })
  console.log('PASS', submitted.applicationNo, 'submitted, approved, and reread by the applicant')
} finally {
  await browser.close()
}
