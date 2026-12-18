import { useListPageSync } from '@/shared/hooks/list-hooks'
import { http } from '@/shared/http/client'
import { codePointLength, count as integer, object as apiObject, text } from '@/shared/http/fields'
import { businessQueryKey } from '@/shared/query/keys'
import { guardSessionQuery } from '@/shared/session/queries'
import { getSessionEpoch } from '@/shared/session/session-state'
import { errorDetails } from '@/shared/utils/errors'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Input, Pagination, Select } from 'antd'
import { useState } from 'react'
import type { Assignee, Availability, FlowStep } from '../types'
import { flowPath } from './api'
import styles from './FlowDesigner.module.css'

type Candidate = { id: string; name: string; department: string; available: true }

const CANDIDATES_PAGE_SIZE = 20

async function fetchCandidates(flowId: string, q: string, page: number, signal?: AbortSignal) {
  const v = apiObject(
    (
      await http.get(flowId ? `${flowPath(flowId)}/approver-candidates` : '/flow-approver-candidates', {
        signal,
        params: { q, page, pageSize: CANDIDATES_PAGE_SIZE },
      })
    ).data,
  )
  if (!Array.isArray(v.items) || v.page !== page || v.pageSize !== CANDIDATES_PAGE_SIZE)
    throw new Error('候选人员分页格式无效。')
  return {
    total: integer(v.total),
    items: v.items.map((item): Candidate => {
      const p = apiObject(item)
      if (p.available !== true) throw new Error('候选人员不可用。')
      return { id: text(p.id), name: text(p.name), department: text(p.department), available: true }
    }),
  }
}

export default function ApproverPicker({
  flowId,
  step,
  availability,
  disabled,
  onChange,
  onKnown,
}: {
  flowId: string
  step: FlowStep
  availability: Availability[]
  disabled: boolean
  onChange: (assignee: Assignee | null) => void
  onKnown: (person: Availability) => void
}) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const epoch = getSessionEpoch()
  const userId = step.assignee?.type === 'specifiedUser' ? step.assignee.userId : undefined
  const specified = userId !== undefined
  const query = useQuery({
    queryKey: businessQueryKey('flow-approvers', flowId, q, page),
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchCandidates(flowId, q, page, signal)),
    enabled: specified && !disabled,
    retry: false,
  })
  useListPageSync({
    ready: specified && !disabled && query.isSuccess && !query.isFetching,
    page,
    pageSize: CANDIDATES_PAGE_SIZE,
    total: query.data?.total,
    onCorrect: setPage,
  })
  const current = availability.find((p) => p.stepId === step.id && p.userId === userId)
  const reason =
    current?.reason === 'inactive'
      ? '账号已停用'
      : current?.reason === 'notApprover'
        ? '账号已无审批资格'
        : current?.reason === 'notFound'
          ? '账号不存在'
          : current?.reason
  const options = (query.isError ? [] : (query.data?.items ?? [])).map((person) => ({
    value: person.id,
    label: `${person.name} · ${person.department}`,
  }))
  if (userId && !options.some((p) => p.value === userId))
    options.unshift({
      value: userId,
      label: current ? `${current.name} · ${current.department}` : `已配置人员 ${userId}`,
    })
  return (
    <div className={styles['seq-assignee']}>
      <label htmlFor="step-assignee">审批人规则</label>
      <Select
        id="step-assignee"
        disabled={disabled}
        value={step.assignee?.type ?? 'none'}
        onChange={(type) =>
          onChange(
            type === 'none'
              ? null
              : type === 'applicantDirectManager'
                ? { type }
                : { type: 'specifiedUser', userId: '' },
          )
        }
        options={[
          { value: 'none', label: '尚未配置' },
          { value: 'applicantDirectManager', label: '申请人直属主管' },
          { value: 'specifiedUser', label: '指定一名审批人' },
        ]}
      />
      {specified && (
        <>
          {current && !current.available && (
            <Alert
              type="warning"
              title={`${current.name || current.userId} 当前不可用`}
              description={`${reason || '请更换有审批资格的启用人员后发布'}。原配置仍保留。`}
            />
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (codePointLength(search.trim()) <= 100) {
                setQ(search.trim())
                setPage(1)
              }
            }}
          >
            <label htmlFor="approver-search">按姓名或部门搜索</label>
            <Input
              id="approver-search"
              disabled={disabled}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button htmlType="submit" disabled={disabled || codePointLength(search.trim()) > 100}>
              查询人员
            </Button>
          </form>
          {query.isError && (
            <Alert
              type="error"
              title="人员查询失败"
              description={errorDetails(query.error, '请求失败，请稍后重试。')}
              action={<Button onClick={() => void query.refetch()}>重试</Button>}
            />
          )}
          <label htmlFor="specified-user">指定审批人</label>
          <Select
            id="specified-user"
            disabled={disabled || query.isError}
            loading={query.isFetching}
            value={userId || undefined}
            placeholder="选择一名人员"
            options={options}
            onChange={(id) => {
              const person = query.data?.items.find((p) => p.id === id)
              if (!person) return
              onKnown({ ...person, userId: person.id, stepId: step.id })
              onChange({ type: 'specifiedUser', userId: id })
            }}
          />
          {query.data && (
            <Pagination
              size="small"
              current={page}
              pageSize={CANDIDATES_PAGE_SIZE}
              total={query.data.total}
              showSizeChanger={false}
              onChange={setPage}
              disabled={disabled}
            />
          )}
          {query.data?.total === 0 && <p>没有符合条件的启用审批人，原配置保持不变。</p>}
        </>
      )}
    </div>
  )
}
