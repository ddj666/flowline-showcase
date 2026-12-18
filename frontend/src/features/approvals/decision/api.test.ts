import { AxiosHeaders } from 'axios'
import { expect, it, vi } from 'vitest'
import { http } from '@/shared/http/client'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import {
  decisionRequest,
  normalizeDecisionOpinion,
  sendTaskDecision,
  validateDecisionOpinion,
  type TaskDecisionSnapshot,
} from './api'

it('按 Go 的规则去除审批意见首尾的 Unicode 空白', () => {
  expect(normalizeDecisionOpinion('\t\u0085通过\u00a0采购\u3000\r')).toBe('通过\u00a0采购')
  expect(normalizeDecisionOpinion('\t\u0085\u3000\r')).toBeNull()
})

it('保留 Go 不视为空白的字符', () => {
  expect(normalizeDecisionOpinion(' \uFEFF保留\u200B ')).toBe('\uFEFF保留\u200B')
})

it('发送恢复命令中已规范化的决定，并使用写入流程传入的操作编号', async () => {
  const snapshot = {
    taskId: 'task-1',
    applicationId: 'app-1',
    expectedRevision: 2,
    decision: '驳回',
    sessionEpoch: 1,
    userId: 'user-1',
    environmentGeneration: 'generation-1',
    contractVersion: WRITE_CONTRACT,
  } satisfies TaskDecisionSnapshot
  const opinion = '\u3000材料不齐\u0085'
  expect(validateDecisionOpinion(snapshot.decision, opinion)).toBeNull()
  const recorded = decisionRequest('recorded-id', snapshot, opinion)
  const { result, opinion: normalized } = recorded.canonicalCommand
  expect({ result, normalized }).toEqual({ result: 'rejected', normalized: '材料不齐' })
  expect(recorded).toMatchObject({ result: '驳回', opinion })

  const post = vi.spyOn(http, 'post').mockResolvedValue({
    status: 200,
    statusText: 'OK',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: {
      taskId: snapshot.taskId,
      applicationId: snapshot.applicationId,
      result,
      applicationStatus: 'rejected',
      applicationRevision: 3,
      completedAt: '2026-12-10T00:00:00Z',
      operationStatus: 'succeeded',
    },
  })
  try {
    await expect(
      sendTaskDecision(snapshot, { ...recorded, operationId: 'sent-id' }, snapshot.environmentGeneration),
    ).resolves.toMatchObject({ result: '驳回', applicationRevision: 3 })
    expect(post).toHaveBeenCalledExactlyOnceWith(
      '/tasks/task-1/decision',
      { operationId: 'sent-id', result, opinion: normalized },
      { headers: { 'X-Environment-Generation': snapshot.environmentGeneration } },
    )
  } finally {
    post.mockRestore()
  }
})
