import { fetchApprovalPreview, type ApprovalPreview } from '@/features/applications/api/submission'
import {
  createSubmissionConfirmation,
  submitApplicationMutation,
} from '@/features/applications/purchase-form/submission'
import {
  confirmPurchaseSubmission,
  preparePurchaseSubmission,
} from '@/features/applications/purchase-form/submission-actions'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import { listRecoveries } from '@/shared/recovery/write-client'
import { fetchSession } from '@/shared/session/session'
import { acceptSessionProfile, beginSessionTransition, getSessionEpoch } from '@/shared/session/session-state'
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import type { DraftApplication } from '../api/draft'
import type { DraftSaveResult } from './draft-write'

vi.mock('@/features/applications/api/submission', async (original) => ({
  ...(await original<typeof import('@/features/applications/api/submission')>()),
  fetchApprovalPreview: vi.fn(),
}))
vi.mock('@/features/applications/purchase-form/submission', async (original) => ({
  ...(await original<typeof import('@/features/applications/purchase-form/submission')>()),
  submitApplicationMutation: vi.fn(),
}))
vi.mock('@/shared/recovery/write-client', async (original) => ({
  ...(await original<typeof import('@/shared/recovery/write-client')>()),
  listRecoveries: vi.fn(),
}))
vi.mock('@/shared/session/session', async (original) => ({
  ...(await original<typeof import('@/shared/session/session')>()),
  fetchSession: vi.fn(),
}))

const session = {
  id: 'applicant-1',
  name: '申请人',
  department: '采购',
  qualifications: [],
  contextId: 'session-1',
  environmentGeneration: 'generation-1',
}

function purchase() {
  const saved: DraftApplication = {
    id: 'application-1',
    applicationNo: 'CG-01',
    applicantId: session.id,
    applicantName: session.name,
    department: session.department,
    revision: 2,
    amountCents: 2460,
    status: '草稿',
    title: '打印纸采购',
    purpose: '部门打印',
    needDate: '2026-12-01',
    remarks: '',
    selectedFlowId: 'flow-1',
    flow: '采购审批',
    version: '',
    currentNode: '',
    updatedAt: '',
    lines: [{ key: 'line-1', name: '打印纸', unit: '包', quantity: 2, price: 12.3 }],
  }
  const result: DraftSaveResult = {
    applicationId: saved.id,
    applicationNo: 'CG-01',
    revision: saved.revision,
    application: saved,
    readStatus: 'current',
    status: 'succeeded',
    action: 'application.saveDraft',
    operationId: 'save-1',
    confirmationSource: 'response',
    matchesSentOperation: true,
    contractVersion: WRITE_CONTRACT,
    recoveryCleanupStatus: 'succeeded',
    refreshStatus: 'succeeded',
  }
  const preview: ApprovalPreview = {
    applicationId: saved.id,
    applicationRevision: saved.revision,
    selectedFlowId: saved.selectedFlowId,
    canSubmit: true,
    approvalBasis: 'signed-basis-1',
    flow: { id: 'flow-1', name: '采购审批', version: 'v1' },
    steps: [
      {
        stepId: 'step-1',
        order: 1,
        name: '主管审批',
        description: '',
        assigneeRule: 'applicantDirectManager',
        configuredUserId: null,
        approver: { id: 'manager-1', name: '主管', department: '采购' },
      },
    ],
  }
  return { saved, result, preview }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(listRecoveries).mockResolvedValue([])
  vi.mocked(fetchSession).mockResolvedValue(session)
})

it('先保存同一张采购申请并冻结金额，依据变化时不发出提交写入', async () => {
  const { saved, result, preview } = purchase()
  const saveDraft = vi.fn().mockResolvedValue(result)
  const onSaved = vi.fn().mockReturnValue(true)
  vi.mocked(fetchApprovalPreview)
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ ...preview, approvalBasis: 'signed-basis-2' })
  const prepared = await preparePurchaseSubmission({ saveDraft, onSaved, session })
  if (prepared?.status !== 'ready') throw new Error('expected ready purchase confirmation')
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(result)
  expect(onSaved).toHaveBeenCalledBefore(vi.mocked(fetchApprovalPreview))
  expect(prepared.confirmation).toMatchObject({ applicationId: saved.id, expectedRevision: 2, totalCents: 2460 })
  saved.lines[0].quantity = 3
  expect(prepared.confirmation.purchase.lines[0].quantity).toBe(2)
  expect(Object.isFrozen(prepared.confirmation.purchase.lines[0])).toBe(true)
  await expect(confirmPurchaseSubmission(new QueryClient(), prepared.confirmation, saved)).resolves.toEqual({
    status: 'basis-changed',
    saved,
  })
  expect(fetchApprovalPreview).toHaveBeenLastCalledWith(saved.id, false)
  expect(saveDraft).toHaveBeenCalledOnce()
  expect(submitApplicationMutation).not.toHaveBeenCalled()
})

it('审批预览读取失败时返回已经保存的草稿和失败原因', async () => {
  const { saved, result } = purchase()
  const failure = new Error('preview failed')
  vi.mocked(fetchApprovalPreview).mockRejectedValueOnce(failure)
  await expect(
    preparePurchaseSubmission({
      saveDraft: async () => result,
      onSaved: () => true,
      session,
    }),
  ).resolves.toEqual({ status: 'preview-failed', saved, error: failure })
  expect(submitApplicationMutation).not.toHaveBeenCalled()
})

it('等待会话读取期间切换账号时，旧采购确认不继续预览或提交', async () => {
  const { saved, preview } = purchase()
  const snapshot = createSubmissionConfirmation(saved, preview, session)
  if (!snapshot) throw new Error('expected purchase confirmation')

  const client = new QueryClient()
  vi.mocked(fetchSession).mockImplementationOnce(async () => {
    beginSessionTransition()
    return session
  })
  try {
    await expect(confirmPurchaseSubmission(client, snapshot, saved)).rejects.toMatchObject({
      code: 'STALE_SESSION_RESPONSE',
    })
    expect(listRecoveries).not.toHaveBeenCalled()
    expect(fetchApprovalPreview).not.toHaveBeenCalled()
    expect(submitApplicationMutation).not.toHaveBeenCalled()
  } finally {
    acceptSessionProfile(session, getSessionEpoch())
    client.clear()
  }
})
