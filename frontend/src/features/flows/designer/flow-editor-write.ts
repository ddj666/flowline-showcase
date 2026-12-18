import { invalidateFlowReads } from '@/shared/query/invalidation'
import { canRecoverOperation, WRITE_CONTRACT, type RecoveryContractVersion } from '@/shared/recovery/protocol'
import { checkOperation, clearRecoveryRecord, listRecoveries } from '@/shared/recovery/write-client'
import { assertSessionEpoch, getSessionEpoch } from '@/shared/session/session-state'
import { errorDetails } from '@/shared/utils/errors'
import type { QueryClient } from '@tanstack/react-query'
import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { recoveryFlowId } from '../recovery'
import { normalizeFlow, type FlowDraft, type FlowValues } from '../types'
import {
  createFlow,
  parseCreateFlow,
  parseFlowValues,
  parsePublish,
  parseSave,
  publishFlow,
  saveFlowDraft,
} from './api'
import type { createFlowEditorStore } from './editor-history'

/** editorId 将新建流程的恢复记录限制在对应编辑器。 */
export type FlowCreation = { editorId: string; onCreated: (flowId: string) => void }
export type UnknownFlowOperation = { id: string; action: string; contractVersion?: RecoveryContractVersion }

export type FlowEditorOperationState = {
  active: RefObject<boolean>
  unknown: UnknownFlowOperation | null
  beginAction: (action: 'save' | 'publish' | 'read' | 'resolve') => void
  finishAction: (closeConfirmation?: boolean) => void
  fail: (cause: unknown, prefix?: string) => void
}

type WriteContext = FlowEditorOperationState & {
  client: QueryClient
  epoch: number
  isNew: boolean
  setUnknown: (value: UnknownFlowOperation | null) => void
  setCreatedFlowId: (id: string | null) => void
  setMustRead: (value: boolean) => void
  setNotice: (message: string) => void
  confirmCreatedValues: (id: string, original?: FlowValues) => Promise<boolean>
  showCreatedRecovery: (inputsSaved: boolean) => void
}

type SaveContext = WriteContext & {
  creation?: FlowCreation
  createdFlowId: string | null
  checkingRecoveries: boolean
  recoveryReadError: string
  mustRead: boolean
  confirmation: FlowValues | null
  values: FlowValues
  draft: FlowDraft
  store: ReturnType<typeof createFlowEditorStore>
  setDraft: Dispatch<SetStateAction<FlowDraft>>
  validate: () => boolean
  refreshLists: () => Promise<void>
}

