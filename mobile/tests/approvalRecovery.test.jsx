import './nativeMocks'
import React from 'react'
import { AppState } from 'react-native'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { notifyManager, QueryClientProvider } from '@tanstack/react-query'
import { prepare, version } from '@flowline/core/decision'
import { target, task, success } from '../../packages/flowline-core/cases.ts'
import { db, write } from 'expo-sqlite'
import { queries, readBusiness, useIdentity } from '../src/features/session'
import { listPending, savePending } from '../src/platform/approvalJournal'
import Workspace from '../src/components/Workspace'

jest.mock('../src/features/session', () => ({
  queries: new (require('@tanstack/react-query').QueryClient)({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  }),
  readBusiness: jest.fn(),
  useIdentity: require('zustand/vanilla').createStore(() => ({})),
}))

// Exercise the journal's own schema, statements and JSON. Native encryption is outside Jest.
jest.mock('expo-file-system', () => ({
  File: class {
    exists = true
  },
}))
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => '0'.repeat(64) }))
jest.mock('expo-sqlite', () => {
  const db = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:')
  const write = jest.fn()
  return {
    db,
    write,
    defaultDatabaseDirectory: '/test',
    openDatabaseAsync: async () => ({
      getFirstAsync: async () => ({ cipher_version: 'mock' }),
      execAsync: async (sql) => db.exec(sql),
      getAllAsync: async (sql, ...args) => db.prepare(sql).all(...args),
      runAsync: write,
    }),
  }
})

const manager = {
  contextId: 'A',
  id: 'manager',
  name: '主管',
  environmentGeneration: 'env',
  qualifications: ['approver'],
}
const owner = JSON.stringify(['env', 'manager'])
const pending = prepare(target, 3, '通过', '', 'operation')
const result = { ...success, applicationRevision: 4 }
const confirmed = {
  operationId: 'operation',
  contractVersion: version,
  action: 'decideTask',
  status: 'succeeded',
  result,
}
const lookup = jest.fn()
const post = jest.fn()
const listeners = new Set()
const originalState = AppState.currentState
const waiting = /待确认 · CG/
const approved = '已核对 · CG · 申请已通过'
let showTask

function application() {
  return {
    application: showTask ? task.application : { ...task.application, revision: 4, status: 'approved' },
    tasks: [showTask ? task : { ...task, status: 'done' }],
    values: {
      purpose: '办公',
      needDate: '2026-12-25',
      lines: [{ name: '显示器', unit: '台', quantity: 1, unitPriceCents: 256100, subtotalCents: 256100 }],
    },
    approvalSteps: [
      {
        name: '主管审批',
        approver: { id: 'manager', name: '主管' },
        taskId: 't',
        state: showTask ? 'active' : 'approved',
      },
    ],
  }
}

beforeAll(() =>
  notifyManager.setNotifyFunction((notify) => {
    act(notify)
  }),
)
beforeEach(async () => {
  write.mockReset().mockImplementation(async (sql, ...args) => db.prepare(sql).run(...args))
  await listPending(owner)
  showTask = false
  AppState.currentState = 'active'
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, fn) => {
    if (type === 'change') listeners.add(fn)
    return { remove: () => listeners.delete(fn) }
  })
  useIdentity.setState({ profile: manager })
  lookup.mockResolvedValue(confirmed)
  post.mockImplementation(async () => {
    showTask = false
    return result
  })
  readBusiness.mockImplementation(async (context, path, signal, body) => {
    if (path === '/dashboard')
      return {
        myTodoCount: Number(showTask),
        myDoneCount: 0,
        myApplicationCount: 0,
        myDraftCount: 0,
        myPendingCount: 0,
        todoTasks: showTask ? [task] : [],
        recentApplications: [],
      }
    if (path === '/notifications/unread-count') return { unreadCount: 0 }
    if (path === '/applications/a') return application()
    if (path.endsWith('/decision')) return post(context, path, body)
    if (path.startsWith('/operations/')) return lookup(context, path, signal, body)
    throw new Error(path)
  })
})
afterEach(() => {
  cleanup()
  queries.clear()
  jest.restoreAllMocks()
  listeners.clear()
  AppState.currentState = originalState
  db.exec('DELETE FROM pending')
  for (const mock of [post, lookup, readBusiness]) mock.mockReset()
})
afterAll(() => {
  notifyManager.setNotifyFunction((notify) => notify())
  db.close()
})

