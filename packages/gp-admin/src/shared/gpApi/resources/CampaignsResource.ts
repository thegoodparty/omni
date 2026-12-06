import type {
  AdminCampaignPayments,
  AdminExtendPlan,
  AdminPlanRefundEligibility,
  AdminRefundPlanResponse,
  AdminSetPlan,
  CampaignPlanState,
  ComplianceStateOutput,
  ListCampaignsPagination,
  PaginatedList,
  ReadCampaignOutput,
  ResubmitComplianceOutput,
  SetDistrictOutput,
  TenDlcStatusSnapshot,
  UpdateCampaignM2MInput,
  UpdateCommitteeNameInput,
  UpdateCommitteeNameOutput,
  UpdateFilingUrlInput,
  UpdateFilingUrlOutput,
} from '@goodparty_org/contracts'
import type {
  CampaignWithLiveContext,
  CampaignWithPositionName,
} from '../types/campaign'
import type { UpdateDistrictInput } from '../types/district'
import { BaseResource } from './BaseResource'

export class CampaignsResource extends BaseResource {
  protected readonly resourceBasePath = '/campaigns'

  get = (id: number): Promise<CampaignWithLiveContext> =>
    this.getRequest<CampaignWithLiveContext>(`${this.resourceBasePath}/${id}`)

  list = (
    options?: ListCampaignsPagination
  ): Promise<PaginatedList<CampaignWithPositionName>> =>
    this.getRequest<PaginatedList<CampaignWithPositionName>>(
      `${this.resourceBasePath}/list`,
      options
    )

  update = (
    id: number,
    input: UpdateCampaignM2MInput
  ): Promise<ReadCampaignOutput> =>
    this.putRequest<ReadCampaignOutput>(`${this.resourceBasePath}/${id}`, input)

  updateDistrict = (
    id: number,
    input: UpdateDistrictInput
  ): Promise<SetDistrictOutput> =>
    this.putRequest<SetDistrictOutput>(
      `${this.resourceBasePath}/${id}/district`,
      input
    )

  getTenDlcStatusSnapshot = (): Promise<TenDlcStatusSnapshot> =>
    this.getRequest<TenDlcStatusSnapshot>(
      `${this.resourceBasePath}/tcr-compliance/admin/status-snapshot`
    )

  getComplianceState = (campaignId: number): Promise<ComplianceStateOutput> =>
    this.getRequest<ComplianceStateOutput>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/compliance-state'
    )

  overrideCvValidation = (campaignId: number): Promise<void> =>
    this.postRequest<void>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/override-cv-validation',
      {}
    )

  resubmitAgenticCompliance = (
    campaignId: number
  ): Promise<ResubmitComplianceOutput> =>
    this.postRequest<ResubmitComplianceOutput>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/resubmit-agentic',
      {}
    )

  retryComplianceRun = (
    campaignId: number,
    runId: string
  ): Promise<ResubmitComplianceOutput> =>
    this.postRequest<ResubmitComplianceOutput>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        `/agent-runs/${encodeURIComponent(runId)}/retry`,
      {}
    )

  resendCvPin = (campaignId: number): Promise<void> =>
    this.postRequest<void>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/resend-cv-pin',
      {}
    )

  grantInternalTestingApproval = (campaignId: number): Promise<void> =>
    this.postRequest<void>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/internal-testing-approval',
      {}
    )

  revokeInternalTestingApproval = (campaignId: number): Promise<void> =>
    this.deleteRequest<void>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/internal-testing-approval'
    )

  updateCommitteeName = (
    campaignId: number,
    input: UpdateCommitteeNameInput
  ): Promise<UpdateCommitteeNameOutput> =>
    this.patchRequest<UpdateCommitteeNameOutput>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/committee-name',
      input
    )

  updateFilingUrl = (
    campaignId: number,
    input: UpdateFilingUrlInput
  ): Promise<UpdateFilingUrlOutput> =>
    this.patchRequest<UpdateFilingUrlOutput>(
      `${this.resourceBasePath}/tcr-compliance/admin/${campaignId}` +
        '/filing-url',
      input
    )

  setPlan = (id: number, input: AdminSetPlan): Promise<CampaignPlanState> =>
    this.postRequest<CampaignPlanState>(`/admin/campaigns/${id}/plan`, input)

  extendPlan = (
    id: number,
    input: AdminExtendPlan
  ): Promise<CampaignPlanState> =>
    this.postRequest<CampaignPlanState>(
      `/admin/campaigns/${id}/plan/extend`,
      input
    )

  refundPlan = (id: number): Promise<AdminRefundPlanResponse> =>
    this.postRequest<AdminRefundPlanResponse>(
      `/admin/campaigns/${id}/plan/refund`,
      {}
    )

  getRefundEligibility = (id: number): Promise<AdminPlanRefundEligibility> =>
    this.getRequest<AdminPlanRefundEligibility>(
      `/admin/campaigns/${id}/plan/refund-eligibility`
    )

  listPayments = (id: number): Promise<AdminCampaignPayments> =>
    this.getRequest<AdminCampaignPayments>(`/admin/campaigns/${id}/payments`)
}
