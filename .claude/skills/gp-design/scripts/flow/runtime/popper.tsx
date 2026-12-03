// Stands in for @radix-ui/react-popper, which every DropdownMenu, Popover, Select,
// Tooltip and HoverCard positions with. Radix measures collisions against the
// window, so on the review page a menu near the phone frame's bottom opened past
// it instead of flipping up the way it does on a real 375px screen. Here the frame
// is the collision boundary unless the component passes its own.
import * as React from 'react'
import { PopperContent as RadixPopperContent } from 'gp-radix-popper'
import { useFrame } from './frame'

export * from 'gp-radix-popper'

type Props = React.ComponentProps<typeof RadixPopperContent>

export const PopperContent = React.forwardRef<HTMLDivElement, Props>(
  ({ collisionBoundary, ...props }, ref) => {
    const { el } = useFrame()
    return (
      <RadixPopperContent
        ref={ref}
        collisionBoundary={collisionBoundary ?? el ?? undefined}
        {...props}
      />
    )
  },
)
PopperContent.displayName = 'PopperContent'

export const Content = PopperContent
