import { chinaBusinessDate } from '@/shared/utils/format'
import { Button, Dropdown, DatePicker } from 'antd'
import zhCN from 'antd/es/date-picker/locale/zh_CN'
import dayjs from 'dayjs'
import { type AriaAttributes, type ComponentRef, type Ref, useId, useRef, useState } from 'react'
import 'dayjs/locale/zh-cn'
import styles from './DateInput.module.css'

type Props = {
  value?: string
  onChange?: (value: string) => void
  min?: string
  id?: string
  disabled?: boolean
  fullWidth?: boolean
  ref?: Ref<ComponentRef<typeof DatePicker>>
} & Pick<AriaAttributes, 'aria-label' | 'aria-describedby' | 'aria-invalid' | 'aria-required'>

/** 表单和筛选共用日期选择器，对外保持 YYYY-MM-DD 字符串契约。 */
export default function DateInput({ value, onChange, min, id, disabled, fullWidth, ...aria }: Props) {
  return (
    <DatePicker
      className={`${styles.input} ${fullWidth ? styles.full : ''}`}
      id={id}
      {...aria}
      status={aria['aria-invalid'] ? 'error' : undefined}
      locale={zhCN}
      format="YYYY-MM-DD"
      placeholder="年 / 月 / 日"
      value={value ? dayjs(value).locale('zh-cn') : null}
      minDate={min ? dayjs(min).locale('zh-cn') : undefined}
      disabled={disabled}
      onChange={(date) => onChange?.(date ? date.format('YYYY-MM-DD') : '')}
    />
  )
}

type DateRangeProps = {
  error: string
  endRef: Props['ref']
  label: string
  from: string
  to: string
  onFromChange: (value: string) => void
  onToChange: (value: string) => void
}

export function DateRangeInput({ error, endRef, label, from, to, onFromChange, onToChange }: DateRangeProps) {
  const labelId = useId()
  const errorId = useId()
  function preset(key: string) {
    const today = dayjs(chinaBusinessDate())
    const start = key === 'month' ? today.startOf('month') : today.subtract(Number(key) - 1, 'day')
    onFromChange(start.format('YYYY-MM-DD'))
    onToChange(today.format('YYYY-MM-DD'))
  }
  return (
    <div className={styles.range} role="group" aria-labelledby={labelId}>
      <span id={labelId}>
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: '7', label: '最近7天' },
              { key: '30', label: '最近30天' },
              { key: 'month', label: '本月' },
            ],
            onClick: ({ key }) => preset(key),
          }}
        >
          <Button type="text" aria-label={label + '快捷范围'}>
            {label} ▾
          </Button>
        </Dropdown>
      </span>
      <DateInput aria-label={label + '起始'} value={from} onChange={onFromChange} />
      <span>至</span>
      <DateInput
        ref={endRef}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        aria-label={label + '结束'}
        value={to}
        onChange={onToChange}
      />
      {error && (
        <div id={errorId} role="alert" className={styles.error}>
          {error}
        </div>
      )}
    </div>
  )
}

/** 查询前校验完整日期范围，保留原筛选结果，错误时定位结束日期。 */
// eslint-disable-next-line react-refresh/only-export-components
export function useDateRangeValidation(from: string, to: string) {
  const endRef = useRef<ComponentRef<typeof DatePicker>>(null)
  const [reported, report] = useState(false)
  const invalid = Boolean(from && to && from > to)
  if (reported && !invalid) report(false)
  function validateDateRange() {
    report(invalid)
    if (invalid) endRef.current?.focus()
    return !invalid
  }
  return {
    dateRangeError: reported && invalid ? '结束日期不能早于开始日期。' : '',
    endRef,
    validateDateRange,
    clearDateRangeError: () => report(false),
  }
}
