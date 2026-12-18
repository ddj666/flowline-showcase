import type { ReadApplication } from '@/shared/types/application'
import styles from './FlowIdentity.module.css'

type FlowIdentityProps = {
  name: string
  version?: string
  draft?: boolean
}

export default function FlowIdentity({ name, version, draft }: FlowIdentityProps) {
  return (
    <span className={styles.identity}>
      <span className={styles.name}>{name || '未记录流程名称'}</span>
      {version && <span>{draft ? `当前发布 ${version}` : version}</span>}
      {draft && <span>提交前尚未固定版本</span>}
    </span>
  )
}

type ApplicationFlow = Pick<ReadApplication, 'status' | 'flow' | 'version' | 'selectedFlowId' | 'selectedFlow'>

function applicationFlowIdentity(application: ApplicationFlow): FlowIdentityProps {
  if (application.status !== '草稿') {
    return {
      name: application.flow,
      version: application.version,
    }
  }
  return {
    name: application.selectedFlow?.name ?? (application.selectedFlowId ? '所选流程不可用' : '未选择流程'),
    version: application.selectedFlow?.version ? `v${application.selectedFlow.version.versionNo}` : undefined,
    draft: true,
  }
}

export function ApplicationFlowIdentity({ application }: { application: ApplicationFlow }) {
  return <FlowIdentity {...applicationFlowIdentity(application)} />
}
