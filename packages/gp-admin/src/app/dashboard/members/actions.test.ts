import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  getOrganizationMembers,
  inviteMember,
  removeMember,
  updateMemberRole,
} from './actions'
import { PERMISSIONS, ROLES } from '@/lib/permissions'

// --- Clerk server auth ---
const mockHas = vi.fn()
const mockAuth = vi.fn()
const mockGetMembershipList = vi.fn()
const mockCreateInvitation = vi.fn()
const mockUpdateMembership = vi.fn()
const mockDeleteMembership = vi.fn()
vi.mock('@clerk/nextjs/server', () => ({
  auth: () => mockAuth(),
  clerkClient: () =>
    Promise.resolve({
      organizations: {
        getOrganizationMembershipList: (...args: unknown[]) =>
          mockGetMembershipList(...args),
        createOrganizationInvitation: (...args: unknown[]) =>
          mockCreateInvitation(...args),
        updateOrganizationMembership: (...args: unknown[]) =>
          mockUpdateMembership(...args),
        deleteOrganizationMembership: (...args: unknown[]) =>
          mockDeleteMembership(...args),
      },
    }),
}))

function makeAuthResult(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'user_admin_123',
    orgId: 'org_dev_123',
    orgRole: ROLES.ADMIN,
    has: mockHas,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockHas.mockReturnValue(true)
  mockAuth.mockReturnValue(makeAuthResult())
  mockGetMembershipList.mockResolvedValue({ data: [{ id: 'mem_1' }] })
  mockCreateInvitation.mockResolvedValue({ id: 'inv_1' })
  mockUpdateMembership.mockResolvedValue({})
  mockDeleteMembership.mockResolvedValue({})
})

const asNonAdmin = () =>
  mockAuth.mockReturnValue(makeAuthResult({ orgRole: ROLES.SALES }))

const targetHasRole = (role: string) =>
  mockGetMembershipList.mockResolvedValue({ data: [{ role }] })

describe('getOrganizationMembers', () => {
  it('fails closed when the caller lacks MANAGE_INVITES', async () => {
    mockHas.mockReturnValue(false)
    const result = await getOrganizationMembers()
    expect(result).toEqual({
      success: false,
      error: 'Unauthorized: Missing manage_invites permission',
      data: [],
    })
    // The roster must never be fetched for an unauthorized caller.
    expect(mockGetMembershipList).not.toHaveBeenCalled()
  })

  it('fails closed (not a TypeError) when unauthenticated', async () => {
    // Clerk auth() returns has: null for an unauthenticated session, so the
    // gate must use optional-call (has?.) to fail closed rather than throw.
    mockAuth.mockReturnValue(makeAuthResult({ has: null }))
    const result = await getOrganizationMembers()
    expect(result.success).toBe(false)
    expect(mockGetMembershipList).not.toHaveBeenCalled()
  })

  it('checks the MANAGE_INVITES permission', async () => {
    await getOrganizationMembers()
    expect(mockHas).toHaveBeenCalledWith({
      permission: PERMISSIONS.MANAGE_INVITES,
    })
  })

  it('returns the membership roster for an authorized caller', async () => {
    const result = await getOrganizationMembers()
    expect(result).toEqual({ success: true, data: [{ id: 'mem_1' }] })
  })
})

describe('inviteMember', () => {
  it('rejects a role that is not a known role', async () => {
    const result = await inviteMember('a@b.com', 'org:superuser')
    expect(result).toEqual({ success: false, error: 'Invalid role' })
    expect(mockCreateInvitation).not.toHaveBeenCalled()
  })

  it('stops a non-admin from inviting an admin', async () => {
    asNonAdmin()
    const result = await inviteMember('a@b.com', ROLES.ADMIN)
    expect(result.success).toBe(false)
    expect(mockCreateInvitation).not.toHaveBeenCalled()
  })

  it('lets a non-admin invite a non-admin role', async () => {
    asNonAdmin()
    const result = await inviteMember('a@b.com', ROLES.SALES)
    expect(result).toEqual({ success: true, data: { invitationId: 'inv_1' } })
  })

  it('lets an admin invite an admin', async () => {
    const result = await inviteMember('a@b.com', ROLES.ADMIN)
    expect(result.success).toBe(true)
    expect(mockCreateInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ role: ROLES.ADMIN })
    )
  })
})

describe('updateMemberRole', () => {
  it('rejects a role that is not a known role', async () => {
    const result = await updateMemberRole('user_2', 'org:superuser')
    expect(result).toEqual({ success: false, error: 'Invalid role' })
    expect(mockUpdateMembership).not.toHaveBeenCalled()
  })

  it('stops a non-admin from promoting someone to admin', async () => {
    asNonAdmin()
    const result = await updateMemberRole('user_2', ROLES.ADMIN)
    expect(result.success).toBe(false)
    expect(mockUpdateMembership).not.toHaveBeenCalled()
  })

  it('stops a non-admin from changing their own role', async () => {
    asNonAdmin()
    const result = await updateMemberRole('user_admin_123', ROLES.SALES)
    expect(result.success).toBe(false)
    expect(mockUpdateMembership).not.toHaveBeenCalled()
  })

  it('stops a non-admin from demoting an admin', async () => {
    asNonAdmin()
    targetHasRole(ROLES.ADMIN)
    const result = await updateMemberRole('user_2', ROLES.READ_ONLY)
    expect(result.success).toBe(false)
    expect(mockUpdateMembership).not.toHaveBeenCalled()
  })

  it('lets a non-admin change a non-admin member', async () => {
    asNonAdmin()
    targetHasRole(ROLES.READ_ONLY)
    const result = await updateMemberRole('user_2', ROLES.SALES)
    expect(result).toEqual({ success: true })
    expect(mockUpdateMembership).toHaveBeenCalledWith({
      organizationId: 'org_dev_123',
      userId: 'user_2',
      role: ROLES.SALES,
    })
  })

  it('lets an admin promote to admin and change an admin', async () => {
    targetHasRole(ROLES.ADMIN)
    expect(await updateMemberRole('user_2', ROLES.ADMIN)).toEqual({
      success: true,
    })
    expect(await updateMemberRole('user_2', ROLES.SALES)).toEqual({
      success: true,
    })
  })
})

describe('removeMember', () => {
  it('stops a non-admin from removing an admin', async () => {
    asNonAdmin()
    targetHasRole(ROLES.ADMIN)
    const result = await removeMember('user_2')
    expect(result.success).toBe(false)
    expect(mockDeleteMembership).not.toHaveBeenCalled()
  })

  it('lets a non-admin remove a non-admin member', async () => {
    asNonAdmin()
    targetHasRole(ROLES.SALES)
    const result = await removeMember('user_2')
    expect(result).toEqual({ success: true })
  })

  it('lets an admin remove an admin', async () => {
    targetHasRole(ROLES.ADMIN)
    const result = await removeMember('user_2')
    expect(result).toEqual({ success: true })
    expect(mockDeleteMembership).toHaveBeenCalledWith({
      organizationId: 'org_dev_123',
      userId: 'user_2',
    })
  })
})
