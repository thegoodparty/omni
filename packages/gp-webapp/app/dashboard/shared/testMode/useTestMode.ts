'use client'

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { clientRequest } from 'gpApi/typed-request'
import { useSetOrganizationSlug } from '@shared/organization-picker'
import {
  clearElectionResultDismissed,
  clearElectionResultShown,
  clearElectionResultSnooze,
} from 'app/dashboard/election-result/dismissal'
import type {
  CreateTestOrganizationRequest,
  ApplyTestModeRequest,
  TestModeAccess,
  TestModeState,
} from '@goodparty_org/contracts'

export const TEST_MODE_QUERY_KEY = ['test-mode']
// Its own root key, so the TEST_MODE_QUERY_KEY prefix never refetches it.
export const TEST_MODE_ACCESS_QUERY_KEY = ['test-mode-access']

// gp-api answers this with TestModeGuard's own check, so it is false for an
// impersonation even when the account on screen is staff (ENG-11800).
export const useTestModeAccess = ({ enabled }: { enabled: boolean }) =>
  useQuery<TestModeAccess>({
    queryKey: TEST_MODE_ACCESS_QUERY_KEY,
    queryFn: async () => {
      const { data } = await clientRequest('GET /v1/test-mode/access', {})
      return data
    },
    enabled,
  })

export const useTestMode = ({ enabled = true }: { enabled?: boolean } = {}) => {
  const queryClient = useQueryClient()
  const router = useRouter()
  const setSelectedSlug = useSetOrganizationSlug()

  const query = useQuery<TestModeState>({
    queryKey: TEST_MODE_QUERY_KEY,
    queryFn: async () => {
      const { data } = await clientRequest('GET /v1/test-mode', {})
      return data
    },
    enabled,
  })

  const createMutation = useMutation({
    mutationFn: async (request: CreateTestOrganizationRequest) => {
      const { data } = await clientRequest(
        'POST /v1/test-mode/organizations',
        request,
      )
      return data
    },
    onSuccess: async (data, request) => {
      // Full invalidation — test-mode creates change both the org list and
      // eligibility, which the org-picker's setSelectedSlug deliberately
      // skips. A full invalidateQueries() covers both.
      await queryClient.invalidateQueries()
      const createdSlug = data.active?.slug
      if (createdSlug) {
        setSelectedSlug(createdSlug)
      }
      // A not-onboarded elected office lands on serve onboarding; every
      // other creation goes to post-auth-redirect.
      if (
        request.type === 'elected_office' &&
        request.onboarding === 'not_started'
      ) {
        router.push('/serve/onboarding')
      } else {
        router.push('/post-auth-redirect')
      }
    },
  })

  const applyMutation = useMutation({
    mutationFn: async (request: ApplyTestModeRequest) => {
      await clientRequest('POST /v1/test-mode/apply', request)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries()
      clearElectionResultDismissed()
      clearElectionResultSnooze()
      clearElectionResultShown()
      router.refresh()
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async (slug: string) => {
      await clientRequest('DELETE /v1/test-mode/organizations/:slug', { slug })
    },
    onSuccess: async (_data, deletedSlug) => {
      await queryClient.invalidateQueries()
      const orgs = query.data?.organizations ?? []
      const remaining = orgs.filter((o) => o.slug !== deletedSlug)
      const firstRemaining = remaining[0]
      if (firstRemaining) {
        setSelectedSlug(firstRemaining.slug)
      }
      router.push('/post-auth-redirect')
    },
  })

  return { query, createMutation, applyMutation, deleteMutation }
}
