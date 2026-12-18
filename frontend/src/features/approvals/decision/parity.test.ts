import { expect, test } from 'vitest'
import { WRITE_CONTRACT } from '@flowline/core/contract'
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
} from '../../../../../packages/flowline-core/cases'
import { parseTaskDecisionResult } from './api'
import { mapTaskSummary } from '@/shared/adapters/task-summary'
import { calculateLineAmountCents, formatMoneyCents } from '@/shared/utils/money'
import { assertOperationAssociation, mapGoOperation } from '@/shared/recovery/api'
import { canRecoverOperation } from '@/shared/recovery/protocol'

test('C01 Web 金额、单价数量边界和任务', () => {
  for (const [cents, text] of moneyCases)
    expect(formatMoneyCents(cents)).toBe(text === null ? '未完成计算' : '¥ ' + text)
  for (const invalid of invalidCents) expect(() => formatMoneyCents(invalid)).toThrow()
  for (const [price, qty, sum] of lineCases) expect(calculateLineAmountCents(price, qty)).toBe(sum)
  expect(mapTaskSummary(task)).toMatchObject({ taskId: 't', applicationId: 'a', amountCents: 256100 })
  for (const invalid of badTasks) expect(() => mapTaskSummary(invalid)).toThrow()
})

const envelope = {
  operationId: 'op',
  contractVersion: WRITE_CONTRACT,
  action: 'decideTask',
  status: 'succeeded',
  result: success,
}
function query(value: unknown) {
  const op = mapGoOperation(value, 'op')
  assertOperationAssociation(op, 'op', WRITE_CONTRACT, 'task.decision')
  return op
}
test('C01 Web 直接响应与查询，区分驳回决定和写入被拒绝', () => {
  for (const [decision, result, applicationStatus, applicationRevision] of decisions) {
    for (const value of [result, query({ ...envelope, result }).result]) {
      expect(
        parseTaskDecisionResult(value, WRITE_CONTRACT, { ...target, decision, expectedRevision: 3 }),
      ).toMatchObject({ applicationStatus, applicationRevision, result: decision })
    }
  }
  for (const invalid of badResults)
    expect(() =>
      parseTaskDecisionResult(invalid, WRITE_CONTRACT, { ...target, decision: '通过', expectedRevision: 3 }),
    ).toThrow()
  for (const patch of badEnvelopes) expect(() => query({ ...envelope, ...patch })).toThrow()
  expect(query({ ...envelope, status: 'rejected', result: undefined, error: { code: 'TASK_NOT_ACTIVE' } }).status).toBe(
    'rejected',
  )
})
test('C02 Web 旧记录不可自动恢复', () => {
  expect(canRecoverOperation('old')).toBe(false)
  expect(() => query({ ...envelope, contractVersion: 'old' })).toThrow()
})
