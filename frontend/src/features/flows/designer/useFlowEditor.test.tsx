import { fetchFlowDraft, publishFlow, saveFlowDraft } from '@/features/flows/designer/api'
import { useFlowEditor } from '@/features/flows/designer/useFlowEditor'
import type { FlowDraft } from '@/features/flows/types'
import { invalidateFlowReads } from '@/shared/query/invalidation'
import { listRecoveries } from '@/shared/recovery/write-client'
import { codeFixture, observe } from '@/shared/testing/jsdom-hook-fixture'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/features/flows/designer/api', async (original) => ({
  ...(await original<typeof import('@/features/flows/designer/api')>()),
  fetchFlowDraft: vi.fn(),
  publishFlow: vi.fn(),
  saveFlowDraft: vi.fn(),
}))
vi.mock('@/shared/query/invalidation', async (original) => ({
  ...(await original<typeof import('@/shared/query/invalidation')>()),
  invalidateFlowReads: vi.fn(),
}))
vi.mock('@/shared/recovery/write-client', async (original) => ({
  ...(await original<typeof import('@/shared/recovery/write-client')>()),
  checkOperation: vi.fn(),
  clearRecoveryRecord: vi.fn(),
  finalizeOperation: vi.fn(),
  listRecoveries: vi.fn(),
}))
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

it('发布先保存确认内容，发布时使用保存回执的修订号，显式应用才替换编辑内容', async () => {
  const initial: FlowDraft = {
    flowId: 'flow-1',
    draftRevision: 1,
    assigneeAvailability: [],
    values: {
      name: '采购审批',
      description: '',
      steps: [{ id: 'step-1', name: '主管审批', description: '', assignee: { type: 'applicantDirectManager' } }],
    },
  }
  const snapshot = { ...initial.values, name: '采购审批新版' }
  const latest = { ...initial, draftRevision: 3, values: { ...snapshot, name: '服务端最新草稿' } }
  vi.mocked(saveFlowDraft).mockResolvedValue({
    operationId: 'save-1',
    confirmationSource: 'response',
    recoveryCleanupStatus: 'succeeded',
    value: { flowId: initial.flowId, draftRevision: 2, warnings: [], changed: true, operationStatus: 'succeeded' },
  })
  vi.mocked(publishFlow).mockResolvedValue({
    operationId: 'publish-1',
    confirmationSource: 'response',
    recoveryCleanupStatus: 'succeeded',
    value: {
      flowId: initial.flowId,
      versionId: 'version-1',
      versionNo: 1,
      outcome: 'published',
      sourceDraftRevision: 2,
      configRevision: 1,
      enabled: false,
      publishedAt: '2026-11-25T00:00:00Z',
      operationStatus: 'succeeded',
    },
  })
  vi.mocked(fetchFlowDraft).mockResolvedValue(latest)
  let editor!: ReturnType<typeof useFlowEditor>
  function Capture() {
    editor = useFlowEditor(initial)
    return null
  }

  await fixture.render(<Capture />)
  await observe(() => expect(editor.locked).toBe(false))
  await act(async () => editor.change(snapshot))
  await act(async () => editor.setConfirmation(editor.values))
  expect(editor.locked).toBe(true)
  await act(async () => {
    const first = editor.save(true)
    await editor.save(true)
    await first
  })
  expect(saveFlowDraft).toHaveBeenCalledExactlyOnceWith(initial.flowId, 1, snapshot)
  expect(publishFlow).toHaveBeenCalledExactlyOnceWith(initial.flowId, 2)
  expect(saveFlowDraft).toHaveBeenCalledBefore(vi.mocked(publishFlow))
  expect(invalidateFlowReads).toHaveBeenCalledOnce()
  expect(editor.mustRead).toBe(true)
  await act(async () => editor.readLatest())
  expect(editor.values.name).toBe(snapshot.name)
  expect(editor.latest).toEqual(latest)
  await act(async () => editor.applyLatest())
  expect(editor.draft.draftRevision).toBe(3)
  expect(editor.values).toEqual(latest.values)
  expect(editor.locked).toBe(false)
})
