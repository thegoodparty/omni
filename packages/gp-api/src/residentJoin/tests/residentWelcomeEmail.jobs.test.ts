import { randomUUID } from 'crypto'
import { useTestService } from '@/test-service'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ManagedCivicPanelStatus } from '../../generated/prisma'
import { EmailService } from '@/email/email.service'
import { JobsService } from '@/jobs/jobs.service'
import { FeaturesService } from '@/features/services/features.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'

const service = useTestService({ jobs: true })

const pinFlag = () => {
  const spy = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(true)
  onTestFinished(() => spy.mockRestore())
}

const spyEmail = () => {
  const spy = vi
    .spyOn(service.app.get(EmailService), 'sendEmail')
    .mockResolvedValue({ status: 'queued', id: 'mailgun-id' })
  onTestFinished(() => spy.mockRestore())
  return spy
}

let seq = 0

// An office open to sign-up, with the caller seated on its panel and a phone
// they verified on the phone step.
const seedResident = async ({ phoneVerified = true } = {}) => {
  pinFlag()
  const slug = `eo-resident-welcome-${++seq}-${Date.now()}`
  const owner = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: `${slug}@example.com`,
      firstName: 'Carla',
      lastName: 'Reyes',
      avatar: 'https://assets.goodparty.org/test/carla.jpg',
    },
  })
  await service.prisma.organization.create({
    data: { slug, ownerId: owner.id, customPositionName: 'City Council' },
  })
  await service.prisma.electedOffice.create({
    data: { userId: owner.id, organizationSlug: slug },
  })
  const panel = await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      status: ManagedCivicPanelStatus.building,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  await service.prisma.civicPanelMembership.create({
    data: { civicPanelId: panel.id, userId: service.user.id },
  })
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: {
      firstName: 'Tom',
      email: `resident-${slug}@example.com`,
      phone: '+15555550100',
      phoneVerifiedAt: phoneVerified ? new Date() : null,
    },
  })
  return { slug, panelId: panel.id }
}

const saveAddress = (officeSlug: string) =>
  service.client.put('/v1/resident-join/profile', {
    officeSlug,
    addressLine1: '12 Elm St',
    city: 'Asheville',
    state: 'NC',
    zip: '28801',
    consentVersion: 'v1',
  })

const seatOf = (panelId: string) =>
  service.prisma.civicPanelMembership.findUniqueOrThrow({
    where: {
      civicPanelId_userId: { civicPanelId: panelId, userId: service.user.id },
    },
  })

describe('the resident thank-you email', () => {
  it('goes out once setup is done, in the official’s name', async () => {
    const send = spyEmail()
    const { slug, panelId } = await seedResident()

    expect((await saveAddress(slug)).status).toBe(200)
    await service.jobs.settle()

    expect(send).toHaveBeenCalledTimes(1)
    const [email] = send.mock.calls[0]!
    expect(email.to).toBe(`resident-${slug}@example.com`)
    expect(email.from).toBe(
      '"Carla Reyes via GoodParty.org" <noreply@goodparty.org>',
    )
    expect(email.subject).toBe('Thanks for joining, Tom')
    expect(email.message).toContain('Hi Tom,')
    expect(email.message).toContain(
      'About once a month, I’ll ask for your input on what matters to you',
    )
    expect(email.message).toContain('To leave, reply STOP to any text.')
    expect(email.message).toContain(`/join/${slug}?src=share`)
    expect(email.html).toContain('Share with a neighbor')
    expect(email.html).toContain(
      'Help me hear from more voices in our community',
    )
    expect(email.html).toContain('https://assets.goodparty.org/test/carla.jpg')
    expect((await seatOf(panelId)).welcomeEmailSentAt).not.toBeNull()
  })

  it('is not sent again when the address is saved again', async () => {
    const send = spyEmail()
    const { slug } = await seedResident()

    await saveAddress(slug)
    await service.jobs.settle()
    await saveAddress(slug)
    await service.jobs.settle()

    expect(send).toHaveBeenCalledTimes(1)
  })

  it('waits for a verified phone', async () => {
    const send = spyEmail()
    const { slug, panelId } = await seedResident({ phoneVerified: false })

    await saveAddress(slug)
    await service.jobs.settle()

    expect(send).not.toHaveBeenCalled()
    expect((await seatOf(panelId)).welcomeEmailSentAt).toBeNull()
  })

  // The town only flavours the sign-up copy, so a failed district read must
  // not close the office or hold the email.
  it('goes out when the district read fails', async () => {
    const send = spyEmail()
    const district = vi
      .spyOn(service.app.get(OrganizationsService), 'getDistrictForOrgSlug')
      .mockRejectedValue(new Error('District not found'))
    onTestFinished(() => district.mockRestore())
    const { slug, panelId } = await seedResident()

    expect((await saveAddress(slug)).status).toBe(200)
    await service.jobs.settle()

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0].message).toContain('Hi Tom,')
    expect((await seatOf(panelId)).welcomeEmailSentAt).not.toBeNull()
  })

  // A failed send never holds the resident: the address is saved, and the
  // job retries on its own until it dead-letters and pages.
  it('retries a failed send and never fails the address save', async () => {
    const send = spyEmail()
    send.mockRejectedValue(new Error('mailgun down'))
    const { slug, panelId } = await seedResident()

    expect((await saveAddress(slug)).status).toBe(200)
    const { deadLetters } = await service.jobs.settle({
      allowDeadLetters: true,
    })

    expect(deadLetters).toEqual([
      {
        name: 'residentWelcomeEmail',
        data: { civicPanelId: panelId, userId: service.user.id },
        error: 'mailgun down',
      },
    ])
    expect(send).toHaveBeenCalledTimes(5)
    expect((await seatOf(panelId)).welcomeEmailSentAt).toBeNull()
  })

  it('saves the address when the email cannot be queued', async () => {
    const queue = vi
      .spyOn(service.app.get(JobsService), 'send')
      .mockRejectedValue(new Error('queue down'))
    onTestFinished(() => queue.mockRestore())
    const { slug, panelId } = await seedResident()

    expect((await saveAddress(slug)).status).toBe(200)
    expect(queue).toHaveBeenCalledTimes(1)
    expect((await seatOf(panelId)).consentAcceptedAt).not.toBeNull()
  })
})
