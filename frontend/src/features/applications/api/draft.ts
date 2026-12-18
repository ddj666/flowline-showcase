import { http } from '@/shared/http/client'
import { isUuid } from '@/shared/http/fields'
import { type OperationContractVersion, assertGoOperationContract, isWriteSuccess } from '@/shared/recovery/protocol'
import type { ReadApplication } from '@/shared/types/application'
import { analyzePurchaseAmounts, MAX_PURCHASE_QUANTITY, parseDecimalAmountToCents } from '@/shared/utils/money'

type DraftWriteRequest = {
  contractVersion: OperationContractVersion
  selectedFlowId?: string | null
  operationId: string
  expectedRevision?: number
  sourceApplicationId?: string
  values: ReturnType<typeof toGoValues>
  canonicalCommand: Record<string, unknown>
}

function nullableText(value: string | null | undefined, trim = true): string | null {
  if (value == null) return null
  const normalized = trim ? value.trim() : value
  return normalized.length === 0 ? null : normalized
}

function centsDecimal(cents: number | null) {
  if (cents === null) return null
  const whole = Math.floor(cents / 100)
  const fraction = cents % 100
  return fraction === 0
    ? String(whole)
    : fraction % 10 === 0
      ? `${whole}.${fraction / 10}`
      : `${whole}.${String(fraction).padStart(2, '0')}`
}

/**
 * 把表单可编辑数据转为本次请求的规范化内容。
 * 空字段保留为 null；金额先解析为整数分做校验，再生成接口需要的十进制字符串。
 * 明细编号必须有效，避免保存后无法稳定匹配行；金额超限在发送前报告。
 */
function toGoValues(values: DraftEditInput) {
  const amounts = analyzePurchaseAmounts(values.lines ?? [])
  const lines = (values.lines ?? []).map((line, index) => {
    const { quantity, unitPriceCents: cents, issues } = amounts.lines[index]
    switch (issues[0]?.code) {
      case 'invalid-quantity':
        throw new Error(`第 ${index + 1} 行草稿数量必须为1至${MAX_PURCHASE_QUANTITY}的整数。`)
      case 'invalid-price':
        throw new Error(`第 ${index + 1} 行草稿单价必须精确到分。`)
      case 'price-out-of-range':
        throw new Error(`第 ${index + 1} 行草稿单价超过上限。`)
      case 'subtotal-out-of-range':
        throw new Error(`第 ${index + 1} 行草稿金额超过安全范围。`)
    }
    const lineId = String(line.key ?? crypto.randomUUID())
    if (!isUuid(lineId)) throw new Error(`第 ${index + 1} 行商品编号格式无效。`)
    return {
      lineId,
      name: nullableText(line.name),
      spec: nullableText(line.spec),
      unit: nullableText(line.unit),
      quantity,
      unitPrice: centsDecimal(cents),
    }
  })
  if (amounts.issues.some((i) => i.code === 'total-out-of-range')) throw new Error('采购总金额超过上限。')
  return {
    title: nullableText(values.title),
    purpose: nullableText(values.purpose),
    needDate: values.needDate || null,
    remarks: nullableText(values.remarks),
    lines,
  }
}

/**
 * 根据新建或编辑场景构造请求及可供恢复核对的原命令。
 * 编辑带 expectedRevision 防止覆盖别人的更新，复制新建保留来源编号。
 * canonicalCommand 与实际请求共用转换后的 values，但只保存在恢复输入，不直接混入普通保存请求。
 */
