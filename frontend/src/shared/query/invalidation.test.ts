import { QueryClient } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { getSessionEpoch } from '../session/session-state'
import { refreshDecisionCaches } from './invalidation'
import { applicationQueryKeys, statisticsListQueryKey, statisticsQueryKey } from './keys'

it('审批刷新按原身份覆盖全部统计范围和分页，可把详情留给单独读取', async () => {
  const client = new QueryClient()
  const identity = { userId: 'user-1', environmentGeneration: 'generation-1', sessionEpoch: getSessionEpoch() }
  const applicationId = 'application-1'
  const detail = applicationQueryKeys.detail(applicationId, identity)
  const list = applicationQueryKeys.list('mine', identity)
  const durations = [...statisticsQueryKey(30, identity), 'durations', { page: 2 }]
  const overview = statisticsQueryKey(14, identity)
  const otherIdentity = statisticsQueryKey(30, { ...identity, userId: 'user-2' })
  const otherEnvironment = statisticsQueryKey(30, { ...identity, environmentGeneration: 'generation-2' })
  const otherEpoch = statisticsQueryKey(30, { ...identity, sessionEpoch: identity.sessionEpoch + 1 })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  for (const key of [detail, list, durations, overview, otherIdentity, otherEnvironment, otherEpoch])
    client.setQueryData(key, {})

  try {
    await expect(refreshDecisionCaches(client, { applicationId, ...identity }, { includeDetail: false })).resolves.toBe(
      'succeeded',
    )
    expect(invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[4] === 'statistics')).toEqual([
      [{ queryKey: statisticsListQueryKey(identity) }, { throwOnError: true }],
    ])
    for (const key of [list, durations, overview]) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    for (const key of [detail, otherIdentity, otherEnvironment, otherEpoch])
      expect(client.getQueryState(key)?.isInvalidated).toBe(false)
  } finally {
    client.clear()
  }
})
