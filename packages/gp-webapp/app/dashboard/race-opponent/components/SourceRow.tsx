import type { SummarySource } from '@goodparty_org/contracts'
import { SourceCitation } from '@styleguide'

type Props = {
  sources: SummarySource[]
}

const SourceRow = ({ sources }: Props): React.JSX.Element | null => {
  // Per-item source lists carry no uniqueness guarantee; a repeated URL from
  // the LLM would inflate the "+N" count and the stepper.
  const seen = new Set<string>()
  const unique = sources.filter((source) => {
    if (seen.has(source.url)) return false
    seen.add(source.url)
    return true
  })
  const [first, ...rest] = unique
  if (!first) return null
  return (
    <SourceCitation
      className="self-start"
      organization={first.publisher}
      title={first.title}
      description={first.description}
      url={first.url}
      moreSources={rest.map((source) => ({
        organization: source.publisher,
        title: source.title,
        description: source.description,
        url: source.url,
      }))}
    />
  )
}

export default SourceRow
