import Identifier from '@/shared/components/Identifier'
import Icon from '@/shared/components/Icon'
import { QueryResultFeedback } from '@/shared/components/QueryFeedback'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { http } from '@/shared/http/client'
import { object, text } from '@/shared/http/fields'
import { profileQueryKey } from '@/shared/query/keys'
import { guardSessionQuery, useClearForbiddenQuery } from '@/shared/session/queries'
import { isForbiddenQueryError } from '@/shared/session/session'
import {
  getSessionEpoch,
  isSessionQualification,
  useSessionReady,
  type SessionQualification,
} from '@/shared/session/session-state'
import { useQuery } from '@tanstack/react-query'
import { Button, Descriptions, Empty, Tag } from 'antd'
import styles from './Profile.module.css'

/** 本人资料只读页面，展示服务端返回的组织、资格和直属主管信息。 */

const qualificationDetails: Record<SessionQualification, { name: string; abilities: string; scope: string }> = {
  applicant: {
    name: '采购申请人',
    abilities: '新建采购申请、保存和编辑本人草稿、确认提交、查看本人申请；复制本人已驳回的申请。',
    scope: '只能编辑本人草稿。已提交内容只读，复制后需重新选择流程并确认审批信息。',
  },
  approver: {
    name: '审批处理人',
    abilities: '查看本人待办和已办任务，审阅相关申请，对当前分配给本人的待办进行通过或驳回。',
    scope: '仅可处理本人当前有效任务，不能代他人审批，也不能审批自己的申请。',
  },
  'flow-admin': {
    name: '流程管理员',
    abilities: '新建采购流程、维护共享草稿、发布和查看版本、启用或停用流程；查看组织统计和已提交申请明细。',
    scope: '组织统计和明细分别校验权限。他人草稿不可见，管理资格不授予代审批或修改他人申请的权限。',
  },
}

export default function ProfilePage() {
  const query = useOwnProfileQuery()
  const denied = isForbiddenQueryError(query.error)
  const { refreshed, refresh } = useQueryRefresh(query.refetch)
  useClearForbiddenQuery(denied, profileQueryKey())
  const feedback = (
    <QueryResultFeedback
      label="个人资料"
      query={query}
      denied={denied}
      refreshed={refreshed}
      onRetry={() => void refresh()}
    />
  )
  if (denied || !query.data)
    return (
      <div className={styles['profile-page']}>
        <h1>个人信息</h1>
        {feedback}
      </div>
    )
  const profile = query.data
  return (
    <div className={styles['profile-page']}>
      <div className="page-heading">
        <div>
          <h1>个人信息</h1>
        </div>
        <Button icon={<Icon name="refresh" size={15} />} onClick={() => void refresh()} loading={query.isFetching}>
          刷新
        </Button>
      </div>
      {feedback}
      <div className={`${styles['profile-overview']} card`}>
        <span className={styles['profile-avatar']}>{profile.name.slice(0, 1)}</span>
        <div>
          <h2>{profile.name}</h2>
          <p>{profile.department || '部门未设置'}</p>
          <Identifier label="账号编号" value={profile.id} />
        </div>
        <Tag color={profile.active ? 'green' : 'red'}>{profile.active ? '账号有效' : '账号已停用'}</Tag>
      </div>
      <section className={`card ${styles['profile-section']}`}>
        <div className="card-title-row">
          <div>
            <h2>直属主管</h2>
            <p>显示当前人员关系，不会改写历史申请记录。</p>
          </div>
        </div>
        {profile.manager ? (
          <Descriptions
            column={{ xs: 1, sm: 2 }}
            bordered
            items={[
              { key: 'id', label: '主管账号', children: <Identifier label="主管编号" value={profile.manager.id} /> },
              { key: 'name', label: '姓名', children: profile.manager.name },
              { key: 'department', label: '所属部门', children: profile.manager.department || '未设置' },
              {
                key: 'status',
                label: '账号状态',
                children: profile.manager.active === undefined ? '未提供' : profile.manager.active ? '有效' : '已停用',
              },
            ]}
          />
        ) : (
          <div className={styles['profile-manager-empty']}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未配置直属主管" />
          </div>
        )}
      </section>
      <section className={`card ${styles['profile-section']}`}>
        <div className="card-title-row">
          <div>
            <h2>当前账号权限</h2>
          </div>
        </div>
        <div className={styles['profile-qualifications']}>
          {profile.qualifications.map((qualification) => (
            <Tag key={qualification} color="blue">
              {qualificationDetails[qualification].name}
            </Tag>
          ))}
          {profile.qualifications.length === 0 && <span>当前没有业务资格，可查看本人资料。</span>}
        </div>
        <div className={styles['permission-details']}>
          {profile.qualifications.map((qualification) => {
            const { name, abilities, scope } = qualificationDetails[qualification]
            return (
              <article key={qualification}>
                <h3>{name}</h3>
                <p>{abilities}</p>
                <p className={styles['permission-scope']}>{scope}</p>
              </article>
            )
          })}
        </div>
      </section>
    </div>
  )
}

type Person = { id: string; name: string; department: string; active?: boolean }

function readPersonFields(row: ReturnType<typeof object>) {
  return {
    id: text(row.id, '后端读取字段id无效。'),
    name: text(row.name, '后端读取字段name无效。'),
    department: text(row.department, '后端读取字段department无效。'),
  }
}

function person(value: unknown): Person {
  const row = object(value, '后端读取结果结构无效。')
  return {
    ...readPersonFields(row),
    ...(typeof row.active === 'boolean' ? { active: row.active } : {}),
  }
}

async function fetchOwnProfile(): Promise<BusinessUser & { manager?: Person }> {
  const { data } = await http.get<unknown>('/profile')
  const row = object(data, '后端读取结果结构无效。')
  const user = object(row.user, '后端读取结果结构无效。')
  if (
    !Array.isArray(user.qualifications) ||
    !user.qualifications.every(isSessionQualification) ||
    typeof user.active !== 'boolean'
  )
    throw new Error('后端用户资料无效。')
  return {
    ...readPersonFields(user),
    active: user.active,
    qualifications: user.qualifications,
    ...(row.manager === null ? {} : { manager: person(row.manager) }),
  }
}

function useOwnProfileQuery() {
  const enabled = useSessionReady()
  const epoch = getSessionEpoch()

  return useQuery({
    queryKey: profileQueryKey(),
    queryFn: guardSessionQuery(epoch, fetchOwnProfile),
    enabled,
  })
}

type BusinessUser = {
  id: string
  name: string
  department: string
  active: boolean
  qualifications: SessionQualification[]
}
