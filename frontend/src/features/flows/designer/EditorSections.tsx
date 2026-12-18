import { codePointLength } from '@/shared/http/fields'
import { goTo } from '@/shared/navigation/navigation'
import { flowReturnPath } from '@/shared/navigation/paths'
import { MAX_APPROVAL_STEPS } from '@/shared/types/flow'
import { Button, Dropdown, Grid, Input, Tag } from 'antd'
import { useLocation } from 'react-router'
import type { FlowStep } from '../types'
import { assigneeLabel, normalizeFlow } from '../types'
import ApproverPicker from './ApproverPicker'
import styles from './FlowDesigner.module.css'
import type { useFlowEditor } from './useFlowEditor'

type FlowEditorController = ReturnType<typeof useFlowEditor>

export function FlowEditorToolbar({
  editor,
  onOpenVersions,
  onUndo,
  onRedo,
}: {
  editor: Pick<
    FlowEditorController,
    | 'isNew'
    | 'createdFlowId'
    | 'draft'
    | 'dirty'
    | 'locked'
    | 'history'
    | 'undo'
    | 'redo'
    | 'busy'
    | 'busyAction'
    | 'unknown'
    | 'confirmation'
    | 'readLatest'
    | 'validate'
    | 'setConfirmation'
    | 'values'
    | 'save'
  >
  onOpenVersions: () => void
  onUndo: () => void
  onRedo: () => void
}) {
  const location = useLocation()
  const { md } = Grid.useBreakpoint()
  const secondaryActions = [
    { key: 'undo', label: '撤销', disabled: editor.locked || !editor.history.past.length, onClick: onUndo },
    { key: 'redo', label: '重做', disabled: editor.locked || !editor.history.future.length, onClick: onRedo },
    ...(editor.isNew
      ? []
      : [
          { key: 'versions', label: '查看版本', disabled: false, onClick: onOpenVersions },
          {
            key: 'read',
            label: '读取最新草稿',
            disabled: editor.busy || Boolean(editor.unknown) || Boolean(editor.confirmation),
            onClick: () => void editor.readLatest(),
          },
        ]),
  ]
  const saveLabel = editor.isNew
    ? editor.createdFlowId
      ? '流程已创建'
      : editor.dirty
        ? '有未保存内容'
        : '尚未创建'
    : editor.dirty
      ? '有未保存内容'
      : '已读取或保存'
  return (
    <header className={styles['seq-toolbar']}>
      <Button onClick={() => goTo(flowReturnPath(location.search))}>返回流程管理</Button>
      <div>
        <h1>{editor.isNew ? '新建采购流程' : editor.values.name || '采购审批流程'}</h1>
        <span>{editor.isNew ? '当前内容仅在本地编辑' : `共享草稿修订 ${editor.draft.draftRevision}`}</span>{' '}
        <Tag color={editor.dirty ? 'gold' : 'default'}>{saveLabel}</Tag>
      </div>
      <div className={styles['seq-actions']}>
        {md ? (
          secondaryActions.map(({ key, label, disabled, onClick }) => (
            <Button
              key={key}
              aria-label={label}
              disabled={disabled}
              loading={key === 'read' && editor.busyAction === 'read'}
              onClick={onClick}
            >
              {label}
            </Button>
          ))
        ) : (
          <Dropdown trigger={['click']} menu={{ items: secondaryActions }}>
            <Button aria-label="更多流程操作" loading={editor.busyAction === 'read'}>
              更多
            </Button>
          </Dropdown>
        )}
        {!editor.isNew && (
          <Button
            type="primary"
            disabled={editor.locked}
            onClick={() => {
              if (editor.validate(true)) editor.setConfirmation(normalizeFlow(editor.values))
            }}
          >
            确认发布
          </Button>
        )}
        <Button
          type={editor.isNew ? 'primary' : 'default'}
          loading={editor.busyAction === 'save'}
          disabled={editor.locked}
          onClick={() => void editor.save()}
        >
          {editor.isNew ? '保存并创建流程' : '保存草稿'}
        </Button>
      </div>
    </header>
  )
}

