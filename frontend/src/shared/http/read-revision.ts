import { createStore } from 'zustand/vanilla'
import { READ_REVISION } from '@flowline/core/contract'

type ReadRevisionState = { mismatch: boolean }

/** 读修订号与后端约定版本不一致时置位，导航据此提示重新读取。 */
export const readRevisionStore = createStore<ReadRevisionState>(() => ({ mismatch: false }))

export function observeReadRevision(revision: unknown) {
  const next = revision !== READ_REVISION
  if (next === readRevisionStore.getState().mismatch) return
  readRevisionStore.setState({ mismatch: next })
}
