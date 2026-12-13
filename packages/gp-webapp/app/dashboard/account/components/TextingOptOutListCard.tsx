import Link from 'next/link'
import { Button, Card } from '@styleguide'
import {
  TEXT_OPT_OUT_LIST_COPY as COPY,
  TEXT_OPT_OUT_LIST_HREF,
} from '../../shared/textOptOutList/textOptOutListCopy'

export const TextingOptOutListCard = (): React.JSX.Element => (
  <Card className="w-full max-w-[640px] gap-4 p-6">
    <h2 className="m-0 text-sm font-semibold text-foreground">
      {COPY.card.title}
    </h2>
    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
      <p className="m-0 text-sm text-muted-foreground">{COPY.caption}</p>
      <Button asChild variant="outline" className="shrink-0">
        <Link href={TEXT_OPT_OUT_LIST_HREF}>{COPY.card.action}</Link>
      </Button>
    </div>
  </Card>
)
