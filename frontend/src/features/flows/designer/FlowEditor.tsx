import { Link } from 'react-router'
import Identifier from '@/shared/components/Identifier'
import { codePointLength } from '@/shared/http/fields'
import { MAX_APPROVAL_STEPS } from '@/shared/types/flow'
import { Alert, Button, Drawer, Input, Modal } from 'antd'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DesignIssue, FlowDraft, FlowStep, FlowValues } from '../types'
import { assigneeLabel } from '../types'
import { FlowEditorToolbar, FlowStepList, FlowStepSettings } from './EditorSections'
import styles from './FlowDesigner.module.css'
import FlowVersions from './FlowVersions'
import type { FlowCreation } from './useFlowEditor'
import { useFlowEditor } from './useFlowEditor'

export default function FlowEditor({ initial, creation }: { initial: FlowDraft; creation?: FlowCreation }) {
  const editor = useFlowEditor(initial, creation)
  const [modal, modalContext] = Modal.useModal()
  const frame = useRef<number | undefined>(undefined)
  const current = useRef(editor)
  useLayoutEffect(() => {
    current.current = editor
  }, [editor])
  const [localNotice, setLocalNotice] = useState('')
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    },
    [],
  )
  const [versionsOpen, setVersionsOpen] = useState(false)
  const workspace = useRef<HTMLDivElement>(null)
  const issuesSummary = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = workspace.current
    if (!node) return
    const resize = () => {
      const top = node.getBoundingClientRect().top + window.scrollY
      const height = `${Math.max(320, window.innerHeight - top - 24)}px`
      if (node.style.height !== height) node.style.height = height
    }
    const observer = new ResizeObserver(resize)
    if (node.parentElement) observer.observe(node.parentElement)
    window.addEventListener('resize', resize)
    resize()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [])
  useEffect(() => {
    if (editor.issues.length) issuesSummary.current?.focus()
  }, [editor.issues])
  const step = editor.values.steps.find((item) => item.id === editor.selectedId) ?? editor.values.steps[0]
  const index = editor.values.steps.indexOf(step)
  const patchStep = (patch: Partial<FlowStep>) =>
    editor.change({
      ...editor.values,
      steps: editor.values.steps.map((item) => (item.id === step.id ? { ...item, ...patch } : item)),
    })
  const focusStep = (id: string) => {
    editor.setSelectedId(id)
    frame.current = requestAnimationFrame(() => document.getElementById(`seq-step-${id}`)?.focus())
  }
  const add = (at: number) => {
    if (editor.locked || editor.values.steps.length >= MAX_APPROVAL_STEPS) return
    const next: FlowStep = { id: crypto.randomUUID(), name: '', description: '', assignee: null }
    editor.change({
      ...editor.values,
      steps: [...editor.values.steps.slice(0, at), next, ...editor.values.steps.slice(at)],
    })
    editor.setSelectedId(next.id)
    frame.current = requestAnimationFrame(() => {
      const card = document.getElementById(`seq-step-${next.id}`)
      const order = card?.closest<HTMLElement>(`.${styles['seq-order']}`)
      if (card && order) {
        const cardRect = card.getBoundingClientRect()
        const orderRect = order.getBoundingClientRect()
        // 两栏各自滚动，保留外层页面位置。
        if (cardRect.bottom > orderRect.top + order.clientHeight - 24)
          order.scrollTop += cardRect.bottom - orderRect.top - order.clientHeight + 24
        else if (cardRect.top < orderRect.top + 24) order.scrollTop += cardRect.top - orderRect.top - 24
      }
      const input = document.getElementById('step-name')
      const config = input?.closest<HTMLElement>(`.${styles['seq-config']}`)
      if (input && config) {
        const offset = input.getBoundingClientRect().top - config.getBoundingClientRect().top
        if (offset < 16 || offset + input.offsetHeight > config.clientHeight - 16) config.scrollTop += offset - 16
      }
      input?.focus({ preventScroll: true })
    })
    setLocalNotice(`已在本地添加第${at + 1}步。`)
  }
  const move = (delta: -1 | 1) => {
    if (editor.locked) return
    const next = moveStep(editor.values, step.id, delta)
    if (next === editor.values) return
    editor.change(next)
    focusStep(step.id)
    setLocalNotice(`已在本地移动到第${index + delta + 1}步。`)
  }
  const remove = () => {
    if (editor.locked || editor.values.steps.length <= 1) return
    const id = step.id
    modal.confirm({
      title: '删除此审批步骤？',
      content: `将删除 ${step.name || `第${index + 1}步`}，后续步骤按列表顺序处理。`,
      okText: '删除步骤',
      cancelText: '保留',
      okButtonProps: { danger: true },
      onOk: () => {
        const latest = current.current
        const at = latest.values.steps.findIndex((item) => item.id === id)
        if (latest.locked || at < 0 || latest.values.steps.length <= 1) return
        const steps = latest.values.steps.filter((item) => item.id !== id)
        latest.change({ ...latest.values, steps })
        focusStep(steps[Math.max(0, at - 1)].id)
        setLocalNotice('已在本地删除步骤。')
      },
    })
  }
  const locate = (issue: DesignIssue) => {
    if (issue.stepId) editor.setSelectedId(issue.stepId)
    frame.current = requestAnimationFrame(() => {
      const input = document.getElementById(issue.field)
      input?.scrollIntoView({ block: 'nearest' })
      input?.focus()
    })
  }
  return (
    <div
      className={styles['seq-designer']}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          if (!event.repeat && !editor.locked && !(event.target as Element).closest('[role=dialog]')) void editor.save()
        }
      }}
    >
      {modalContext}
      <FlowEditorToolbar
        editor={editor}
        onOpenVersions={() => setVersionsOpen(true)}
        onUndo={() => {
          editor.undo()
          setLocalNotice('已撤销上一步编辑。')
        }}
        onRedo={() => {
          editor.redo()
          setLocalNotice('已重做上一步编辑。')
        }}
      />
      {!editor.isNew && initial.flowId && <Identifier label="流程编号" value={initial.flowId} />}
      {editor.isNew && (
        <Alert
          type="info"
          showIcon
          title="首次保存才创建流程。名称允许重复，请填写便于辨认的说明。创建后仍需单独发布和启用。"
        />
      )}
      {editor.createdFlowId && (
        <div className={styles['seq-created-link']}>
          <span>
            已创建流程：<code>{editor.createdFlowId}</code>
          </span>
          <Button onClick={editor.openCreated}>打开已创建流程</Button>
        </div>
      )}
      <p>
        按列表顺序逐步审批，支持1至{MAX_APPROVAL_STEPS}
        个步骤。开始和结束固定。发布与启停分别操作，已有申请继续使用原版本。
      </p>
      {editor.busyAction && (
        <p role="status">
          {
            {
              save: '正在保存草稿…',
              publish: '正在保存并发布…',
              read: '正在读取最新草稿…',
              resolve: '正在查询原操作…',
            }[editor.busyAction]
          }
        </p>
      )}
      {localNotice && (
        <p role="status">
          {localNotice}
          {editor.dirty
            ? '请保存草稿。'
            : editor.isNew && !editor.createdFlowId
              ? '当前仍为本地内容，尚未创建流程。'
              : '当前内容与已读取或保存的草稿一致。'}
        </p>
      )}
      {editor.notice && <Alert type="info" showIcon title={editor.notice} />}
      {editor.error && <Alert type="error" showIcon title="请确认操作结果" description={editor.error} />}
      {editor.checkingRecoveries && <p role="status">正在检查原操作恢复记录…</p>}
      {editor.recoveryReadError && (
        <Alert
          type="warning"
          title="原操作记录读取失败，编辑已暂停"
          description={editor.recoveryReadError}
          action={<Button onClick={editor.retryRecoveryRead}>重试恢复检查</Button>}
        />
      )}
      {editor.unknown && (
        <Alert
          type="warning"
          title={`操作 ${editor.unknown.id} 待确认`}
          description="编辑和发布已暂停。重新查询原操作，或在顶部恢复面板停止原操作后再查询。"
          action={
            <Button loading={editor.busy} onClick={() => void editor.resolve()}>
              查询原操作
            </Button>
          }
        />
      )}
      {editor.mustRead && !editor.unknown && (
        <Alert
          type="warning"
          title="请读取最新草稿再继续"
          description={
            <>
              回执不代表当前最新发布版本。重新读取只发起查询，不重复保存或发布。
              <div>
                <Button type="link" onClick={() => setVersionsOpen(true)}>
                  查看发布版本
                </Button>
                <Link
                  to={'/flows?' + new URLSearchParams({ keyword: editor.draft.values.name, highlight: initial.flowId })}
                >
                  前往流程管理核对启停状态
                </Link>
                （编号 {initial.flowId}）
              </div>
            </>
          }
          action={
            <Button loading={editor.busy} onClick={() => void editor.readLatest()}>
              重试读取
            </Button>
          }
        />
      )}
      {editor.issues.length > 0 && (
        <div
          ref={issuesSummary}
          className={styles['seq-error-summary']}
          tabIndex={-1}
          role="alert"
          aria-label="流程配置错误汇总"
        >
          <Alert
            type="error"
            title="请完善内容"
            description={
              <ul>
                {editor.issues.map((issue, i) => (
                  <li key={i}>
                    <button className={styles['seq-issue']} onClick={() => locate(issue)}>
                      {issue.stepId ? `步骤${editor.values.steps.findIndex((s) => s.id === issue.stepId) + 1} ` : ''}
                      {issue.message} 定位
                    </button>
                  </li>
                ))}
              </ul>
            }
          />
        </div>
      )}
      <section className={styles['seq-summary']} aria-label="流程信息">
        <label htmlFor="flow-name">流程名称</label>
        <Input
          id="flow-name"
          disabled={editor.locked}
          value={editor.values.name}
          onChange={(event) => editor.change({ ...editor.values, name: event.target.value })}
        />
        <small>{codePointLength(editor.values.name.trim())}/100</small>
        <label htmlFor="flow-description">流程说明</label>
        <Input.TextArea
          id="flow-description"
          disabled={editor.locked}
          value={editor.values.description}
          autoSize={{ minRows: 1, maxRows: 3 }}
          onChange={(event) => editor.change({ ...editor.values, description: event.target.value })}
        />
        <small>{codePointLength(editor.values.description)}/1000</small>
      </section>
      <div ref={workspace} className={styles['seq-workspace']}>
        <FlowStepList editor={editor} step={step} add={add} />
        <FlowStepSettings
          editor={editor}
          step={step}
          index={index}
          flowId={initial.flowId}
          add={add}
          remove={remove}
          move={move}
          patchStep={patchStep}
        />
      </div>
      <Modal
        width={720}
        styles={{ body: { maxHeight: 'calc(100dvh - 260px)', overflowY: 'auto', overflowWrap: 'anywhere' } }}
        title="确认保存并发布以下完整内容"
        open={Boolean(editor.confirmation)}
        confirmLoading={editor.busy}
        closable={!editor.busy}
        mask={{ closable: !editor.busy }}
        keyboard={!editor.busy}
        cancelButtonProps={{ disabled: editor.busy }}
        okText="保存并发布"
        cancelText="返回编辑"
        onCancel={() => editor.setConfirmation(null)}
        onOk={() => editor.save(true)}
      >
        initial.flowId && <Identifier label="流程编号" value={initial.flowId} />
        <p>先保存此内容，再发布保存结果对应的修订。发布不会自动启用流程。</p>
        <h3>{editor.confirmation?.name}</h3>
        <p className={styles['seq-text']}>{editor.confirmation?.description || '无流程说明'}</p>
        <ol>
          {editor.confirmation?.steps.map((s) => (
            <li key={s.id}>
              <strong>{s.name}</strong>
              <p className={styles['seq-text']}>{s.description || '无步骤说明'}</p>
              <p>{assigneeLabel(s, editor.draft.assigneeAvailability)}</p>
            </li>
          ))}
        </ol>
      </Modal>
      <Modal
        width={720}
        styles={{ body: { maxHeight: 'calc(100dvh - 260px)', overflowY: 'auto', overflowWrap: 'anywhere' } }}
        title="最新共享草稿"
        open={Boolean(editor.latest)}
        onCancel={() => editor.setLatest(null)}
        okText="使用此草稿替换本地输入"
        cancelText="保留本地输入"
        onOk={editor.applyLatest}
      >
        <p>确认替换后，本地未保存内容和撤销记录将丢弃。取消会保留当前输入。</p>
        <p>修订 {editor.latest?.draftRevision}</p>
        <h3>{editor.latest?.values.name}</h3>
        <p className={styles['seq-text']}>{editor.latest?.values.description}</p>
        <ol>
          {editor.latest?.values.steps.map((s) => (
            <li key={s.id}>
              {s.name || '未命名步骤'} · {assigneeLabel(s, editor.latest!.assigneeAvailability)}
            </li>
          ))}
        </ol>
      </Modal>
      <Drawer
        title="已发布版本"
        open={versionsOpen}
        footer={<Button onClick={() => setVersionsOpen(false)}>关闭</Button>}
        onClose={() => setVersionsOpen(false)}
        size={720}
        destroyOnHidden
      >
        {versionsOpen && <FlowVersions flowId={initial.flowId} />}
      </Drawer>
    </div>
  )
}

function moveStep(values: FlowValues, id: string, offset: -1 | 1): FlowValues {
  const index = values.steps.findIndex((step) => step.id === id)
  const target = index + offset
  if (index < 0 || target < 0 || target >= values.steps.length) return values
  const steps = [...values.steps]
  ;[steps[index], steps[target]] = [steps[target], steps[index]]
  return { ...values, steps }
}
