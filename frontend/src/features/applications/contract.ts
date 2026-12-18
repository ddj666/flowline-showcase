import { PURCHASE_LIMITS } from '@flowline/core/contract'
import { codePointLength } from '@/shared/http/fields'
import { fieldErrorMessage } from '@/shared/utils/errors'
import {
  analyzePurchaseAmounts,
  MAX_PURCHASE_AMOUNT_CENTS,
  MAX_PURCHASE_QUANTITY,
  MAX_UNIT_PRICE_CENTS,
} from '@/shared/utils/money'

export const purchaseLimits = {
  lines: PURCHASE_LIMITS.lines,
  name: 100,
  spec: 100,
  unit: 10,
  title: 100,
  purpose: 500,
  remarks: 1000,
} as const

export const purchaseLineLimitMessage = `采购明细最多 ${purchaseLimits.lines} 行。`

const normalize = (value: unknown) =>
  String(value ?? '')
    .trim()
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase())

export const textCount = (max: number) => ({ max, strategy: codePointLength })

function validatePurchaseLines(lines: PurchaseLineInput[], submitted: boolean): PurchaseFieldIssue[] {
  const errors: PurchaseFieldIssue[] = []
  const rowIssue = (index: number, field: keyof PurchaseLineInput, message: string) => {
    errors.push({ name: ['lines', index, field], message: `第 ${index + 1} 行：${message}` })
  }
  if (submitted && !lines.length) errors.push({ name: ['lines'], message: '至少保留一条采购明细。' })
  if (!submitted && lines.length > purchaseLimits.lines)
    errors.push({ name: ['lines'], message: purchaseLineLimitMessage })
  const seen = new Set<string>()

  const amounts = analyzePurchaseAmounts(lines)
  lines.forEach((line, index) => {
    const hasEnteredValue = [line.name, line.spec, line.unit, line.quantity, line.price].some(
      (value) => value !== undefined && value !== null && String(value).trim() !== '',
    )
    if (!submitted && !hasEnteredValue) return

    if (submitted) {
      if (!normalize(line.name)) rowIssue(index, 'name', '请填写物品名称。')
      if (!normalize(line.unit)) rowIssue(index, 'unit', '请填写单位。')
    }
    if (codePointLength(String(line.name ?? '').trim()) > purchaseLimits.name)
      rowIssue(index, 'name', `物品名称最多 ${purchaseLimits.name} 个字符。`)
    if (codePointLength(String(line.spec ?? '').trim()) > purchaseLimits.spec)
      rowIssue(index, 'spec', `规格最多 ${purchaseLimits.spec} 个字符。`)
    if (codePointLength(String(line.unit ?? '').trim()) > purchaseLimits.unit)
      rowIssue(index, 'unit', `单位最多 ${purchaseLimits.unit} 个字符。`)
    const amount = amounts.lines[index]
    if ((submitted && amount.quantity === null) || amount.issues.some((i) => i.field === 'quantity'))
      rowIssue(index, 'quantity', `数量需为 1 至 ${MAX_PURCHASE_QUANTITY} 的整数。`)
    if ((submitted && amount.unitPriceCents === null) || amount.issues.some((i) => i.field === 'price'))
      rowIssue(index, 'price', `单价需为 0 至 ${MAX_UNIT_PRICE_CENTS / 100} 元，最多两位小数。`)

    const name = normalize(line.name)
    const unit = normalize(line.unit)
    if (name && unit) {
      const key = JSON.stringify([name, normalize(line.spec), unit])
      if (seen.has(key)) rowIssue(index, 'name', '与前面的物品名称、规格和单位相同，请合并数量。')
      seen.add(key)
    }
  })

  if (amounts.issues.some((i) => i.code === 'total-out-of-range'))
    errors.push({
      name: ['lines'],
      message: `采购总额不能超过 ${(MAX_PURCHASE_AMOUNT_CENTS / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 })} 元。`,
    })
  return errors
}

export function validateDraftLines(lines: PurchaseLineInput[]): PurchaseFieldIssue[] {
  return validatePurchaseLines(lines, false)
}

export function validateSubmittedLines(lines: PurchaseLineInput[]): PurchaseFieldIssue[] {
  return validatePurchaseLines(lines, true)
}

/** 采购表单字段值由 Ant Design Form 保存，金额保留元的输入文字。 */

export type PurchaseFormValues = {
  selectedFlowId: string | null
  title: string
  purpose: string
  needDate: string
  remarks: string
  lines: (PurchaseLineInput & { key: string })[]
}

export type PurchaseFieldIssue = { name: (string | number)[]; message: string }

export type PurchaseLineInput = {
  name?: string
  spec?: string
  unit?: string
  quantity?: number | string
  price?: number | string
}

export function purchaseFieldErrors(error: unknown): PurchaseFieldIssue[] {
  const fields = (error as { response?: { data?: { fieldErrors?: unknown } } } | null)?.response?.data?.fieldErrors
  if (!Array.isArray(fields)) return []
  const allowed = new Set(['title', 'purpose', 'needDate', 'remarks', 'lines', 'selectedFlowId'])
  return fields.flatMap((value) => {
    if (!value || typeof value !== 'object') return []
    const item = value as { field?: unknown; message?: unknown; code?: unknown }
    if (typeof item.field !== 'string' || typeof item.message !== 'string') return []
    const line = /^lines\[(\d+)\]\.(name|spec|unit|quantity|unitPrice|lineId)$/.exec(item.field)
    const name = line
      ? ['lines', Number(line[1]), line[2] === 'unitPrice' ? 'price' : line[2] === 'lineId' ? 'key' : line[2]]
      : allowed.has(item.field)
        ? [item.field]
        : []
    return name.length ? [{ name, message: fieldErrorMessage(item) }] : []
  })
}
