import { useContext } from 'react'
import { RecoveryContext } from '@/shared/recovery/context'
import { Alert, Button as AntButton, Space } from 'antd'
import type { usePurchaseFormController } from '../usePurchaseFormController'
import styles from '../PurchaseForm.module.css'

type Controller = ReturnType<typeof usePurchaseFormController>

type Props = Pick<Controller, 'submit' | 'feedback' | 'source' | 'save' | 'recovery'> &
  Pick<Controller['form'], 'writeAction' | 'writePending'> & { dirty: boolean }

export function PurchaseFormFeedback({
  submit,
  feedback,
  source,
  save,
  recovery,
  writeAction,
  writePending,
  dirty,
}: Props) {
  const pending = useContext(RecoveryContext)
  const { confirmedSubmission } = submit
  const {
    submissionRefreshFailed,
    submissionCleanupFailed,
    retryingFollowUp,
    retrySubmissionFollowUp,
    actionFeedback,
  } = feedback
  const { openSubmittedApplication, currentDraft } = source
  const { reloadSavedDraft } = save
  const {
    focusOperationQuery,
    checkingConfirmation,
    recoveryBlocked,
    draftRecovery,
    restoreDraftInput,
    resolveDraftRecovery,
    recheckRecoveryStatus,
  } = recovery
  return (
    <>
      {confirmedSubmission && (
        <Alert
          type="success"
          showIcon
          title={`申请 ${confirmedSubmission.id} 已提交。`}
          description={
            <>
              {submissionRefreshFailed && (
                <p>
                  页面数据刷新失败。提交结果已确认，等待重新读取。
                  <AntButton
                    size="small"
                    loading={retryingFollowUp === 'refresh'}
                    disabled={Boolean(retryingFollowUp)}
                    onClick={() => void retrySubmissionFollowUp('refresh')}
                  >
                    重试读取
                  </AntButton>
                </p>
              )}
              {submissionCleanupFailed && (
                <p>
                  恢复记录清理失败。原提交操作已成功，不会再次发送。
                  <AntButton
                    size="small"
                    loading={retryingFollowUp === 'cleanup'}
                    disabled={Boolean(retryingFollowUp)}
                    onClick={() => void retrySubmissionFollowUp('cleanup')}
                  >
                    重试清理
                  </AntButton>
                </p>
              )}
              <AntButton onClick={() => openSubmittedApplication(confirmedSubmission.id)}>查看申请详情</AntButton>
            </>
          }
        />
      )}
      {currentDraft && !confirmedSubmission && (
        <Alert
          showIcon
          type={dirty ? 'info' : 'success'}
          title={dirty ? '草稿有尚未保存的修改' : '草稿已保存，可以继续编辑'}
          description={`申请编号 ${currentDraft.applicationNo || currentDraft.id}。${dirty ? '当前修改尚未确认保存，离开前请保存。' : '保存草稿不会生成审批任务。'}`}
        />
      )}
      {actionFeedback && !confirmedSubmission && (
        <Alert
          showIcon
          type={actionFeedback.type}
          title={actionFeedback.title}
          description={actionFeedback.message}
          action={
            actionFeedback.unconfirmed ? (
              <AntButton
                loading={pending?.checking}
                onClick={() => {
                  if (pending) void pending.recheck()
                  focusOperationQuery()
                }}
              >
                {pending?.checking ? '正在确认结果' : draftRecovery.record ? '查询原保存结果' : '查询提交结果'}
              </AntButton>
            ) : actionFeedback.submittedApplicationId ? (
              <AntButton onClick={() => openSubmittedApplication(actionFeedback.submittedApplicationId!)}>
                查看申请详情
              </AntButton>
            ) : actionFeedback.reloadDraft ? (
              <AntButton
                loading={writeAction === 'reload'}
                disabled={writePending}
                onClick={() => void reloadSavedDraft()}
              >
                重新读取草稿
              </AntButton>
            ) : undefined
          }
        />
      )}
      {checkingConfirmation && (
        <p className={styles['purchase-write-status']} role="status">
          正在确认结果…
        </p>
      )}
      {recoveryBlocked && !checkingConfirmation && !writePending && !confirmedSubmission && (
        <Alert
          type="warning"
          showIcon
          title={draftRecovery.confirmed ? '原草稿已确认，正在处理恢复记录' : '原操作尚待确认，采购内容已锁定'}
          description={draftRecovery.error || '先查询原操作，确认保存只恢复原草稿，不会自动提交。'}
          action={
            draftRecovery.record ? (
              <Space wrap>
                <AntButton disabled={draftRecovery.busy} onClick={restoreDraftInput}>
                  载入原保存输入
                </AntButton>
                <AntButton loading={draftRecovery.busy} onClick={() => void resolveDraftRecovery()}>
                  查询原保存结果
                </AntButton>
              </Space>
            ) : (
              <AntButton
                onClick={() => {
                  void recheckRecoveryStatus()
                  focusOperationQuery()
                }}
              >
                重新读取恢复状态
              </AntButton>
            )
          }
        />
      )}
    </>
  )
}
