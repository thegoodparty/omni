import { WebCitationSchema, type WebCitation } from '@goodparty_org/contracts'

export const webCitations = (urls: readonly string[]): WebCitation[] =>
  [...new Set(urls)].flatMap((url) => {
    const parsed = URL.parse(url)
    if (!parsed || parsed.username || parsed.password) return []
    const citation = WebCitationSchema.safeParse({
      url,
      label: parsed.hostname.replace(/^www\./i, ''),
    })
    return citation.success ? [citation.data] : []
  })
