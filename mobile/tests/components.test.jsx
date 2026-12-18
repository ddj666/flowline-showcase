import './nativeMocks'
import React from 'react'
import { AppState } from 'react-native'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { QueryClientProvider } from '@tanstack/react-query'
import { notices } from '../src/features/workspaceState'
import { NOTIFICATION_PAGE_SIZE } from '@flowline/core/notifications'
import { prepare } from '@flowline/core/decision'
import { queries, readBusiness } from '../src/features/session'
import { listPending, savePending, removePending } from '../src/platform/approvalJournal'
import ApprovalDetail from '../src/components/ApprovalDetail'
import MessageCenter from '../src/components/MessageCenter'
import Inbox from '../src/components/Inbox'
import Workspace from '../src/components/Workspace'

jest.mock('../src/features/session', () => ({
  queries: new (require('@tanstack/react-query').QueryClient)({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  }),
  readBusiness: jest.fn(),
  useIdentity: {
    getState: () => ({ profile: { contextId: 'ctx' } }),
    subscribe: () => () => {},
  },
}))
jest.mock('../src/platform/approvalJournal', () => ({
  listPending: jest.fn(),
  savePending: jest.fn(),
  removePending: jest.fn(),
}))

// Use parsed API fixtures. Keep the real decision command, send lock, query cache and recovery workers.
jest.mock('@flowline/core/tasks', () => ({
  ...jest.requireActual('@flowline/core/tasks'),
  parseTodoPage: (x) => x,
  parseDashboard: (x) => x,
}))
jest.mock('@flowline/core/decision', () => ({
  ...jest.requireActual('@flowline/core/decision'),
  detail: (x) => x,
  receipt: (x) => x,
  unresolved: () => false,
}))

const profile = {
  contextId: 'ctx',
  id: 'u',
  name: '主管',
  environmentGeneration: 'env',
  qualifications: ['approver'],
}
const target = { taskId: 't', applicationId: 'a', number: 'P1' }
const originalState = AppState.currentState
function wrapper({ children }) {
  return <QueryClientProvider client={queries}>{children}</QueryClientProvider>
}
beforeEach(() => {
  AppState.currentState = 'active'
  listPending.mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  queries.clear()
  for (const mock of [readBusiness, listPending, savePending, removePending]) mock.mockReset()
  AppState.currentState = originalState
})

async function loseDecisionResponse() {
  const recovery = {
    results: [],
    eligible: {},
    begin: jest.fn(),
    setSending: jest.fn(),
    check: jest.fn(),
  }
  const post = jest.fn().mockRejectedValue(new Error('offline'))
  savePending.mockImplementation(async (_, record) => listPending.mockResolvedValue([record]))
  readBusiness.mockImplementation(async (_, path, signal, body) =>
    path.endsWith('/decision')
      ? post(body)
      : {
          title: '采购',
          number: 'P1',
          revision: 1,
          canDecide: true,
          cents: 100,
          status: 'pending',
          lines: [],
          steps: [],
        },
  )
  const view = render(
    <ApprovalDetail profile={profile} owner="owner" target={target} recovery={recovery} />,
    { wrapper },
  )
  fireEvent.press(await screen.findByText('通过'))
  const confirm = screen.getAllByText('确认通过').at(-1)
  act(() => {
    fireEvent.press(confirm)
    fireEvent.press(confirm)
  })
  await screen.findByText(/结果待确认，将自动核对/)
  expect(savePending).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('通过')).toBeNull()
  expect(screen.queryByText('驳回')).toBeNull()
  return { view, recovery, post }
}

test('连续确认只签批一次，响应丢失后只能查询原操作', async () => {
  const { recovery, post } = await loseDecisionResponse()
  fireEvent.press(screen.getByText('查询原操作'))
  await waitFor(() => expect(recovery.check).toHaveBeenCalledWith('operation'))
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'operation' }))
})

