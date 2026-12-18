import { writeWithRecoveryResult } from '@/shared/recovery/write-client'
import { getSessionEpoch } from '@/shared/session/session-state'
import type { Flow } from '@/shared/types/flow'
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invalidateFlowReads } from '../../../shared/query/invalidation'
import { flowStatusMutationOptions } from './useFlowsController'

vi.mock('../../../shared/query/invalidation', () => ({ invalidateFlowReads: vi.fn() }))
vi.mock('@/shared/recovery/write-client', () => ({
  newOperationId: () => 'original-operation',
  writeWithRecoveryResult: vi.fn(),
}))

const flow: Flow = { id: 'flow-1', name: '采购流程', version: 'V1', status: '已停用', updated: '', revision: 1 }
const receipt = {
  operationId: 'original-operation',
  value: { id: flow.id },
  confirmationSource: 'response',
  recoveryCleanupStatus: 'succeeded',
} as const

const client = new QueryClient()

beforeEach(() => {
  onlineManager.setOnline(true)
  client.mount()
  vi.mocked(writeWithRecoveryResult).mockResolvedValue(receipt)
  vi.mocked(invalidateFlowReads).mockResolvedValue([])
})

afterEach(() => {
  onlineManager.setOnline(true)
  client.unmount()
  client.clear()
  vi.resetAllMocks()
})

it('回执成功而列表刷新失败时保留回执，并返回刷新失败', async () => {
  vi.mocked(invalidateFlowReads).mockRejectedValueOnce(new Error('list read failed'))
  const mutation = new MutationObserver(client, flowStatusMutationOptions(client))

  await expect(mutation.mutate({ flow, epoch: getSessionEpoch() })).resolves.toEqual({
    ...receipt,
    refreshStatus: 'failed',
  })
  expect(writeWithRecoveryResult).toHaveBeenCalledExactlyOnceWith(
    'flow.setStatus',
    {
      operationId: receipt.operationId,
      canonicalCommand: {
        action: 'updateFlowStatus',
        method: 'PUT',
        path: '/api/flows/{flowId}/status',
        targetId: flow.id,
        expectedRevision: flow.revision,
        status: 'enabled',
      },
    },
    expect.any(Function),
    expect.any(Object),
  )
  expect(invalidateFlowReads).toHaveBeenCalledExactlyOnceWith(client, undefined)
})

it('离线确认立即结束，联网后只有重新确认才发送写入', async () => {
  onlineManager.setOnline(false)
  const mutation = new MutationObserver(client, flowStatusMutationOptions(client))
  const variables = { flow, epoch: getSessionEpoch() }

  await expect(mutation.mutate(variables)).rejects.toThrow('请联网后重新确认启停')
  expect(mutation.getCurrentResult().isPaused).toBe(false)
  expect(writeWithRecoveryResult).not.toHaveBeenCalled()

  onlineManager.setOnline(true)
  await client.resumePausedMutations()
  expect(writeWithRecoveryResult).not.toHaveBeenCalled()

  await expect(mutation.mutate(variables)).resolves.toMatchObject({ refreshStatus: 'succeeded' })
  expect(writeWithRecoveryResult).toHaveBeenCalledTimes(1)
})
