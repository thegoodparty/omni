'use client'

import { Grid, Badge, Flex } from '@radix-ui/themes'
import { ProBadge } from '@/shared/components/ProBadge'
import { formatPhone } from '@/lib/utils/phone'
import { InfoCard } from './InfoCard'
import { DataRow } from './DataRow'
import { PublicProfileCard } from './PublicProfileCard'
import { ChangeEmailDialog } from './ChangeEmailDialog'
import { ProtectedContent } from '@/components/ProtectedContent'
import { PERMISSIONS } from '@/lib/permissions'
import { useUser } from '../context/UserContext'
import { UserRole } from '@/shared/gpApi'
import { stripeDashboardUrl } from '@/shared/util/stripeDashboard.util'

const HUBSPOT_PORTAL_ID = '21589597'
const HUBSPOT_CONTACT_URL = `https://app.hubspot.com/contacts/${HUBSPOT_PORTAL_ID}/record/0-1`
const AMPLITUDE_USERS_URL =
  'https://app.amplitude.com/analytics/goodparty/users'

interface UserSectionProps {
  isPro: boolean
  stripeLivemode?: boolean
}

export function UserSection({
  isPro,
  stripeLivemode = false,
}: UserSectionProps) {
  const {
    id,
    firstName,
    lastName,
    email,
    phone,
    zip,
    metaData,
    roles = [] as UserRole[],
  } = useUser()
  const { hubspotId, textNotifications, customerId } = metaData ?? {}

  return (
    <Grid columns={{ initial: '1', md: '2' }} gap="4">
      <InfoCard
        title="Personal Information"
        {...(isPro ? { action: <ProBadge /> } : {})}
      >
        <DataRow label="User ID">{id}</DataRow>
        <DataRow label="First Name">{firstName}</DataRow>
        <DataRow label="Last Name">{lastName}</DataRow>
        <DataRow label="Email">
          <Flex as="span" gap="3" align="center">
            {email}
            <ProtectedContent
              requiredPermission={PERMISSIONS.WRITE_USERS}
              hideWhenUnauthorized
            >
              <ChangeEmailDialog />
            </ProtectedContent>
          </Flex>
        </DataRow>
        <DataRow label="Phone">{formatPhone(phone)}</DataRow>
        <DataRow label="ZIP">{zip}</DataRow>
      </InfoCard>

      <InfoCard title="Metadata">
        <DataRow label="HubSpot ID">
          {hubspotId ? (
            <a
              href={`${HUBSPOT_CONTACT_URL}/${hubspotId}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {hubspotId}
            </a>
          ) : (
            'No HubSpot ID'
          )}
        </DataRow>
        <DataRow label="Stripe Customer">
          {customerId ? (
            <a
              href={stripeDashboardUrl(
                `customers/${customerId}`,
                stripeLivemode
              )}
              target="_blank"
              rel="noopener noreferrer"
            >
              {customerId}
            </a>
          ) : (
            'No Stripe customer'
          )}
        </DataRow>
        <DataRow label="Amplitude Link">
          <a
            href={`${AMPLITUDE_USERS_URL}?property=user_id&search=${id}&searchType=search`}
            target="_blank"
            rel="noopener noreferrer"
          >
            View in Amplitude
          </a>
        </DataRow>
        <DataRow label="Text Notifications">
          <Badge color={textNotifications ? 'green' : 'gray'} variant="soft">
            {textNotifications ? 'Enabled' : 'Disabled'}
          </Badge>
        </DataRow>
      </InfoCard>

      <InfoCard title="Roles">
        <Flex gap="2" wrap="wrap">
          {roles && roles.length > 0 ? (
            roles.map((role) => (
              <Badge key={role} color="blue" variant="soft">
                {role}
              </Badge>
            ))
          ) : (
            <Badge color="gray" variant="soft">
              No roles assigned
            </Badge>
          )}
        </Flex>
      </InfoCard>

      <PublicProfileCard />
    </Grid>
  )
}