export function saveFlowEditorAction(context: SaveContext) {
  const {
    client,
    epoch,
    isNew,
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
    setUnknown,
    setCreatedFlowId,
    setMustRead,
    setNotice,
    validate,
    refreshLists,
    confirmCreatedValues,
    showCreatedRecovery,
    active,
    beginAction,
    finishAction,
    fail,
    unknown,
  } = context
  const save = async (publish = false) => {
    if (
      createdFlowId ||
      (isNew && publish) ||
      active.current ||
      checkingRecoveries ||
      recoveryReadError ||
      unknown ||
      mustRead ||
      (!publish && confirmation) ||
      (!publish && !validate())
    )
      return
    const snapshot = publish ? confirmation : normalizeFlow(values)
    if (!snapshot) return
    beginAction(publish ? 'publish' : 'save')
    setNotice('')
    let saved = false
    try {
      assertSessionEpoch(epoch)
      if (isNew) {
        if (!creation) throw new Error('缺少本次新建页的编辑标识。')
        const receipt = await createFlow(creation.editorId, snapshot)
        assertSessionEpoch(epoch)
        const id = receipt.value.flowId
        setCreatedFlowId(id)
        const inputsSaved = await confirmCreatedValues(id, receipt.matchesSentOperation ? snapshot : undefined)
        await invalidateFlowReads(client, 'none')
        assertSessionEpoch(epoch)
        setNotice('流程已创建，目前未发布且停用。接下来读取该流程的实际草稿。')
        if (receipt.recoveryCleanupStatus === 'failed') {
          // 创建已成功但本地清理失败：停在未知状态查询原操作，不能再次创建。
          setUnknown({ id: receipt.operationId, action: 'flow.create' })
          setNotice('流程已创建，本地恢复记录清理失败。请查询原创建操作；不会再次创建。')
        } else if (receipt.confirmationSource === 'response') {
          creation.onCreated(id)
        } else {
          showCreatedRecovery(inputsSaved)
        }
        return
      }
      const receipt = await saveFlowDraft(draft.flowId, draft.draftRevision, snapshot)
      assertSessionEpoch(epoch)
      if (receipt.confirmationSource === 'operation-query') {
        setMustRead(true)
        setNotice('原保存操作已确认成功。请读取最新草稿，核对内容后重新确认发布。')
        return
      }
      store.getState().load(snapshot)
      const warnings = new Map(receipt.value.warnings.map((person) => [person.stepId, person]))
      const assigneeAvailability = snapshot.steps.flatMap((step) => {
        if (step.assignee?.type !== 'specifiedUser') return []
        const warning = warnings.get(step.id)
        if (warning) return [warning]
        const userId = step.assignee.userId
        const previous = draft.assigneeAvailability.find(
          (person) => person.stepId === step.id && person.userId === userId,
        )
        return previous ? [{ ...previous, available: true, reason: undefined }] : []
      })
      setDraft({ ...draft, values: snapshot, draftRevision: receipt.value.draftRevision, assigneeAvailability })
      saved = true
      if (receipt.recoveryCleanupStatus === 'failed') {
        setUnknown({ id: receipt.operationId, action: 'flow.saveDraft' })
        setNotice('草稿已保存，恢复记录清理失败。请先重新查询原操作。')
        return
      }
      if (publish) {
        const published = await publishFlow(draft.flowId, receipt.value.draftRevision)
        assertSessionEpoch(epoch)
        setNotice(
          `草稿已保存。发布回执为 v${published.value.versionNo}${published.value.outcome === 'unchanged' ? '，内容未变化，未新增版本' : ''}。启停状态请查看流程管理。`,
        )
        // 回执可能来自更早的操作，不能据此替换当前发布版本。
        setMustRead(true)
        if (published.recoveryCleanupStatus === 'failed')
          setUnknown({ id: published.operationId, action: 'flow.publish' })
      } else setNotice('共享草稿已保存。发布前仍需确认完整内容。')
      await refreshLists()
    } catch (cause) {
      fail(cause, saved ? '草稿已保存，发布未确认成功。' : '')
    } finally {
      finishAction(true)
    }
  }
  return save
}

export function useFlowEditorRecoveryCheck(
  epoch: number,
  flowId: string,
  isNew: boolean,
  editorId: string | undefined,
  store: ReturnType<typeof createFlowEditorStore>,
) {
  const [unknown, setUnknown] = useState<UnknownFlowOperation | null>(null)
  const [checkingRecoveries, setCheckingRecoveries] = useState(true)
  const [recoveryReadError, setRecoveryReadError] = useState('')
  const [recoveryAttempt, setRecoveryAttempt] = useState(0)
  useEffect(() => {
    let live = true
    void listRecoveries()
      .then((records) => {
        assertSessionEpoch(epoch)
        if (!live) return
        // 恢复记录按新建编辑标识或流程编号隔离，避免把别的编辑的未知结果当成自己的。
        const record = records.find((item) => {
          if (item.access !== 'allowed') return false
          const input = item.inputSnapshot as { editorId?: unknown }
          return isNew
            ? item.action === 'flow.create' && input?.editorId === editorId
            : (item.action === 'flow.saveDraft' || item.action === 'flow.publish') &&
                recoveryFlowId(item.inputSnapshot) === flowId
        })
        if (record && record.access === 'allowed') {
          if (isNew) {
            const input = record.inputSnapshot as { canonicalCommand?: { values?: unknown } }
            const original = parseFlowValues(input.canonicalCommand?.values)
            // 新建流程的原始输入回填到编辑器，供用户核对；这不是重新提交。
            store.getState().load(original, true)
          }
          setUnknown({ id: record.operationId, action: record.action, contractVersion: record.contractVersion })
        }
        setRecoveryReadError('')
        setCheckingRecoveries(false)
      })
      .catch((cause) => {
        if (live && epoch === getSessionEpoch()) {
          setRecoveryReadError(errorDetails(cause, '请求失败，请稍后重试。'))
          setCheckingRecoveries(false)
        }
      })
    return () => {
      live = false
    }
  }, [epoch, flowId, recoveryAttempt, isNew, editorId, store])

  const retryRecoveryRead = () => {
    setCheckingRecoveries(true)
    setRecoveryAttempt((n) => n + 1)
  }
  return { unknown, setUnknown, checkingRecoveries, recoveryReadError, retryRecoveryRead }
}