function page(profile = manager) {
  return (
    <QueryClientProvider client={queries}>
      <Workspace key={profile.contextId} profile={profile} />
    </QueryClientProvider>
  )
}
function switchTo(view, profile) {
  act(() => {
    useIdentity.setState({ profile })
    queries.clear()
    view.rerender(page(profile))
  })
}
async function change(state) {
  await act(async () => {
    AppState.currentState = state
    for (const listener of [...listeners]) listener(state)
  })
}
async function sign() {
  showTask = true
  const view = render(page())
  fireEvent.press(await screen.findByText('设备'))
  fireEvent.press(await screen.findByText('通过'))
  fireEvent.press(screen.getAllByText('确认通过').at(-1))
  return view
}

test('日志插入失败时不签批，主管可以重新选择', async () => {
  write.mockRejectedValueOnce(new Error('SQLITE_FULL'))
  await sign()
  await screen.findByText(/未能核对申请或保存加密记录/)
  expect(write.mock.calls[0][0]).toMatch(/^INSERT/)
  expect(await listPending(owner)).toEqual([])
  expect(post).not.toHaveBeenCalled()
  expect(lookup).not.toHaveBeenCalled()
  fireEvent.press(screen.getByText('通过'))
  expect(screen.getAllByText('确认通过').length).toBeGreaterThan(0)
})

test('签批与补查均已确认但删除失败，恢复后只重试清理', async () => {
  let saved
  const response = Promise.withResolvers()
  lookup.mockReturnValueOnce(response.promise)
  post.mockImplementationOnce(async () => {
    saved = await listPending(owner)
    showTask = false
    write.mockRejectedValueOnce(new Error('busy')).mockRejectedValueOnce(new Error('busy'))
    return result
  })
  await sign()
  await screen.findByText('申请已通过。清理未完成，请再次查询。')
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
  expect(await listPending(owner)).toEqual(saved)
  expect(saved).toEqual([{ ...pending, createdAt: expect.any(String) }])
  await act(async () => {
    response.resolve(confirmed)
  })
  expect(write.mock.calls.map(([sql]) => sql.split(' ')[0])).toEqual(['INSERT', 'DELETE', 'DELETE'])
  expect(await listPending(owner)).toEqual(saved)
  expect(screen.queryByText('通过')).toBeNull()
  fireEvent.press(screen.getByText('查询原操作'))
  await waitFor(async () => expect(await listPending(owner)).toEqual([]))
  fireEvent.press(screen.getByText('‹ 返回'))
  await screen.findByText(approved)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith(
    'A',
    '/tasks/t/decision',
    expect.objectContaining({ operationId: 'operation', result: 'approved' }),
  )
  expect(lookup).toHaveBeenCalledTimes(1)
})

test('切换账号后旧查询迟到，保留原账号日志，重新登录才能确认', async () => {
  await savePending(owner, pending)
  const late = Promise.withResolvers()
  lookup.mockReturnValueOnce(late.promise)
  const view = render(page())
  await screen.findByText(waiting)
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
  switchTo(view, { ...manager, id: 'other', contextId: 'B', name: '另一主管' })
  await screen.findByText('暂无审批任务')
  expect(lookup.mock.calls[0][2].aborted).toBe(true)
  await act(async () => {
    late.resolve(confirmed)
  })
  expect(screen.queryByText(waiting)).toBeNull()
  expect(screen.queryByText(/已核对/)).toBeNull()
  expect(await listPending(owner)).toEqual([pending])
  switchTo(view, { ...manager, contextId: 'A2' })
  await screen.findByText(approved)
  expect(lookup.mock.calls.map(([ctx]) => ctx)).toEqual(['A', 'A2'])
  expect(await listPending(owner)).toEqual([])
  expect(post).not.toHaveBeenCalled()
})

test('退到后台中止查询，忽略迟到结果，回到前台只核对原操作', async () => {
  await savePending(owner, pending)
  const late = Promise.withResolvers()
  lookup.mockReturnValueOnce(late.promise)
  render(page())
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
  await change('background')
  expect(lookup.mock.calls[0][2].aborted).toBe(true)
  await act(async () => {
    late.resolve(confirmed)
  })
  expect(await listPending(owner)).toEqual([pending])
  expect(lookup).toHaveBeenCalledTimes(1)
  await change('active')
  await screen.findByText(approved)
  expect(lookup.mock.calls.map(([, path, , body]) => [path, body])).toEqual([
    ['/operations/operation', undefined],
    ['/operations/operation', undefined],
  ])
  expect(await listPending(owner)).toEqual([])
  expect(post).not.toHaveBeenCalled()
})

