import { QueryClient } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { fetchReadApplication } from '@/features/applications'
import { http } from '@/shared/http/client'
import { applicationQueryKeys, taskDecisionOutcomeKey } from '@/shared/query/keys'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import type { AllowedRecovery, ApplicationOperationReadDto } from '@/shared/recovery/types'
import { fetchSession } from '@/shared/session/session'
import { getSessionEpoch } from '@/shared/session/session-state'
import type { ReadApplicationDetail } from '@/shared/types/application'
import { decideTaskMutation } from './decision'
import {
  rememberTaskDecision,
  resolvePriorDecision,
  retryTaskDecisionFollowUp,
  type TaskDecisionOutcome,
} from './decision-recovery'

vi.mock('@/features/applications', () => ({ fetchReadApplication: vi.fn() }))
vi.mock('@/shared/session/session', () => ({ fetchSession: vi.fn() }))

it('没有挂载详情页时仍实际读取申请，并更新共享的审批状态', async () => {
  const client = new QueryClient()
  const followUp = { taskId: 'task-1', applicationId: 'application-1', operationId: 'operation-1' }
  const identity = { userId: 'user-1', environmentGeneration: 'environment-1', sessionEpoch: getSessionEpoch() }
  const outcome: TaskDecisionOutcome = {
    ...followUp,
    status: 'succeeded',
    refreshStatus: 'failed',
    cleanupStatus: 'succeeded',
  }
  const outcomeKey = taskDecisionOutcomeKey(followUp.taskId)
  vi.mocked(fetchSession).mockResolvedValue({
    id: identity.userId,
    environmentGeneration: identity.environmentGeneration,
    contextId: 'session-1',
    name: '审批人',
    department: '采购',
    qualifications: ['approver'],
  })
  const detail: ReadApplicationDetail = {
    application: {
      id: followUp.applicationId,
      title: '采购审批',
      applicantName: '申请人',
      applicantId: 'applicant-1',
      department: '采购',
      status: '已通过',
      flow: '采购审批',
      version: '1',
      currentNode: '',
      updatedAt: '2026-11-29',
      purpose: '',
      needDate: '',
      remarks: '',
      lines: [],
      revision: 1,
      amountCents: 100,
    },
    tasks: [],
    events: [],
  }
  vi.mocked(fetchReadApplication).mockRejectedValueOnce(new Error('详情读取失败')).mockResolvedValueOnce(detail)

  try {
    rememberTaskDecision(client, outcome)
    await expect(retryTaskDecisionFollowUp(client, followUp, 'refresh')).resolves.toBe('failed')
    expect(client.getQueryData(outcomeKey)).toMatchObject({ refreshStatus: 'failed' })
    await expect(retryTaskDecisionFollowUp(client, followUp, 'refresh')).resolves.toBe('succeeded')
    expect(fetchReadApplication).toHaveBeenNthCalledWith(1, followUp.applicationId)
    expect(fetchReadApplication).toHaveBeenNthCalledWith(2, followUp.applicationId)
    expect(client.getQueryData(applicationQueryKeys.detail(followUp.applicationId, identity))).toBe(detail)
    expect(client.getQueryData(outcomeKey)).toMatchObject({ refreshStatus: 'succeeded' })

    rememberTaskDecision(client, outcome)
    expect(client.getQueryData(outcomeKey)).toMatchObject({ refreshStatus: 'succeeded' })
  } finally {
    client.clear()
  }
})

it.each([
  ['账号', 'user-2', 'environment-1'],
  ['环境代次', 'user-1', 'environment-2'],
])('会话%s与确认快照不一致时不发出审批', async (_field, id, environmentGeneration) => {
  const client = new QueryClient()
  const post = vi.spyOn(http, 'post').mockRejectedValue(new Error('unexpected approval request'))
  vi.mocked(fetchSession).mockResolvedValueOnce({
    id,
    environmentGeneration,
    contextId: 'session-1',
    name: '审批人',
    department: '采购',
    qualifications: ['approver'],
  })
  try {
    await expect(
      decideTaskMutation(
        client,
        {
          taskId: 'task-1',
          applicationId: 'application-1',
          expectedRevision: 2,
          decision: '通过',
          sessionEpoch: getSessionEpoch(),
          userId: 'user-1',
          environmentGeneration: 'environment-1',
          contractVersion: WRITE_CONTRACT,
        },
        '',
      ),
    ).rejects.toMatchObject({ status: 'rejected', message: '登录身份或数据环境已变化，请重新确认。' })
    expect(post).not.toHaveBeenCalled()
  } finally {
    post.mockRestore()
    client.clear()
  }
})

it('当前打开驳回时仍按原恢复记录展示已确认的通过结果', async () => {
  const client = new QueryClient()
  const snapshot: import('./api').TaskDecisionSnapshot = {
    taskId: 'task-1',
    applicationId: 'application-1',
    expectedRevision: 2,
    decision: '驳回' as const,
    userId: 'user-1',
    environmentGeneration: 'environment-1',
    sessionEpoch: getSessionEpoch(),
    contractVersion: WRITE_CONTRACT,
  }
  const recovery: AllowedRecovery = {
    id: 'local-recovery',
    operationId: 'approval-1',
    action: 'task.decision',
    access: 'allowed',
    userId: snapshot.userId,
    environmentGeneration: snapshot.environmentGeneration,
    contractVersion: WRITE_CONTRACT,
    createdAt: '2026-12-10T00:00:00Z',
    inputSnapshot: {
      taskId: snapshot.taskId,
      applicationId: snapshot.applicationId,
      expectedRevision: snapshot.expectedRevision,
      result: '通过',
      opinion: '',
    },
  }
  const readOperation = vi.fn(async (): Promise<ApplicationOperationReadDto> => ({
    id: recovery.operationId,
    action: recovery.action,
    contractVersion: WRITE_CONTRACT,
    status: 'succeeded' as const,
    result: {
      taskId: snapshot.taskId,
      applicationId: snapshot.applicationId,
      result: 'approved',
      applicationStatus: 'approved',
      applicationRevision: 3,
      completedAt: '2026-12-10T00:00:01Z',
      operationStatus: 'succeeded',
    },
  }))
  try {
    await expect(resolvePriorDecision(client, recovery, snapshot, readOperation)).resolves.toMatchObject({
      operationId: recovery.operationId,
      confirmationSource: 'operation-query',
      result: { result: '通过', applicationRevision: 3 },
    })
    expect(readOperation).toHaveBeenCalledExactlyOnceWith(recovery.operationId, WRITE_CONTRACT)
  } finally {
    client.clear()
  }
})
