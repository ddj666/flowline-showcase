import { canRecoverOperation } from '@/shared/recovery/protocol'
import Identifier from '@/shared/components/Identifier'
import { Alert, Button, Modal } from 'antd'
import { goTo } from '@/shared/navigation/navigation'
import { ApprovalHint } from '@/shared/components/ApprovalIndicators'
import { flowCreationRecoveryPath, purchaseRecoveryPath } from '@/shared/navigation/paths'
import styles from './PendingOperationsPanel.module.css'
import type { usePendingOperations } from './usePendingOperations'

type Props = ReturnType<typeof usePendingOperations> & { announceChanges?: boolean }

const operationNames: Record<string, string> = {
  'application.saveDraft': '正在确认上次保存结果',
  'application.submit': '申请提交结果待确认',
  'task.decision': '审批采购申请',
  'flow.create': '新建采购流程',
  'flow.saveDraft': '保存流程草稿',
  'flow.publish': '发布采购流程',
  'flow.setStatus': '调整流程启停',
}

export default function PendingOperationsPanel({
  visibleRecords,
  accessDenied,
  decisionFollowUps,
  submissionResults,
  message,
  dismissMessage,
  dismissSubmissionResult,
  readRecoveredSubmission,
  retrySubmissionCleanup,
  retryDecisionRefresh,
  unconfirmed,
  openSnapshot,
  closeSnapshot,
  checkingRecords,
  query,
  confirmStopOperation,
  recheckRecoveries,
  selectedRecovery,
  snapshotOperationId,
  announceChanges = true,
}: Props) {
  if (
    !visibleRecords.length &&
    !accessDenied &&
    !decisionFollowUps.length &&
    !submissionResults.length &&
    !message &&
    !query.isError
  )
    return null
  const confirmedCount = unconfirmed.filter((item) => item.confirmed).length
  const pendingCount = visibleRecords.length - confirmedCount
  return (
    <div className={`pending-operations ${styles.panel}`} aria-live={announceChanges ? 'polite' : undefined}>
      <Alert
        type="warning"
        role={announceChanges ? undefined : 'region'}
        showIcon
        title={
          accessDenied
            ? '当前身份无权确认恢复记录'
            : pendingCount
              ? `${pendingCount} 项操作需要确认`
              : confirmedCount
                ? `${confirmedCount} 项恢复记录待清理`
                : decisionFollowUps.length
                  ? '审批后续处理'
                  : '操作恢复结果'
        }
        description={
          <>
            {accessDenied ? (
              <p>
                当前身份暂无查看或确认这些恢复记录的资格。恢复相应资格后，点击“重新查询结果”；系统不会自动重发原请求。
              </p>
            ) : (
              pendingCount > 0 && (
                <p>
                  页面刷新或网络中断前发出的请求尚未确认。先查询原操作结果；只有在你决定停止原请求时，才终结该操作。
                </p>
              )
            )}
            {query.isError && !accessDenied && <p>暂时无法读取恢复记录列表。</p>}
            {message && <p>{message}</p>}
            {submissionResults.map((result) => (
              <p key={result.operationId}>
                申请 {result.applicationId} 已确认提交。
                {result.refreshFailed && '页面数据刷新失败。'}
                <Button
                  size="small"
                  aria-label={`${result.refreshFailed ? '重新读取申请' : '查看申请'} ${result.applicationId}`}
                  onClick={() => readRecoveredSubmission(result.applicationId)}
                >
                  {result.refreshFailed ? '重新读取申请' : '查看申请'}
                </Button>
                {result.cleanupFailed && (
                  <>
                    本地恢复记录待清理。
                    <Button
                      size="small"
                      aria-label={`重试清理申请 ${result.applicationId} 的恢复记录`}
                      onClick={() => void retrySubmissionCleanup(result)}
                    >
                      重试清理
                    </Button>
                  </>
                )}
                <Button
                  size="small"
                  aria-label={`关闭提示，申请 ${result.applicationId}`}
                  onClick={() => dismissSubmissionResult(result.operationId)}
                >
                  关闭提示
                </Button>
              </p>
            ))}
            {decisionFollowUps.map((followUp) => (
              <p key={followUp.operationId}>
                申请 {followUp.applicationId} 的审批已确认，页面数据待重新读取。
                <Button
                  size="small"
                  aria-label={`重试读取申请 ${followUp.applicationId} 的审批 ${followUp.operationId}`}
                  onClick={() => void retryDecisionRefresh(followUp)}
                >
                  重试读取
                </Button>
              </p>
            ))}
            {unconfirmed.map(({ recovery, access, confirmed }) => {
              const allowed = access === 'allowed' && recovery.access === 'allowed' ? recovery : undefined
              const purchasePath = allowed && purchaseRecoveryPath(allowed)
              const creationPath = allowed && !confirmed ? flowCreationRecoveryPath(allowed) : undefined
              return (
                <div className="pending-operation-row" key={recovery.id}>
                  <span>
                    {confirmed ? (
                      '原操作已确认，恢复记录待清理'
                    ) : recovery.action === 'task.decision' && access === 'allowed' ? (
                      <ApprovalHint>审批结果待确认</ApprovalHint>
                    ) : Object.hasOwn(operationNames, recovery.action) ? (
                      operationNames[recovery.action]
                    ) : (
                      '待确认操作'
                    )}{' '}
                    {access === 'restricted' && (
                      <span>
                        {' '}
                        ·{' '}
                        {canRecoverOperation(recovery.contractVersion)
                          ? '当前身份无权查看或确认此操作，请恢复相应查看资格后重试。'
                          : '恢复记录版本无法识别，请先核对业务结果，避免重复提交。'}
                      </span>
                    )}
                  </span>
                  {allowed && (
                    <div>
                      <time dateTime={allowed.createdAt}>{new Date(allowed.createdAt).toLocaleString('zh-CN')}</time>
                      <Identifier label="操作编号" value={allowed.operationId} />
                    </div>
                  )}
                  {allowed?.action === 'application.saveDraft' && !confirmed && !purchasePath && (
                    <span>缺少有效的采购表单编号，请查询原操作结果。</span>
                  )}
                  {purchasePath && (
                    <Button size="small" onClick={() => goTo(purchasePath)}>
                      打开对应采购表单
                    </Button>
                  )}
                  {allowed && !confirmed && (
                    <span>
                      {creationPath && (
                        <Button size="small" onClick={() => goTo(creationPath)}>
                          打开对应新建页
                        </Button>
                      )}
                      <Button
                        size="small"
                        disabled={query.isFetching || query.isError || checkingRecords}
                        onClick={() => openSnapshot(allowed)}
                      >
                        查看恢复快照
                      </Button>{' '}
                      <Button size="small" onClick={() => confirmStopOperation(allowed)}>
                        停止原操作
                      </Button>
                    </span>
                  )}
                </div>
              )
            })}
            {(visibleRecords.length > 0 || accessDenied || query.isError) && (
              <Button
                id="recheck-pending-operations"
                size="small"
                loading={query.isFetching}
                onClick={() => void recheckRecoveries()}
              >
                重新查询结果
              </Button>
            )}
            {message && (
              <Button size="small" onClick={dismissMessage}>
                关闭提示
              </Button>
            )}
          </>
        }
      />
      <Modal
        title={`操作恢复快照 ${snapshotOperationId ?? ''}`}
        open={Boolean(snapshotOperationId) && !accessDenied && !query.isError}
        onCancel={closeSnapshot}
        footer={
          <>
            <Button loading={query.isFetching} onClick={() => void recheckRecoveries()}>
              重新查询结果
            </Button>
            <Button onClick={closeSnapshot}>关闭</Button>
          </>
        }
        width={720}
      >
        <p>此快照仅供当前账号在本地恢复操作内容。先查询原操作状态，再决定后续处理。</p>
        {selectedRecovery ? (
          <pre style={{ maxHeight: 420, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {JSON.stringify(selectedRecovery.inputSnapshot, null, 2)}
          </pre>
        ) : (
          <p role="status">正在重新确认当前操作状态与查看资格…</p>
        )}
      </Modal>
    </div>
  )
}
