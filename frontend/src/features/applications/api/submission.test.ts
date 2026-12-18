import preview from '@flowline/core/fixtures/approval-preview.json'
import pending from '@flowline/core/fixtures/operation-pending.json'
import conflict from '@flowline/core/fixtures/submit-conflict.json'
import complete from '@flowline/core/fixtures/submit-success.json'
import { http } from '@/shared/http/client'
import { applicationQueryKeys } from '@/shared/query/keys'
import { mapGoOperation } from '@/shared/recovery/api'
import { classifyWriteFailure, WRITE_CONTRACT } from '@/shared/recovery/protocol'
import type { RecoveryRecord } from '@/shared/recovery/types'
import { clearRecoveryRecord, recoveryQueryKey } from '@/shared/recovery/write-client'
import { fetchSession } from '@/shared/session/session'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { AxiosHeaders, type AxiosResponse } from 'axios'
import { beforeEach, expect, it, vi } from 'vitest'
import { submitApplicationMutation } from '../purchase-form/submission'
import type { DraftApplication } from './draft'
import { fetchApprovalPreview, parseSubmissionOperationResult } from './submission'

const records = vi.hoisted(() => new Map<string, RecoveryRecord>())

vi.mock('@/shared/http/client', () => ({ http: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/shared/session/session', () => ({ fetchSession: vi.fn() }))
vi.mock('@/shared/recovery/storage', () => ({
  browserRecoveryStore: {
    list: async () => [...records.values()],
    put: async (record: RecoveryRecord) => {
      records.set(record.id, record)
    },
    remove: async (_scope: unknown, id: string) => {
      records.delete(id)
    },
  },
}))

const previewBody = preview.steps[0].response.body
const receipt = complete.steps[0].response.body
const rejected = conflict.steps[1].response
const recovered = conflict.steps[2].response.body
const pendingBody = pending.steps[0].response.body
const operationId = pendingBody.operationId
const applicationId = receipt.applicationId
const environmentGeneration = 'fixture-environment'

const draft: DraftApplication = {
  id: applicationId,
  revision: 0,
  amountCents: 2460,
  status: '草稿',
  applicantId: 'applicant',
  applicantName: '申请人',
  department: '采购',
  title: '采购契约验收',
  flow: '',
  version: '',
  currentNode: '',
  updatedAt: '',
  purpose: '',
  needDate: '',
  remarks: '',
  lines: [],
}

function submit() {
  return submitApplicationMutation(new QueryClient(), draft, previewBody.approvalBasis, WRITE_CONTRACT, {
    environmentGeneration,
    operationId,
  })
}

function failure(status: number, data: unknown) {
  return { response: { status, data } }
}

function ok(data: unknown): AxiosResponse<unknown> {
  return { data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } }
}

beforeEach(() => {
  records.clear()
  vi.resetAllMocks()
  vi.mocked(fetchSession).mockResolvedValue({
    id: 'applicant',
    name: '申请人',
    department: '采购',
    qualifications: [],
    contextId: 'test-session',
    environmentGeneration,
  })
})

it('解析真实审批预览和提交成功回执', async () => {
  vi.mocked(http.get).mockResolvedValueOnce(ok(previewBody))
  await expect(fetchApprovalPreview(previewBody.applicationId)).resolves.toMatchObject({
    applicationId: previewBody.applicationId,
    approvalBasis: previewBody.approvalBasis,
    canSubmit: true,
    steps: [{ order: 1 }, { order: 2 }],
  })
  expect(parseSubmissionOperationResult(receipt, WRITE_CONTRACT, applicationId)).toMatchObject({
    applicationId,
    applicationNo: receipt.applicationNo,
    taskId: receipt.taskId,
  })
  const { taskId: _taskId, ...obsoleteReceipt } = receipt
  expect(() => parseSubmissionOperationResult(obsoleteReceipt, WRITE_CONTRACT, applicationId)).toThrow()
})

it('原操作仍待处理时保留恢复记录，第二次确认只查询原编号', async () => {
  vi.mocked(http.post).mockRejectedValueOnce(new Error('响应丢失'))
  vi.mocked(http.get).mockResolvedValue(ok(pendingBody))

  await expect(submit()).rejects.toMatchObject({ status: 'unknown', operationId })
  await expect(submit()).rejects.toMatchObject({ status: 'unknown', operationId })
  expect(http.post).toHaveBeenCalledTimes(1)
  expect(vi.mocked(http.get).mock.calls).toEqual([['/operations/' + operationId], ['/operations/' + operationId]])
  expect(records.size).toBe(1)
})

it('409 携带原成功状态时查询原操作并使用原回执', async () => {
  vi.mocked(http.post).mockRejectedValueOnce(failure(rejected.status, rejected.body))
  vi.mocked(http.get).mockImplementation(async (path) => {
    if (path === '/operations/' + operationId) return ok(recovered)
    throw new Error('此用例只验证提交确认')
  })

  await expect(submit()).resolves.toMatchObject({
    status: 'succeeded',
    applicationId,
    operationId,
    confirmationSource: 'operation-query',
  })
  expect(http.post).toHaveBeenCalledTimes(1)
  expect(http.get).toHaveBeenCalledWith('/operations/' + operationId)
  expect(records.size).toBe(0)
})

it('提交回执已确认时，详情只由核对读取负责，读取失败仍保留成功结果', async () => {
  const client = new QueryClient()
  const detailKey = applicationQueryKeys.detail(applicationId)
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const detailPath = '/applications/' + applicationId
  vi.mocked(http.post).mockResolvedValueOnce(ok(receipt))
  vi.mocked(http.get).mockRejectedValueOnce(new Error('详情暂不可用'))

  try {
    await expect(
      submitApplicationMutation(client, draft, previewBody.approvalBasis, WRITE_CONTRACT, {
        environmentGeneration,
        operationId,
      }),
    ).resolves.toMatchObject({ status: 'succeeded', applicationId, refreshStatus: 'failed' })
    expect(http.get).toHaveBeenCalledExactlyOnceWith(detailPath)
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: detailKey }, expect.anything())
  } finally {
    client.clear()
  }
})

