import DateInput from '@/shared/components/DateInput'

import { useListPageSync } from '@/shared/hooks/list-hooks'
import { codePointLength } from '@/shared/http/fields'
import { procurementFlowOptionsQueryKey } from '@/shared/query/keys'
import { guardSessionQuery } from '@/shared/session/queries'
import { getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import type { SelectedFlow } from '@/shared/types/flow'
import { chinaBusinessDate } from '@/shared/utils/format'
import { useQuery } from '@tanstack/react-query'
import { Alert, Avatar, Button, Form, Input, Pagination, Select, Space } from 'antd'
import { useEffect, useMemo, useState, type AriaAttributes } from 'react'
import { fetchProcurementFlowOptions, PROCUREMENT_FLOW_OPTIONS_PAGE_SIZE } from '../../api/read'
import { purchaseLimits, textCount } from '../../contract'
import styles from '../PurchaseForm.module.css'

function checkTextLength(value: string | undefined, limit: number, label: string) {
  return codePointLength(value?.trim() ?? '') <= limit
    ? Promise.resolve()
    : Promise.reject(new Error(`${label}不能超过 ${limit} 个字符。`))
}

export function PurchaseBasicFields({ applicantName, department }: { applicantName: string; department: string }) {
  return (
    <section className={`card ${styles['purchase-section']}`}>
      <div className={styles['purchase-section-title']}>
        <span className="section-number">01</span>
        <div>
          <h2>申请信息</h2>
          <p>基本信息用于识别和说明本次采购</p>
        </div>
      </div>
      <div className={styles['purchase-fields-grid']}>
        <Form.Item
          name="title"
          label="申请标题"
          rules={[
            { required: true, whitespace: true, message: '请输入申请标题。' },
            { validator: (_, value) => checkTextLength(value, purchaseLimits.title, '标题') },
          ]}
        >
          <Input aria-label="申请标题" placeholder="例如：设计团队显示器更新" count={textCount(purchaseLimits.title)} />
        </Form.Item>
        <div className={styles['readonly-identity']}>
          <span>申请人及部门</span>
          <div>
            <Avatar size={30}>{applicantName.slice(0, 1)}</Avatar>
            <span>
              <strong>{applicantName}</strong>
              <small>{department}</small>
            </span>
          </div>
        </div>

        <Form.Item
          name="needDate"
          label="预计需求日期"
          rules={[
            { required: true, message: '请选择预计需求日期。' },
            {
              validator: (_, value) =>
                !value || value >= chinaBusinessDate()
                  ? Promise.resolve()
                  : Promise.reject(new Error('需求日期不能早于今天。')),
            },
          ]}
        >
          <DateInput aria-label="预计需求日期" min={chinaBusinessDate()} fullWidth />
        </Form.Item>
        <Form.Item
          className={styles['purpose-field']}
          name="purpose"
          label="采购用途"
          rules={[
            { required: true, whitespace: true, message: '请填写采购用途。' },
            { validator: (_, value) => checkTextLength(value, purchaseLimits.purpose, '采购用途') },
          ]}
        >
          <Input.TextArea
            aria-label="采购用途"
            placeholder="说明采购背景、用途及预期需要"
            autoSize={{ minRows: 3, maxRows: 6 }}
            count={{ ...textCount(purchaseLimits.purpose), show: true }}
          />
        </Form.Item>
      </div>
    </section>
  )
}

export function PurchaseRemarksFields() {
  return (
    <section className={`card ${styles['purchase-section']}`}>
      <div className={styles['purchase-section-title']}>
        <span className="section-number">04</span>
        <div>
          <h2>补充说明</h2>
          <p>可选填备注，最多 {purchaseLimits.remarks} 个字符</p>
        </div>
      </div>
      <Form.Item
        name="remarks"
        label="备注"
        rules={[{ validator: (_, value) => checkTextLength(value, purchaseLimits.remarks, '备注') }]}
      >
        <Input.TextArea
          aria-label="备注"
          placeholder="补充交付、品牌或其他采购说明"
          count={{ ...textCount(purchaseLimits.remarks), show: true }}
          autoSize={{ minRows: 3, maxRows: 5 }}
        />
      </Form.Item>
    </section>
  )
}

type Props = {
  value?: string | null
  onChange?: (id: string | null) => void
  savedFlow?: SelectedFlow | null
  disabled?: boolean
} & Pick<AriaAttributes, 'aria-describedby' | 'aria-invalid' | 'aria-required'>

function FlowChoice({ value, onChange, savedFlow, disabled, ...aria }: Props) {
  const [search, setSearch] = useState(''),
    [q, setQ] = useState(''),
    [page, setPage] = useState(1)
  useEffect(() => {
    if (disabled || search.trim() === q) return
    const timer = window.setTimeout(() => {
      setQ(search.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [disabled, search, q])
  const [chosen, setChosen] = useState<SelectedFlow | null>(null)
  const ready = useSessionReady(!disabled),
    epoch = getSessionEpoch()
  const result = useQuery({
    queryKey: [...procurementFlowOptionsQueryKey(), q, page],
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchProcurementFlowOptions(q, page, signal)),
    enabled: ready && codePointLength(q) <= 100,
    retry: false,
  })
  useListPageSync({
    ready: ready && result.isSuccess && !result.isFetching,
    page,
    pageSize: PROCUREMENT_FLOW_OPTIONS_PAGE_SIZE,
    total: result.data?.total,
    onCorrect: setPage,
  })
  const items = result.data?.items ?? []
  const savedRead = useMemo(() => ({ flow: savedFlow, receivedAt: Date.now() }), [savedFlow])
  const listed = items.find((flow) => flow.id === value)
  const saved = savedRead.flow?.id === value ? savedRead.flow : undefined
  const selected =
    saved && savedRead.receivedAt >= result.dataUpdatedAt
      ? saved
      : (listed ?? saved ?? (chosen?.id === value ? chosen : undefined))
  const options = items.map((flow) => ({
    value: flow.id,
    label: `${flow.name} · v${flow.version!.versionNo} · ${flow.id.length > 24 ? flow.id.slice(-6) : flow.id}`,
    title: `${flow.name}\n${flow.description || '无说明'}\n${flow.id}`,
  }))
  if (value && !options.some((item) => item.value === value))
    options.unshift({
      value,
      label: `${selected?.name ?? '原选择不可用'} · ${value.length > 24 ? value.slice(-6) : value}`,
      title: value,
    })
  return (
    <div>
      <Space.Compact block>
        <Input
          aria-label="搜索可选审批流程"
          placeholder="按已发布流程名称搜索"
          allowClear
          value={search}
          maxLength={200}
          disabled={disabled}
          onChange={(event) => setSearch(event.target.value)}
          onPressEnter={(event) => {
            event.preventDefault()
            setQ(search.trim())
            setPage(1)
          }}
        />
        <Button
          disabled={disabled}
          onClick={() => {
            setQ(search.trim())
            setPage(1)
          }}
        >
          搜索流程
        </Button>
      </Space.Compact>
      {codePointLength(q) > 100 ? (
        <Alert type="error" title="流程搜索名称最多100个字符" />
      ) : (
        <>
          <Select
            {...aria}
            aria-label="审批流程"
            id="purchase-selected-flow"
            style={{ width: '100%', marginTop: 8 }}
            value={value ?? undefined}
            placeholder="请选择审批流程，不会自动选择"
            allowClear
            disabled={disabled}
            loading={result.isFetching}
            options={options}
            onChange={(id: string | undefined) => {
              setChosen(items.find((flow) => flow.id === id) ?? null)
              onChange?.(id ?? null)
            }}
            notFoundContent={
              result.isPending
                ? '正在查询可选流程…'
                : result.isError
                  ? '流程查询失败，请重试'
                  : '没有符合条件的已启用发布流程'
            }
          />
          {result.isError ? (
            <Alert
              type="error"
              showIcon
              title="可选流程查询失败"
              action={
                <Button disabled={disabled} onClick={() => void result.refetch()}>
                  重试查询流程
                </Button>
              }
            />
          ) : (
            result.data && (
              <Pagination
                size="small"
                current={page}
                pageSize={PROCUREMENT_FLOW_OPTIONS_PAGE_SIZE}
                total={result.data.total}
                showSizeChanger={false}
                onChange={setPage}
                style={{ marginTop: 8 }}
              />
            )
          )}
        </>
      )}
      {value ? (
        <div style={{ marginTop: 8, overflowWrap: 'anywhere' }}>
          <strong>{selected?.name ?? '所选流程不可用'}</strong>
          <p>{selected?.description || '无流程说明'}</p>
          <details>
            <summary>流程编号</summary>
            {value}
          </details>
          <p>
            {selected?.version
              ? `当前发布 v${selected.version.versionNo}，保存选择尚未固定版本。`
              : '无法读取发布版本，请重新选择可用流程。'}
          </p>
          {(!selected || selected.availability !== 'available') && (
            <Alert
              type="warning"
              showIcon
              title={
                selected?.availability === 'disabled'
                  ? '所选流程已停用，原草稿仍可保存，提交前请选择可用流程。'
                  : '所选流程不可用，不会自动清空或更换。'
              }
            />
          )}
        </div>
      ) : (
        <p>保存草稿允许暂不选择。提交前必须明确选择流程。</p>
      )}
    </div>
  )
}

export function ProcurementFlowField({ savedFlow, disabled }: Pick<Props, 'savedFlow' | 'disabled'>) {
  return (
    <Form.Item name="selectedFlowId" label="审批流程" htmlFor="purchase-selected-flow" required>
      <FlowChoice savedFlow={savedFlow} disabled={disabled} />
    </Form.Item>
  )
}
