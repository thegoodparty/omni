import Link from 'next/link'
import { Badge, Flex, Table, Text } from '@radix-ui/themes'
import { USER_PLAN, type UserPlan } from '@goodparty_org/contracts'
import { formatPhone } from '@/lib/utils/phone'
import { PLAN_LABELS, USER_TYPE_LABELS, User } from '../types'

const PLAN_COLORS: Record<
  Exclude<UserPlan, typeof USER_PLAN.NOT_PRO>,
  'teal' | 'purple' | 'amber'
> = {
  [USER_PLAN.NEW_PRO]: 'teal',
  [USER_PLAN.TEAM]: 'purple',
  [USER_PLAN.LEGACY_PRO]: 'amber',
}

function PlanCell({ plan }: { plan: UserPlan }) {
  if (plan === USER_PLAN.NOT_PRO) {
    return <Text color="gray">{PLAN_LABELS[plan]}</Text>
  }
  return <Badge color={PLAN_COLORS[plan]}>{PLAN_LABELS[plan]}</Badge>
}

interface UserListProps {
  users: User[]
}

export function UserList({ users }: UserListProps) {
  if (users.length === 0) {
    return (
      <Text color="gray" size="3">
        No users found matching your search criteria.
      </Text>
    )
  }

  return (
    <Table.Root>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>User ID</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Email</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Phone</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Plan</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>User type</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {users.map((user) => (
          <Table.Row key={user.id}>
            <Table.Cell>{user.id}</Table.Cell>
            <Table.Cell>
              <Link
                href={`/dashboard/users/${user.id}`}
                className="text-[var(--accent-11)] hover:underline"
              >
                {user.firstName} {user.lastName}
              </Link>
            </Table.Cell>
            <Table.Cell>{user.email}</Table.Cell>
            <Table.Cell>{formatPhone(user.phone)}</Table.Cell>
            <Table.Cell>
              <PlanCell plan={user.plan} />
            </Table.Cell>
            <Table.Cell>
              <Flex gap="1" wrap="wrap">
                {user.userTypes.map((type) => (
                  <Badge key={type} color="gray" variant="soft">
                    {USER_TYPE_LABELS[type]}
                  </Badge>
                ))}
              </Flex>
            </Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Root>
  )
}
