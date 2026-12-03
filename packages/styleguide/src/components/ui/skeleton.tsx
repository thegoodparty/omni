import { cn } from '@styleguide/lib/utils'

type SkeletonProps = React.ComponentProps<'div'> & {
  variant?: 'pulse' | 'shimmer'
}

/**
 * Size each one with className to match the content it stands in for.
 * `shimmer` sweeps a light band across the shape, the motion `.text-shimmer`
 * runs on text, for content being written now (an AI draft) rather than
 * fetched.
 *
 * @summary Use for gray placeholder shapes that hold the layout while content
 * loads; `variant="shimmer"` while AI writes it. For a wait with no layout to
 * preview, use Spinner.
 */
function Skeleton({ className, variant = 'pulse', ...props }: SkeletonProps) {
  return (
    <div
      data-slot="skeleton"
      data-variant={variant}
      className={cn(
        'rounded-md',
        variant === 'shimmer'
          ? 'skeleton-shimmer'
          : 'bg-inactive animate-pulse',
        className,
      )}
      {...props}
    />
  )
}

export { Skeleton }
