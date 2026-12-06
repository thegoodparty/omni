// The design, drawn with the real styleguide components. Copy to <work>/flow.tsx and
// replace every sample. One file draws the phone and the desktop: lg: and
// useIsMobile switch at the frame's width, as in the product.
//
// Import only from react, gp-flow and the styleguide (@styleguide/components/ui/<name>).
// Icons from @styleguide/components/ui/icons, the logo is GoodPartyOrgLogo. Never a raw
// <button>, <input>, <select>, <textarea>, <svg> or <img>; a link is Button asChild.
//
// Markers, read by lint.mjs and shown in Show how it's built:
//   data-source="<path>:<line>"  markup copied from a product screen, classes as they are
//   data-gap="<what>; proposes <component>"  drawn by hand because nothing does the job;
//                                list it under New components and gaps in design.md
//   data-content-source="<path>:<line>"  content a person sends (an email), drawn in its
//                                own colors and sizes from that line
// A state of one screen: keep the choice in useFlowState(key, default) and start the
// state with values: { key: ... }, as office-empty does below.
import { Button } from '@styleguide/components/ui/button'
import { Input } from '@styleguide/components/ui/input'
import { Label } from '@styleguide/components/ui/label'
import { useFlowState } from 'gp-flow'
import type { Affected, Paths, Screens, States, Steps } from 'gp-flow'

export const product = 'win'

// The flow in order: where the user comes from first, where they land last.
export const steps: Steps = [
  { key: 'entry', label: 'Outreach page' },
  { key: 'office', label: 'Which office' },
  { key: 'done', label: 'Back on Outreach' },
]

const Footer = ({
  back,
  next,
  label,
}: {
  back: string
  next: string
  label: string
}) => (
  <div
    className="shrink-0 border-t border-border bg-background px-6 py-4"
    data-source="packages/gp-webapp/app/dashboard/outreach/v2/OutreachSheet.tsx:186"
  >
    <div className="mx-auto flex w-full max-w-[608px] flex-row-reverse items-center justify-between gap-3">
      <Button
        size="large"
        className="min-w-0 flex-1 lg:min-w-[240px] lg:flex-none"
        data-go={next}
      >
        {label}
      </Button>
      <Button
        size="large"
        variant="ghost"
        className="shrink-0 lg:min-w-[140px]"
        data-go={back}
      >
        Back
      </Button>
    </div>
  </div>
)

export const screens: Screens = {
  // Copy the real page from its source, never a gray block.
  entry: () => (
    <div className="p-6">
      <Button size="large" data-go="office">
        The button that starts the flow
      </Button>
    </div>
  ),
  // A full-screen flow step: the body scrolls, the footer stays at the bottom.
  office: () => <Office />,
  done: () => <div className="p-6">Where the user lands.</div>,
}

const Office = () => {
  const [office] = useFlowState('office', 'City council, Maplewood')
  return (
    <div className="flex h-dvh flex-col">
      <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
        <h3 className="text-2xl font-semibold">
          Which office did you win, Carla?
        </h3>
        <div className="space-y-2">
          <Label htmlFor="office">Office</Label>
          <Input id="office" defaultValue={office} aria-invalid={!office} />
        </div>
      </div>
      <Footer back="entry" next="done" label="Confirm office" />
    </div>
  )
}

// What clicking can't reach: empty, loading, error, validation, edge data, no access,
// success and cancel. of names the step it belongs to.
export const states: States = {
  'office-empty': {
    label: 'Office left empty',
    of: 'office',
    screen: () => <Office />,
    values: { office: '' },
  },
}

// Other places whose look changes because of this design.
export const affected: Affected = {}

// Every way through the flow from entry. shoot.mjs walks each one.
export const paths: Paths = {
  'Happy path': ['office', 'done'],
}
