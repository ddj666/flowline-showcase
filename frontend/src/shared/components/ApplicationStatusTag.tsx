import Icon from '@/shared/components/Icon'
import type { AppStatus } from '@/shared/types/application'

const statusStyles: Record<AppStatus, string> = {
  草稿: 'status-draft',
  审批中: 'status-progress',
  已通过: 'status-success',
  已驳回: 'status-rejected',
}

export default function StatusTag({ status }: { status: AppStatus }) {
  return (
    <span className={`app-status-tag ${statusStyles[status]}`}>
      {status === '已通过' || status === '已驳回' ? (
        <Icon name={status === '已通过' ? 'check' : 'close'} size={12} />
      ) : (
        <span
          aria-hidden="true"
          className={`app-status-circle${status === '审批中' ? ' app-status-circle-half' : ''}`}
        />
      )}
      {status}
    </span>
  )
}