export function draftWriteRequest(
  version: OperationContractVersion,
  operationId: string,
  values: DraftEditInput,
  existing?: Pick<DraftApplication, 'id' | 'revision'>,
  sourceApplicationId?: string,
): DraftWriteRequest {
  const metadata = {
    operationId,
    ...(existing ? { expectedRevision: existing.revision } : sourceApplicationId ? { sourceApplicationId } : {}),
  }
  assertGoOperationContract(version)
  // 恢复命令与实际请求共用同一份规范化输入，保证后续核对的是原操作。
  const goValues = toGoValues(values)
  const action = existing ? 'updateDraft' : 'createDraft'
  const method = existing ? 'PUT' : 'POST'
  const path = existing ? '/api/applications/{applicationId}/draft' : '/api/applications/draft'
  const targetId = existing?.id ?? ''
  const canonicalCommand = existing
    ? { action, method, path, targetId, expectedRevision: existing.revision, values: goValues }
    : {
        action,
        method,
        path,
        targetId: null,
        ...(sourceApplicationId ? { sourceApplicationId } : {}),
        values: goValues,
      }
  if (
    !Object.hasOwn(values, 'selectedFlowId') ||
    (values.selectedFlowId !== null && (typeof values.selectedFlowId !== 'string' || !values.selectedFlowId.trim()))
  )
    throw new Error('采购草稿必须明确包含审批流程选择。')
  if (sourceApplicationId && values.selectedFlowId !== null) throw new Error('复制草稿首次保存后再选择审批流程。')
  return {
    contractVersion: version,
    ...metadata,
    selectedFlowId: values.selectedFlowId,
    values: goValues,
    canonicalCommand: { ...canonicalCommand, writeContract: version, selectedFlowId: values.selectedFlowId },
  }
}

function parseDraftReceipt(value: unknown, expectedApplicationId?: string) {
  const row = value as Record<string, unknown> | null
  if (
    !row ||
    typeof row.applicationId !== 'string' ||
    !row.applicationId ||
    typeof row.applicationNo !== 'string' ||
    !Number.isSafeInteger(row.revision) ||
    Number(row.revision) < 0 ||
    row.status !== 'draft' ||
    !isWriteSuccess(row.operationStatus)
  ) {
    throw new Error('Go草稿保存结果无效，原操作仍需确认。')
  }
  if (expectedApplicationId && row.applicationId !== expectedApplicationId) {
    throw new Error('Go草稿结果与申请不匹配，原操作仍需确认。')
  }
  return { applicationId: row.applicationId, applicationNo: row.applicationNo, revision: Number(row.revision) }
}

export type DraftReceipt = ReturnType<typeof parseDraftReceipt>
export type ConfirmedDraftRead =
  | { readStatus: 'current'; application: DraftApplication }
  | { readStatus: 'changed' | 'failed'; application?: undefined }

export function parseDraftOperationResult(
  value: unknown,
  version: OperationContractVersion,
  expectedApplicationId?: string,
): DraftReceipt {
  assertGoOperationContract(version)
  return parseDraftReceipt(value, expectedApplicationId)
}

export async function sendApplicationDraft(
  request: DraftWriteRequest,
  environmentGeneration: string,
  applicationId?: string,
): Promise<DraftReceipt> {
  const version = request.contractVersion
  const resourcePath = applicationId
    ? `/applications/${encodeURIComponent(applicationId)}/draft`
    : '/applications/draft'
  const path = resourcePath
  assertGoOperationContract(version)
  const { contractVersion: _version, canonicalCommand: _canonicalCommand, ...body } = request
  // 恢复记录保留原规范化命令；实际HTTP请求只发送整数分。
  const wireBody = {
    ...body,
    values: {
      ...body.values,
      lines: body.values.lines.map(({ unitPrice, ...line }) => ({
        ...line,
        unitPriceCents: unitPrice === null ? null : parseDecimalAmountToCents(unitPrice),
      })),
    },
  }
  const config = {
    headers: { 'X-Flowline-Write-Contract': version, 'X-Environment-Generation': environmentGeneration },
  }
  const response = applicationId ? await http.put(path, wireBody, config) : await http.post(path, wireBody, config)
  return parseDraftReceipt(response.data, applicationId)
}

export type DraftEditLine = {
  key?: string
  name?: string | null
  spec?: string | null
  unit?: string | null
  quantity?: number | string | null
  price?: number | string | null
}

export type DraftEditInput = {
  selectedFlowId?: string | null
  title?: string | null
  purpose?: string | null
  needDate?: string | null
  remarks?: string | null
  lines?: readonly DraftEditLine[]
}

export type DraftApplication = ReadApplication
