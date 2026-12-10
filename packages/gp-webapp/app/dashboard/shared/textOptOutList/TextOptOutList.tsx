import { useCallback, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TextOptOutPerson } from '@goodparty_org/contracts'
import {
  Alert,
  AlertAction,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Button,
  Card,
  EmptyState,
  Label,
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  Skeleton,
  cn,
} from '@styleguide'
import { ArrowLeftIcon, CircleAlertIcon } from '@styleguide/components/ui/icons'
import { clientRequest } from 'gpApi/typed-request'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { useOrganization } from '@shared/organization-picker'
import { ContactTypeahead } from '../../contacts/crm/ContactTypeahead'
import { formatPersonName } from '../../contacts/crm/person/PersonOverlay'
import type { Person } from '../../contacts/crm/shared/contacts-types'
import { TEXT_OPT_OUT_LIST_COPY as COPY } from './textOptOutListCopy'

const PAGE_SIZE = 10
// Page links shown at once; a long list pages through a window of them.
const PAGE_LINKS = 5
const SEARCH_INPUT_ID = 'text-opt-out-search'
const LIST_LABEL_ID = 'text-opt-out-list-label'

export const TEXT_OPT_OUTS_QUERY_KEY = 'text-opt-outs'

const rowName = (person: TextOptOutPerson) =>
  [person.firstName, person.lastName]
    .filter(Boolean)
    .map((n) => n!.trim())
    .join(' ') || COPY.unnamed

const pageWindow = (page: number, pageCount: number) => {
  const start = Math.max(
    1,
    Math.min(page - Math.floor(PAGE_LINKS / 2), pageCount - PAGE_LINKS + 1),
  )
  const end = Math.min(pageCount, start + PAGE_LINKS - 1)
  return Array.from({ length: end - start + 1 }, (_, i) => start + i)
}

const ListSkeleton = () => (
  <Card className="gap-0 overflow-hidden p-0" aria-busy="true">
    <ol className="divide-y divide-border">
      {Array.from({ length: PAGE_SIZE }, (_, i) => (
        <li key={i} className="flex flex-col gap-0.5 px-4 py-3.5">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-4 w-56" />
        </li>
      ))}
    </ol>
  </Card>
)

export type TextOptOutListSurface = 'sms_audience' | 'account_settings'

interface TextOptOutListProps {
  surface: TextOptOutListSurface
  backLabel: string
  onBack: () => void
  // Called after someone is added, so a host can drop anything it built
  // from the list as it was.
  onAdded?: () => void
}

