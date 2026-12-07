import { Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { PeopleDbxStatementClient } from '../databricks/peopleDbxStatement.client'
import { readDistrictIssueSignals } from '../query/districtIssueSignals'
import {
  describePeopleData,
  PEOPLE_DATA_UNAVAILABLE,
  type PeopleDataScope,
  queryPeopleData,
  readUploadedContactCounts,
} from '../query/peopleDataQuery'
import { PeopleDatasetService } from './peopleDataset.service'

@Injectable()
export class PeopleDataService {
  constructor(
    private readonly datasets: PeopleDatasetService,
    private readonly client: PeopleDbxStatementClient,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PeopleDataService.name)
  }

  scope(organizationSlug: string, mode?: PeopleDataScope['mode']) {
    return this.datasets.resolveAgentScope(organizationSlug, mode)
  }

  query(scope: PeopleDataScope | null, sql: string, signal?: AbortSignal) {
    return scope
      ? queryPeopleData({
          client: this.client,
          logger: this.logger,
          scope,
          sql,
          signal,
        })
      : Promise.resolve(PEOPLE_DATA_UNAVAILABLE)
  }

  describe(scope: PeopleDataScope | null, signal?: AbortSignal) {
    return scope
      ? describePeopleData({
          client: this.client,
          logger: this.logger,
          scope,
          signal,
        })
      : Promise.resolve(PEOPLE_DATA_UNAVAILABLE)
  }

  uploadedContactCounts(scope: PeopleDataScope, signal?: AbortSignal) {
    return readUploadedContactCounts({
      client: this.client,
      logger: this.logger,
      scope,
      signal,
    })
  }

  issueSignals(scope: PeopleDataScope | null, signal?: AbortSignal) {
    return scope
      ? readDistrictIssueSignals({
          client: this.client,
          logger: this.logger,
          scope,
          signal,
        })
      : Promise.resolve({
          ok: false,
          reason: 'no_authorized_district',
        } as const)
  }
}
