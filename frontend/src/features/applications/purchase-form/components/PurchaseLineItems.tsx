import Icon from '@/shared/components/Icon'
import {
  analyzePurchaseLine,
  type PurchaseAmountResult,
  MAX_PURCHASE_AMOUNT_CENTS,
  MAX_PURCHASE_QUANTITY,
  MAX_UNIT_PRICE_CENTS,
  formatMoneyCents,
} from '@/shared/utils/money'
import { Alert, Button as AntButton, Form, Input, InputNumber } from 'antd'
import { memo, useEffect, useState } from 'react'
import type { PurchaseFormValues } from '../../contract'
import { purchaseLimits, textCount } from '../../contract'
import styles from '../PurchaseForm.module.css'

type Props = {
  amounts: PurchaseAmountResult
  lines: PurchaseFormValues['lines']
  writePending: boolean
  onAddLine: () => void
  onRemoveLine: (index: number, remove: (index: number) => void) => void
}

export function PurchaseLineItems({ lines, amounts, writePending, onAddLine, onRemoveLine }: Props) {
  const form = Form.useFormInstance<PurchaseFormValues>()
  const { totalCents } = amounts
  const [deleted, setDeleted] = useState<{
    line: PurchaseFormValues['lines'][number]
    index: number
    expires: number
  }>()
  useEffect(() => {
    if (!deleted) return
    const timer = window.setTimeout(() => setDeleted(undefined), 8000)
    return () => window.clearTimeout(timer)
  }, [deleted])
  const addLineButton = (
    <AntButton
      className={styles['add-line-button']}
      disabled={writePending || lines.length >= purchaseLimits.lines}
      onClick={onAddLine}
      icon={<Icon name="plus" size={15} />}
    >
      添加明细
    </AntButton>
  )
  return (
    <section className={`card ${styles['purchase-section']} ${styles['line-items-section']}`}>
      <div className={styles['purchase-section-title']}>
        <span className="section-number">02</span>
        <div>
          <h2>采购明细</h2>
          <p>按实际需求填写物品、数量与单价</p>
        </div>
        {addLineButton}
      </div>
      <Form.List name="lines">
        {(fields, { remove, add }) => (
          <>
            {' '}
            {deleted && !writePending && (
              <div role="status">
                明细已删除{' '}
                <AntButton
                  disabled={fields.length >= purchaseLimits.lines}
                  onClick={() => {
                    if (
                      Date.now() < deleted.expires &&
                      !lines.some((item: PurchaseFormValues['lines'][number]) => item.key === deleted.line.key)
                    )
                      add(deleted.line, Math.min(deleted.index, fields.length))
                    setDeleted(undefined)
                  }}
                >
                  撤销删除
                </AntButton>
              </div>
            )}
            <div className={styles['line-items-list']}>
              <div className={styles['line-items-head']}>
                <span>物品名称</span>
                <span>规格</span>
                <span>单位</span>
                <span>数量</span>
                <span>单价（元）</span>
                <span>小计</span>
                <span>操作</span>
              </div>
              {fields.map((field, index) => {
                const subtotalCents = amounts.lines[index]?.subtotalCents ?? null
                return (
                  <div
                    className={styles['line-item-row']}
                    key={field.key}
                    data-item={'明细 ' + String(index + 1).padStart(2, '0')}
                  >
                    <PurchaseLineFields index={index} fieldName={field.name} />
                    <strong className={styles['line-subtotal']}>
                      {subtotalCents === null || subtotalCents > MAX_PURCHASE_AMOUNT_CENTS
                        ? '—'
                        : formatMoneyCents(subtotalCents)}
                    </strong>
                    <div className={styles.lineActions}>
                      <AntButton
                        type="link"
                        disabled={writePending || fields.length >= purchaseLimits.lines}
                        aria-label={`复制第${index + 1}行`}
                        onClick={() => {
                          add({ ...form.getFieldValue(['lines', index]), key: crypto.randomUUID() }, index + 1)
                          requestAnimationFrame(() => form.getFieldInstance(['lines', index + 1, 'name'])?.focus())
                        }}
                      >
                        复制
                      </AntButton>
                      <AntButton
                        aria-label={`删除第${index + 1}行`}
                        type="text"
                        danger
                        disabled={writePending || fields.length <= 1}
                        onClick={() =>
                          onRemoveLine(field.name, (index) => {
                            const line = { ...form.getFieldValue(['lines', index]) }
                            remove(index)
                            setDeleted({ line, index, expires: Date.now() + 8000 })
                          })
                        }
                      >
                        删除
                      </AntButton>
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </Form.List>
      <div className={styles['line-items-toolbar']}>
        {addLineButton}
        <span role="status">
          当前 {lines.length} 条，最多 {purchaseLimits.lines} 条
        </span>
      </div>
      {amounts.hasZeroPrice && (
        <Alert
          className={styles['zero-price-note']}
          type="warning"
          showIcon
          title="有物品单价为 0 元，请确认这是无偿物品。零单价本身不会阻止提交。"
        />
      )}
      <div className={styles['purchase-total']}>
        <span>
          采购总额 <small>金额按分计算，不含税费和运费</small>
        </span>
        <strong>{totalCents === null ? '—' : formatMoneyCents(totalCents)}</strong>
      </div>
    </section>
  )
}

const PurchaseLineFields = memo(function PurchaseLineFields({
  index,
  fieldName,
}: {
  index: number
  fieldName: number
}) {
  return (
    <>
      <Form.Item
        name={[fieldName, 'name']}
        rules={[
          { required: true, whitespace: true, message: '请填写物品名称。' },
          {
            transform: (value: string | undefined) => value?.trim(),
            max: purchaseLimits.name,
            message: `物品名称最多 ${purchaseLimits.name} 字符。`,
          },
        ]}
      >
        <Input aria-label={`第${index + 1}行物品名称`} placeholder="物品名称" count={textCount(purchaseLimits.name)} />
      </Form.Item>
      <Form.Item
        name={[fieldName, 'spec']}
        rules={[
          {
            transform: (value: string | undefined) => value?.trim(),
            max: purchaseLimits.spec,
            message: `规格最多 ${purchaseLimits.spec} 字符。`,
          },
        ]}
      >
        <Input aria-label={`第${index + 1}行规格`} placeholder="选填" count={textCount(purchaseLimits.spec)} />
      </Form.Item>
      <Form.Item
        name={[fieldName, 'unit']}
        rules={[
          { required: true, whitespace: true, message: '请填写单位。' },
          {
            transform: (value: string | undefined) => value?.trim(),
            max: purchaseLimits.unit,
            message: `单位最多 ${purchaseLimits.unit} 字符。`,
          },
        ]}
      >
        <Input aria-label={`第${index + 1}行单位`} placeholder="件" count={textCount(purchaseLimits.unit)} />
      </Form.Item>
      <Form.Item
        name={[fieldName, 'quantity']}
        rules={[
          { required: true, message: '请填写数量。' },
          {
            validator: (_, value) =>
              analyzePurchaseLine({ quantity: value }).quantity !== null
                ? Promise.resolve()
                : Promise.reject(new Error(`数量需为 1 至 ${MAX_PURCHASE_QUANTITY} 的整数。`)),
          },
        ]}
      >
        <InputNumber
          inputMode="numeric"
          aria-label={`第${index + 1}行数量`}
          min={1}
          max={MAX_PURCHASE_QUANTITY}
          precision={0}
        />
      </Form.Item>
      <Form.Item
        name={[fieldName, 'price']}
        rules={[
          { required: true, message: '请填写单价。' },
          {
            validator: (_, value) => {
              if (value === undefined || value === null || value === '') return Promise.resolve()
              const { issues } = analyzePurchaseLine({ price: value })
              return !issues.length
                ? Promise.resolve()
                : Promise.reject(new Error(`单价需为 0 至 ${MAX_UNIT_PRICE_CENTS / 100} 元，最多两位小数。`))
            },
          },
        ]}
      >
        <Input aria-label={`第${index + 1}行单价`} inputMode="decimal" autoComplete="off" placeholder="0.00" />
      </Form.Item>
    </>
  )
})
