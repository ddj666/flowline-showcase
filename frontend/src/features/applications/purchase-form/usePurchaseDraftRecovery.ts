import { object as readObject } from '@/shared/http/fields'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import {
  checkOperation,
  clearRecoveryRecord,
  linkRecoveryTarget,
  recoveryListQueryOptions,
  recoveryQueryKey,
} from '@/shared/recovery/write-client'
import { assertSessionEpoch, getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { FormInstance, Modal } from 'antd'
import { useRef, useState } from 'react'
import { parseDraftOperationResult, type ConfirmedDraftRead, type DraftReceipt } from '../api/draft'
import type { PurchaseFormValues } from '../contract'
import { readConfirmedDraft, type purchaseDraftActions } from './draft-write'
import type { PurchaseActionContext } from './usePurchaseFormController'

export function usePurchaseDraftRecovery(
  form: FormInstance<PurchaseFormValues>,
  editorId: string,
  applicationId: string | undefined,
  onRestored: () => void,
  writing = false,
) {
  const ready = useSessionReady(),
    client = useQueryClient(),
    epoch = getSessionEpoch()
  const query = useQuery(recoveryListQueryOptions(ready))
  const matching =
    query.data?.filter((record) => {
      if (record.action !== 'application.saveDraft' || record.access !== 'allowed') return false
      const input = record.inputSnapshot as { applicationId?: string; editorId?: string }
      return applicationId
        ? (input.applicationId ?? record.resultTargetId) === applicationId
        : !input.applicationId && input.editorId === editorId
    }) ?? []
  const record = matching[0]
  const applied = useRef('')
  const [busy, setBusy] = useState(false),
    active = useRef(false)
  const [error, setError] = useState('')
  const [confirmedRecord, setConfirmedRecord] = useState<string>()
  const applyOriginalInput = () => {
    assertSessionEpoch(epoch)
    if (writing || active.current || !record || record.access !== 'allowed') return
    setError('')
    try {
      const input = readObject(record.inputSnapshot),
        command = readObject(input.canonicalCommand)
      if (command.writeContract !== WRITE_CONTRACT) return
      const values = readObject(command.values)
      if (!Array.isArray(values.lines)) throw new Error('原采购草稿快照无效，请在恢复面板查看原输入。')
      form.setFieldsValue({
        selectedFlowId: command.selectedFlowId as string | null,
        title: String(values.title ?? ''),
        purpose: String(values.purpose ?? ''),
        needDate: String(values.needDate ?? ''),
        remarks: String(values.remarks ?? ''),
        lines: values.lines.map((raw) => {
          const line = readObject(raw)
          return {
            key: String(line.lineId),
            name: String(line.name ?? ''),
            spec: String(line.spec ?? ''),
            unit: String(line.unit ?? ''),
            quantity: line.quantity === null ? undefined : Number(line.quantity),
            price: line.unitPrice === null ? undefined : String(line.unitPrice),
          }
        }),
      })
      applied.current = record.id
      onRestored()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '原输入读取失败。')
    }
  }
  const resolve = async (
    onReceipt: (receipt: DraftReceipt) => void,
  ): Promise<
    { receipt: DraftReceipt; read: ConfirmedDraftRead; appliedOriginal: boolean } | { receipt: null } | null
  > => {
    if (!record || record.access !== 'allowed' || active.current) return null
    active.current = true
    setBusy(true)
    setError('')
    try {
      const operation = await checkOperation(record.operationId, record.contractVersion)
      assertSessionEpoch(epoch)
      if (operation.status === 'pending' || operation.status === 'unknown') {
        setError('原保存仍待确认，请稍后查询，或在顶部恢复面板明确停止原操作。')
        return null
      }
      const receipt =
        operation.status === 'succeeded' && operation.action === 'application.saveDraft'
          ? parseDraftOperationResult(operation.result, WRITE_CONTRACT, applicationId)
          : null
      if (operation.status === 'succeeded' && !receipt) throw new Error('原操作动作不匹配，恢复输入继续保留。')
      if (receipt) {
        setConfirmedRecord(record.id)
        onReceipt(receipt)
        if (!applicationId && record.resultTargetId !== receipt.applicationId) {
          await linkRecoveryTarget(record, receipt.applicationId, client).catch(() => assertSessionEpoch(epoch))
        }
      }
      const read = receipt ? await readConfirmedDraft(receipt, epoch) : null
      assertSessionEpoch(epoch)
      const cleanup = await clearRecoveryRecord(record.id, client, operation.status !== 'succeeded')
      assertSessionEpoch(epoch)
      if (cleanup === 'failed') setError('原结果已确认，本地记录清理失败，请再次查询。')
      else await client.invalidateQueries({ queryKey: recoveryQueryKey() })
      assertSessionEpoch(epoch)
      return receipt && read ? { receipt, read, appliedOriginal: applied.current === record.id } : { receipt: null }
    } catch (cause) {
      if (epoch !== getSessionEpoch()) return null
      setError(cause instanceof Error ? cause.message : '原保存查询失败。')
      return null
    } finally {
      active.current = false
      if (epoch === getSessionEpoch()) setBusy(false)
    }
  }
  return {
    query,
    record,
    confirmed: Boolean(record && record.id === confirmedRecord),
    busy,
    error,
    applyOriginalInput,
    resolve,
    blocked:
      busy ||
      query.isPending ||
      query.isError ||
      Boolean(record) ||
      Boolean(query.data?.some((item) => item.action === 'application.saveDraft' && item.access === 'restricted')),
  }
}

