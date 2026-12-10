'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useElectedOffice } from '@shared/hooks/useElectedOffice'
import DashboardLayout from '../../shared/DashboardLayout'
import { TextOptOutList } from '../../shared/textOptOutList/TextOptOutList'
import {
  TEXT_OPT_OUT_LIST_COPY,
  TEXT_OPT_OUT_LIST_HREF,
} from '../../shared/textOptOutList/textOptOutListCopy'

export const TextOptOutListPage = (): React.JSX.Element => {
  const router = useRouter()
  const { data: electedOffice } = useElectedOffice()

  // The list is a candidate's: an elected official has no Win texting.
  useEffect(() => {
    if (electedOffice) router.replace('/dashboard/chief-of-staff')
  }, [electedOffice, router])

  return (
    <DashboardLayout pathname={TEXT_OPT_OUT_LIST_HREF} hideMenu hideChatDock>
      <TextOptOutList
        surface="account_settings"
        backLabel={TEXT_OPT_OUT_LIST_COPY.backToAccount}
        onBack={() => router.push('/dashboard/account')}
      />
    </DashboardLayout>
  )
}
