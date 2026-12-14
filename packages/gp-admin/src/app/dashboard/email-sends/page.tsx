import { Metadata } from 'next'
import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Container, Heading, Text } from '@radix-ui/themes'
import { PERMISSIONS } from '@/lib/permissions'
import { getEmailSends, getPausedEmailSends } from './actions'
import { AllSendsTable } from './components/AllSendsTable'
import { AutoRefresh } from './components/AutoRefresh'
import { PausedSendsTable } from './components/PausedSendsTable'

export const metadata: Metadata = {
  title: 'Email sends | GP Admin',
  description: 'Email send status, and paused sends to resume or cancel',
}

export const dynamic = 'force-dynamic'

export default async function Page() {
  const { has, orgId } = await auth()
  if (!has?.({ permission: PERMISSIONS.READ_CAMPAIGNS }) || !orgId) {
    redirect('/dashboard/users')
  }

  const [{ items }, { items: sends }] = await Promise.all([
    getPausedEmailSends(),
    getEmailSends(),
  ])
  const canDecide = Boolean(has({ role: 'org:admin' }))

  return (
    <Container size="4">
      <Heading size="6" mb="1">
        Email sends
      </Heading>
      <Text color="gray" size="2" as="p" mb="4">
        Sends that are paused. Rates are Amazon SES&apos;s numbers since the
        send last resumed.
      </Text>
      <PausedSendsTable items={items} canDecide={canDecide} />
      <Heading size="4" mt="6" mb="1">
        All sends
      </Heading>
      <Text color="gray" size="2" as="p" mb="4">
        Every send from the last 30 days. Sent is live; Delivered comes from
        Amazon SES and can lag up to about 10 minutes. This page refreshes every
        30 seconds.
      </Text>
      <AllSendsTable items={sends} />
      <AutoRefresh seconds={30} />
    </Container>
  )
}
