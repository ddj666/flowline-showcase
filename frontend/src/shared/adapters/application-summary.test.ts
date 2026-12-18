import { expect, it } from 'vitest'
import { approvalRosterLabel, parseApprovers } from './application-summary'
it('历史名单保留姓名中的顿号，不推算人数', () => {
  expect(approvalRosterLabel(parseApprovers({ approverNames: '张、三、王明' }))).toBe('张、三、王明')
})
it('保留步骤顺序，并按快照去重人数展示', () => {
  const approvers = [{ name: '张、三' }, { name: '张、三' }]
  expect(approvalRosterLabel(parseApprovers({ approvers, approverCount: 1 }))).toBe('张、三')
  expect(approvalRosterLabel(parseApprovers({ approvers, approverCount: 2 }))).toBe('张、三 等2人')
  expect(parseApprovers({ approvers, approverCount: 1 }).approvers).toEqual(approvers)
  expect(approvalRosterLabel(parseApprovers({ approvers: [], approverCount: 0 }))).toBe('未记录')
})
it('拒绝无效名单和不可能的人数', () => {
  for (const approvers of [null, '张三', [{ name: ' ' }], [{ name: 1 }]])
    expect(() => parseApprovers({ approvers, approverCount: 1 })).toThrow()
  expect(() => parseApprovers({ approvers: [], approverCount: 1 })).toThrow()
})
