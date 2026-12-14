import type {
  DispatchableJobs,
  DispatchJobResult,
} from '@goodparty_org/contracts'
import { BaseResource } from './BaseResource'

export class AdminJobDispatchResource extends BaseResource {
  protected readonly resourceBasePath = '/admin/jobs'

  list = (): Promise<DispatchableJobs> =>
    this.getRequest<DispatchableJobs>(this.resourceBasePath)

  dispatch = (name: string, data: object): Promise<DispatchJobResult> =>
    this.postRequest<DispatchJobResult>(
      `${this.resourceBasePath}/${encodeURIComponent(name)}`,
      { data }
    )
}
