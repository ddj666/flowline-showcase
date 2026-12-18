import { expect, it, vi } from 'vitest'
import { getSessionEpoch } from '@/shared/session/session-state'
import type { SubmissionConfirmation } from './submission'
import { usePurchaseWriteState as renderWriteState } from './usePurchaseFormState'

const hook = vi.hoisted(() => ({
  state: undefined as unknown,
  ref: undefined as { current: unknown } | undefined,
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (initial: unknown) => {
    hook.state ??= initial
    return [
      hook.state,
      (next: unknown) => {
        hook.state = next
      },
    ]
  },
  useRef: (initial: unknown) => (hook.ref ??= { current: initial }),
  useCallback: (callback: unknown) => callback,
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
}))

it('提交请求结束后，确认框与表单仍锁定，直到控制器完成冲突核对', () => {
  const epoch = getSessionEpoch()
  const snapshot: SubmissionConfirmation = {
    sessionEpoch: epoch,
    sessionId: 'user-1',
    environmentGeneration: 'demo',
    applicationId: 'application-1',
    expectedRevision: 1,
    purchase: { purpose: '', needDate: '', remarks: '', lines: [] },
    title: '采购申请',
    totalCents: 100,
    flowId: 'flow-1',
    flowName: '采购审批',
    version: 'V1',
    approvalSteps: [],
    approvalBasis: 'approval-basis',
  }
  let state = renderWriteState(() => true)
  state.restoreConfirmation(snapshot)
  state = renderWriteState(() => true)
  expect(state.confirmSubmit).toBe(true)
  expect(state.beginSubmission()).toBe(snapshot)
  expect(state.beginSubmission()).toBeNull()

  // 请求已结束，页面再次渲染，外层控制器仍在等待冲突回读。
  state = renderWriteState(() => true)
  expect(state).toMatchObject({ confirmSubmit: false, writePending: true, writeAction: 'submit' })
  expect(state.beginWrite('save')).toBe(false)
  state.cancelConfirmation()
  expect(renderWriteState(() => true).writePending).toBe(true)

  state.finishWrite(epoch)
  expect(renderWriteState(() => true)).toMatchObject({ confirmSubmit: false, writePending: false, writeAction: null })
})
