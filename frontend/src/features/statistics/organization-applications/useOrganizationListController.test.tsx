import { BrowserRouter } from 'react-router'
import { fetchGoApplicationPage, fetchOrganizationDepartments } from '@/features/applications'
import { registerRouterNavigate } from '@/shared/navigation/navigation'
import { readStatisticsRanges } from '@/shared/navigation/paths'
import { codeFixture, observe } from '@/shared/testing/jsdom-hook-fixture'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { useOrganizationListController } from './useOrganizationListController'

vi.mock('@/features/applications', () => ({
  fetchGoApplicationPage: vi.fn(),
  fetchOrganizationDepartments: vi.fn(),
}))
vi.mock('@/shared/session/session-state', async (original) => ({
  ...(await original<typeof import('@/shared/session/session-state')>()),
  useSessionReady: (enabled = true) => enabled,
}))

it('保持三个统计范围，组织明细清趋势时保留普通筛选', async () => {
  const fixture = codeFixture()
  const navigate = vi.fn((path: string) => {
    fixture.win.history.replaceState(null, '', path)
    fixture.win.dispatchEvent(new fixture.win.PopStateEvent('popstate'))
  })
  const unregister = registerRouterNavigate(navigate)
  const ranges = { range: 30, distributionRange: 7, durationRange: 30 }
  const initial = new URLSearchParams({
    days: '30',
    distributionDays: '7',
    durationDays: '30',
    keyword: 'Stock',
    department: '采购',
    status: '已通过',
    submittedFrom: '2026-12-01',
    completedFrom: '2026-12-09',
    completedTo: '2026-12-09',
    decision: '通过',
    page: '2',
    pageSize: '10',
  })
  fixture.win.history.replaceState(null, '', '/statistics/applications?' + initial)
  vi.mocked(fetchGoApplicationPage).mockImplementation(async (_scope, filters) => ({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 10,
    items: [],
    total: 100,
  }))
  vi.mocked(fetchOrganizationDepartments).mockResolvedValue(['采购'])
  let list!: ReturnType<typeof useOrganizationListController>
  function Capture() {
    list = useOrganizationListController()
    return null
  }
  const address = () => new URLSearchParams(fixture.win.location.search)

  try {
    await fixture.render(
      <BrowserRouter window={fixture.win}>
        <Capture />
      </BrowserRouter>,
    )
    await observe(() => expect(list.query.isSuccess).toBe(true))
    expect(fetchGoApplicationPage).toHaveBeenLastCalledWith(
      'organization',
      expect.objectContaining({ keyword: 'Stock', completedFrom: '2026-12-09', decision: '通过', page: 2 }),
      expect.anything(),
    )
    await observe(() => expect(list.departments).toEqual(['采购']))
    await act(async () => list.setDepartment('未确认'))
    await act(async () => list.changePage(3))
    expect(address().get('department')).toBe('采购')
    expect(list.page).toBe(3)
    expect(address().get('page')).toBe('3')
    await act(async () => list.changePageSize(20))
    expect(address().get('page')).toBe('1')
    expect(address().get('pageSize')).toBe('20')

    await act(async () => list.clearTrendFilters())
    for (const key of ['completedFrom', 'completedTo', 'decision']) expect(address().has(key)).toBe(false)
    for (const key of ['keyword', 'department', 'status', 'submittedFrom'])
      expect(address().get(key)).toBe(initial.get(key))
    expect(list.activeDrilldown).toBe(false)
    expect(readStatisticsRanges(fixture.win.location.search)).toEqual(ranges)
    expect(readStatisticsRanges(new URL(list.statisticsPath, 'https://localhost').search)).toEqual(ranges)

    expect(fetchOrganizationDepartments).toHaveBeenCalledTimes(1)
    await act(async () => {
      await list.refresh()
    })
    expect(fetchOrganizationDepartments).toHaveBeenCalledTimes(2)
    await act(async () => list.reset())
    expect(address().has('keyword')).toBe(false)
    expect(address().has('department')).toBe(false)
    expect(address().has('submittedFrom')).toBe(false)
  } finally {
    unregister()
    await fixture.cleanup()
  }
})