test.each(['挤出', '清空'])('详情核对完成后，%s最近提示不会恢复旧警告', async (mode) => {
  const { view, recovery, post } = await loseDecisionResponse()
  if (mode === '清空') {
    fireEvent.press(screen.getByText('查询原操作'))
    await screen.findByText(/已请求核对/)
  }
  function update(action) {
    recovery.results = notices(recovery.results, action)
    view.rerender(
      <ApprovalDetail profile={profile} owner="owner" target={target} recovery={{ ...recovery }} />,
    )
  }
  const receive = (taskId) => update({ type: 'show', notice: { taskId, text: taskId + ' 已通过' } })
  listPending.mockResolvedValue([])
  readBusiness.mockResolvedValue({
    title: '采购',
    number: 'P1',
    revision: 2,
    canDecide: false,
    cents: 100,
    status: 'approved',
    lines: [],
    steps: [],
  })
  receive(target.taskId)
  await act(async () => {
    await Promise.all([
      queries.invalidateQueries({ queryKey: ['journal'] }),
      queries.invalidateQueries({ queryKey: ['ctx'] }),
    ])
  })
  await screen.findByText(/已核对/)
  await screen.findByText('已通过')
  if (mode === '清空') update({ type: 'clear' })
  else for (const other of ['b', 'c', 'd']) receive(other)
  expect(screen.queryByText(/已核对/)).toBeNull()
  expect(screen.getByText('已通过')).toBeTruthy()
  expect(screen.queryByText(/待确认|已请求核对|查询原操作/)).toBeNull()
  expect(screen.queryByText('通过')).toBeNull()
  expect(post).toHaveBeenCalledTimes(1)
})

const notification = {
  id: '00000000-0000-4000-8000-000000000001',
  applicationId: '00000000-0000-4000-8000-000000000002',
  taskId: '00000000-0000-4000-8000-000000000003',
  occurredAt: '2026-12-01T00:00:00Z',
  eventType: 'task.activated',
  readAt: null,
}
const readAt = '2026-12-02T00:00:00Z'
function openMessages(items, mark) {
  const count = jest.fn()
  readBusiness.mockImplementation(async (_, path) => {
    if (path.endsWith('/read')) return mark(path)
    const all = items()
    const unread = all.filter((item) => !item.readAt)
    const page = path.includes('unread=true') ? unread : all
    return {
      page: 1,
      pageSize: NOTIFICATION_PAGE_SIZE,
      total: page.length,
      unreadCount: unread.length,
      items: page,
    }
  })
  render(<MessageCenter profile={profile} open focused onCount={count} onCountError={jest.fn()} />, {
    wrapper,
  })
  return count
}

test('标为已读失败保留未读数，点击重试后同步列表和角标', async () => {
  let attempts = 0
  const count = openMessages(
    () => [{ ...notification, readAt: attempts < 2 ? null : readAt }],
    () => {
      if (++attempts === 1) throw new Error('offline')
    },
  )
  fireEvent.press(await screen.findByText('标为已读'))
  const retry = await screen.findByText(/已读同步失败/)
  expect(count).toHaveBeenLastCalledWith(1)
  expect(screen.getByText('● 未读')).toBeTruthy()
  fireEvent.press(retry)
  await screen.findByText('已读')
  expect(count).toHaveBeenLastCalledWith(0)
  expect(screen.queryByText(/已读同步失败/)).toBeNull()
  expect(attempts).toBe(2)
})

test('已读响应丢失，同一消息刷新为已读后自动撤下重试入口', async () => {
  let saved = false
  const mark = jest.fn(() => {
    saved = true
    throw new Error('response lost')
  })
  const count = openMessages(() => [{ ...notification, readAt: saved ? readAt : null }], mark)
  fireEvent.press(await screen.findByText('标为已读'))
  await screen.findByText('已读')
  await waitFor(() => expect(count).toHaveBeenLastCalledWith(0))
  expect(screen.queryByText(/已读同步失败/)).toBeNull()
  expect(mark).toHaveBeenCalledTimes(1)
})

test('筛选后缺失的消息保留重试，其他端已读后按 ID 清理对应提示', async () => {
  const other = {
    ...notification,
    id: '00000000-0000-4000-8000-000000000004',
    eventType: 'application.submitted',
  }
  let saved = false
  const mark = jest.fn().mockRejectedValue(new Error('offline'))
  openMessages(() => [{ ...notification, readAt: saved ? readAt : null }, other], mark)
  await screen.findAllByText('标为已读')
  for (const index of [0, 1]) {
    fireEvent.press(screen.getAllByText('标为已读')[index])
    await waitFor(() => expect(screen.getAllByText(/已读同步失败/)).toHaveLength(index + 1))
    await waitFor(() => expect(screen.getAllByText('标为已读')).toHaveLength(2))
  }
  saved = true
  fireEvent.press(screen.getByRole('tab', { name: /未读/ }))
  await waitFor(() => expect(screen.getAllByText('标为已读')).toHaveLength(1))
  expect(screen.getAllByText(/已读同步失败/)).toHaveLength(2)
  fireEvent.press(screen.getByText('全部消息'))
  await screen.findByText('已读')
  expect(screen.queryByText(/已轮到你审批 · 已读同步失败/)).toBeNull()
  expect(screen.getByText(/采购申请待审批 · 已读同步失败/)).toBeTruthy()
  expect(mark).toHaveBeenCalledTimes(2)
})