export function purchaseRecoveryActions(
  {
    applicationId,
    source,
    editor,
    state,
    forgetConfirmation,
  }: Pick<PurchaseActionContext, 'applicationId' | 'source' | 'editor' | 'state' | 'forgetConfirmation'>,
  draft: Pick<ReturnType<typeof purchaseDraftActions>, 'rememberSavedDraft' | 'showSavedDraftRead'>,
  modalApi: ReturnType<typeof Modal.useModal>[0],
) {
  const { applicationsQuery, record } = source
  const { dirty, showNotice } = editor
  const { draftRecovery, editorId, savedRecord, setSavedRecord, setPreparedPreview, writeState, feedback } = state
  const { cancelConfirmation } = writeState
  const { setActionFeedback } = feedback
  const { rememberSavedDraft, showSavedDraftRead } = draft
  const baseDraft = savedRecord ?? record
  const restoreDraftInput = () => {
    if (!editor.isCurrent()) return
    if (!dirty) {
      draftRecovery.applyOriginalInput()
      return
    }
    const dialog = modalApi.confirm({
      title: '用原保存输入替换当前内容？',
      content: '替换后，当前表单尚未保存的内容将丢失。',
      okText: '载入原输入',
      cancelText: '保留当前内容',
      onOk: () => {
        if (editor.isCurrent()) draftRecovery.applyOriginalInput()
      },
    })
    editor.trackDialog(dialog.destroy)
  }
  const resolveDraftRecovery = async () => {
    const resolution = await draftRecovery.resolve(rememberSavedDraft)
    if (!editor.isCurrent() || !resolution) return
    setActionFeedback(undefined)
    if (!resolution.receipt) return
    const recovered = resolution.read.application
    if (!recovered) {
      showSavedDraftRead(resolution.receipt, resolution.read)
      return
    }
    if (
      dirty &&
      !resolution.appliedOriginal &&
      (baseDraft?.id !== recovered.id || baseDraft.revision !== recovered.revision)
    ) {
      showSavedDraftRead(resolution.receipt, { readStatus: 'changed' })
      return
    }
    if (applicationId) forgetConfirmation(recovered.id)
    setSavedRecord(recovered)
    if (!dirty) editor.adoptSavedRecord(recovered)
    setPreparedPreview(undefined)
    cancelConfirmation()
    showNotice(`原草稿 ${recovered.id} 已确认。请核对当前采购内容与流程后再保存或预览，不会自动提交。`)
  }
  const recheckRecoveryStatus = async () => {
    const result = await draftRecovery.query.refetch()
    if (!editor.isCurrent() || result.isError) return
    await applicationsQuery.refetch()
    if (!editor.isCurrent()) return
    if (
      !result.data?.some(
        (item) =>
          item.access === 'restricted' ||
          (item.action === 'application.saveDraft' &&
            ((item.inputSnapshot as { editorId?: string; applicationId?: string }).editorId === editorId ||
              (item.inputSnapshot as { applicationId?: string }).applicationId === (savedRecord ?? record)?.id)) ||
          (item.action === 'application.submit' &&
            (item.inputSnapshot as { applicationId?: string }).applicationId === (savedRecord ?? record)?.id),
      )
    )
      setActionFeedback((current) => (current?.reloadDraft ? current : undefined))
  }

  return { restoreDraftInput, resolveDraftRecovery, recheckRecoveryStatus }
}
