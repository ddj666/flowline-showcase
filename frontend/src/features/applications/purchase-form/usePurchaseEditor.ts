import { analyzePurchaseAmounts } from '@/shared/utils/money'
import { getSessionEpoch } from '@/shared/session/session-state'
import type { ReadApplication } from '@/shared/types/application'
import { Form, type FormInstance, type Modal } from 'antd'
import { useMemo, useEffect, useRef, useState } from 'react'
import type { PurchaseFieldIssue, PurchaseFormValues } from '../contract'
import { purchaseLimits, purchaseLineLimitMessage } from '../contract'

type PurchaseFieldName = Parameters<FormInstance<PurchaseFormValues>['setFields']>[0][number]['name']

type Source = Pick<ReadApplication, 'title' | 'purpose' | 'needDate' | 'remarks' | 'lines' | 'selectedFlowId'>

function initialPurchaseValues(source?: Source, copied = false): PurchaseFormValues {
  return source
    ? {
        selectedFlowId: copied ? null : (source.selectedFlowId ?? null),
        title: source.title,
        purpose: source.purpose,
        needDate: source.needDate,
        remarks: source.remarks,
        lines: source.lines.map((line) => ({
          ...line,
          key: copied ? crypto.randomUUID() : line.key,
          price: line.price === undefined ? undefined : String(line.price),
        })),
      }
    : {
        selectedFlowId: null,
        title: '',
        purpose: '',
        needDate: '',
        remarks: '',
        lines: [{ key: crypto.randomUUID(), name: '', spec: '', unit: '', quantity: 1, price: undefined }],
      }
}

// 页面只有一个 Form 实例；这里仅保存初始化数据和编辑状态。
/**
 * 这里只管理编辑元数据，不维护另一份与 Form 同步的字段副本。
 * 来源数据到达后仅初始化一次，dirty 表示有用户输入尚未确认保存。
 * 复制内容从进入页面起就视为未保存，确保直接离开也会触发保护。
 * 所有延迟回调同时检查组件存活和会话轮次，旧弹窗、定时器不能操作新表单。
 */
