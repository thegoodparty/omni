import { z } from 'zod'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { AgentWebService } from '@/agents/tools/agentWeb.service'

// Municode's public client API, no auth. It is the one codifier with a JSON
// surface, and it is the same host the prompt's Step 3 already names, so this
// adds no new host: it moves the read from a model slicing a 10k-character JSON
// page body into typed, complete fields.
export const MUNICODE_API = 'https://api.municode.com'

// The whole TOC can be large; this tool answers with the fields the artifact
// needs, never the raw tree, so the reply stays small enough for the model to
// use rather than truncate.
export const MAX_TOC_ENTRIES = 200
const MAX_BODY_BYTES = 8 * 1024 * 1024

const lookupInput = z.object({
  state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .describe('Two-letter state, uppercase'),
  place: z
    .string()
    .min(1)
    .describe(
      'The place name to match against Municode client names, e.g. "Moab"',
    ),
})

type Client = { ClientID: number; ClientName: string }
type Product = { ProductID: number; ProductName?: string | null }
type TocNode = { Heading?: string; Number?: string; Children?: TocNode[] }

// The API is inconsistent about wrapping payloads; accept an array or a single
// keyed object, and refuse anything else rather than guessing.
const asArray = (value: unknown, key: string): unknown[] => {
  if (Array.isArray(value)) return value
  if (typeof value !== 'object' || value === null) return []
  const record: Record<string, unknown> = {}
  for (const [name, entry] of Object.entries(value)) {
    record[name] = entry
  }
  const inner = record[key]
  return Array.isArray(inner) ? inner : []
}

const ClientsSchema = z.array(
  z.object({ ClientID: z.number(), ClientName: z.string() }),
)
const ProductsSchema = z.array(
  z.object({
    ProductID: z.number(),
    ProductName: z.string().nullish(),
  }),
)

// Municode's own matching rule, from the prompt: exact first, then normalized
// (strip a trailing county, an establishment note, a leading "city of", and a
// trailing municipal suffix). Never strip "township": "Bethel Township" is not
// "Bethel".
const normalizeClientName = (value: string): string =>
  value
    .toLowerCase()
    .trim()
    .replace(/\s*,?\s*\([^)]*county\)\s*$/, '')
    .replace(/\s*\((est\.?|unexpired term)\)\s*$/, '')
    .replace(/^(city|town|village|borough|township) of\s+/, '')
    .replace(/\s+(city|town|village|borough)$/, '')
    .trim()

const CODE_PRODUCT =
  /code of ordinances|municipal code|city code|town code|village code|county code|code of laws|general code/i

// The canonical Municode slug: the FULL client name, "/" -> "-fs-", "\" ->
// "-bs-", "~" -> "-t-", spaces -> "_", lowercased, punctuation kept.
const municodeSlug = (clientName: string): string =>
  clientName
    .replace(/\//g, '-fs-')
    .replace(/\\/g, '-bs-')
    .replace(/~/g, '-t-')
    .replace(/ /g, '_')
    .toLowerCase()

const libraryUrl = (state: string, clientName: string): string =>
  `https://library.municode.com/${state.toLowerCase()}/${municodeSlug(clientName)}/codes/code_of_ordinances`

// Two different things, deliberately reported differently. A 401/403/429 is a
// WALL the API itself sent — the normal case on a production task, because the
// public endpoint is behind a bot check — and a run that reports it must say so
// truthfully ("the Municode API answered 403"). A connection that never got an
// answer is `api_unreachable` and says nothing about a 403. Collapsing both made
// an artifact claim a 403 the tool never saw, and let another run disclose
// nothing at all.
class MunicodeWallError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}
class MunicodeUnreachableError extends Error {}

const getJson = async (ctx: ToolContext, path: string): Promise<unknown> => {
  const page = await ctx
    .get(AgentWebService)
    .get(ctx, `${MUNICODE_API}${path}`, MAX_BODY_BYTES)
  // A fetch failure is not a wall: no status ever came back.
  if (!page.ok) throw new MunicodeUnreachableError(page.reason)
  if (page.status === 401 || page.status === 403 || page.status === 429) {
    throw new MunicodeWallError(page.status)
  }
  if (page.status < 200 || page.status >= 300) {
    throw new Error(`HTTP ${page.status}`)
  }
  return JSON.parse(page.body.toString('utf8'))
}

