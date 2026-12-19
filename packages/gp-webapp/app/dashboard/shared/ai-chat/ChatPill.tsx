import { cn } from '@styleguide'

const GRADIENT_STYLE = {
  background:
    'conic-gradient(from var(--gradient-angle), var(--ai-gradient-from), var(--ai-gradient-to), var(--ai-gradient-from))',
}

interface Props {
  /** Outer shape. `3xl` for the expanded multiline composer, `full` otherwise. */
  rounded?: 'full' | '3xl'
  /** Extra classes on the gradient-border wrapper (sizing, layout). */
  className?: string
  /** Extra classes on the inner surface (alignment, focus ring). */
  innerClassName?: string
  children: React.ReactNode
}

/**
 * The animated gradient-border pill shared by the footer bar (AiChatBar) and
 * the drawer composer (AiChatBody). Renders the conic-gradient border wrapper
 * around a `bg-card` surface; callers supply the inner controls as children.
 */
export default function ChatPill({
  rounded = 'full',
  className,
  innerClassName,
  children,
}: Props): React.JSX.Element {
  const radius = rounded === '3xl' ? 'rounded-3xl' : 'rounded-full'
  // The surface sits 2px inside the ring, so its corners are 2px tighter;
  // with the same radius the ring would thicken at every corner.
  const innerRadius =
    rounded === '3xl' ? 'rounded-[calc(1.5rem-2px)]' : 'rounded-full'
  return (
    <div
      className={cn(
        'relative p-0.5 animate-spin-gradient motion-reduce:animate-none',
        radius,
        className,
      )}
      style={GRADIENT_STYLE}
    >
      <div
        className={cn(
          'flex min-h-12 w-full gap-1 bg-card py-0.5 pl-1.5 pr-1',
          innerRadius,
          innerClassName,
        )}
      >
        {children}
      </div>
    </div>
  )
}
