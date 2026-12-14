import { z } from 'zod'
import { zCoerceDate } from '../shared/Date.schema'

// The campaign's texting opt-out list: everyone with an opted-out text
// interaction, newest first. A page's ids go to the people warehouse as one
// id filter, so the page size stays far under that filter's cap.
export const TEXT_OPT_OUT_LIST_MAX_PAGE_SIZE = 50

export const ListTextOptOutsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).optional().default(1),
    resultsPerPage: z.coerce
      .number()
      .int()
      .min(1)
      .max(TEXT_OPT_OUT_LIST_MAX_PAGE_SIZE)
      .optional()
      .default(10),
    // Comma-separated. Narrows the list to these people, so a search can
    // mark who is already on it.
    personIds: z
      .string()
      .optional()
      .transform((value) =>
        value === undefined
          ? undefined
          : value
              .split(',')
              .map((id) => id.trim())
              .filter((id) => id.length > 0),
      )
      .pipe(
        z.array(z.string()).max(TEXT_OPT_OUT_LIST_MAX_PAGE_SIZE).optional(),
      ),
  })
  .strict()

export type ListTextOptOutsQuery = z.input<typeof ListTextOptOutsQuerySchema>

export type ListTextOptOutsParams = z.output<typeof ListTextOptOutsQuerySchema>

export const TextOptOutPersonSchema = z.object({
  personId: z.string(),
  // Null when the person is no longer in the campaign's voter data.
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  cellPhone: z.string().nullable(),
  optedOutAt: zCoerceDate(),
})

export type TextOptOutPerson = z.infer<typeof TextOptOutPersonSchema>

export const ListTextOptOutsResponseSchema = z.object({
  people: z.array(TextOptOutPersonSchema),
  total: z.number().int().min(0),
})

export type ListTextOptOutsResponse = z.infer<
  typeof ListTextOptOutsResponseSchema
>
