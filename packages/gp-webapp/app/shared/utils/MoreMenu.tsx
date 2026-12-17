import { useRef, useState } from 'react'
import { noop } from './noop'
import { IconButton } from '@styleguide'
import { EllipsisVerticalIcon } from '@styleguide/components/ui/icons'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@styleguide/components/ui/dropdown-menu'

interface MoreMenuItem {
  label: string
  onClick?: () => void
}

interface MoreMenuProps {
  onClose?: (menuItem?: MoreMenuItem) => void
  menuItems?: MoreMenuItem[]
}

export const MoreMenu = ({
  onClose = noop,
  menuItems = [],
}: MoreMenuProps): React.JSX.Element => {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      onClose()
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <IconButton
          ref={triggerRef}
          type="button"
          variant="ghost"
          // 24px, the smallest IconButton, so it stays the size of a card
          // title's line instead of pushing the title over.
          size="xSmall"
          aria-label="More options"
        >
          <EllipsisVerticalIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // Focus goes back to the button, but without scrolling: an action
        // can move its row (a task put off sorts later), and following the
        // button there would yank the page away from where the person was.
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          triggerRef.current?.focus({ preventScroll: true })
        }}
      >
        {menuItems.map((menuItem, index) => {
          const { onClick = noop, label } = menuItem
          return (
            <DropdownMenuItem
              key={index}
              onClick={() => {
                handleOpenChange(false)
                onClick()
              }}
            >
              {label}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
