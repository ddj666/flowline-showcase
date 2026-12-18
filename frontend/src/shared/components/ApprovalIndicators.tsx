import type { ReactNode } from 'react'
import type { ApprovalStepProgress } from '../types/approval'
import Icon from './Icon'
import styles from './ApprovalIndicators.module.css'

const stepLabels: Record<ApprovalStepProgress['state'], string> = {
  waiting: '待执行',
  active: '处理中',
  approved: '已通过',
  rejected: '已驳回',
  notExecuted: '未执行',
}

export function ApprovalStepStatus({
  state,
  detail,
  className = '',
}: {
  state: ApprovalStepProgress['state']
  detail?: string
  className?: string
}) {
  return (
    <span className={`${styles.step} ${styles[state]} ${className}`}>
      <span className={styles.marker} aria-hidden="true">
        {state === 'approved' || state === 'rejected' ? (
          <Icon name={state === 'approved' ? 'check' : 'close'} size={12} />
        ) : null}
      </span>
      <span>
        {stepLabels[state]}
        {detail ? ` · ${detail}` : ''}
      </span>
    </span>
  )
}

export function ApprovalHint({ children }: { children: ReactNode }) {
  return (
    <span className={styles.hint}>
      <span className={styles.sign} aria-hidden="true">
        !
      </span>
      {children}
    </span>
  )
}
