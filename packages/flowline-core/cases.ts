// 共享输入及预期均固定，避免用待测实现生成预期值。
export const moneyCases = [
  [null, null],
  [0, '0.00'],
  [1, '0.01'],
  [256100, '2,561.00'],
  [9999999999, '99,999,999.99'],
] as const
export const invalidCents = [-1, 1.5, NaN, Infinity, 10000000000, Number.MAX_SAFE_INTEGER + 1]
export const lineCases = [
  [7, 3, 21],
  [0, 2, 0],
  [1, 9999, 9999],
  [1, 10000, null],
  [99999999, 1, 99999999],
  [100000000, 1, null],
  [3, 1.1, null],
] as const

const time = '2026-12-10T00:00:01Z'
export const target = { taskId: 't', applicationId: 'a', number: 'CG' }
export const task = {
  id: 't',
  applicationId: 'a',
  status: 'todo',
  approverId: 'manager',
  result: null,
  stepName: null,
  opinion: null,
  createdAt: time,
  completedAt: null,
  application: {
    id: 'a',
    applicationNo: 'CG',
    status: 'pending',
    revision: 3,
    amountCents: 256100,
    applicant: { id: 'u', name: '申请人', department: '采购部' },
    title: '设备',
    selectedFlowId: null,
    selectedFlow: null,
    approverNames: '主管',
    currentNode: '主管',
    createdAt: time,
    updatedAt: time,
    submittedAt: time,
    completedAt: null,
  },
}
export const badTasks = [
  { ...task, applicationId: 'b' },
  { ...task, result: 'approved' },
  ...[null, '1', -1, 10000000000].map((amountCents) => ({
    ...task,
    application: { ...task.application, amountCents },
  })),
  { ...task, application: { ...task.application, status: 'other' } },
]

export const success = {
  taskId: 't',
  applicationId: 'a',
  operationStatus: 'succeeded',
  result: 'approved',
  completedAt: time,
  applicationStatus: 'approved',
}
export const decisions = [
  ['通过', success, '已通过', 4],
  ['通过', { ...success, applicationRevision: 5 }, '已通过', 5],
  ['通过', { ...success, applicationStatus: 'pending', applicationRevision: 4 }, '审批中', 4],
  ['驳回', { ...success, result: 'rejected', applicationStatus: 'rejected' }, '已驳回', 4],
] as const
export const badResults = [
  { taskId: 'other' },
  { applicationId: 'other' },
  { result: 'rejected' },
  { applicationStatus: 'draft' },
  { applicationStatus: 'rejected' },
  { applicationStatus: 'other' },
  { operationStatus: 'rejected' },
  { completedAt: '2026-02-30T00:00:00Z' },
  { completedAt: '2026-12-10' },
  ...[3, 2, 4.5, null, '4', Number.MAX_SAFE_INTEGER + 1].map((applicationRevision) => ({ applicationRevision })),
].map((patch) => ({ ...success, ...patch }))
export const badEnvelopes = [
  { operationId: 'other' },
  { contractVersion: 'old' },
  { action: 'submitApplication' },
  { status: 'other' },
  { error: { code: 'FORBIDDEN' } },
  { result: null },
]
