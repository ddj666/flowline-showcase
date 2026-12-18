import { BrowserRouter } from 'react-router'
import { registerRouterNavigate } from '@/shared/navigation/navigation'
import { codeFixture, observe } from '@/shared/testing/jsdom-hook-fixture'
import type { ReadApplicationPage } from '@/shared/types/application'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { fetchGoApplicationPage } from '../api/read'
import { useApplicationsListController } from './useApplicationsListController'

vi.mock('../api/read', () => ({ fetchGoApplicationPage: vi.fn() }))
vi.mock('@/shared/session/queries', async (original) => ({
  ...(await original<typeof import('@/shared/session/queries')>()),
  useSessionQuery: () => ({ data: undefined }),
}))
vi.mock('@/shared/session/session-state', async (original) => ({
  ...(await original<typeof import('@/shared/session/session-state')>()),
  useSessionReady: () => true,
}))

it('翻页保留已应用的筛选和完整地址，换条数回到第一页', async () => {
  const fixture = codeFixture()
  const navigate = vi.fn((path: string) => {
    fixture.win.history.replaceState(null, '', path)
    fixture.win.dispatchEvent(new fixture.win.PopStateEvent('popstate'))
  })
  const unregister = registerRouterNavigate(navigate)
  let resolvePage!: (value: ReadApplicationPage) => void
  const pending = new Promise<ReadApplicationPage>((resolve) => {
    resolvePage = resolve
  })
  const reply = (page: number, pageSize: number): ReadApplicationPage => ({
    items: [],
    total: 100,
    page,
    pageSize,
  })
  vi.mocked(fetchGoApplicationPage).mockImplementation(async (_scope, filters) => {
    if (filters?.keyword === 'new') return new Promise(() => {})
    if (filters?.page === 3) return pending
    return reply(filters?.page ?? 1, filters?.pageSize ?? 10)
  })
  fixture.win.history.replaceState(null, '', '/applications?keyword=old&fromDate=2026-12-01&page=2&pageSize=10')
  let list!: ReturnType<typeof useApplicationsListController>
  function Capture() {
    list = useApplicationsListController()
    return null
  }

  try {
    await fixture.render(
      <BrowserRouter window={fixture.win}>
        <Capture />
      </BrowserRouter>,
    )
    await observe(() => expect(list.applicationsQuery.data?.page).toBe(2))
    expect(list.keyword).toBe('old')
    await act(async () => list.setKeyword('new'))
    await act(async () => list.changePage(3))
    expect(navigate).toHaveBeenLastCalledWith('/applications?keyword=old&fromDate=2026-12-01&page=3&pageSize=10', true)
    expect(list.listAddress).toBe('/applications?keyword=old&fromDate=2026-12-01&page=3&pageSize=10')
    expect(list.applicationsQuery.isPlaceholderData).toBe(true)
    await act(async () => resolvePage(reply(3, 10)))
    await observe(() => expect(list.applicationsQuery.data?.page).toBe(3))

    await act(async () => list.changePageSize(20))
    expect(navigate).toHaveBeenLastCalledWith('/applications?keyword=old&fromDate=2026-12-01&page=1&pageSize=20', true)
    await observe(() => expect(list.applicationsQuery.data?.pageSize).toBe(20))

    await act(async () => list.applyFilters())
    expect(navigate).toHaveBeenLastCalledWith('/applications?keyword=new&fromDate=2026-12-01&page=1&pageSize=20', true)
    expect(list.applicationsQuery.data).toBeUndefined()
  } finally {
    resolvePage(reply(3, 10))
    unregister()
    await fixture.cleanup()
  }
})
