import { isEditorId } from '@/shared/http/fields'
import { goTo, replaceLocation } from '@/shared/navigation/navigation'
import { flowEditorPath, flowReturnPath } from '@/shared/navigation/paths'
import { businessQueryKey } from '@/shared/query/keys'
import { guardSessionQuery } from '@/shared/session/queries'
import { getSessionEpoch, useSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import { errorDetails } from '@/shared/utils/errors'
import { useQuery } from '@tanstack/react-query'
import { Button, Result } from 'antd'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { FlowDraft } from '../types'
import { fetchFlowDraft } from './api'
import FlowEditor from './FlowEditor'

function NewFlow({ editorId, returnTo }: { editorId: string; returnTo: string }) {
  const navigate = useNavigate()
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const epoch = useSessionEpoch()
  const [initial] = useState<FlowDraft>(() => ({
    flowId: '',
    draftRevision: 0,
    values: {
      name: '',
      description: '',
      steps: [{ id: crypto.randomUUID(), name: '', description: '', assignee: null }],
    },
    assigneeAvailability: [],
  }))
  return (
    <FlowEditor
      initial={initial}
      creation={{
        editorId,
        onCreated: (id) => {
          if (!active.current) return
          void navigate(flowEditorPath(id, returnTo), { replace: true, state: { createdFlowId: id, epoch } })
        },
      }}
    />
  )
}

function NewFlowRoute() {
  const location = useLocation(),
    epoch = useSessionEpoch()
  const [generated] = useState(() => crypto.randomUUID())
  const requested = new URLSearchParams(location.search).get('editorId')
  const editorId = isEditorId(requested) ? requested : generated
  const returnTo = flowReturnPath(location.search)
  useEffect(() => {
    if (requested !== editorId) replaceLocation(`/flows/new?${new URLSearchParams({ editorId, returnTo })}`)
  }, [requested, editorId, returnTo])
  return <NewFlow key={`${epoch}:${editorId}`} editorId={editorId} returnTo={returnTo} />
}

export default function FlowDesignerPage({ flowId }: { flowId?: string }) {
  const epoch = useSessionEpoch()
  const { state } = useLocation()
  const created = state?.createdFlowId === flowId && state?.epoch === epoch
  return flowId ? <DraftLoader key={`${epoch}:${flowId}`} flowId={flowId} created={created} /> : <NewFlowRoute />
}

function DraftLoader({ flowId, created = false }: { flowId: string; created?: boolean }) {
  const ready = useSessionReady()
  const epoch = getSessionEpoch()
  const [initial, setInitial] = useState<FlowDraft>()
  const query = useQuery({
    queryKey: businessQueryKey('flow-design-draft', flowId),
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchFlowDraft(flowId, signal)),
    enabled: ready,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    retry: false,
  })
  useEffect(() => {
    if (query.isSuccess && query.isFetchedAfterMount) setInitial((current) => current ?? query.data)
  }, [query.data, query.isSuccess, query.isFetchedAfterMount])
  if (!initial && query.isError) {
    const message = errorDetails(query.error, '请求失败，请稍后重试。')
    return (
      <Result
        status="warning"
        title={created ? '流程已创建，共享草稿暂时不可用' : '共享草稿暂时不可用'}
        subTitle={created ? `流程编号 ${flowId}。${message}` : message}
        extra={
          <>
            <Button onClick={() => void query.refetch()}>重试读取</Button>
            <Button onClick={() => goTo('/flows')}>返回流程管理</Button>
          </>
        }
      />
    )
  }
  if (!initial) return <p role="status">正在读取共享草稿…</p>
  return <FlowEditor initial={initial} />
}
