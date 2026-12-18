import { describe, expect, it } from 'vitest'
import { calculateLineAmountCents, analyzePurchaseAmounts, parseYuanToCents } from '@/shared/utils/money'
import { validateDraftLines, validateSubmittedLines } from './contract'

describe('采购明细金额', () => {
  const firstLine = { name: '打印纸', unit: '包', quantity: 2, price: '12.30' }
  const secondLine = { name: '标签', unit: '张', quantity: 3, price: '0.07' }

  it('按整数分计算两行小计和总额', () => {
    expect(parseYuanToCents(firstLine.price)).toBe(1230)
    expect(calculateLineAmountCents(1230, firstLine.quantity)).toBe(2460)
    expect(calculateLineAmountCents(7, secondLine.quantity)).toBe(21)
    expect(analyzePurchaseAmounts([firstLine, secondLine]).totalCents).toBe(2481)
    expect(validateSubmittedLines([firstLine, secondLine])).toEqual([])
  })

  it.each(['0.001', '1000000'])('单价 %s 元不合法时指出价格字段', (price) => {
    const lines = [{ ...firstLine, price }]
    expect(analyzePurchaseAmounts(lines).totalCents).toBeNull()
    expect(validateDraftLines(lines).map(({ name }) => name)).toEqual([['lines', 0, 'price']])
    expect(validateSubmittedLines(lines).map(({ name }) => name)).toEqual([['lines', 0, 'price']])
  })

  it('单价合法而总额超限时指出明细总额', () => {
    const lines = [{ ...firstLine, price: '999999.99', quantity: 101 }]
    expect(analyzePurchaseAmounts(lines).totalCents).toBeNull()
    expect(validateDraftLines(lines).map(({ name }) => name)).toEqual([['lines']])
    expect(validateSubmittedLines(lines).map(({ name }) => name)).toEqual([['lines']])
  })

  it('草稿可留空单价，提交前必须填齐', () => {
    const lines = [{ name: firstLine.name, unit: firstLine.unit, quantity: firstLine.quantity }]
    expect(validateDraftLines(lines)).toEqual([])
    expect(analyzePurchaseAmounts(lines).totalCents).toBeNull()
    expect(validateSubmittedLines(lines).map(({ name }) => name)).toEqual([['lines', 0, 'price']])
  })

  it('区分零单价、部分填写和空明细', () => {
    expect(analyzePurchaseAmounts([{ quantity: 1, price: '0' }])).toMatchObject({
      totalCents: 0,
      hasZeroPrice: true,
      completedCount: 1,
    })
    expect(analyzePurchaseAmounts([firstLine, { quantity: 1 }])).toMatchObject({
      totalCents: null,
      knownTotalCents: 2460,
      completedCount: 1,
    })
    expect(analyzePurchaseAmounts([]).totalCents).toBeNull()
    expect(validateDraftLines([{ price: '2' }])).toEqual([])
  })
  it('校验数量边界、精度和安全整数', () => {
    expect(analyzePurchaseAmounts([{ quantity: '9999', price: '0.01' }]).totalCents).toBe(9999)
    for (const quantity of [0, 1.5, 10000, Number.MAX_SAFE_INTEGER + 1]) {
      expect(analyzePurchaseAmounts([{ quantity, price: '0' }]).issues[0].code).toBe('invalid-quantity')
    }
    expect(parseYuanToCents('9007199254740992')).toBeNull()
    expect(calculateLineAmountCents(Number.MAX_SAFE_INTEGER, 2)).toBeNull()
  })
})
