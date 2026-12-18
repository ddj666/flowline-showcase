import test from 'node:test'
import assert from 'node:assert/strict'
import { correctedPage, notices, eligibility } from '../src/features/workspaceState.ts'

test('末页缩减后刷新沿用服务端页码，列表增长不会跳回旧页', () => {
  let page = 3
  const requests = []
  for (const total of [21, 20, 21, 0]) {
    requests.push(page)
    const returned = Math.min(page, Math.max(1, Math.ceil(total / 10)))
    page = correctedPage(page, returned, true)
  }
  assert.deepEqual(requests, [3, 3, 2, 2])
  assert.equal(page, 1)
})

test('刷新未完成、失败或过期的更大页码不能覆盖当前选择', () => {
  assert.equal(correctedPage(3, 1, false), 3)
  for (const value of [undefined, 0, NaN, 1.1, 4]) assert.equal(correctedPage(2, value, true), 2)
  assert.equal(correctedPage(1, 2, true), 1)
})

test('按任务去重，最新三个提示可关闭和清空，互不污染旧状态', () => {
  const show = (state, taskId, text = taskId) => notices(state, { type: 'show', notice: { taskId, text } })
  const initial = ['A','B','C','D'].reduce((state, id) => show(state, id), [])
  const updated = show(initial, 'B', '再次核对')
  assert.deepEqual(initial.map(x => x.taskId), ['D','C','B'])
  assert.deepEqual(updated.map(x => x.text), ['再次核对','D','C'])
  const remaining = notices(updated, { type: 'dismiss', taskId: 'D' })
  assert.deepEqual(remaining.map(x => x.taskId), ['B','C'])
  assert.deepEqual(notices(remaining, { type: 'clear' }), [])
})

test('恢复结束释放终结资格，不影响其他待确认操作', () => {
  const active = eligibility(eligibility({}, 'a', true), 'b', true)
  const next = eligibility(active, 'a', false)
  assert.deepEqual(next, { b: true })
  assert.deepEqual(active, { a: true, b: true })
  assert.equal(eligibility(next, 'a', false), next)
})
