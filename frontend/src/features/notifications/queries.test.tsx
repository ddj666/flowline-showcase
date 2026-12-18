import {
  NOTIFICATION_PAGE_SIZE,
  type NotificationItem,
  type NotificationPage,
  type NotificationReadReason,
} from '@/features/notifications/api'
import { useNotificationsQuery } from '@/features/notifications/queries'
import { beginSessionTransition, getSessionEpoch } from '@/shared/session/session-state'
import { codeFixture, observe } from '@/shared/testing/jsdom-hook-fixture'
import { act, useLayoutEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({
  fetch: vi.fn(),
  count: vi.fn(),
  mark: vi.fn(),
  watch: vi.fn(),
}))
vi.mock('@/features/notifications/api', async (original) => ({
  ...(await original<typeof import('@/features/notifications/api')>()),
  fetchNotifications: remote.fetch,
  fetchUnreadNotificationCount: remote.count,
  markNotificationRead: remote.mark,
}))
vi.mock('@/features/notifications/stream', () => ({ watchNotifications: remote.watch }))

type State = ReturnType<typeof useNotificationsQuery>
type Request = {
  page: number
  unread?: boolean
  signal: AbortSignal
  reason: NotificationReadReason
  resolve: (value: NotificationPage) => void
}
type Feed = { signal: AbortSignal; emit: (reason: 'ready' | 'push') => void }
let fixture: ReturnType<typeof codeFixture> | undefined

afterEach(async () => {
  await fixture?.cleanup()
  fixture = undefined
  vi.resetAllMocks()
})

function notificationsFixture() {
  fixture = codeFixture()
  const context = fixture
  const requests: Request[] = []
  const feeds: Feed[] = []
  let state: State | undefined
  remote.fetch.mockImplementation(
    (page: number, _size: number, unread: boolean | undefined, signal: AbortSignal, reason: NotificationReadReason) =>
      new Promise((resolve) => {
        requests.push({ page, unread, signal, reason, resolve })
      }),
  )
  remote.watch.mockImplementation(async (signal: AbortSignal, emit: Feed['emit']) => {
    feeds.push({ signal, emit })
  })
  Object.defineProperty(context.win.document, 'visibilityState', { configurable: true, value: 'visible' })

  function Probe({
    userId,
    environmentGeneration,
    epoch,
    open,
  }: {
    userId: string
    environmentGeneration: string
    epoch: number
    open: boolean
  }) {
    const value = useNotificationsQuery({ userId, environmentGeneration, sessionEpoch: epoch }, open)
    useLayoutEffect(() => {
      state = value
    })
    return null
  }
  return {
    ...context,
    requests,
    feeds,
    get state() {
      if (!state) throw new Error('missing notification state')
      return state
    },
    async mount(userId = 'applicant', environmentGeneration = 'sandbox', open = true) {
      const epoch = getSessionEpoch()
      await context.render(
        <Probe
          key={`${userId}:${environmentGeneration}:${epoch}`}
          userId={userId}
          environmentGeneration={environmentGeneration}
          epoch={epoch}
          open={open}
        />,
      )
    },
  }
}

function item(id: string): NotificationItem {
  return {
    id,
    eventType: 'task.activated',
    applicationId: 'app-1',
    taskId: 'task-1',
    occurredAt: '2026-11-25T00:00:00Z',
    readAt: null,
  }
}

function page(request: Request, id: string, total = 21, unreadCount = 3): NotificationPage {
  return { items: [item(id)], page: request.page, pageSize: NOTIFICATION_PAGE_SIZE, total, unreadCount }
}

it('uses only the count while closed and follows an in-flight list read with one push refresh', async () => {
  const probe = notificationsFixture()
  remote.count.mockResolvedValue(3)
  await probe.mount('applicant', 'sandbox', false)
  await observe(() => expect(probe.state.unreadCount).toBe(3))
  expect(remote.count).toHaveBeenCalledOnce()
  expect(probe.requests).toHaveLength(0)
  await probe.mount()
  await observe(() => expect(probe.requests.map((request) => request.reason)).toEqual(['open']))
  await act(async () => {
    probe.feeds[0].emit('push')
    probe.feeds[0].emit('push')
  })
  expect(probe.requests).toHaveLength(1)
  await act(async () => probe.requests[0].resolve(page(probe.requests[0], 'initial')))
  await observe(() => expect(probe.requests.map((request) => request.reason)).toEqual(['open', 'push']))
  await act(async () => probe.requests[1].resolve(page(probe.requests[1], 'after-push')))
  await observe(() => expect(probe.state.visibleItems[0].id).toBe('after-push'))
})