it('写入错误标记为 pending 时归为待确认', () => {
  expect(
    classifyWriteFailure(failure(409, { code: 'OPERATION_PENDING', operationStatus: 'pending' }), operationId),
  ).toMatchObject({
    status: 'unknown',
    operationId,
    operationStatus: 'pending',
  })
})

it.each([
  ['structure', '$', []],
  ['operationId', 'operationId', { ...recovered, operationId: 'different-operation' }],
  ['status', 'status', { ...recovered, status: 'future-state' }],
  ['contractVersion', 'contractVersion', { ...recovered, contractVersion: 'future-contract' }],
  ['action', 'action', { ...recovered, action: 'toString' }],
  ['result', 'error', { ...recovered, status: 'rejected' }],
] as const)('操作响应违约 %s 时保留两层 cause 和原操作', async (reason, field, body) => {
  vi.mocked(http.post).mockRejectedValueOnce(new Error('响应丢失'))
  vi.mocked(http.get).mockResolvedValueOnce(ok(body))
  await expect(submit()).rejects.toMatchObject({
    status: 'unknown',
    operationId,
    cause: { name: 'OperationUnconfirmedError', cause: { name: 'OperationContractError', reason, field } },
  })
  expect(records.size).toBe(1)
  expect(http.post).toHaveBeenCalledTimes(1)
})

it('后端返回合法 unknown 时保留待确认语义', () => {
  expect(mapGoOperation({ operationId, status: 'unknown' }, operationId)).toMatchObject({
    status: 'unknown',
    contractVersion: null,
    id: operationId,
  })
})

it('本地恢复记录已删除时，列表刷新失败不影响清理结果', async () => {
  const client = new QueryClient()
  const key = recoveryQueryKey()
  const record: RecoveryRecord = {
    id: 'submission-recovery',
    operationId,
    userId: draft.applicantId,
    environmentGeneration,
    action: 'application.submit',
    inputSnapshot: { applicationId },
    contractVersion: WRITE_CONTRACT,
    createdAt: '2026-11-25T00:00:00Z',
  }
  const remaining = { ...record, id: 'another-recovery' }
  records.set(record.id, record)
  records.set(remaining.id, remaining)
  client.setQueryData(key, [
    { ...record, access: 'allowed' },
    { ...remaining, access: 'allowed' },
  ])
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: async () => {
      throw new Error('恢复列表读取失败')
    },
    retry: false,
    staleTime: Infinity,
  })
  const unsubscribe = observer.subscribe(() => undefined)
  try {
    await expect(clearRecoveryRecord(record.id, client)).resolves.toBe('succeeded')
    expect([...records.keys()]).toEqual([remaining.id])
    expect(client.getQueryData(key)).toEqual([{ ...remaining, access: 'allowed' }])
    expect(observer.getCurrentResult().isError).toBe(true)
  } finally {
    unsubscribe()
    client.clear()
  }
})
