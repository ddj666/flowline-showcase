// Generated from the Flowline backend contract.
export const READ_REVISION = '2'
export const WRITE_CONTRACT = 'go-api-multiflow-v1'
export const OPERATION_ACTIONS = [
  'createDraft',
  'updateDraft',
  'submitApplication',
  'decideTask',
  'createFlow',
  'saveFlowDraft',
  'publishFlow',
  'updateFlowStatus',
] as const
export const PURCHASE_LIMITS = {
  amountCents: 9999999999,
  lineQuantity: 9999,
  lines: 50,
  unitPriceCents: 99999999,
} as const
export const PUBLIC_ERROR_CODES = [
  'ACCESS_TOKEN_EXPIRED',
  'APPROVAL_BASIS_CHANGED',
  'AUTH_TEMPORARILY_UNAVAILABLE',
  'CONTRACT_VERSION_UNSUPPORTED',
  'ENVIRONMENT_RESET',
  'FLOW_ASSIGNEE_UNAVAILABLE',
  'FLOW_EXECUTION_UNAVAILABLE',
  'FORBIDDEN',
  'INTERNAL_ERROR',
  'INVALID_INPUT',
  'INVALID_STATE',
  'LOGIN_BUSY',
  'LOGIN_RATE_LIMITED',
  'LOGOUT_OUTCOME_UNKNOWN',
  'NOTIFICATION_STREAM_UNAVAILABLE',
  'NOT_FOUND',
  'OPERATION_CONFLICT',
  'OPERATION_PENDING',
  'ORIGIN_NOT_ALLOWED',
  'PREVIEW_CONTEXT_CHANGED',
  'PREVIEW_CONTEXT_NOT_FOUND',
  'PREVIEW_CONTEXT_UNAVAILABLE',
  'REFRESH_OUTCOME_UNKNOWN',
  'REFRESH_RATE_LIMITED',
  'REVISION_CONFLICT',
  'STORAGE_UNAVAILABLE',
  'TASK_NOT_ACTIVE',
  'UNAUTHENTICATED',
] as const
export const OPERATION_QUERY_STATUSES = ['pending', 'succeeded', 'rejected', 'finalized', 'unknown'] as const
export const WRITE_ERROR_STATUSES = ['pending', 'rejected', 'finalized', 'not_registered'] as const
export const OPERATION_CONFLICT_STATUSES = ['pending', 'succeeded', 'rejected', 'finalized'] as const
export const WRITE_SUCCESS_STATUSES = ['succeeded'] as const
export type OperationAction = (typeof OPERATION_ACTIONS)[number]
export type PublicErrorCode = (typeof PUBLIC_ERROR_CODES)[number]
export type OperationQueryStatus = (typeof OPERATION_QUERY_STATUSES)[number]
export type WriteErrorStatus = (typeof WRITE_ERROR_STATUSES)[number] | (typeof OPERATION_CONFLICT_STATUSES)[number]
export type WriteSuccessStatus = (typeof WRITE_SUCCESS_STATUSES)[number]
