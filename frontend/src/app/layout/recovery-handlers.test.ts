import { QueryClient } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import { completeRecoveredSubmission } from '@/features/applications/purchase-form/submission'
import { refreshDecisionCaches } from '@/shared/query/invalidation'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import type { AllowedRecovery, ApplicationOperationReadDto } from '@/shared/recovery/types'
import { clearRecoveryRecord, linkRecoveryTarget } from '@/shared/recovery/write-client'
import { fetchSession } from '@/shared/session/session'
import { getSessionEpoch } from '@/shared/session/session-state'
import { recoverOperation as recoverOperationResult } from './usePendingOperations'

vi.mock('@/features/applications/purchase-form/submission', () => ({ completeRecoveredSubmission: vi.fn() }))
vi.mock('@/shared/query/invalidation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/query/invalidation')>()),
  refreshDecisionCaches: vi.fn(),
}))
vi.mock('@/shared/session/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/session/session')>()),
  fetchSession: vi.fn(),
}))
vi.mock('@/shared/recovery/write-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/recovery/write-client')>()),
  clearRecoveryRecord: vi.fn(),
  linkRecoveryTarget: vi.fn(),
}))

const client = new QueryClient()
const epoch = getSessionEpoch()
const application = { applicationId: 'application-1', applicationNo: 'CG-01', revision: 1 }
const draftReceipt = { ...application, status: 'draft', operationStatus: 'succeeded' }

function record(action: string, inputSnapshot: unknown = {}): AllowedRecovery {
  return {
    id: 'record-1',
    operationId: 'operation-1',
    userId: 'user-1',
    environmentGeneration: 'environment-1',
    action,
    inputSnapshot,
    contractVersion: WRITE_CONTRACT,
    createdAt: '2026-11-25T00:00:00Z',
    access: 'allowed',
  }
}

function approvalRecord() {
  return record('task.decision', {
    taskId: 'task-1',
    applicationId: application.applicationId,
    expectedRevision: 1,
    result: '通过',
    opinion: '',
  })
}

function response(
  recovery: AllowedRecovery,
  status: ApplicationOperationReadDto['status'] = 'succeeded',
  result?: unknown,
): ApplicationOperationReadDto {
  return { id: recovery.operationId, action: recovery.action, contractVersion: WRITE_CONTRACT, status, result }
}

beforeEach(() => {
  vi.resetAllMocks()
})

it('草稿恢复成功时绑定回执的申请，保留记录供对应表单核对', async () => {
  const recovery = record('application.saveDraft')
  await expect(
    recoverOperationResult(client, recovery, response(recovery, 'succeeded', draftReceipt), epoch),
  ).resolves.toEqual({
    handled: true,
    keep: true,
    confirmed: true,
    message: '草稿 CG-01 已保存，请从对应表单核对。',
  })
  expect(linkRecoveryTarget).toHaveBeenCalledWith(recovery, application.applicationId, client)
})

it('草稿拒绝时保留原输入，终结结果继续走通用处理', async () => {
  const recovery = record('application.saveDraft')
  await expect(recoverOperationResult(client, recovery, response(recovery, 'rejected'), epoch)).resolves.toMatchObject({
    handled: true,
    keep: true,
    message: expect.stringContaining('原采购保存已被拒绝'),
  })
  await expect(recoverOperationResult(client, recovery, response(recovery, 'finalized'), epoch)).resolves.toEqual({
    handled: false,
  })
  expect(linkRecoveryTarget).not.toHaveBeenCalled()
})

it('提交已确认时分别处理刷新失败与清理失败', async () => {
  const recovery = record('application.submit', { applicationId: application.applicationId })
  const result = response(recovery)
  const receipt = { ...application, taskId: 'task-1', submittedAt: '2026-11-25T00:00:00Z' }
  vi.mocked(completeRecoveredSubmission)
    .mockResolvedValueOnce({ ...receipt, refreshStatus: 'failed', cleanupStatus: 'succeeded' })
    .mockResolvedValueOnce({ ...receipt, refreshStatus: 'succeeded', cleanupStatus: 'failed' })

  await expect(recoverOperationResult(client, recovery, result, epoch)).resolves.toMatchObject({
    handled: true,
    keep: false,
    confirmed: true,
    submissionResult: {
      operationId: recovery.operationId,
      recoveryId: recovery.id,
      applicationId: application.applicationId,
      refreshFailed: true,
      cleanupFailed: false,
    },
  })
  expect(completeRecoveredSubmission).toHaveBeenCalledWith(client, recovery, result, epoch)
  await expect(recoverOperationResult(client, recovery, result, epoch)).resolves.toMatchObject({
    handled: true,
    keep: true,
    confirmed: true,
    submissionResult: { applicationId: application.applicationId, refreshFailed: false, cleanupFailed: true },
  })
})

it('审批成功而刷新失败时，返回原操作的补刷新入口', async () => {
  const recovery = approvalRecord()
  const result = response(recovery, 'succeeded', {
    taskId: 'task-1',
    applicationId: application.applicationId,
    result: 'approved',
    applicationStatus: 'approved',
    applicationRevision: 2,
    completedAt: '2026-11-25T00:00:00Z',
    operationStatus: 'succeeded',
  })
  vi.mocked(fetchSession).mockResolvedValueOnce({
    id: recovery.userId,
    environmentGeneration: recovery.environmentGeneration,
    contextId: 'session-1',
    name: '审批人',
    department: '采购',
    qualifications: ['approver'],
  })
  vi.mocked(refreshDecisionCaches).mockResolvedValueOnce('failed')
  vi.mocked(clearRecoveryRecord).mockResolvedValueOnce('succeeded')

  await expect(recoverOperationResult(client, recovery, result, epoch)).resolves.toMatchObject({
    handled: true,
    keep: false,
    confirmed: true,
    followUp: { operationId: recovery.operationId, applicationId: application.applicationId, taskId: 'task-1' },
    message: expect.stringContaining('业务成功；页面数据刷新失败'),
  })
  expect(clearRecoveryRecord).toHaveBeenCalledWith(recovery.id, client)
})

it.each(['rejected', 'finalized'] as const)('审批状态为 %s 时按清理结果决定是否保留记录', async (status) => {
  const recovery = approvalRecord()
  const result = response(recovery, status)
  vi.mocked(clearRecoveryRecord).mockResolvedValueOnce('succeeded').mockResolvedValueOnce('failed')

  await expect(recoverOperationResult(client, recovery, result, epoch)).resolves.toEqual({
    handled: true,
    keep: false,
    confirmed: true,
  })
  expect(clearRecoveryRecord).toHaveBeenCalledWith(recovery.id, client)
  await expect(recoverOperationResult(client, recovery, result, epoch)).resolves.toEqual({
    handled: true,
    keep: true,
    confirmed: true,
  })
})

it('创建流程成功后保留原记录并提示回新建页核对', async () => {
  const recovery = record('flow.create')
  await expect(recoverOperationResult(client, recovery, response(recovery), epoch)).resolves.toMatchObject({
    handled: true,
    keep: true,
    message: expect.stringContaining('请打开对应新建页核对'),
  })
})

it('动作不符的成功回执保留记录，未注册的动作沿用通用处理', async () => {
  const submission = record('application.submit')
  const toggle = record('flow.setStatus')

  await expect(recoverOperationResult(client, submission, response(toggle), epoch)).resolves.toEqual({
    handled: true,
    keep: true,
  })
  expect(completeRecoveredSubmission).not.toHaveBeenCalled()
  await expect(recoverOperationResult(client, toggle, response(toggle), epoch)).resolves.toEqual({ handled: false })
})
