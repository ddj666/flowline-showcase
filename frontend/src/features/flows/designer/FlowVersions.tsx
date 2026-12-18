import { formatPublicationDateTime } from '@/shared/utils/format'
import { http } from '@/shared/http/client'
import { count as integer, object as apiObject, text } from '@/shared/http/fields'
import { businessQueryKey, flowVersionsQueryKey } from '@/shared/query/keys'
import { guardSessionQuery } from '@/shared/session/queries'
import { getSessionEpoch } from '@/shared/session/session-state'
import { errorDetails } from '@/shared/utils/errors'
import { useQuery } from '@tanstack/react-query'
import { Alert, Button, Pagination } from 'antd'
import { useLayoutEffect, useRef, useState } from 'react'
import type { FlowStep } from '../types'
import { flowPath, parseFlowSteps } from './api'
import styles from './FlowDesigner.module.css'

type ManagedVersion = {
  id: string
  versionNo: number
  name: string
  description: string
  publishedBy: string
  publishedAt: string
  steps?: FlowStep[]
  assigneeRule: string
}

const FLOW_VERSIONS_PAGE_SIZE = 10

async function fetchManagedVersions(flowId: string, page: number, signal?: AbortSignal) {
  const v = apiObject(
    (await http.get(`${flowPath(flowId)}/versions`, { signal, params: { page, pageSize: FLOW_VERSIONS_PAGE_SIZE } }))
      .data,
  )
  if (!Array.isArray(v.items) || v.page !== page || v.pageSize !== FLOW_VERSIONS_PAGE_SIZE)
    throw new Error('版本分页格式无效。')
  return { total: integer(v.total), items: v.items.map((item) => parseManagedVersion(item, flowId)) }
}

function parseManagedVersion(value: unknown, flowId: string): ManagedVersion {
  const p = apiObject(value)
  if (p.flowId !== flowId || p.assigneeRule !== 'sequential') throw new Error('版本流程或审批规则不一致。')
  const publishedAt = text(p.publishedAt)
  const versionNo = integer(p.versionNo)
  if (!Number.isFinite(Date.parse(publishedAt)) || versionNo < 1) throw new Error('版本编号或时间无效。')
  return {
    id: text(p.id),
    versionNo,
    name: text(p.name),
    description: text(p.description),
    publishedBy: text(p.publishedBy),
    publishedAt,
    assigneeRule: text(p.assigneeRule),
    ...(p.steps ? { steps: parseFlowSteps(p.steps) } : {}),
  }
}

async function fetchManagedVersion(flowId: string, versionId: string, signal?: AbortSignal) {
  const version = parseManagedVersion(
    (await http.get(`${flowPath(flowId)}/versions/${encodeURIComponent(versionId)}`, { signal })).data,
    flowId,
  )
  if (version.id !== versionId || !version.steps) throw new Error('版本步骤快照缺失。')
  return { ...version, steps: version.steps }
}

export default function FlowVersions({ flowId }: { flowId: string }) {
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string | null>(null)
  const returnButton = useRef<HTMLButtonElement>(null)
  const versionButtons = useRef(new Map<string, HTMLElement>())
  const trigger = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (selected) returnButton.current?.focus()
    else if (trigger.current) {
      versionButtons.current.get(trigger.current)?.focus()
      trigger.current = null
    }
  }, [selected])
  const epoch = getSessionEpoch()
  const query = useQuery({
    queryKey: [...flowVersionsQueryKey(), flowId, page],
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchManagedVersions(flowId, page, signal)),
    retry: false,
  })
  const detail = useQuery({
    queryKey: businessQueryKey('flow-design-version', flowId, selected),
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchManagedVersion(flowId, selected!, signal)),
    enabled: Boolean(selected),
    retry: false,
  })
  if (selected)
    return (
      <section aria-label="版本步骤快照">
        <p className={styles['seq-flow-identity']}>
          流程编号：<code>{flowId}</code>
        </p>
        <Button ref={returnButton} onClick={() => setSelected(null)}>
          返回版本列表
        </Button>
        {detail.isPending && <p role="status">正在读取步骤快照…</p>}
        {detail.isError && (
          <Alert
            type="error"
            title="版本读取失败"
            description={errorDetails(detail.error, '请求失败，请稍后重试。')}
            action={<Button onClick={() => void detail.refetch()}>重试</Button>}
          />
        )}
        {!detail.isError && detail.data && (
          <article className={styles['seq-version']}>
            <h3>
              v{detail.data.versionNo} · {detail.data.name}
            </h3>
            <p>{detail.data.description || '无流程说明'}</p>
            <p>只读版本，开始为申请人提交，结束为全部通过或任一步驳回。</p>
            <ol>
              {detail.data.steps.map((s) => (
                <li key={s.id}>
                  <strong>{s.name}</strong>
                  <p>{s.description}</p>
                  <p>{s.assignee?.type === 'specifiedUser' ? `指定人员 ${s.assignee.userId}` : '申请人直属主管'}</p>
                </li>
              ))}
            </ol>
          </article>
        )}
      </section>
    )
  return (
    <section aria-label="已发布版本">
      <p className={styles['seq-flow-identity']}>
        流程编号：<code>{flowId}</code>
      </p>
      <p>版本只读，不能切换或恢复历史版本。</p>
      {query.isPending && <p role="status">正在读取版本…</p>}
      {query.isError && (
        <Alert
          type="error"
          title="版本读取失败"
          description={errorDetails(query.error, '请求失败，请稍后重试。')}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {!query.isError &&
        query.data?.items.map((v) => (
          <article className={styles['seq-version']} key={v.id}>
            <h3>
              v{v.versionNo} · {v.name}
            </h3>
            <p>{v.description || '无流程说明'}</p>
            <p>
              发布人 {v.publishedBy} · {formatPublicationDateTime(v.publishedAt)}
            </p>
            <Button
              ref={(node) => {
                if (node) versionButtons.current.set(v.id, node)
                else versionButtons.current.delete(v.id)
              }}
              onClick={() => {
                trigger.current = v.id
                setSelected(v.id)
              }}
            >
              查看步骤
            </Button>
          </article>
        ))}
      {query.data?.total === 0 && <p>尚未发布版本。</p>}
      {query.data && (
        <Pagination
          current={page}
          pageSize={FLOW_VERSIONS_PAGE_SIZE}
          total={query.data.total}
          showSizeChanger={false}
          onChange={setPage}
        />
      )}
    </section>
  )
}
