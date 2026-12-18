import { expect, it, vi } from 'vitest'
import { getSessionEpoch } from '@/shared/session/session-state'
import { purchaseRecoveryPath } from '@/shared/navigation/paths'
import { validateListKeyword } from '@/shared/utils/list-query'
import { readPurchaseConflict } from './draft-write'

const read = vi.hoisted(() => vi.fn())
vi.mock('../api/detail', async (original) => ({
  ...(await original<typeof import('../api/detail')>()),
  fetchReadApplication: read,
}))
const conflict = (code = 'INVALID_STATE') =>
  readPurchaseConflict({ response: { data: { code } } }, 'a', getSessionEpoch())
it('按回读区分状态与修订冲突', async () => {
  read.mockResolvedValue({ application: { id: 'a', status: '草稿' } })
  expect(await conflict()).toBe('state-unverified')
  expect(await conflict('REVISION_CONFLICT')).toBe('revision-changed')
  read.mockResolvedValueOnce({ application: { id: 'a', status: '审批中' } })
  expect(await conflict()).toBe('already-submitted')
  read.mockRejectedValueOnce({ response: { status: 403 } })
  expect(await conflict()).toBe('access-denied')
  read.mockRejectedValueOnce(new Error())
  expect(await conflict()).toBe('read-failed')
})
it('拒绝无效恢复编号', () => {
  expect(
    purchaseRecoveryPath({ action: 'application.saveDraft', inputSnapshot: { editorId: '-'.repeat(36) } }),
  ).toBeNull()
})
it('去首尾空白后按字符检查搜索长度', () => {
  expect(validateListKeyword(' ' + '😀'.repeat(100))).toBeUndefined()
  expect(validateListKeyword('😀'.repeat(101))).toBeTruthy()
})
