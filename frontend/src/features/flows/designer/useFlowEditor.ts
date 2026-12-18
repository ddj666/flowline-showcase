import { confirmDiscard, useUnsavedChanges } from '@/shared/navigation/navigation'
import { OperationUnconfirmedError } from '@/shared/recovery/write-client'
import { assertSessionEpoch, getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import { errorDetails, fieldErrorMessage } from '@/shared/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useRef, useState } from 'react'
import { useStore } from 'zustand'
import { invalidateFlowReads } from '../../../shared/query/invalidation'
import type { Availability, DesignIssue, FlowDraft, FlowValues } from '../types'
import { normalizeFlow, validateFlow } from '../types'
import { fetchFlowDraft } from './api'
import { createFlowEditorStore } from './editor-history'
import type { FlowEditorOperationState } from './flow-editor-write'
import {
  resolveFlowEditorAction,
  saveFlowEditorAction,
  useFlowEditorRecoveryCheck,
  type FlowCreation,
} from './flow-editor-write'

/**
 * 流程设计器状态：编辑历史、保存/发布确认与未知结果恢复。
 * 不变式：只要存在未知结果、待重读或确认中，编辑与再次写入都被锁定。
 */

export type { FlowCreation } from './flow-editor-write'

function sameFlowValues(a: FlowValues, b: FlowValues) {
  return JSON.stringify(normalizeFlow(a)) === JSON.stringify(normalizeFlow(b))
}

/** 管理独立编辑历史、保存发布确认和未知结果恢复；业务写入由流程服务执行。 */
export function useFlowEditor(initial: FlowDraft, creation?: FlowCreation) {
  const isNew = initial.flowId === ''
  const [createdFlowId, setCreatedFlowId] = useState<string | null>(null)
  const client = useQueryClient()
  const [draft, setDraft] = useState(initial)
  const [store] = useState(() => createFlowEditorStore(initial.values))
  const { values, selectedId, past, future, select: setSelectedId } = useStore(store)
  const history = { past, future }
  const [issues, setIssues] = useState<DesignIssue[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busyAction, setBusyAction] = useState<'save' | 'publish' | 'read' | 'resolve' | null>(null)
  const busy = busyAction !== null
  const [confirmation, setConfirmation] = useState<FlowValues | null>(null)
  const [mustRead, setMustRead] = useState(false)
  const active = useRef(false)
  const [epoch] = useState(getSessionEpoch)
  const { unknown, setUnknown, checkingRecoveries, recoveryReadError, retryRecoveryRead } = useFlowEditorRecoveryCheck(
    epoch,
    initial.flowId,
    isNew,
    creation?.editorId,
    store,
  )
  const beginAction = (action: NonNullable<typeof busyAction>) => {
    active.current = true
    setBusyAction(action)
    setError('')
  }
  const finishAction = (closeConfirmation = false) => {
    active.current = false
    if (epoch !== getSessionEpoch()) return
    setBusyAction(null)
    if (closeConfirmation) setConfirmation(null)
  }

  // 用规范化后的值比较，避免仅字段顺序或空白差异导致误报未保存。
  const dirty = !sameFlowValues(values, draft.values)
  // 任一未确认状态都锁定编辑，避免在结果未知时继续制造新的写入。
  const locked =
    Boolean(createdFlowId) ||
    busy ||
    Boolean(confirmation) ||
    Boolean(unknown) ||
    mustRead ||
    checkingRecoveries ||
    Boolean(recoveryReadError)
  useUnsavedChanges(dirty || busy || Boolean(unknown))
  const openCreated = async () => {
    if (!createdFlowId || active.current || (dirty && !(await confirmDiscard()))) return
    if (epoch === getSessionEpoch()) creation?.onCreated(createdFlowId)
  }

  const change = (next: FlowValues) => {
    if (locked || active.current) return
    store.getState().change(next)
    setIssues([])
  }
  const rememberPerson = (person: Availability) =>
    setDraft((current) => ({
      ...current,
      assigneeAvailability: [...current.assigneeAvailability.filter((p) => p.stepId !== person.stepId), person],
    }))
  const undo = () => {
    if (!locked && !active.current) store.getState().undo()
  }
  const redo = () => {
    if (!locked && !active.current) store.getState().redo()
  }
  const fail = (cause: unknown, prefix = '') => {
    if (isStaleSessionError(cause) || epoch !== getSessionEpoch()) return
    if (cause instanceof OperationUnconfirmedError) setUnknown({ id: cause.operationId, action: cause.action })
    const fields = (
      cause as { response?: { data?: { fieldErrors?: { field: string; message: string; stepId?: string }[] } } }
    )?.response?.data?.fieldErrors
    if (fields?.length)
      setIssues(
        fields.map((field) => ({
          message: fieldErrorMessage(field),
          stepId: field.stepId,
          field: field.stepId
            ? field.field.endsWith('.name')
              ? 'step-name'
              : field.field.endsWith('.description')
                ? 'step-description'
                : 'step-assignee'
            : field.field === 'values.name'
              ? 'flow-name'
              : field.field === 'values.description'
                ? 'flow-description'
                : 'steps',
        })),
      )
    setError(prefix + errorDetails(cause, '请求失败，请稍后重试。'))
  }
  const validate = (publish = false) => {
    const result = validateFlow(values, publish)
    setIssues(result)
    return result.length === 0
  }
  const refreshLists = async () => {
    try {
      await invalidateFlowReads(client)
      assertSessionEpoch(epoch)
    } catch (cause) {
      assertSessionEpoch(epoch)
      setMustRead(true)
      setError(`业务已成功，流程列表读取失败。请重试读取。${errorDetails(cause, '请求失败，请稍后重试。')}`)
    }
  }
  const confirmCreatedValues = async (id: string, original?: FlowValues) => {
    let saved = original
    if (!saved) {
      try {
        saved = (await fetchFlowDraft(id)).values
      } catch (cause) {
        assertSessionEpoch(epoch)
        if (isStaleSessionError(cause)) throw cause
        return false
      }
    }
    assertSessionEpoch(epoch)
    if (!sameFlowValues(store.getState().values, saved)) return false
    setDraft((current) => ({ ...current, values: saved }))
    store.getState().load(saved)
    return true
  }
  const showCreatedRecovery = (inputsSaved: boolean) =>
    setNotice(
      inputsSaved
        ? '原创建已确认，当前输入已保存。可以打开已创建的流程。'
        : '已确认原操作创建了流程。当前页面的输入仍保留，请核对后打开已创建的流程。',
    )
  const actions = { active, epoch, unknown, beginAction, finishAction, fail, setMustRead, setNotice }
  const { latest, setLatest, readLatest, applyLatest } = useFlowEditorDraftRead({
    ...actions,
    isNew,
    draft,
    setDraft,
    store,
    checkingRecoveries,
    recoveryReadError,
    setIssues,
    setError,
    refreshLists,
  })
  const writeActions = {
    ...actions,
    client,
    isNew,
    setUnknown,
    setCreatedFlowId,
    confirmCreatedValues,
    showCreatedRecovery,
  }
  const save = saveFlowEditorAction({
    ...writeActions,
    creation,
    createdFlowId,
    checkingRecoveries,
    recoveryReadError,
    mustRead,
    confirmation,
    values,
    draft,
    store,
    setDraft,
    validate,
    refreshLists,
  })
  const resolve = resolveFlowEditorAction({
    ...writeActions,
    flowId: draft.flowId,
  })
  return {
    isNew,
    createdFlowId,
    openCreated,
    draft,
    values,
    selectedId,
    setSelectedId,
    issues,
    notice,
    error,
    busy,
    busyAction,
    locked,
    dirty,
    history,
    change,
    rememberPerson,
    undo,
    redo,
    validate,
    save,
    confirmation,
    setConfirmation,
    unknown,
    mustRead,
    latest,
    setLatest,
    readLatest,
    applyLatest,
    resolve,
    checkingRecoveries,
    recoveryReadError,
    retryRecoveryRead,
  }
}

type DraftReadContext = {
  isNew: boolean
  epoch: number
  draft: FlowDraft
  setDraft: Dispatch<SetStateAction<FlowDraft>>
  store: ReturnType<typeof createFlowEditorStore>
  active: RefObject<boolean>
  checkingRecoveries: boolean
  recoveryReadError: string
  unknown: FlowEditorOperationState['unknown']
  beginAction: FlowEditorOperationState['beginAction']
  finishAction: FlowEditorOperationState['finishAction']
  fail: FlowEditorOperationState['fail']
  setMustRead: (value: boolean) => void
  setIssues: (issues: DesignIssue[]) => void
  setError: (message: string) => void
  setNotice: (message: string) => void
  refreshLists: () => Promise<void>
}

function useFlowEditorDraftRead(context: DraftReadContext) {
  const {
    isNew,
    epoch,
    draft,
    setDraft,
    store,
    active,
    checkingRecoveries,
    recoveryReadError,
    unknown,
    beginAction,
    finishAction,
    fail,
    setMustRead,
    setIssues,
    setError,
    setNotice,
    refreshLists,
  } = context
  const [latest, setLatest] = useState<FlowDraft | null>(null)
  const readLatest = async () => {
    if (isNew || active.current || checkingRecoveries || recoveryReadError || unknown) return
    beginAction('read')
    try {
      const next = await fetchFlowDraft(draft.flowId)
      assertSessionEpoch(epoch)
      setLatest(next)
    } catch (cause) {
      fail(cause)
    } finally {
      finishAction()
    }
  }
  const applyLatest = () => {
    if (!latest) return
    // 只有用户显式应用才覆盖当前编辑内容，避免刷新静默丢掉未保存修改。
    setDraft(latest)
    store.getState().load(latest.values, true)
    setLatest(null)
    setMustRead(false)
    setIssues([])
    setError('')
    setNotice('已载入最新共享草稿。发布前请重新确认全部内容。')
    void refreshLists().catch((cause) => fail(cause))
  }
  return { latest, setLatest, readLatest, applyLatest }
}