test('服务端回退到第一页后数据再增长，刷新仍请求第一页', async () => {
  let total = 11
  const pages = []
  readBusiness.mockImplementation(async (_, path) => {
    const requested = Number(path.match(/page=(\d+)/)[1])
    pages.push(requested)
    return {
      total,
      page: Math.min(requested, Math.ceil(total / 10)),
      items: [],
    }
  })
  render(<Inbox profile={profile} initial="todo" toTop={jest.fn()} />, {
    wrapper,
  })
  fireEvent.press(await screen.findByText('下一页'))
  await screen.findByText('2 / 2')
  const refresh = () =>
    act(async () => {
      await queries.invalidateQueries({ queryKey: ['ctx'] })
    })
  total = 10
  await refresh()
  await waitFor(() => expect(pages.at(-1)).toBe(1))
  total = 11
  await refresh()
  await screen.findByText('1 / 2')
  expect(pages.slice(-3)).toEqual([2, 1, 1])
})

test('审批资格撤回后新会话不再显示审批入口或读取审批记录', async () => {
  readBusiness.mockImplementation(async (_, path) => {
    if (path.startsWith('/tasks?')) return { page: 1, total: 0, items: [] }
    if (path === '/dashboard') return { todo: 0, done: 0, recent: [] }
    return { unreadCount: 0 }
  })
  const view = render(<Workspace key="ctx" profile={profile} />, { wrapper })
  fireEvent.press(screen.getByRole('tab', { name: '审批' }))
  await screen.findByText('暂无待审批申请')
  expect(listPending).toHaveBeenCalled()
  listPending.mockClear()
  readBusiness.mockClear()
  view.rerender(
    <Workspace key="new" profile={{ ...profile, contextId: 'new', qualifications: ['applicant'] }} />,
  )
  await screen.findByText('暂无申请')
  expect(screen.queryByRole('tab', { name: '审批' })).toBeNull()
  expect(screen.queryByText(/我的待办/)).toBeNull()
  expect(listPending).not.toHaveBeenCalled()
  expect(readBusiness.mock.calls.some(([, path]) => path.startsWith('/tasks'))).toBe(false)
})

test('四条回执只显示最近三条，单条和全部清除均不删除待确认日志', async () => {
  const pending = {
    ...target,
    operationId: 'legacy',
    number: 'OLD',
    contractVersion: 'old',
  }
  let journal = [
    pending,
    ...[1, 2, 3, 4].map((i) =>
      prepare({ ...target, taskId: 't' + i, number: 'P' + i }, 1, '通过', '', 'op' + i),
    ),
  ]
  listPending.mockImplementation(async () => journal)
  removePending.mockImplementation(async (_, record) => {
    journal = journal.filter((x) => x.operationId !== record.operationId)
  })
  readBusiness.mockImplementation(async (_, path) => {
    if (path.startsWith('/operations/')) return '通过'
    if (path === '/dashboard') return { todo: 0, done: 0, recent: [] }
    return { unreadCount: 0 }
  })
  render(<Workspace profile={profile} />, { wrapper })
  await waitFor(() => expect(removePending).toHaveBeenCalledTimes(4))
  await waitFor(() => expect(screen.getAllByText(/^已核对/)).toHaveLength(3))
  expect(screen.queryByText(/^已核对 · P1/)).toBeNull()
  fireEvent.press(screen.getByLabelText(/关闭提示 P4/))
  expect(screen.getAllByText(/^已核对/)).toHaveLength(2)
  fireEvent.press(screen.getByText(/清除全部提示/))
  expect(screen.queryByText(/^已核对/)).toBeNull()
  expect(screen.getByText(/待确认 · OLD/)).toBeTruthy()
  expect(journal).toEqual([pending])
  expect(removePending).toHaveBeenCalledTimes(4)
})