export const TextOptOutList = ({
  surface,
  backLabel,
  onBack,
  onAdded,
}: TextOptOutListProps): React.JSX.Element => {
  const orgSlug = useOrganization()?.slug
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [picked, setPicked] = useState<Person | null>(null)
  const [failedAdd, setFailedAdd] = useState<Person | null>(null)
  const [resultIds, setResultIds] = useState<string[]>([])

  const listQuery = useQuery({
    queryKey: [TEXT_OPT_OUTS_QUERY_KEY, orgSlug, 'page', page],
    queryFn: () =>
      clientRequest('GET /v1/contacts/opt-outs', {
        page,
        resultsPerPage: PAGE_SIZE,
      }).then((res) => res.data),
  })

  const listedQuery = useQuery({
    queryKey: [TEXT_OPT_OUTS_QUERY_KEY, orgSlug, 'ids', resultIds],
    queryFn: () =>
      clientRequest('GET /v1/contacts/opt-outs', {
        personIds: resultIds.join(','),
        resultsPerPage: resultIds.length,
      }).then((res) => new Set(res.data.people.map((p) => p.personId))),
    enabled: resultIds.length > 0,
  })
  const listedIds = listedQuery.data

  const handleResults = useCallback((people: Person[]) => {
    const ids = people.map((p) => p.id)
    setResultIds((current) =>
      current.join(',') === ids.join(',') ? current : ids,
    )
  }, [])

  const disabledReason = useCallback(
    (person: Person) => (listedIds?.has(person.id) ? COPY.alreadyListed : null),
    [listedIds],
  )

  const addMutation = useMutation({
    mutationFn: (person: Person) =>
      clientRequest('POST /v1/contacts/:personId/interactions', {
        personId: person.id,
        channel: 'text',
        outcome: 'opted_out',
        note: undefined,
      }),
    onSuccess: async () => {
      trackEvent(EVENTS.Outreach.OptOutListUserAdded, {
        surface,
        product: 'win',
      })
      setPicked(null)
      setFailedAdd(null)
      setPage(1)
      onAdded?.()
      await queryClient.invalidateQueries({
        queryKey: [TEXT_OPT_OUTS_QUERY_KEY],
      })
    },
    onError: (_error, person) => {
      setPicked(null)
      setFailedAdd(person)
    },
  })

  const total = listQuery.data?.total ?? 0
  const pageCount = Math.ceil(total / PAGE_SIZE)
  const pickedName = picked ? formatPersonName(picked) : ''

  return (
    <div className="mx-auto flex w-full max-w-180 flex-col gap-6 px-4 pt-6 pb-32 lg:px-6 lg:pt-10">
      <div className="flex flex-col items-start gap-2">
        <Button
          variant="ghost"
          size="small"
          aria-label={backLabel}
          onClick={onBack}
        >
          <ArrowLeftIcon className="size-4" aria-hidden />
          {COPY.back}
        </Button>
        <h1 className="m-0 text-base font-semibold text-foreground">
          {COPY.title}
        </h1>
        <p className="m-0 text-sm text-foreground">{COPY.caption}</p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={SEARCH_INPUT_ID}>{COPY.searchLabel}</Label>
        <ContactTypeahead
          id={SEARCH_INPUT_ID}
          onSelect={setPicked}
          disabledReason={disabledReason}
          onResults={handleResults}
          trackSearch={false}
        />
      </div>

      {failedAdd && (
        <Alert variant="destructive" icon={<CircleAlertIcon />}>
          <AlertTitle>{COPY.addFailed(formatPersonName(failedAdd))}</AlertTitle>
          <AlertAction>
            <Button
              variant="alertOutline"
              size="small"
              onClick={() => addMutation.mutate(failedAdd)}
            >
              {COPY.tryAgain}
            </Button>
          </AlertAction>
        </Alert>
      )}

      {listQuery.isError ? (
        <Alert variant="destructive" icon={<CircleAlertIcon />}>
          <AlertTitle>{COPY.loadFailed}</AlertTitle>
          <AlertAction>
            <Button
              variant="alertOutline"
              size="small"
              onClick={() => void listQuery.refetch()}
            >
              {COPY.tryAgain}
            </Button>
          </AlertAction>
        </Alert>
      ) : listQuery.isPending ? (
        <div className="flex flex-col gap-2">
          <Label id={LIST_LABEL_ID}>{COPY.listLabel}</Label>
          <ListSkeleton />
        </div>
      ) : total === 0 ? (
        <EmptyState title={COPY.emptyTitle} message={COPY.emptyMessage} />
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <Label id={LIST_LABEL_ID}>{COPY.listLabel}</Label>
            <Card className="gap-0 overflow-hidden p-0">
              <ol
                className="divide-y divide-border"
                aria-labelledby={LIST_LABEL_ID}
              >
                {listQuery.data.people.map((person) => (
                  <li
                    key={person.personId}
                    className="flex flex-col gap-0.5 px-4 py-3.5"
                  >
                    <span className="text-base font-medium text-foreground">
                      {rowName(person)}
                    </span>
                    <span className="text-xs break-words text-muted-foreground">
                      {person.cellPhone || COPY.noPhone}
                    </span>
                  </li>
                ))}
              </ol>
            </Card>
          </div>
          {pageCount > 1 && (
            <Pagination>
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious
                    href="#"
                    className={cn(
                      page === 1 && 'pointer-events-none opacity-50',
                    )}
                    onClick={(e) => {
                      e.preventDefault()
                      if (page > 1) setPage(page - 1)
                    }}
                  />
                </PaginationItem>
                {pageWindow(page, pageCount).map((n) => (
                  <PaginationItem key={n}>
                    <PaginationLink
                      href="#"
                      isActive={n === page}
                      onClick={(e) => {
                        e.preventDefault()
                        setPage(n)
                      }}
                    >
                      {n}
                    </PaginationLink>
                  </PaginationItem>
                ))}
                <PaginationItem>
                  <PaginationNext
                    href="#"
                    className={cn(
                      page === pageCount && 'pointer-events-none opacity-50',
                    )}
                    onClick={(e) => {
                      e.preventDefault()
                      if (page < pageCount) setPage(page + 1)
                    }}
                  />
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          )}
        </>
      )}

      <AlertDialog
        open={picked !== null}
        onOpenChange={(open) => {
          if (!open && !addMutation.isPending) setPicked(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{COPY.confirmTitle(pickedName)}</AlertDialogTitle>
            <AlertDialogDescription>
              {COPY.confirmBody(pickedName)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={addMutation.isPending}>
              {COPY.cancel}
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                loading={addMutation.isPending}
                onClick={(e) => {
                  e.preventDefault()
                  if (picked) addMutation.mutate(picked)
                }}
              >
                {COPY.confirmAction}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
