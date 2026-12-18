import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePendingOperations, type RecoveryDecisionRefresh } from '@/app/layout/usePendingOperations'
import type { TaskDecisionOutcome } from '@/features/approvals'
import { registerConfirmDialog } from '@/shared/navigation/navigation'
import { taskDecisionOutcomeKey } from '@/shared/query/keys'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import type { AllowedRecovery, ApplicationOperationReadDto, RecoveryResultHandler } from '@/shared/recovery/types'
import { checkOperation, clearRecoveryRecord, finalizeOperation } from '@/shared/recovery/write-client'
import { codeFixture, observe } from '@/shared/testing/jsdom-hook-fixture'

vi.mock('@/shared/recovery/write-client', async (original) => ({
  ...(await original<typeof import('@/shared/recovery/write-client')>()),
  checkOperation: vi.fn(),
  clearRecoveryRecord: vi.fn(),
  finalizeOperation: vi.fn(),
}))
const { listRecoveries } = vi.hoisted(() => ({
  listRecoveries: vi.fn<typeof import('@/shared/recovery/records').listRecoveries>(),
}))
vi.mock('@/shared/recovery/records', async (original) => {
  const records = await original<typeof import('@/shared/recovery/records')>()
  return {
    ...records,
    recoveryListQueryOptions: (enabled: boolean) => ({
      ...records.recoveryListQueryOptions(enabled),
      queryFn: listRecoveries,
    }),
  }
})
vi.mock('@/shared/session/session-state', async (original) => ({
  ...(await original<typeof import('@/shared/session/session-state')>()),
  useSessionReady: () => true,
}))
const sessionRefetch = vi.fn()
vi.mock('@/shared/session/queries', () => ({ useSessionQuery: () => ({ refetch: sessionRefetch }) }))

let fixture: ReturnType<typeof codeFixture>
beforeEach(() => {
  vi.resetAllMocks()
  fixture = codeFixture()
  vi.mocked(listRecoveries).mockResolvedValue([])
})
afterEach(async () => fixture.cleanup())

it('待确认面板只在用户确认后终结原操作，清理本地记录并重新读取', async () => {
  const record: AllowedRecovery = {
    id: 'record-1',
    operationId: 'operation-1',
    userId: 'user-1',
    environmentGeneration: 'environment-1',
    action: 'application.saveDraft',
    inputSnapshot: {},
    contractVersion: WRITE_CONTRACT,
    createdAt: '2026-11-25T00:00:00Z',
    access: 'allowed',
  }
  const response: Omit<ApplicationOperationReadDto, 'status'> = {
    id: record.operationId,
    action: record.action,
    contractVersion: WRITE_CONTRACT,
  }
  vi.mocked(listRecoveries).mockResolvedValueOnce([record])
  vi.mocked(checkOperation).mockResolvedValue({ ...response, status: 'pending' })
  vi.mocked(finalizeOperation).mockResolvedValue({ ...response, status: 'finalized' })
  vi.mocked(clearRecoveryRecord).mockResolvedValue('succeeded')
  const onResult = vi.fn<RecoveryResultHandler>().mockResolvedValue({ handled: false })
  const refresh = vi.fn()
  const modal = vi.fn<Parameters<typeof registerConfirmDialog>[0]>()
  const unregister = registerConfirmDialog(modal)
  let panel!: ReturnType<typeof usePendingOperations>
  function Capture() {
    panel = usePendingOperations(onResult, refresh)
    return null
  }

  try {
    await fixture.render(<Capture />)
    await observe(() => expect(panel.unconfirmed.map(({ recovery }) => recovery.id)).toEqual([record.id]))
    expect(checkOperation).toHaveBeenCalledExactlyOnceWith(record.operationId, WRITE_CONTRACT)
    panel.confirmStopOperation(record)
    expect(finalizeOperation).not.toHaveBeenCalled()
    const options = modal.mock.calls[0][0]
    await act(async () => {
      await options.onOk?.()
    })
    await observe(() => expect(panel.unconfirmed).toEqual([]))
    expect(finalizeOperation).toHaveBeenCalledExactlyOnceWith(record.operationId, WRITE_CONTRACT)
    expect(clearRecoveryRecord).toHaveBeenCalledExactlyOnceWith(record.id, fixture.client, true)
    expect(panel.message).toContain('原操作已终结')
    expect(refresh).not.toHaveBeenCalled()
  } finally {
    unregister()
  }
})

