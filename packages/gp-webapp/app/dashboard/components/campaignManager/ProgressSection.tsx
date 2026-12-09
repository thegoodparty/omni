'use client'
import { useCampaign } from '@shared/hooks/useCampaign'
import { useVoterContacts } from '@shared/hooks/useVoterContacts'
import { Card, IconButton, InfoIcon, Progress } from '@styleguide'
import { calculateVoterContactCounts } from '../voterGoalsHelpers'
import { numberFormatter } from 'helpers/numberHelper'
import { useState } from 'react'

import { CountsInfoModal } from './CountsInfoModal'
import { RecordVoterContactsModal } from './RecordVoterContactsModal'

export default function ProgressSection() {
  const [campaign] = useCampaign()
  const [modalOpen, setModalOpen] = useState(false)
  const [recordModalOpen, setRecordModalOpen] = useState(false)
  const p2vData = campaign?.raceTargetMetrics
  const toggleModalOpen = () => setModalOpen(!modalOpen)
  const toggleRecordModalOpen = () => setRecordModalOpen(!recordModalOpen)

  const [reportedVoterGoals] = useVoterContacts()
  const { needed, contacted } = calculateVoterContactCounts(
    p2vData,
    reportedVoterGoals,
  )
  const progress = needed > 0 ? Math.min((contacted / needed) * 100, 100) : 0
  return (
    <Card className="gap-0 p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b p-6">
        <div className="text-lg font-semibold font-opensans whitespace-nowrap">
          Campaign progress
        </div>
        <div
          className="text-sm text-primary cursor-pointer hover:underline font-opensans"
          onClick={toggleRecordModalOpen}
        >
          Record voter contacts
        </div>
      </div>
      <div className="flex flex-col gap-3 p-6">
        <Progress value={progress} className="w-full" />
        <div className="flex w-full flex-wrap justify-between items-center gap-x-4 gap-y-1 text-sm font-normal font-opensans">
          <div>{numberFormatter(contacted)} voters contacted</div>
          <div className="flex items-center gap-1">
            <div>{numberFormatter(needed)} voter contacts needed to win</div>
            <IconButton
              type="button"
              variant="ghost"
              size="xSmall"
              aria-label="How contacts needed is worked out"
              onClick={toggleModalOpen}
            >
              <InfoIcon aria-hidden />
            </IconButton>
          </div>
        </div>
      </div>
      <CountsInfoModal
        raceTargetMetrics={p2vData}
        open={modalOpen}
        setOpen={toggleModalOpen}
      />
      <RecordVoterContactsModal
        open={recordModalOpen}
        setOpen={setRecordModalOpen}
      />
    </Card>
  )
}
