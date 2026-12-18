import { createContext } from 'react'
import type { ListedRecovery } from './types'

export const RecoveryContext = createContext<{
  records: readonly ListedRecovery[]
  unconfirmed: readonly { recovery: ListedRecovery; access: ListedRecovery['access'] }[]
  checking: boolean
  initial: boolean
  recheck: () => Promise<void>
} | null>(null)
