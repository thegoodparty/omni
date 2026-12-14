'use client'
import { Button } from '@styleguide'
import Link from 'next/link'
import { ArrowRightIcon } from '@styleguide/components/ui/icons'

export default function GetStartedButton() {
  return (
    <div className="mt-12 w-full md:w-auto">
      <Button asChild size="large" className="w-full">
        <Link href="/polls/onboarding/loading-insights">
          Let&apos;s get started <ArrowRightIcon />
        </Link>
      </Button>
    </div>
  )
}
