import { Button, Drawer, Grid, Skeleton, Table, Tag, type TableProps } from 'antd'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { pageSizeOptions } from '../utils/list-query'

export function TableDensitySwitch({ size, changeDensity }: ReturnType<typeof useTableDensity>) {
  return (
    <div className="table-density" role="group" aria-label="表格密度">
      <button type="button" aria-pressed={size === 'middle'} onClick={() => changeDensity('middle')}>
        舒适
      </button>
      <button type="button" aria-pressed={size === 'small'} onClick={() => changeDensity('small')}>
        紧凑
      </button>
    </div>
  )
}

type DocumentTableProps<Row extends object> = Omit<
  TableProps<Row>,
  'pagination' | 'sticky' | 'className' | 'loading' | 'rowKey'
> & {
  rowKey: ({ [K in keyof Row]-?: Row[K] extends React.Key ? K : never }[keyof Row] & string) | ((row: Row) => React.Key)
  refreshing?: boolean
  label: string
  mobileCard?: (row: Row) => ReactNode
  stretchEmpty?: boolean
  pending: boolean
  placeholder?: { label: string; rows: number }
  failed: boolean
  emptyMessage?: string
  emptyContent?: ReactNode
  onReset?: () => void
}

export function DocumentTable<Row extends object>({
  label,
  mobileCard,
  stretchEmpty,
  pending,
  refreshing,
  placeholder,
  failed,
  emptyMessage,
  emptyContent,
  onReset,
  locale,
  ...props
}: DocumentTableProps<Row>) {
  const ref = useRef<ComponentRef<typeof Table<Row>>>(null)
  const mobile = Grid.useBreakpoint().md === false
  const sticky = Boolean(!mobile && props.dataSource?.length)
  const showPlaceholder = pending && !props.dataSource?.length && !failed
  const wrapperRef = useEmptyTableHeight(Boolean(stretchEmpty && !props.dataSource?.length))
  useEffect(() => {
    const scroller = ref.current?.nativeElement.querySelector<HTMLElement>('.ant-table-body, .ant-table-content')
    if (!scroller) return
    scroller.tabIndex = 0
    scroller.setAttribute('role', 'region')
    scroller.setAttribute('aria-label', label)
  }, [label, showPlaceholder, sticky, mobile])

  if (showPlaceholder) {
    return (
      <div className="document-list-placeholder" role="status" aria-label={placeholder?.label ?? '正在加载列表'}>
        <Skeleton active title={false} paragraph={{ rows: placeholder?.rows ?? 5 }} />
      </div>
    )
  }

  const emptyText = failed ? (
    <div aria-hidden="true" />
  ) : emptyMessage ? (
    <ListEmpty message={emptyMessage} onReset={onReset} />
  ) : (
    emptyContent
  )
  if (mobile && mobileCard) {
    return props.dataSource?.length ? (
      <ul className="document-cards" aria-busy={refreshing} aria-label={label.split('表格')[0]}>
        {props.dataSource.map((row) => (
          <li key={typeof props.rowKey === 'function' ? props.rowKey(row) : String(row[props.rowKey])}>
            {mobileCard(row)}
          </li>
        ))}
      </ul>
    ) : (
      emptyText
    )
  }
  return (
    <div ref={wrapperRef} className="document-table-wrap" aria-busy={refreshing}>
      <Table<Row>
        {...props}
        ref={ref}
        className="document-table"
        sticky={sticky && { offsetHeader: 64 }}
        pagination={false}
        locale={{ ...locale, emptyText }}
      />
    </div>
  )
}

function ListEmpty({ message, onReset }: { message: string; onReset?: () => void }) {
  return (
    <div className="content-feedback">
      <p>{message}</p>
      {onReset && <Button onClick={onReset}>清除筛选</Button>}
    </div>
  )
}

type ListPaginationProps = {
  summary: string
  page: number
  pageSize: number
  total: number
  disabled?: boolean
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
}