it('separates filters and pages; an older account response cannot appear under the new account', async () => {
  const probe = notificationsFixture()
  await probe.mount()
  await observe(() => expect(probe.requests).toHaveLength(1))
  await act(async () => probe.requests[0].resolve(page(probe.requests[0], 'applicant-all')))
  await observe(() => expect(probe.state.maxPage).toBe(3))
  await act(async () => probe.state.nextPage())
  await observe(() => expect(probe.requests[1].page).toBe(2))
  await act(async () => probe.state.changeFilter('unread'))
  await observe(() => expect(probe.requests[2]).toMatchObject({ page: 1, unread: true }))
  expect(probe.requests[1].signal.aborted).toBe(true)
  await act(async () => {
    beginSessionTransition()
  })
  await probe.mount('manager')
  await observe(() => expect(probe.requests).toHaveLength(4))
  await act(async () => {
    probe.requests[3].resolve(page(probe.requests[3], 'manager', 10, 1))
    probe.requests[2].resolve(page(probe.requests[2], 'stale-applicant', 20, 15))
  })
  await observe(() => expect(probe.state.visibleItems.map((notification) => notification.id)).toEqual(['manager']))
  expect(probe.state.unreadCount).toBe(1)
  expect(probe.feeds[0].signal.aborted).toBe(true)
})

it('rejects a same-frame second mark and rereads the count after confirmation', async () => {
  let finish: (() => void) | undefined
  remote.mark.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))
  const probe = notificationsFixture()
  await probe.mount()
  await observe(() => expect(probe.requests).toHaveLength(1))
  await act(async () => probe.requests[0].resolve(page(probe.requests[0], 'notice-1')))
  await observe(() => expect(probe.state.unreadCount).toBe(3))
  await act(async () => {
    const first = probe.state.visibleItems[0]
    void probe.state.markItemRead(first.id)
    void probe.state.markItemRead(first.id)
  })
  expect(remote.mark).toHaveBeenCalledExactlyOnceWith('notice-1')
  await act(async () => finish!())
  await observe(() => expect(probe.requests.map((request) => request.reason)).toEqual(['open', 'manual']))
  await act(async () => probe.requests[1].resolve(page(probe.requests[1], 'notice-1', 21, 2)))
  await observe(() => expect(probe.state.unreadCount).toBe(2))
})

it('leaves the unread state intact after a failed mark and lets the user reread without resending the mark', async () => {
  remote.mark.mockRejectedValue(new Error('fixture write failed'))
  const probe = notificationsFixture()
  await probe.mount()
  await observe(() => expect(probe.requests).toHaveLength(1))
  await act(async () => probe.requests[0].resolve(page(probe.requests[0], 'notice-1')))
  await observe(() => expect(probe.state.unreadCount).toBe(3))
  await act(async () => {
    await probe.state.markItemRead(probe.state.visibleItems[0].id)
  })
  await observe(() => expect(probe.state.currentError).toContain('请重新读取通知列表'))
  expect(probe.state.visibleItems[0].readAt).toBeNull()
  expect(probe.requests).toHaveLength(1)
  await act(async () => probe.state.refreshList())
  await observe(() => expect(probe.requests[1].reason).toBe('manual'))
  await act(async () => probe.requests[1].resolve(page(probe.requests[1], 'notice-1')))
  await observe(() => expect(probe.state.currentError).toBeUndefined())
  expect(remote.mark).toHaveBeenCalledOnce()
})

it('falls back to polling with a quiet event stream and resumes on visibility', async () => {
  const probe = notificationsFixture()
  const intervals = vi.spyOn(probe.win, 'setInterval')
  const clears = vi.spyOn(probe.win, 'clearInterval')
  await probe.mount()
  await observe(() => expect(probe.requests).toHaveLength(1))
  await act(async () => probe.requests[0].resolve(page(probe.requests[0], 'initial')))
  const [poll, delay] = intervals.mock.calls.find(([, ms]) => ms === 30_000)!
  expect(delay).toBe(30_000)
  if (typeof poll !== 'function') throw new Error('notification poll callback was not registered')
  await act(async () => poll())
  await observe(() => expect(probe.requests[1].reason).toBe('poll'))
  await act(async () => probe.requests[1].resolve(page(probe.requests[1], 'from-poll')))
  Object.defineProperty(probe.win.document, 'visibilityState', { configurable: true, value: 'hidden' })
  await act(async () => probe.win.document.dispatchEvent(new probe.win.Event('visibilitychange')))
  expect(probe.requests).toHaveLength(2)
  expect(clears).toHaveBeenCalledWith(intervals.mock.results[0].value)
  Object.defineProperty(probe.win.document, 'visibilityState', { configurable: true, value: 'visible' })
  await act(async () => probe.win.document.dispatchEvent(new probe.win.Event('visibilitychange')))
  await observe(() => expect(probe.requests[2].reason).toBe('focus'))
})
