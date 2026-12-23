import * as React from 'react'

import { cn } from '@styleguide/lib/utils'

const TABLE_DENSITY = {
  default: '',
  compact:
    '[&_th]:text-muted-foreground [&_td]:h-11 [&_th:first-child]:!pl-4 [&_td:first-child]:!pl-4 [&_th:last-child]:!pr-4 [&_td:last-child]:!pr-4',
} as const

type TableProps = React.ComponentProps<'table'> & {
  density?: keyof typeof TABLE_DENSITY
}

/**
 * Pair it with Pagination when the server returns one page at a time.
 * OutreachHistoryTable does this.
 *
 * Row actions: a row's own actions go in a last column with a screen-reader
 * "Actions" header, as a ghost small IconButton with MoreHorizontalIcon, an
 * aria-label naming the row and a Tooltip, opening a DropdownMenu aligned to
 * the end. On the mobile card list the same button sits beside the status.
 * The Team page and the outreach history are the reference.
 *
 * `density="compact"` gives 44px rows, muted header labels and 16px edges, as
 * the outreach history, upload history and import tables use. A secondary
 * column (a date, a file, a count) is `TableCell tone="muted"`; the row's name
 * stays plain. Don't restyle cells or the table through `className`.
 *
 * @summary Use for a table where you control the rows, sorting and paging, such
 * as server-paged data. For built-in sort, filter and paging, use DataTable.
 */
function Table({ className, density = 'default', ...props }: TableProps) {
  return (
    <div
      data-slot="table-container"
      className="relative w-full overflow-x-auto"
    >
      <table
        data-slot="table"
        data-density={density}
        className={cn(
          'w-full caption-bottom text-sm',
          TABLE_DENSITY[density],
          className,
        )}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <thead
      data-slot="table-header"
      className={cn('[&_tr]:border-b', className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        'bg-muted/50 border-t font-medium [&>tr]:last:border-b-0',
        className,
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'hover:bg-muted/50 data-[state=selected]:bg-muted border-b transition-colors',
        className,
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'text-foreground h-11 px-2 first:!pl-3 last:!pr-3 text-left align-middle font-normal text-sm whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      {...props}
    />
  )
}

type TableCellProps = React.ComponentProps<'td'> & {
  tone?: 'default' | 'muted'
}

function TableCell({ className, tone = 'default', ...props }: TableCellProps) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        'h-14 p-2 first:!pl-3 last:!pr-3 align-middle whitespace-nowrap font-normal text-sm [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        tone === 'muted' && 'text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('text-muted-foreground mt-4 text-sm', className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