export function FlowStepList({
  editor,
  step,
  add,
}: {
  editor: Pick<FlowEditorController, 'values' | 'change' | 'setSelectedId' | 'draft' | 'locked' | 'issues'>
  step: FlowStep
  add: (at: number) => void
}) {
  const full = editor.values.steps.length >= MAX_APPROVAL_STEPS
  const insert = (at: number) => (
    <div className={styles['seq-insert']}>
      <Button
        aria-label={`在第${at + 1}个位置添加审批步骤`}
        title={full ? '最多支持5个审批步骤' : '添加审批步骤'}
        disabled={editor.locked || full}
        onClick={() => add(at)}
      >
        ＋
      </Button>
    </div>
  )
  return (
    <section className={styles['seq-order']} aria-label="审批顺序">
      <div className={styles['seq-order-heading']}>
        <h2>审批顺序</h2>
        <span>
          {editor.values.steps.length} / {MAX_APPROVAL_STEPS} 步
        </span>
      </div>
      <div className={styles['seq-step-track']}>
        <p className={styles['seq-fixed']}>开始 · 申请人提交</p>
        {insert(0)}
        <ol id="steps" tabIndex={-1}>
          {editor.values.steps.map((item, i) => {
            const invalid = editor.issues.some((issue) => issue.stepId === item.id)
            return (
              <li key={item.id}>
                <button
                  type="button"
                  draggable={!editor.locked}
                  onDragStart={(event) => event.dataTransfer.setData('application/x-flowline-step', item.id)}
                  onDragOver={(event) => {
                    if (!editor.locked && event.dataTransfer.types.includes('application/x-flowline-step'))
                      event.preventDefault()
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    const id = event.dataTransfer.getData('application/x-flowline-step')
                    const steps = [...editor.values.steps]
                    const at = steps.findIndex((entry) => entry.id === id)
                    if (editor.locked || at < 0 || at === i) return
                    const [moved] = steps.splice(at, 1)
                    steps.splice(i, 0, moved)
                    editor.change({ ...editor.values, steps })
                    editor.setSelectedId(id)
                  }}
                  id={`seq-step-${item.id}`}
                  className={`${styles['seq-step-card']} ${item.id === step.id ? styles['seq-step-selected'] : ''} ${invalid ? styles['seq-step-invalid'] : ''}`}
                  onClick={() => editor.setSelectedId(item.id)}
                  aria-pressed={item.id === step.id}
                >
                  <span className={styles['seq-step-title']}>
                    <span>第 {i + 1} 步</span>
                    <strong>{item.name || '未命名步骤'}</strong>
                  </span>
                  <span className={styles['seq-step-person']}>
                    {assigneeLabel(item, editor.draft.assigneeAvailability)}
                  </span>
                  {item.description && <span className={styles['seq-step-description']}>{item.description}</span>}
                  {invalid && <span className={styles['seq-step-error']}>请完善步骤配置</span>}
                </button>
                {insert(i + 1)}
              </li>
            )
          })}
        </ol>
        <p className={styles['seq-fixed']}>结束 · 全部通过或任一步驳回</p>
        {full && <p className={styles['seq-limit-note']}>已达到{MAX_APPROVAL_STEPS}步上限，不能继续新增。</p>}
      </div>
    </section>
  )
}

export function FlowStepSettings({
  editor,
  step,
  index,
  flowId,
  add,
  remove,
  move,
  patchStep,
}: {
  editor: Pick<FlowEditorController, 'locked' | 'values' | 'change' | 'draft' | 'rememberPerson' | 'issues'>
  step: FlowStep
  index: number
  flowId: string
  add: (at: number) => void
  remove: () => void
  move: (delta: -1 | 1) => void
  patchStep: (patch: Partial<FlowStep>) => void
}) {
  const errors = (field: string) => editor.issues.filter((issue) => issue.stepId === step.id && issue.field === field)
  const fieldErrors = (field: string) =>
    errors(field).map((issue, i) => (
      <p className={styles['seq-field-error']} key={i}>
        {issue.message}
      </p>
    ))
  return (
    <section className={styles['seq-config']} aria-label="步骤配置">
      <h2>第 {index + 1} 步配置</h2>
      <label htmlFor="step-name">步骤名称</label>
      <Input
        status={errors('step-name').length ? 'error' : undefined}
        aria-invalid={errors('step-name').length > 0}
        id="step-name"
        disabled={editor.locked}
        value={step.name}
        onChange={(event) => patchStep({ name: event.target.value })}
      />
      <small>{codePointLength(step.name.trim())}/100</small>
      {fieldErrors('step-name')}
      <label htmlFor="step-description">步骤说明</label>
      <Input.TextArea
        status={errors('step-description').length ? 'error' : undefined}
        aria-invalid={errors('step-description').length > 0}
        id="step-description"
        disabled={editor.locked}
        value={step.description}
        rows={3}
        onChange={(event) => patchStep({ description: event.target.value })}
      />
      <small>{codePointLength(step.description)}/1000</small>
      {fieldErrors('step-description')}
      <ApproverPicker
        key={step.id}
        flowId={flowId}
        step={step}
        availability={editor.draft.assigneeAvailability}
        disabled={editor.locked}
        onKnown={editor.rememberPerson}
        onChange={(assignee) => patchStep({ assignee })}
      />
      {fieldErrors('step-assignee')}
      <div className={styles['seq-actions']}>
        <Button disabled={editor.locked || index === 0} onClick={() => move(-1)}>
          上移
        </Button>
        <Button disabled={editor.locked || index === editor.values.steps.length - 1} onClick={() => move(1)}>
          下移
        </Button>
        <Button disabled={editor.locked || editor.values.steps.length >= MAX_APPROVAL_STEPS} onClick={() => add(index)}>
          在此前添加
        </Button>
        <Button
          disabled={editor.locked || editor.values.steps.length >= MAX_APPROVAL_STEPS}
          onClick={() => add(index + 1)}
        >
          在此后添加
        </Button>
        <Button danger disabled={editor.locked || editor.values.steps.length === 1} onClick={remove}>
          删除步骤
        </Button>
      </div>
    </section>
  )
}
