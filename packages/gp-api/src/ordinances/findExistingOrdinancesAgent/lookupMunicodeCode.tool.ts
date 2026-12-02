import { z } from 'zod'
import { defineTool } from '@/agents/tools/tool'

// The Municode client API, as the PMF instruction's Step 3 reached it: a
// state's clients, the client's products, the latest job's date and the
// chapter tree. It answers JSON, which is why Municode is the one codifier a
// run reaches without spending a search. A 403 or an unreachable API is a
// MISS, never evidence the code does not exist.
const MUNICODE_API = 'https://api.municode.com'
const TIMEOUT_MS = 15_000

const CODE_PRODUCT =
  /code of ordinances|municipal code|city code|town code|village code|county code|code of laws|general code/i

const StatesSchema = z.array(
  z.object({
    StateID: z.number(),
    StateAbbreviation: z.string(),
  }),
)

const ClientsSchema = z.array(
  z.object({ ClientID: z.number(), ClientName: z.string() }),
)

const ProductsSchema = z.array(
  z.object({
    ProductID: z.number(),
    ProductName: z.string().nullish(),
  }),
)

const JobSchema = z.object({
  Id: z.union([z.number(), z.string()]),
  OnlineDate: z.string().nullish(),
})

type TocNode = { Heading?: string | null; Children?: TocNode[] | null }

const TocNodeSchema: z.ZodType<TocNode> = z.lazy(() =>
  z.object({
    Heading: z.string().nullish(),
    Children: z.array(TocNodeSchema).nullish(),
  }),
)

const TocSchema = z.object({
  Children: z.array(TocNodeSchema).nullish(),
})

const lookupInput = z.object({
  state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .describe('2-letter state code'),
  place: z
    .string()
    .min(1)
    .describe('The place name to match against the state\u2019s clients'),
})

// The instruction's normalisation, for MATCHING only: a trailing county or
// term note, a leading "city of", a trailing city/town/village/borough. Never
// "township", because "Bethel Township" is not "Bethel".
const normalize = (value: string): string =>
  value
    .toLowerCase()
    .trim()
    .replace(/\s*,?\s*\([^)]*county\)\s*$/, '')
    .replace(/\s*\((est\.?|unexpired term)\)\s*$/, '')
    .replace(/^(city|town|village|borough|township) of\s+/, '')
    .replace(/\s+(city|town|village|borough)$/, '')
    .trim()

// The canonical library slug: the FULL client name, "/" -> "-fs-", "\\" ->
// "-bs-", "~" -> "-t-", spaces -> "_", lowercased, punctuation kept.
const slugOf = (clientName: string): string =>
  clientName
    .replace(/\//g, '-fs-')
    .replace(/\\/g, '-bs-')
    .replace(/~/g, '-t-')
    .replace(/ /g, '_')
    .toLowerCase()

const CHAPTER =
  /^((?:chapter|article|title|part)\s+[\w.-]+)\s*[:.\u2013-]?\s*(.+)$/i

const chaptersOf = (nodes: TocNode[]): { number?: string; title: string }[] =>
  nodes.flatMap((node) => {
    const heading = node.Heading?.trim()
    if (!heading) return []
    const numbered = CHAPTER.exec(heading)
    if (!numbered?.[1] || !numbered[2]) return [{ title: heading }]
    return [{ number: numbered[1], title: numbered[2] }]
  })

const getJson = async <S extends z.ZodType>(
  url: string,
  schema: S,
): Promise<z.infer<S> | null> => {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null)
  if (!res?.ok) return null
  const parsed = schema.safeParse(await res.json().catch(() => null))
  return parsed.success ? parsed.data : null
}

export const lookupMunicodeCode = defineTool({
  description:
    'Look this place up in the Municode client API, which is deterministic. Returns the client match (exact, normalized, none, or ambiguous with the candidates), the code product, the canonical library URL, the edition date and the top-level chapters. Ambiguous means several clients carry this name and you must not pick one from list order. A miss or an unreachable API is not evidence the code does not exist: continue with webSearch.',
  input: lookupInput,
  execute: async ({ state, place }) => {
    const states = await getJson(`${MUNICODE_API}/States`, StatesSchema)
    if (!states) return { ok: false, reason: 'api_unreachable' }
    const stateId = states.find(
      (entry) => entry.StateAbbreviation === state,
    )?.StateID
    if (stateId === undefined) return { ok: true, match: 'none' as const }

    // State-scoped on purpose: a client list for the whole country could match
    // a same-named city in another state.
    const clients = await getJson(
      `${MUNICODE_API}/Clients/stateId/${stateId}`,
      ClientsSchema,
    )
    if (!clients) return { ok: false, reason: 'api_unreachable' }

    const exactMatches = clients.filter(
      (client) => client.ClientName.toLowerCase() === place.toLowerCase(),
    )
    const matches =
      exactMatches.length > 0
        ? exactMatches
        : clients.filter(
            (client) => normalize(client.ClientName) === normalize(place),
          )
    if (matches.length === 0) return { ok: true, match: 'none' as const }
    // Several clients under one name is the same-name trap the instruction
    // warns about: "Washington Township" is a client in more than one county.
    // The county is the only tiebreaker and it has to come from the input, so
    // this refuses to pick one from list order and reports the candidates.
    if (matches.length > 1) {
      return {
        ok: true,
        match: 'ambiguous' as const,
        candidates: matches.map((client) => ({
          client_name: client.ClientName,
          client_id: String(client.ClientID),
        })),
      }
    }
    const [normalised] = matches
    if (!normalised) return { ok: true, match: 'none' as const }
    const exact = exactMatches.length === 1

    const products = await getJson(
      `${MUNICODE_API}/Products/clientId/${normalised.ClientID}`,
      ProductsSchema,
    )
    if (!products) {
      return {
        ok: false,
        reason: 'products_unreadable',
        match: exact ? ('exact' as const) : ('normalized' as const),
        client_id: String(normalised.ClientID),
      }
    }
    // A client whose products are zoning or land-use only is a MISS, not a
    // code: the client exists and its code product does not.
    const product = products.find((entry) =>
      CODE_PRODUCT.test(entry.ProductName ?? ''),
    )
    if (!product) return { ok: true, match: 'none' as const }

    const url = `${MUNICODE_API.replace('api.', 'library.')}/${state.toLowerCase()}/${slugOf(normalised.ClientName)}/codes/code_of_ordinances`
    const job = await getJson(
      `${MUNICODE_API}/Jobs/latest/${product.ProductID}`,
      JobSchema,
    )
    const toc = job
      ? await getJson(
          `${MUNICODE_API}/codesToc?jobId=${job.Id}&productId=${product.ProductID}`,
          TocSchema,
        )
      : null

    return {
      ok: true,
      match: exact ? ('exact' as const) : ('normalized' as const),
      client_name: normalised.ClientName,
      client_id: String(normalised.ClientID),
      product_id: String(product.ProductID),
      url,
      edition_or_date: job?.OnlineDate ?? null,
      // Absent, not empty, when the chapter tree could not be read: an empty
      // list would read as a code with no chapters.
      ...(toc?.Children?.length && { toc: chaptersOf(toc.Children) }),
      ...(job && !toc?.Children?.length && { toc_unreadable: true }),
    }
  },
})
