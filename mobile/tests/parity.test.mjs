import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  moneyCases,
  invalidCents,
  lineCases,
  task,
  badTasks,
  target,
  decisions,
  badResults,
  badEnvelopes,
  success,
} from '../../packages/flowline-core/cases.ts'
import { formatAmount, parseTodoPage } from '@flowline/core/tasks'
import { calculateLineAmountCents } from '@flowline/core/money'
import { prepare, receipt, supportsDecision, finalizeRequest, sendOnce, unresolved } from '@flowline/core/decision'
import { WRITE_CONTRACT } from '@flowline/core/contract'

test('C01 Android 金额、单价数量边界和任务', () => {
  for (const [cents, text] of moneyCases) assert.equal(formatAmount(cents), text === null ? '金额待填' : '¥' + text)
  for (const invalid of invalidCents) assert.throws(() => formatAmount(invalid))
  for (const [price, qty, sum] of lineCases) assert.equal(calculateLineAmountCents(price, qty), sum)
  const parse = (item) => parseTodoPage({ items: [item], total: 1, page: 1, pageSize: 10 }, 'manager', 1, 10).items[0]
  assert.equal(parse(task).cents, 256100)
  assert.equal(parse(task).id, 't')
  for (const invalid of badTasks) assert.throws(() => parse(invalid))
})
const envelope = {
  operationId: 'op',
  contractVersion: WRITE_CONTRACT,
  action: 'decideTask',
  status: 'succeeded',
  result: success,
}
const original = prepare(target, 3, '通过', '', 'op')
test('C01 Android 直接响应与查询，区分驳回决定和写入被拒绝', async () => {
  for (const [decision, result, status] of decisions) {
    const p = prepare(target, 3, decision, '复核', 'op')
    const message = status === '审批中' ? '本步已通过，等待下一位审批人' : '申请' + status
    assert.equal(receipt(result, p), message)
    assert.equal(receipt({ ...envelope, result }, p, true), message)
  }
  for (const value of badResults) {
    assert.equal(
      await sendOnce(
        original,
        async () => {},
        async () => value,
      ),
      null,
    )
    assert.throws(() => receipt({ ...envelope, result: value }, original, true))
  }
  for (const patch of badEnvelopes) assert.throws(() => receipt({ ...envelope, ...patch }, original, true))
  assert.match(
    receipt({ ...envelope, status: 'rejected', result: undefined, error: { code: 'TASK_NOT_ACTIVE' } }, original, true),
    /已失效/,
  )
})
test('C02 Android 不升级、重发或终结旧操作', async () => {
  const p = Object.freeze({ ...original, contractVersion: 'old' })
  assert.equal(supportsDecision(p), false)
  assert.equal(unresolved({ operationId: 'op', status: 'unknown' }, p), false)
  assert.throws(() => receipt(envelope, p, true))
  assert.throws(() => finalizeRequest(p))
  await assert.rejects(sendOnce(p, assert.fail, assert.fail), /版本不支持/)
  assert.equal(p.contractVersion, 'old')
})