type ResolveContext = WriteContext & { flowId: string }

export function resolveFlowEditorAction(context: ResolveContext) {
  const {
    active,
    client,
    epoch,
    flowId,
    isNew,
    unknown,
    beginAction,
    finishAction,
    fail,
    setUnknown,
    setCreatedFlowId,
    setMustRead,
    setNotice,
    confirmCreatedValues,
    showCreatedRecovery,
  } = context
  const resolve = async () => {
    if (!unknown || active.current) return
    beginAction('resolve')
    try {
      const records = await listRecoveries()
      assertSessionEpoch(epoch)
      const record = records.find((item) => item.operationId === unknown.id)
      if (record?.access === 'restricted') throw new Error('当前身份无法确认原流程操作。')
      const version = unknown.contractVersion ?? record?.contractVersion ?? WRITE_CONTRACT
      if (!canRecoverOperation(version)) throw new Error('原流程操作的契约无法识别。')
      const result = await checkOperation(unknown.id, version)
      assertSessionEpoch(epoch)
      if (result.status === 'pending' || result.status === 'unknown') {
        setNotice('原操作仍待确认，请等待或在顶部面板停止原操作。')
        return
      }
      let inputsSaved = false
      if (result.status === 'succeeded') {
        if (unknown.action === 'flow.create') {
          const id = parseCreateFlow(result.result).flowId
          setCreatedFlowId(id)
          const input = record?.inputSnapshot as { canonicalCommand?: { values?: unknown } } | undefined
          const original = input?.canonicalCommand?.values
          inputsSaved = await confirmCreatedValues(id, original === undefined ? undefined : parseFlowValues(original))
        } else if (unknown.action === 'flow.saveDraft') parseSave(result.result, flowId)
        else parsePublish(result.result, flowId)
      }
      for (const record of records) {
        assertSessionEpoch(epoch)
        if (
          record.operationId === unknown.id &&
          (await clearRecoveryRecord(record.id, client, result.status !== 'succeeded')) === 'failed'
        )
          throw new Error('原操作已确认，但本地恢复记录尚未清理。')
      }
      assertSessionEpoch(epoch)
      if (isNew) {
        setUnknown(null)
        if (result.status === 'succeeded') {
          await invalidateFlowReads(client, 'none')
          assertSessionEpoch(epoch)
          showCreatedRecovery(inputsSaved)
        } else {
          setCreatedFlowId(null)
          setNotice('原创建已停止或被拒绝。输入仍保留，可修改后手动保存。')
        }
        return
      }
      setUnknown(null)
      setMustRead(true)
      setNotice(`原操作状态为 ${result.status}。请读取最新草稿并重新确认，不会自动发布。`)
    } catch (cause) {
      fail(cause)
    } finally {
      finishAction()
    }
  }
  return resolve
}
