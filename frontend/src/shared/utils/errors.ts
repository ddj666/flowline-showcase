import { PURCHASE_LIMITS } from '@flowline/core/contract'
import { MAX_PURCHASE_AMOUNT_CENTS, MAX_PURCHASE_QUANTITY, MAX_UNIT_PRICE_CENTS } from './money'
import type { PublicErrorCode } from '@flowline/core/contract'

type ErrorResponse = { message?: unknown; code?: unknown; fieldErrors?: unknown }

const businessMessages = {
  UNAUTHENTICATED: '登录状态已失效，请重新登录。',
  FORBIDDEN: '当前账号没有执行此操作的权限。',
  ENVIRONMENT_RESET: '数据环境已变化，请重新登录并读取最新内容。',
  NOT_FOUND: '未找到所需记录，请刷新页面确认。',
  INVALID_INPUT: '输入内容不符合要求，请检查后再试。',
  INVALID_STATE: '记录状态已变化，请刷新后再操作。',
  REVISION_CONFLICT: '记录已被更新，请读取最新内容后再操作。',
  OPERATION_CONFLICT: '原操作编号与本次内容不一致，请查询原操作结果。',
  OPERATION_PENDING: '操作结果尚未确认，请查询原操作结果。',
  STORAGE_UNAVAILABLE: '暂时无法访问数据，请稍后重新读取。',
  INTERNAL_ERROR: '服务暂时无法处理请求，请稍后再试。',
  CONTRACT_VERSION_UNSUPPORTED: '前后端接口版本不匹配，请更新配套程序。',
  FLOW_EXECUTION_UNAVAILABLE: '当前流程无法执行，请重新核对审批信息。',
  APPROVAL_BASIS_CHANGED: '审批信息已变化，请刷新并重新确认。',
  TASK_NOT_ACTIVE: '该审批任务已失效，请刷新任务列表。',
} satisfies Partial<Record<PublicErrorCode, string>>

export type SharedMessageCode = keyof typeof businessMessages

function isSharedMessageCode(code: unknown): code is SharedMessageCode {
  return typeof code === 'string' && Object.hasOwn(businessMessages, code)
}

function isDisplayableMessage(value: unknown): value is string {
  return typeof value === 'string' && /[\u3400-\u9fff]/.test(value)
}

/** 中文业务提示原样保留，英文技术信息按场景兜底，原始响应仍可用于诊断。 */
export function displayErrorText(message: unknown, fallback: string): string {
  return isDisplayableMessage(message) ? message : fallback
}

export function fieldErrorMessage(field: { code?: unknown; message?: unknown }): string {
  const messages: Record<string, string> = {
    required: '此项不能为空。',
    invalid_utf8: '请输入有效文本。',
    invalid_value: '输入包含不允许的字符，请删除后重试。',
    invalid_date: '请输入有效日期，格式为年-月-日。',
    past_date: '需求日期不能早于今天。',
    invalid_uuid: '记录编号无效，请重新读取页面。',
    duplicate: '记录编号重复，请重新读取页面。',
    duplicate_line: '物品名称、规格和单位相同，请合并数量。',
    incomplete: '请补齐每行的数量和单价。',
    too_many: `采购明细最多${PURCHASE_LIMITS.lines}行。`,
    out_of_range: `数量须为1至${MAX_PURCHASE_QUANTITY}的整数。`,
    invalid_money: `单价须为0至${MAX_UNIT_PRICE_CENTS / 100}元，最多两位小数。`,
    overflow: '金额超出范围，请检查数量和单价。',
    total_out_of_range: `采购总额不能超过${MAX_PURCHASE_AMOUNT_CENTS / 100}元。`,
  }
  const length = typeof field.message === 'string' && /^must be at most (\d+) Unicode code points$/.exec(field.message)
  const code = String(field.code)
  const defaultMessage = Object.hasOwn(messages, code) ? messages[code] : '此项内容不符合要求，请检查后重试。'
  const fallback = length ? `最多${length[1]}个字符。` : defaultMessage
  return displayErrorText(field.message, fallback)
}

/** 错误文案只读取服务端业务信息或本地中文提示，网络技术错误使用调用场景的文案。 */
export function errorResponse(error: unknown): ErrorResponse {
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as ErrorResponse) : {}
}

export function errorMessage(error: unknown, fallback: string): string {
  const response = errorResponse(error)
  if (isDisplayableMessage(response.message)) return response.message
  const code = response.code ?? (error as { code?: unknown } | null)?.code
  if (isSharedMessageCode(code)) return businessMessages[code]
  const message = (error as { message?: unknown } | null)?.message
  return displayErrorText(message, fallback)
}

/** 流程规则错误合并中文字段说明，同一条文案只显示一次。 */
export function errorDetails(error: unknown, fallback: string): string {
  const response = errorResponse(error)
  const fields = Array.isArray(response.fieldErrors) ? response.fieldErrors : []
  const parts = [
    errorMessage(error, fallback),
    ...fields.filter((field) => field && typeof field === 'object').map((field) => fieldErrorMessage(field)),
  ]
  return [
    ...new Set(parts.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))),
  ].join(' ')
}
