/** 申请业务对外入口：其他模块只从这里导入，模块内部继续使用相对路径。 */

export { fetchReadApplication } from './api/detail'
export { fetchGoApplicationPage, fetchOrganizationDepartments } from './api/read'
export { applicationRecoveryHandlers } from './recovery'

export { useApplicationQuery } from './api/detail'
export { buildApplicationDetailModel } from './detail/application-detail.model'
export { ApplicationSummary, ApprovalProgress, PurchaseDetails } from './detail/components/DetailSections'
