import { PURCHASE_LIMITS } from './generated/contract.generated.ts'

export function purchaseCents(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > PURCHASE_LIMITS.amountCents)
    throw new Error('采购金额超出范围。')
  return value === 0 ? 0 : value
}

export function centsToYuan(value: number) {
  return purchaseCents(value) / 100
}

const yuan = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export function formatCents(value: number) {
  return yuan.format(centsToYuan(value))
}

// 单价和数量各自有上限。表单需要先算出小计，再指出总额超限的行。
export function calculateLineAmountCents(unitPriceCents: number, quantity: number): number | null {
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents < 0 || unitPriceCents > PURCHASE_LIMITS.unitPriceCents)
    return null
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > PURCHASE_LIMITS.lineQuantity) return null
  const amount = unitPriceCents * quantity
  return Number.isSafeInteger(amount) ? amount : null
}
