import {
  PRIORITY_SIGNAL_LABELS,
  type PrioritySignal,
  type ThemeVoices,
} from '@goodparty_org/contracts'
import {
  Badge,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import { InfoIcon } from '@styleguide/components/ui/icons'
import { useServePlace } from 'app/dashboard/contacts/citizens-panel/managedPanelCopy'
import { RESULTS_COPY } from '../results/resultsCopy'

// The theme cards' tones and meanings, so the read's signal and a theme's
// read the same way.
const VOICES: Record<PrioritySignal, ThemeVoices> = {
  strong: 'strong',
  some: 'fair',
  low: 'thin',
}

const SIGNAL_TONE: Record<PrioritySignal, string> = {
  strong: 'bg-success-background text-success-dark',
  some: 'bg-warning-background text-warning-dark',
  low: 'bg-error-background text-error-dark',
}

// The read's signal, the theme cards' badge and info button. openOnClick so
// the meaning is one tap away on a phone, not hover only.
export const ReadSignal = ({ signal }: { signal: PrioritySignal }) => {
  const place = useServePlace()
  const label = PRIORITY_SIGNAL_LABELS[signal]
  return (
    <div className="flex items-center gap-1" data-testid="read-signal">
      <Badge className={SIGNAL_TONE[signal]}>{label}</Badge>
      <Tooltip openOnClick>
        <TooltipTrigger asChild>
          <IconButton
            type="button"
            variant="ghostMuted"
            size="xSmall"
            aria-label={RESULTS_COPY.signalInfo(label)}
          >
            <InfoIcon aria-hidden />
          </IconButton>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          {RESULTS_COPY.signalMeaning(place)[VOICES[signal]]}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
