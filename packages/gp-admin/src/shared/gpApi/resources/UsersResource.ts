import type {
  ChangeUserEmailInput,
  ChangeUserEmailOutput,
  ListUserOutput,
  ListUsersPagination,
  PaginatedList,
  ReadUserOutput,
  UpdateUserInput,
} from '@goodparty_org/contracts'
import { BaseResource } from './BaseResource'

export class UsersResource extends BaseResource {
  protected readonly resourceBasePath = '/users'

  list = (
    options?: Partial<ListUsersPagination>
  ): Promise<PaginatedList<ListUserOutput>> =>
    this.getRequest<PaginatedList<ListUserOutput>>(
      this.resourceBasePath,
      options
    )

  get = (id: number): Promise<ReadUserOutput> =>
    this.getRequest<ReadUserOutput>(`/users/${id}`)

  update = (id: number, input: UpdateUserInput): Promise<ReadUserOutput> =>
    this.putRequest<ReadUserOutput>(`${this.resourceBasePath}/${id}`, input)

  changeEmail = (
    id: number,
    input: ChangeUserEmailInput
  ): Promise<ChangeUserEmailOutput> =>
    this.putRequest<ChangeUserEmailOutput>(
      `${this.resourceBasePath}/${id}/email`,
      input
    )

  delete = (id: number): Promise<void> =>
    this.deleteRequest<void>(`${this.resourceBasePath}/${id}`)
}