export function usePurchaseEditor(
  form: FormInstance<PurchaseFormValues>,
  source: Source | undefined,
  sourceReady: boolean,
  copied: boolean,
) {
  const [initialValues] = useState(() => initialPurchaseValues(source, copied))
  const initialized = useRef(sourceReady)
  const epoch = useRef(getSessionEpoch()).current
  const active = useRef(true)
  const [dirty, setDirty] = useState(copied)
  const [fieldErrors, setFieldErrors] = useState<PurchaseFieldIssue[]>([])
  const [notice, setNotice] = useState('')
  const errorSummary = useRef<HTMLDivElement>(null)
  const focusFrame = useRef<number | undefined>(undefined)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cleanups = useRef(new Set<() => void>())
  const watchedLines: PurchaseFormValues['lines'] = Form.useWatch('lines', form) ?? initialValues.lines
  const amounts = useMemo(() => analyzePurchaseAmounts(watchedLines), [watchedLines])
  const watchedNeedDate = Form.useWatch('needDate', form)
  const isCurrent = () => active.current && epoch === getSessionEpoch()

  useEffect(() => {
    active.current = true
    const dialogs = cleanups.current
    return () => {
      active.current = false
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
      clearTimeout(noticeTimer.current)
      dialogs.forEach((destroy) => destroy())
      dialogs.clear()
    }
  }, [])

  useEffect(() => {
    // 来源数据只回填一次，后台刷新不能覆盖用户正在编辑的输入。
    if (initialized.current || !sourceReady) return
    initialized.current = true
    form.setFieldsValue(initialPurchaseValues(source, copied))
  }, [form, source, sourceReady, copied])

  const showNotice = (text: string) => {
    if (!isCurrent()) return
    clearTimeout(noticeTimer.current)
    setNotice(text)
    noticeTimer.current = setTimeout(() => {
      if (isCurrent()) setNotice('')
    }, 3200)
  }
  const reportErrors = (errors: PurchaseFieldIssue[]) => {
    if (!isCurrent()) return
    form.setFields(fieldErrors.map((issue) => ({ name: issue.name as PurchaseFieldName, errors: [] })))
    form.setFields(errors.map((issue) => ({ name: issue.name as PurchaseFieldName, errors: [issue.message] })))
    setFieldErrors(errors)
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
    if (errors.length)
      focusFrame.current = requestAnimationFrame(() => {
        if (isCurrent()) focusField(errors[0].name)
      })
  }
  const syncFieldErrors = () => {
    if (!isCurrent()) return
    const errors = form
      .getFieldsError()
      .flatMap((field) => field.errors.map((message) => ({ name: field.name, message })))
    setFieldErrors((current) => (JSON.stringify(current) === JSON.stringify(errors) ? current : errors))
  }
  const adoptSavedRecord = (source: Source) => {
    if (!isCurrent()) return
    form.setFieldsValue(initialPurchaseValues(source))
    setDirty(false)
  }
  const markDirty = () => {
    if (isCurrent()) setDirty(true)
  }
  const acceptSavedLines = (saved: Source['lines']) => {
    if (!isCurrent()) return false
    const current: PurchaseFormValues['lines'] = form.getFieldValue('lines') ?? []
    if (current.length !== saved.length) return false
    // 复制保存后接受服务端确认的明细编号，同时保留当前字段值和原始金额文字。
    form.setFieldsValue({ lines: current.map((line, index) => ({ ...line, key: saved[index].key })) })
    return true
  }
  const addLine = () => {
    if (!isCurrent()) return
    const current = form.getFieldValue('lines') ?? []
    if (current.length >= purchaseLimits.lines) {
      showNotice(purchaseLineLimitMessage)
      return
    }
    form.setFieldsValue({
      lines: [...current, { key: crypto.randomUUID(), name: '', spec: '', unit: '', quantity: 1, price: undefined }],
    })
    markDirty()
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
    focusFrame.current = requestAnimationFrame(() => {
      if (isCurrent()) focusField(['lines', current.length, 'name'])
    })
  }
  const trackDialog = (destroy: () => void) => {
    cleanups.current.add(destroy)
  }
  const dismissDialogs = () => {
    cleanups.current.forEach((destroy) => destroy())
    cleanups.current.clear()
  }
  const removeLine = (
    index: number,
    remove: (index: number) => void,
    confirm: typeof Modal.confirm,
    canEdit: () => boolean,
  ) => {
    if (!isCurrent() || !canEdit()) return
    if ((form.getFieldValue('lines') ?? []).length <= 1) return
    const line: PurchaseFormValues['lines'][number] | undefined = form.getFieldValue(['lines', index])
    if (!line) return
    let removed = false
    const focusRemainingLine = () => {
      if (!removed || !isCurrent() || !canEdit()) return
      if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current)
      focusFrame.current = requestAnimationFrame(() => {
        if (!isCurrent() || !canEdit()) return
        const count = (form.getFieldValue('lines') ?? []).length
        if (count) focusField(['lines', Math.min(index, count - 1), 'name'])
      })
    }
    // 弹窗等待期间行号可能改变，确认删除前还要核对原明细编号。
    const apply = () => {
      if (
        !isCurrent() ||
        !canEdit() ||
        (form.getFieldValue('lines') ?? []).length <= 1 ||
        form.getFieldValue(['lines', index, 'key']) !== line.key
      )
        return
      remove(index)
      removed = true
      setFieldErrors([])
      markDirty()
    }
    // 默认数量1不代表已填写；零单价及非默认数量仍需确认。
    const filled =
      [line.name, line.spec, line.unit, line.price].some((value) => value != null && value !== '') ||
      (line.quantity != null && line.quantity !== '' && Number(line.quantity) !== 1)
    if (!filled) {
      apply()
      focusRemainingLine()
      return
    }
    const dialog = confirm({
      title: '删除这条采购明细？',
      content: '删除后可在 8 秒内撤销。',
      okText: '删除明细',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: apply,
      afterClose: focusRemainingLine,
    })
    trackDialog(dialog.destroy)
  }
  const focusField = (name: (string | number)[]) => {
    if (name[0] === 'selectedFlowId') {
      document.getElementById('purchase-selected-flow')?.focus()
      return
    }
    if (name[0] === 'flow') {
      const target = document.getElementById('purchase-approval-refresh') ?? errorSummary.current
      target?.focus()
      return
    }
    const target = name[0] === 'lines' && name.length === 1 ? ['lines', 0, 'name'] : name
    if (form.getFieldInstance(target)) form.scrollToField(target, { focus: true })
    else errorSummary.current?.focus()
  }
  return {
    initialValues,
    dirty,
    setDirty,
    markDirty,
    adoptSavedRecord,
    acceptSavedLines,
    watchedNeedDate,
    watchedLines,
    amounts,
    fieldErrors,
    errorSummary,
    notice,
    showNotice,
    reportErrors,
    syncFieldErrors,
    addLine,
    removeLine,
    trackDialog,
    dismissDialogs,
    isCurrent,
    focusField,
  }
}