test.each([
  ['编号不符', { ...confirmed, operationId: 'another' }],
  ['契约过期', { ...confirmed, contractVersion: 'obsolete' }],
  ['任务不符', { ...confirmed, result: { ...result, taskId: 'another' } }],
  ['修订未推进', { ...confirmed, result: { ...result, applicationRevision: 3 } }],
])('%s的回执不能清理日志，再次核对可恢复', async (_, invalid) => {
  await savePending(owner, pending)
  lookup.mockResolvedValueOnce(invalid)
  render(page())
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
  await change('background')
  expect(screen.getByText(waiting)).toBeTruthy()
  expect(screen.queryByText(/已核对/)).toBeNull()
  expect(await listPending(owner)).toEqual([pending])
  await change('active')
  await screen.findByText(approved)
  expect(await listPending(owner)).toEqual([])
  expect(post).not.toHaveBeenCalled()
})

test.each([
  [
    '多级通过',
    pending,
    { ...confirmed, result: { ...result, applicationStatus: 'pending' } },
    '本步已通过，等待下一位审批人',
  ],
  [
    '审批驳回',
    prepare(target, 3, '驳回', '预算不足', 'operation'),
    { ...confirmed, result: { ...result, applicationStatus: 'rejected', result: 'rejected' } },
    '申请已驳回',
  ],
  [
    '任务失效',
    pending,
    { ...confirmed, status: 'rejected', result: undefined, error: { code: 'TASK_NOT_ACTIVE' } },
    '该审批任务已失效，请核对最新状态',
  ],
])('%s按真实回执展示并清理', async (_, record, response, message) => {
  await savePending(owner, record)
  lookup.mockResolvedValueOnce(response)
  render(page())
  await screen.findByText('已核对 · CG · ' + message)
  expect(await listPending(owner)).toEqual([])
  expect(post).not.toHaveBeenCalled()
})

test('旧契约日志保留并提示人工核对', async () => {
  const old = { ...pending, contractVersion: 'obsolete' }
  await savePending(owner, old)
  render(page())
  await screen.findByText(/版本不支持，请人工核对/)
  await change('background')
  await change('active')
  expect(await listPending(owner)).toEqual([old])
  expect(lookup).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

test('保存中切换账号，写入完成也不能再发送签批', async () => {
  const gate = Promise.withResolvers()
  write.mockImplementationOnce(async (sql, ...args) => {
    await gate.promise
    return db.prepare(sql).run(...args)
  })
  const view = await sign()
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
  showTask = false
  switchTo(view, { ...manager, id: 'other', contextId: 'B', name: '另一主管' })
  await screen.findByText('暂无审批任务')
  await act(async () => {
    gate.resolve()
  })
  expect(await listPending(owner)).toEqual([{ ...pending, createdAt: expect.any(String) }])
  expect(await listPending(JSON.stringify(['env', 'other']))).toEqual([])
  expect(screen.queryByText(waiting)).toBeNull()
  expect(post).not.toHaveBeenCalled()
  expect(lookup).not.toHaveBeenCalled()
})

test('直接回执修订过期，进入待确认后仅按原编号核对', async () => {
  const response = Promise.withResolvers()
  post.mockResolvedValueOnce({ ...result, applicationRevision: 3 })
  lookup.mockReturnValueOnce(response.promise)
  await sign()
  await screen.findByText(/结果待确认，将自动核对/)
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
  expect(lookup.mock.calls[0][1]).toBe('/operations/operation')
  expect(await listPending(owner)).toEqual([{ ...pending, createdAt: expect.any(String) }])
  expect(screen.queryByText('通过')).toBeNull()
  showTask = false
  await act(async () => {
    response.resolve(confirmed)
  })
  await waitFor(async () => expect(await listPending(owner)).toEqual([]))
  fireEvent.press(screen.getByText('‹ 返回'))
  await screen.findByText(approved)
  expect(post).toHaveBeenCalledTimes(1)
  expect(lookup).toHaveBeenCalledTimes(1)
})