export function ListPagination({
  summary,
  page,
  pageSize,
  total,
  disabled = false,
  onPageChange,
  onPageSizeChange,
}: ListPaginationProps) {
  const pageSizeId = useId()
  return (
    <div className="list-pagination">
      <span>{summary}</span>
      <div>
        <Button size="small" disabled={disabled || page <= 1} onClick={() => onPageChange(page - 1)}>
          上一页
        </Button>
        <Tag color="blue">{page}</Tag>
        <Button size="small" disabled={disabled || page * pageSize >= total} onClick={() => onPageChange(page + 1)}>
          下一页
        </Button>
        <label htmlFor={pageSizeId}>
          每页{' '}
          <select
            id={pageSizeId}
            aria-label="每页条数"
            value={pageSize}
            disabled={disabled}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
          >
            {pageSizeOptions.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>{' '}
          条
        </label>
      </div>
    </div>
  )
}

/** 空列表表格位于卡片末尾，将卡片剩余空间转换为原生 table 可解析的确定高度。 */
function useEmptyTableHeight(empty: boolean) {
  const [node, setNode] = useState<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (!node || !empty || !node.parentElement) return
    const card = node.parentElement
    let frame = 0
    const measure = () => {
      const cardStyle = getComputedStyle(card)
      const bottomInset = (parseFloat(cardStyle.borderBottomWidth) || 0) + (parseFloat(cardStyle.paddingBottom) || 0)
      const height = Math.floor(card.getBoundingClientRect().bottom - node.getBoundingClientRect().top - bottomInset)
      if (height <= 0) return
      const value = `${height}px`
      if (node.style.getPropertyValue('--empty-table-height') !== value)
        node.style.setProperty('--empty-table-height', value)
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule)
    observer?.observe(card)
    observer?.observe(node)
    window.addEventListener('resize', schedule)
    return () => {
      observer?.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      node.style.removeProperty('--empty-table-height')
    }
  }, [empty, node])

  return setNode
}

type Density = 'middle' | 'small'

// 密度偏好与表格一同维护。
// eslint-disable-next-line react-refresh/only-export-components
export function useTableDensity(userId?: string) {
  const key = userId ? `flowline:table-density:${userId}` : undefined
  const stored = useMemo((): Density => {
    try {
      return key && localStorage.getItem(key) === 'small' ? 'small' : 'middle'
    } catch {
      return 'middle'
    }
  }, [key])
  const [choice, setChoice] = useState<{ key: string; value: Density }>()

  function changeDensity(value: Density) {
    if (!key) return
    try {
      localStorage.setItem(key, value)
      setChoice({ key, value })
    } catch {
      setChoice({ key, value: 'middle' })
    }
  }

  return { size: choice?.key === key && choice ? choice.value : stored, changeDensity }
}

export function ListFilters({
  children,
  count,
  validateKeyword,
  cancel,
  apply,
  reset,
}: {
  children: ReactNode
  count: number
  validateKeyword: () => boolean
  cancel: () => void
  apply: () => boolean
  reset: () => void
}) {
  const [open, setOpen] = useState(false)
  const mobile = Grid.useBreakpoint().md === false
  const previous = useRef(mobile)
  function handleCancel() {
    cancel()
    setOpen(false)
  }
  useLayoutEffect(() => {
    if (previous.current === mobile) return
    previous.current = mobile
    cancel()
    setOpen(false)
  }, [mobile, cancel])
  if (!mobile)
    return (
      <>
        <div className="list-filter-fields">{children}</div>
        <div className="list-filter-actions">
          <Button type="primary" onClick={apply}>
            查询
          </Button>
          <Button onClick={reset}>重置</Button>
        </div>
      </>
    )
  return (
    <>
      <div className="list-filter-actions">
        <Button
          onClick={() => {
            if (validateKeyword()) setOpen(true)
          }}
        >
          筛选{count > 0 ? ' (' + count + ')' : ''}
        </Button>
        <Button type="primary" onClick={apply}>
          查询
        </Button>
        {count > 0 && <Button onClick={reset}>清空</Button>}
      </div>
      <Drawer
        title="筛选条件"
        open={open}
        placement="bottom"
        size="min(420px,85dvh)"
        onClose={handleCancel}
        footer={
          <div className="filter-controls">
            <Button
              onClick={() => {
                reset()
                setOpen(false)
              }}
            >
              重置
            </Button>
            <Button
              type="primary"
              onClick={() => {
                if (apply()) setOpen(false)
              }}
            >
              应用筛选
            </Button>
          </div>
        }
      >
        <div className="mobile-filters">{children}</div>
      </Drawer>
    </>
  )
}

export function DocumentCard({
  title,
  number,
  status,
  amount,
  children,
  actions,
  highlight,
}: {
  title: string
  number: string
  status: ReactNode
  amount: string
  children: ReactNode
  actions: ReactNode
  highlight?: boolean
}) {
  return (
    <article className="document-card" data-highlight={highlight}>
      <header>
        <strong title={title}>{title}</strong>
        {status}
      </header>
      <span className="document-number">{number}</span>
      <b>{amount}</b>
      {children}
      <footer>{actions}</footer>
    </article>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useListMode<T extends string>(select: (width: number) => T) {
  const card = useRef<HTMLElement>(null)
  const [mode, setMode] = useState(() => select(1200))
  useLayoutEffect(() => {
    const node = card.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setMode(select(entry.contentRect.width)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [select])
  return { card, mode }
}
