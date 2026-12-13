import { Injectable } from '@nestjs/common'
import type {
  ListTextOptOutsParams,
  ListTextOptOutsResponse,
} from '@goodparty_org/contracts'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import { Organization } from '@/generated/prisma'
import { ListPeopleDTO } from '@/peopleDb/schemas/people.schema'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import { ContactsService } from './contacts.service'

@Injectable()
export class TextOptOutListService {
  constructor(
    private readonly contactsService: ContactsService,
    private readonly textService: ContactInteractionTextService,
    private readonly voterQuery: VoterQueryService,
  ) {}

  async list(
    organization: Organization,
    { page, resultsPerPage, personIds }: ListTextOptOutsParams,
  ): Promise<ListTextOptOutsResponse> {
    const { rows, total } = await this.textService.findOptedOutPage(
      organization.slug,
      {
        skip: (page - 1) * resultsPerPage,
        take: resultsPerPage,
        personIds,
      },
    )
    if (rows.length === 0) return { people: [], total }

    const ids = rows.map((row) => row.personId)
    const { districtId, dataset } =
      await this.contactsService.resolveEligibleDistrict(organization)
    const { people } = await this.voterQuery.findPeople(
      ListPeopleDTO.create({
        districtId,
        filters: { id: { in: ids } },
        resultsPerPage: ids.length,
        page: 1,
        skipCount: true,
      }),
      dataset,
    )
    const byId = new Map(people.map((person) => [person.id, person]))

    return {
      total,
      people: rows.map(({ personId, optedOutAt }) => {
        const person = byId.get(personId)
        return {
          personId,
          optedOutAt,
          firstName: person?.firstName ?? null,
          lastName: person?.lastName ?? null,
          cellPhone: person?.cellPhone ?? null,
        }
      }),
    }
  }
}
