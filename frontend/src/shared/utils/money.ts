import { calculateLineAmountCents, formatCents } from '@flowline/core/money'
import { PURCHASE_LIMITS } from '@flowline/core/contract'

export { calculateLineAmountCents }

/** 金额计算统一使用整数分。表单保留元的原始输入字符串，校验通过后再转换。 */
export const MAX_PURCHASE_AMOUNT_CENTS = PURCHASE_LIMITS.amountCents
export const MAX_UNIT_PRICE_CENTS = PURCHASE_LIMITS.unitPriceCents
export const MAX_PURCHASE_QUANTITY = PURCHASE_LIMITS.lineQuantity

function decimalTextToCents(text: string): number {
  const [whole, fraction = ''] = text.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

// 缺失或非法输入返回 null；原始编辑字符串继续由表单保存，不能把空值当作零。
export function parseYuanToCents(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const text = String(value)
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const cents = decimalTextToCents(text)
  return Number.isSafeInteger(cents) ? cents : null
}

type PurchaseAmountInput = { price?: number | string | null; quantity?: number | string | null }
type PurchaseAmountIssue = {
  index: number
  field: 'quantity' | 'price'
  code: 'invalid-quantity' | 'invalid-price' | 'price-out-of-range' | 'subtotal-out-of-range' | 'total-out-of-range'
}
const entered = (value: unknown) => value != null && value !== ''
export function analyzePurchaseLine(line: PurchaseAmountInput, index = 0) {
  const issues: PurchaseAmountIssue[] = []
  const raw = Number(line.quantity)
  const quantity = Number.isSafeInteger(raw) && raw >= 1 && raw <= MAX_PURCHASE_QUANTITY ? raw : null
  if (entered(line.quantity) && quantity === null) issues.push({ index, field: 'quantity', code: 'invalid-quantity' })
  const unitPriceCents = parseYuanToCents(line.price)
  if (entered(line.price) && unitPriceCents === null) issues.push({ index, field: 'price', code: 'invalid-price' })
  if (unitPriceCents !== null && unitPriceCents > MAX_UNIT_PRICE_CENTS)
    issues.push({ index, field: 'price', code: 'price-out-of-range' })
  let subtotalCents: number | null = null
  if (quantity !== null && unitPriceCents !== null && !issues.length) {
    subtotalCents = calculateLineAmountCents(unitPriceCents, quantity)
    if (subtotalCents === null) issues.push({ index, field: 'price', code: 'subtotal-out-of-range' })
  }
  return {
    quantity,
    unitPriceCents,
    subtotalCents,
    complete: subtotalCents !== null,
    zeroPrice: unitPriceCents === 0,
    issues,
  }
}

export function analyzePurchaseAmounts(input: readonly PurchaseAmountInput[]) {
  const issues: PurchaseAmountIssue[] = []
  let knownTotalCents = 0,
    completedCount = 0,
    hasZeroPrice = false
  const lines = input.map((line, index) => {
    const result = analyzePurchaseLine(line, index)
    issues.push(...result.issues)
    hasZeroPrice ||= result.zeroPrice
    if (result.subtotalCents !== null) {
      completedCount++
      const next = knownTotalCents + result.subtotalCents
      if (
        knownTotalCents <= MAX_PURCHASE_AMOUNT_CENTS &&
        (!Number.isSafeInteger(next) || next > MAX_PURCHASE_AMOUNT_CENTS)
      )
        issues.push({ index, field: 'price', code: 'total-out-of-range' })
      knownTotalCents = next
    }
    return result
  })
  const totalCents = lines.length && completedCount === lines.length && !issues.length ? knownTotalCents : null
  return { lines, totalCents, knownTotalCents, completedCount, hasZeroPrice, issues }
}
export type PurchaseAmountResult = ReturnType<typeof analyzePurchaseAmounts>

/** 将后端十进制金额字符串精确转换为整数分，不通过浮点数乘法换算。 */
export function parseDecimalAmountToCents(value: unknown): number {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(value)) {
    throw new Error('后端金额格式无效。')
  }
  const cents = decimalTextToCents(value)
  if (!Number.isSafeInteger(cents)) throw new Error('后端金额超出安全范围。')
  return cents
}

export const formatMoney = (amount: number) =>
  `¥ ${amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const formatMoneyCents = (cents: number | null) => (cents === null ? '未完成计算' : `¥ ${formatCents(cents)}`)