it('分别保留两笔已确认提交，只重试指定记录的清理', async () => {
  const records: AllowedRecovery[] = ['1', '2'].map((number) => ({
    id: 'record-' + number,
    operationId: 'operation-' + number,
    userId: 'user-1',
    environmentGeneration: 'environment-1',
    action: 'application.submit',
    inputSnapshot: { applicationId: 'application-' + number },
    contractVersion: WRITE_CONTRACT,
    createdAt: '2026-11-25T00:00:00Z',
    access: 'allowed',
  }))
  vi.mocked(listRecoveries).mockResolvedValue(records)
  vi.mocked(checkOperation).mockImplementation(async (id) => ({
    id,
    action: 'application.submit',
    contractVersion: WRITE_CONTRACT,
    status: 'succeeded',
  }))
  vi.mocked(clearRecoveryRecord).mockResolvedValue('succeeded')
  const onResult: RecoveryResultHandler = async (_client, record) => {
    const keep = record.id === records[0].id
    return {
      handled: true,
      confirmed: true,
      keep,
      submissionResult: {
        operationId: record.operationId,
        recoveryId: record.id,
        applicationId: (record.inputSnapshot as { applicationId: string }).applicationId,
        refreshFailed: !keep,
        cleanupFailed: keep,
      },
    }
  }
  const refresh = vi.fn()
  let panel!: ReturnType<typeof usePendingOperations>
  function Capture() {
    panel = usePendingOperations(onResult, refresh)
    return null
  }

  await fixture.render(<Capture />)
  await observe(() => {
    expect(panel.submissionResults.map((item) => item.operationId)).toEqual(records.map((record) => record.operationId))
    expect(panel.unconfirmed).toMatchObject([{ recovery: { id: records[0].id }, confirmed: true }])
  })
  await act(async () => panel.retrySubmissionCleanup(panel.submissionResults[0]))
  expect(clearRecoveryRecord).toHaveBeenCalledExactlyOnceWith(records[0].id, fixture.client)
  expect(panel.submissionResults.map((item) => [item.cleanupFailed, item.refreshFailed])).toEqual([
    [false, false],
    [false, true],
  ])
  expect(finalizeOperation).not.toHaveBeenCalled()

  await act(async () => panel.dismissSubmissionResult(records[0].operationId))
  expect(panel.submissionResults.map((item) => item.operationId)).toEqual([records[1].operationId])
})

it('两笔已确认审批各自保留重试入口，重试成功只移除对应审批', async () => {
  const approvals: AllowedRecovery[] = ['1', '2'].map((number) => ({
    id: 'decision-record-' + number,
    operationId: 'decision-operation-' + number,
    userId: 'user-1',
    environmentGeneration: 'environment-1',
    action: 'task.decision',
    inputSnapshot: { applicationId: 'application-' + number },
    contractVersion: WRITE_CONTRACT,
    createdAt: '2026-11-25T00:00:00Z',
    access: 'allowed',
  }))
  vi.mocked(listRecoveries).mockResolvedValue(approvals)
  vi.mocked(checkOperation).mockImplementation(async (id) => ({
    id,
    action: 'task.decision',
    contractVersion: WRITE_CONTRACT,
    status: 'succeeded',
  }))
  const onResult: RecoveryResultHandler = async (client, record) => {
    const followUp = {
      operationId: record.operationId,
      applicationId: (record.inputSnapshot as { applicationId: string }).applicationId,
      taskId: 'task-' + record.id,
    }
    client.setQueryData<TaskDecisionOutcome>(taskDecisionOutcomeKey(followUp.taskId), {
      ...followUp,
      status: 'succeeded',
      refreshStatus: 'failed',
      cleanupStatus: 'succeeded',
    })
    return { handled: true, confirmed: true, followUp }
  }
  const refresh = vi
    .fn<RecoveryDecisionRefresh>()
    .mockResolvedValueOnce('failed')
    .mockImplementationOnce(async (client, followUp) => {
      client.setQueryData<TaskDecisionOutcome>(
        taskDecisionOutcomeKey(followUp.taskId),
        (current) => current && { ...current, refreshStatus: 'succeeded' },
      )
      return 'succeeded'
    })
  let panel!: ReturnType<typeof usePendingOperations>
  function Capture() {
    panel = usePendingOperations(onResult, refresh)
    return null
  }

  await fixture.render(<Capture />)
  await observe(() =>
    expect(panel.decisionFollowUps.map((item) => item.operationId)).toEqual(
      approvals.map((record) => record.operationId),
    ),
  )
  const [first, second] = panel.decisionFollowUps
  await act(async () => panel.retryDecisionRefresh(first))
  expect(panel.decisionFollowUps).toEqual([first, second])
  await act(async () => panel.retryDecisionRefresh(second))
  expect(refresh.mock.calls).toEqual([
    [fixture.client, first],
    [fixture.client, second],
  ])
  await observe(() => expect(panel.decisionFollowUps).toEqual([first]))

  // 详情页重试成功会更新同一个审批结果，恢复面板也随之移除入口。
  await act(async () => {
    fixture.client.setQueryData<TaskDecisionOutcome>(
      taskDecisionOutcomeKey(first.taskId),
      (current) => current && { ...current, refreshStatus: 'succeeded' },
    )
  })
  await observe(() => expect(panel.decisionFollowUps).toEqual([]))
  expect(finalizeOperation).not.toHaveBeenCalled()
})
