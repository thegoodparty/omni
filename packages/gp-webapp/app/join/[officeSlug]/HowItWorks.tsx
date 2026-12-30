'use client'

import { type ReactNode, useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHandle,
  DrawerTitle,
} from '@styleguide'
import {
  ChevronRightIcon,
  ClipboardListIcon,
  MessageSquareIcon,
} from '@styleguide/components/ui/icons'
import { useIsMobile } from '@styleguide/hooks/use-mobile'

const TITLE = 'How it works'
const DESCRIPTION = 'What joining asks for, and what happens after.'

// Generic on purpose: no official's name, so it reads true for every office.
const ROWS: { icon: ReactNode; heading: string; body: string }[] = [
  {
    icon: <ClipboardListIcon className="size-5" aria-hidden />,
    heading: 'What you’ll need to join',
    body: 'Your name, email, mobile number and street address, to confirm you live in the district.',
  },
  {
    icon: <MessageSquareIcon className="size-5" aria-hidden />,
    heading: 'What happens after you sign up',
    body: 'About once a month, your elected official will text you one short question about what matters most in your community. To stop, reply STOP to any text.',
  },
]

const Rows = ({ onDone }: { onDone: () => void }) => (
  <div className="flex flex-col gap-6" data-testid="join-how-it-works">
    {ROWS.map((row) => (
      <div key={row.heading} className="flex items-start gap-4">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-blue-100 text-link">
          {row.icon}
        </div>
        <div className="flex flex-col gap-1 pt-2">
          <h3 className="text-base font-semibold text-foreground">
            {row.heading}
          </h3>
          <p className="text-sm text-foreground">{row.body}</p>
        </div>
      </div>
    ))}
    <Button
      type="button"
      variant="outline"
      className="w-full"
      onClick={onDone}
      data-testid="join-how-it-works-done"
    >
      Got it
    </Button>
  </div>
)

// A quick look, so it is an overlay: a drawer on a phone, a dialog from
// 1024px. Closing it leaves the form exactly as the resident left it.
const HowItWorks = () => {
  const [open, setOpen] = useState(false)
  const isMobile = useIsMobile()
  const close = () => setOpen(false)

  return (
    <>
      <Button
        type="button"
        variant="link"
        className="self-start"
        onClick={() => setOpen(true)}
        data-testid="join-how-it-works-open"
      >
        {TITLE}
        <ChevronRightIcon className="size-4" aria-hidden />
      </Button>
      {isMobile ? (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent>
            <DrawerHandle size="sm" />
            <DrawerTitle className="sr-only">{TITLE}</DrawerTitle>
            <DrawerDescription className="sr-only">
              {DESCRIPTION}
            </DrawerDescription>
            <DrawerBody className="px-6 pt-2 pb-6">
              <Rows onDone={close} />
            </DrawerBody>
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogTitle className="sr-only">{TITLE}</DialogTitle>
            <DialogDescription className="sr-only">
              {DESCRIPTION}
            </DialogDescription>
            <Rows onDone={close} />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

export default HowItWorks
