import type { PaginationMeta } from '@/shared/gpApi'
import {
  PRO_STATUS_FILTER,
  ProStatusFilterSchema,
  USER_PLAN,
  USER_TYPE,
  UserTypeSchema,
  type ProStatusFilter,
  type UserPlan,
  type UserType,
} from '@goodparty_org/contracts'

export interface User {
  id: number
  email: string
  firstName: string
  lastName: string
  phone?: string | null
  plan: UserPlan
  userTypes: UserType[]
}

export const SEARCH_PARAMS = {
  EMAIL: 'email',
  FIRST_NAME: 'first_name',
  LAST_NAME: 'last_name',
  PAGE: 'page',
  PER_PAGE: 'per_page',
  PRO_STATUS: 'pro_status',
  USER_TYPE: 'user_type',
} as const

export const DEFAULT_PER_PAGE = 20

export const PER_PAGE_OPTIONS = [10, 20, 50, 100] as const

export type PerPageOption = (typeof PER_PAGE_OPTIONS)[number]

export function isPerPageOption(value: number): value is PerPageOption {
  return (PER_PAGE_OPTIONS as readonly number[]).includes(value)
}

export type SearchParamKey = (typeof SEARCH_PARAMS)[keyof typeof SEARCH_PARAMS]

export type SearchParamUpdates = Partial<
  Record<SearchParamKey, string | undefined>
>

export interface SearchUsersParams {
  [SEARCH_PARAMS.EMAIL]?: string
  [SEARCH_PARAMS.FIRST_NAME]?: string
  [SEARCH_PARAMS.LAST_NAME]?: string
  [SEARCH_PARAMS.PAGE]?: number
  [SEARCH_PARAMS.PER_PAGE]?: number
  [SEARCH_PARAMS.PRO_STATUS]?: ProStatusFilter
  [SEARCH_PARAMS.USER_TYPE]?: UserType
}

export interface SearchUsersResult {
  data: User[]
  meta: PaginationMeta
}

// 'all' is the UI's "no filter"; it never reaches the URL or the API.
export const ALL = 'all'

export type ProStatusOption = ProStatusFilter | typeof ALL
export type UserTypeOption = UserType | typeof ALL

export const PRO_STATUS_OPTIONS: ReadonlyArray<{
  value: ProStatusOption
  label: string
}> = [
  { value: ALL, label: 'All users' },
  { value: PRO_STATUS_FILTER.ALL_PRO, label: 'All Pro' },
  { value: PRO_STATUS_FILTER.NEW_PRO, label: 'New Pro' },
  { value: PRO_STATUS_FILTER.TEAM, label: 'Team' },
  { value: PRO_STATUS_FILTER.LEGACY_PRO, label: 'Legacy Pro' },
  { value: PRO_STATUS_FILTER.NOT_PRO, label: 'Not Pro' },
]

export const USER_TYPE_LABELS: Record<UserType, string> = {
  [USER_TYPE.ACTIVE_CANDIDATE]: 'Active candidate',
  [USER_TYPE.INACTIVE_CANDIDATE]: 'Inactive candidate',
  [USER_TYPE.ACTIVE_EO]: 'Active EO',
  [USER_TYPE.FORMER_EO]: 'Former EO',
}

export const USER_TYPE_OPTIONS: ReadonlyArray<{
  value: UserTypeOption
  label: string
}> = [
  { value: ALL, label: 'All types' },
  ...UserTypeSchema.options.map((value) => ({
    value,
    label: USER_TYPE_LABELS[value],
  })),
]

export const PLAN_LABELS: Record<UserPlan, string> = {
  [USER_PLAN.NEW_PRO]: 'New Pro',
  [USER_PLAN.TEAM]: 'Team',
  [USER_PLAN.LEGACY_PRO]: 'Legacy Pro',
  [USER_PLAN.NOT_PRO]: 'Not Pro',
}

export const parseProStatusParam = (
  value: string | null
): ProStatusFilter | undefined => {
  const parsed = ProStatusFilterSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export const parseUserTypeParam = (
  value: string | null
): UserType | undefined => {
  const parsed = UserTypeSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