// The failure value for whatever `getJson` threw. A wall keeps the status the
// API sent; anything else is a request that never answered, reported without a
// status so nothing can claim a 403 it did not see.
const apiFailure = (
  error: unknown,
):
  | { ok: false; reason: 'api_walled'; status: number }
  | { ok: false; reason: 'api_unreachable' } => {
  if (error instanceof MunicodeWallError) {
    return { ok: false, reason: 'api_walled', status: error.status }
  }
  return { ok: false, reason: 'api_unreachable' }
}

// Flattens the chapter tree into the artifact's `toc` shape: one entry per
// top-level node, with its number when the API has one. Descendants are counted
// rather than listed, so a 200-entry cap stays a ceiling on top-level structure
// instead of a truncation of real chapters.
const topLevelToc = (tree: TocNode[]): { title: string; number?: string }[] =>
  tree
    .map((node) => ({
      title: (node.Heading ?? '').trim(),
      ...(node.Number ? { number: String(node.Number).trim() } : {}),
    }))
    .filter((entry) => entry.title.length > 0)
    .slice(0, MAX_TOC_ENTRIES)

// The Municode steps as one call: find the state's id, the matching client, the
// code product, its edition and its top-level chapters. Every field is typed,
// so the model is never reading a body that was cut mid-array.
export const lookupMunicodeCode = defineTool({
  description:
    'Look up a jurisdiction on Municode\u2019s public client API and return ' +
    'typed results: whether a client matches the place exactly (or after ' +
    'normalization), the code product, a canonical library URL, the edition ' +
    'date, and the top-level chapter list. Preferred over fetchPage for ' +
    'Municode: the API answers in JSON and a fetchPage read can be cut at ' +
    '10,000 characters, which loses chapters. A miss means fall through to ' +
    'the search tier; it is not evidence the code does not exist. ' +
    'match "ambiguous" means more than one client carries this name (for ' +
    'example several counties\u2019 "Washington Township"): the candidates ' +
    'are returned and NO product is chosen. Then either report ' +
    'data_quality "ambiguous", or pick one only on page evidence of the ' +
    'county, never on the list order. `reason: "api_walled"` means the API ' +
    'answered with a bot wall, and its `status` is the code it sent (401, 403 ' +
    'or 429) — report that truthfully. `reason: "api_unreachable"` means the ' +
    'request never got an answer at all, so do NOT claim a 403. Either way fall ' +
    'through to the search tier exactly as for a miss: it is not evidence of ' +
    'absence, and there is no bypass to attempt.',
  input: lookupInput,
  execute: async ({ state, place }, ctx) => {
    let states: unknown
    try {
      states = await getJson(ctx, '/States')
    } catch (error) {
      return apiFailure(error)
    }
    const stateId = asArray(states, 'States')
      .map((entry) =>
        z
          .object({ StateID: z.number(), StateAbbreviation: z.string() })
          .safeParse(entry),
      )
      .find(
        (parsed) =>
          parsed.success &&
          parsed.data.StateAbbreviation === state.toUpperCase(),
      )
    const stateID = stateId?.success ? stateId.data.StateID : null
    if (stateID === null) {
      return { ok: true, match: 'none' as const, reason: 'state_not_indexed' }
    }

    let clientsRaw: unknown
    try {
      clientsRaw = await getJson(ctx, `/Clients/stateId/${stateID}`)
    } catch (error) {
      return apiFailure(error)
    }
    const clients = ClientsSchema.parse(asArray(clientsRaw, 'Clients'))
    const wantedExact = place.toLowerCase().trim()
    const wantedNormalized = normalizeClientName(place)
    const isExactOf = (client: Client) =>
      client.ClientName.toLowerCase() === wantedExact
    const isNormalizedOf = (client: Client) =>
      normalizeClientName(client.ClientName) === wantedNormalized

    // The whole cohort of clients this name could mean, not the first hit. Two
    // different things make that cohort bigger than one:
    //   - normalization folds a county away, so "Washington Township" and
    //     "Washington Township, (Stark County)" land on one name;
    //   - a generic exact string ("Washington Township") is itself not evidence
    //     once a sibling is proven, because several townships legitimately
    //     carry it.
    // Either way the county is the only tiebreaker, and it has to come from the
    // INPUT — a codifier directory line is not evidence. So a cohort of more
    // than one distinct client is ambiguous, and the exact spelling does not
    // break the tie for us.
    const cohort = clients.filter(
      (client) => isExactOf(client) || isNormalizedOf(client),
    )

    if (cohort.length === 0) {
      return { ok: true, match: 'none' as const, candidates: [] }
    }
    if (cohort.length > 1) {
      return {
        ok: true,
        match: 'ambiguous' as const,
        // The state is echoed so a consumer checking these labels knows they are
        // all from the requested state: `/Clients/stateId/{stateID}` cannot
        // return another state's clients.
        state: state.toUpperCase(),
        candidates: cohort.slice(0, 10).map((client) => ({
          client_id: String(client.ClientID),
          client_name: client.ClientName,
        })),
        reason: 'multiple_clients',
      }
    }

    const client = cohort[0]!
    const isExact = isExactOf(client)

    let products: Product[] = []
    try {
      const productsRaw = await getJson(
        ctx,
        `/Products/clientId/${client.ClientID}`,
      )
      products = ProductsSchema.parse(asArray(productsRaw, 'Products'))
    } catch {
      return {
        ok: true,
        match: isExact ? ('exact' as const) : ('normalized' as const),
        client_id: String(client.ClientID),
        client_name: client.ClientName,
        url: libraryUrl(state, client.ClientName),
        product: null,
        reason: 'products_unreadable',
      }
    }

    const product = products.find((entry) =>
      CODE_PRODUCT.test(entry.ProductName ?? ''),
    )
    if (!product) {
      // A client whose products are zoning-only is not a code product: the
      // prompt's Somerville case. A miss, not a hit.
      return {
        ok: true,
        match: 'none' as const,
        reason: 'no_code_product',
        client_id: String(client.ClientID),
        client_name: client.ClientName,
      }
    }

    const base = {
      ok: true as const,
      match: isExact ? ('exact' as const) : ('normalized' as const),
      client_id: String(client.ClientID),
      client_name: client.ClientName,
      product_id: String(product.ProductID),
      product_name: product.ProductName ?? null,
      url: libraryUrl(state, client.ClientName),
    }

    let edition: string | null = null
    let toc: { title: string; number?: string }[] = []
    try {
      const job = z
        .object({ Id: z.number(), OnlineDate: z.string().nullish() })
        .safeParse(await getJson(ctx, `/Jobs/latest/${product.ProductID}`))
      if (job.success) {
        edition = job.data.OnlineDate ?? null
        const tree = await getJson(
          ctx,
          `/codesToc?jobId=${job.data.Id}&productId=${product.ProductID}`,
        )
        const nodes = asArray(tree, 'Children').map((entry) =>
          z
            .object({
              Heading: z.string().nullish(),
              Number: z.union([z.string(), z.number()]).nullish(),
              Children: z.array(z.unknown()).nullish(),
            })
            .safeParse(entry),
        )
        toc = topLevelToc(
          nodes.flatMap((parsed) =>
            parsed.success
              ? [
                  {
                    Heading: parsed.data.Heading ?? undefined,
                    Number:
                      parsed.data.Number === null
                        ? undefined
                        : parsed.data.Number === undefined
                          ? undefined
                          : String(parsed.data.Number),
                  },
                ]
              : [],
          ),
        )
      }
    } catch {
      return {
        ...base,
        edition_or_date: null,
        toc: [],
        reason: 'toc_unreadable',
      }
    }

    return { ...base, edition_or_date: edition, toc }
  },
})
