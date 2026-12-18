import React from 'react'
import { AppState } from 'react-native'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { QueryClientProvider } from '@tanstack/react-query'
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
jest.mock('../src/platform/runtime', () => ({
  origin: 'https://test.invalid',
}))
jest.mock('expo-crypto', () => ({ randomUUID: () => 'operation' }))
jest.mock('expo-network', () => ({
  addNetworkStateListener: () => ({ remove() {} }),
}))
jest.mock('expo-router', () => ({
  useFocusEffect: require('react').useEffect,
}))
jest.mock('react-native-svg', () => ({
  __esModule: true,
  default: 'Svg',
  Circle: 'Circle',
  Path: 'Path',
  Rect: 'Rect',
}))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}))
jest.mock('../src/components/AccountPanel', () => ({
  SessionCooldown: () => null,
}))

// Use parsed API fixtures. Keep the real decision command, send lock, query cache and recovery workers.
jest.mock('@flowline/core/tasks', () => ({
  ...jest.requireActual('@flowline/core/tasks'),
  parseTodoPage: (x) => x,
  parseDashboard: (x) => x,
}))
jest.mock('@flowline/core/notifications', () => ({
  NOTIFICATION_PAGE_SIZE: 10,
  parseNotificationPage: (x) => x,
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

test('连续确认只签批一次，响应丢失后只能查询原操作', async () => {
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
  render(<ApprovalDetail profile={profile} owner="owner" target={target} recovery={recovery} />, { wrapper })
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
  fireEvent.press(screen.getByText('查询原操作'))
  await waitFor(() => expect(recovery.check).toHaveBeenCalledWith('operation'))
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'operation' }))
})

test('标为已读失败保留未读数，点击重试后同步列表和角标', async () => {
  const count = jest.fn()
  let attempts = 0
  readBusiness.mockImplementation(async (_, path) => {
    if (path === '/notifications/n/read') {
      if (++attempts === 1) throw new Error('offline')
      return
    }
    return {
      page: 1,
      total: 1,
      unreadCount: attempts < 2 ? 1 : 0,
      items: [
        {
          id: 'n',
          applicationId: 'a',
          occurredAt: '2026-12-01T00:00:00Z',
          eventType: 'task.activated',
          readAt: attempts < 2 ? null : '2026-12-02T00:00:00Z',
        },
      ],
    }
  })
  render(<MessageCenter profile={profile} open focused onCount={count} onCountError={jest.fn()} />, {
    wrapper,
  })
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
  readBusiness.mockImplementation(async (_, path) =>
    path === '/dashboard' ? { todo: 0, done: 0, recent: [] } : { unreadCount: 0 },
  )
  const view = render(<Workspace key="ctx" profile={profile} />, { wrapper })
  fireEvent.press(screen.getByRole('tab', { name: '审批' }))
  await screen.findByText(/我的待办/)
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
