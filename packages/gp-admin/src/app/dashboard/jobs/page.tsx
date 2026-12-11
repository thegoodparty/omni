import { Metadata } from 'next'
import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Callout, Container, Flex, Heading, Text } from '@radix-ui/themes'
import { HiInformationCircle } from 'react-icons/hi'
import { ROLES } from '@/lib/permissions'
import { listDispatchableJobs } from './actions'
import { DispatchJobCard } from './components/DispatchJobCard'

export const metadata: Metadata = {
  title: 'Jobs | GP Admin',
  description: 'Queue a job staff run by hand',
}

export const dynamic = 'force-dynamic'

export default async function Page() {
  const { has, orgId } = await auth()

  if (!has?.({ role: ROLES.ADMIN }) || !orgId) {
    redirect('/dashboard/users')
  }

  const jobs = await listDispatchableJobs()

  return (
    <Container size="4">
      <Heading size="6" mb="1">
        Jobs
      </Heading>
      <Text color="gray" size="2" as="p" mb="4">
        Jobs marked dispatchable in gp-api&apos;s registry. Queueing one skips
        whatever normally sends it, so the payload is the whole of what it does.
      </Text>

      <Callout.Root color="amber" mb="4">
        <Callout.Icon>
          <HiInformationCircle />
        </Callout.Icon>
        <Callout.Text>
          A job that touches many records queues one job each. Nothing here
          knows how many that is, so queue a narrow one first and read its log
          before queueing the rest.
        </Callout.Text>
      </Callout.Root>

      {jobs.length === 0 ? (
        <Text color="gray" size="3">
          No job is marked dispatchable right now.
        </Text>
      ) : (
        <Flex direction="column" gap="3">
          {jobs.map((job) => (
            <DispatchJobCard key={job.name} job={job} />
          ))}
        </Flex>
      )}
    </Container>
  )
}
