import { Button, Skeleton } from 'antd'

type Props = {
  label: string
  pending: boolean
  fetching: boolean
  failed: boolean
  hasData: boolean
  denied?: boolean
  refreshed?: boolean
  onRetry: () => void
  showPending?: boolean
}

/** 查询失败不替代已读取内容；无权限时由页面清理对应缓存。 */
export default function QueryFeedback({
  label,
  pending,
  fetching,
  failed,
  hasData,
  denied,
  refreshed,
  onRetry,
  showPending = true,
}: Props) {
  const error = denied || failed
  return (
    <>
      <div className="query-feedback-status" role="status" aria-atomic="true">
        {!error && !fetching && refreshed && hasData && <p>已刷新{label}。</p>}
      </div>
      {error ? (
        <div className="content-feedback content-feedback-error" role="alert">
          <strong>{denied ? `当前账号无权读取${label}` : `${label}${hasData ? '刷新' : '加载'}失败`}</strong>
          <p>
            {hasData && !denied
              ? '当前显示上次读取的结果。'
              : denied
                ? '请切换有相应资格的账号，或联系管理员。'
                : '请检查连接或稍后重试。'}
          </p>
          <Button loading={fetching} onClick={onRetry}>
            重新读取
          </Button>
        </div>
      ) : showPending && pending && !hasData ? (
        <div aria-busy="true">
          <p>正在加载{label}…</p>
          <Skeleton active paragraph={{ rows: 5 }} />
        </div>
      ) : fetching && hasData ? (
        <p>正在刷新{label}，当前显示上次读取的结果。</p>
      ) : null}
    </>
  )
}

type QueryResultProps = Omit<Props, 'pending' | 'fetching' | 'failed' | 'hasData'> & {
  query: { isPending: boolean; isFetching: boolean; isError: boolean; data: unknown }
}

export function QueryResultFeedback({ query, ...props }: QueryResultProps) {
  return (
    <QueryFeedback
      {...props}
      pending={query.isPending}
      fetching={query.isFetching}
      failed={query.isError}
      hasData={query.data !== undefined && !props.denied}
    />
  )
}
