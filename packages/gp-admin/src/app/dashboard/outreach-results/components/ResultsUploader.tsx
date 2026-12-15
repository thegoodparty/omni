'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  DataList,
  Flex,
  Heading,
  Text,
} from '@radix-ui/themes'
import type {
  OutreachResultsParseReport,
  ResultsInboxKind,
} from '@goodparty_org/contracts'
import { useToast } from '@/components/Toast'
import { commitResultsUpload, dryRunResultsUpload } from '../actions'
import {
  checkResultsFile,
  TOO_LARGE_MESSAGE,
  uploadBlocker,
} from '../lib/checkResultsFile'
import { ACCEPTED_HEADERS, type ParsedResultsCsv } from '../lib/parseResultsCsv'
import { describeReport } from '../lib/resultsUpload'
import { MAX_RESULTS_FILE_BYTES } from '../types'

interface ResultsUploaderProps {
  kind: ResultsInboxKind
  id: string
  /** What the operator is about to write results against, for the confirm copy. */
  sendLabel: string
}

type Phase = 'idle' | 'parsed' | 'reported' | 'committed'

const SKIPPED_SHOWN = 5

export function ResultsUploader({ kind, id, sendLabel }: ResultsUploaderProps) {
  const router = useRouter()
  const { showToast } = useToast()
  const inputRef = useRef<HTMLInputElement>(null)
  // Reading a file is async and the input stays enabled while it runs, so
  // picking A then B quickly leaves two reads in flight. Each read claims a
  // number and drops itself if a newer one has started, otherwise whichever
  // finishes last wins and the page can show B's name over A's bytes.
  const readIdRef = useRef(0)

  const [phase, setPhase] = useState<Phase>('idle')
  const [busy, setBusy] = useState(false)
  const [fileName, setFileName] = useState('')
  const [csv, setCsv] = useState('')
  const [parsed, setParsed] = useState<ParsedResultsCsv | null>(null)
  const [report, setReport] = useState<OutreachResultsParseReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [final, setFinal] = useState(false)

  const reset = () => {
    // Also abandons any read still in flight.
    readIdRef.current += 1
    setPhase('idle')
    setFileName('')
    setCsv('')
    setParsed(null)
    setReport(null)
    setError(null)
    setFinal(false)
    if (inputRef.current) inputRef.current.value = ''
  }

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    const readId = (readIdRef.current += 1)
    setReport(null)
    setError(null)
    setPhase('idle')
    setFinal(false)

    // Checked before reading as well as inside checkResultsFile, so a file
    // far too large is never pulled into memory to be rejected.
    if (file.size > MAX_RESULTS_FILE_BYTES) {
      setFileName(file.name)
      setCsv('')
      setParsed({ ok: false, error: TOO_LARGE_MESSAGE })
      return
    }

    const text = await file.text()
    // A newer file was picked while this one was being read. Drop it.
    if (readId !== readIdRef.current) return

    const result = checkResultsFile({ fileName: file.name, csv: text })
    setFileName(file.name)
    setCsv(text)
    setParsed(result)
    if (uploadBlocker(result) === null) setPhase('parsed')
  }

  async function handleDryRun() {
    setBusy(true)
    setError(null)
    try {
      const next = await dryRunResultsUpload({ kind, id, fileName, csv })
      setReport(next)
      setPhase('reported')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check the file')
    } finally {
      setBusy(false)
    }
  }

  async function handleCommit() {
    setBusy(true)
    setError(null)
    try {
      const next = await commitResultsUpload({
        kind,
        id,
        fileName,
        csv,
        final: kind === 'sms' && final,
      })
      setReport(next)
      setPhase('committed')
      showToast(`Results saved — ${describeReport(next)}`)
      router.refresh()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save the results'
      )
    } finally {
      setBusy(false)
    }
  }

  const blocker = parsed?.ok ? uploadBlocker(parsed) : null

  return (
    <Card>
      <Heading size="3" mb="1">
        Upload the results file
      </Heading>
      <Text size="2" color="gray" as="p">
        The CSV fulfilment produced, as it came out of the texting tool. Needs a
        phone column ({ACCEPTED_HEADERS.phone}), a message column (
        {ACCEPTED_HEADERS.content}) and a direction column (
        {ACCEPTED_HEADERS.sendDirection}) — only inbound rows are counted as
        replies. A timestamp column ({ACCEPTED_HEADERS.receivedAt}) is used if
        it is there.
      </Text>

      {/* The native control renders as a small grey chip that reads as text
          rather than the primary action on the page — staff could not find
          it. The input stays in the DOM (it is what actually opens the
          picker and carries the accessible name) but is visually hidden
          behind a real button. */}
      <Box mt="3">
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          onChange={handleFile}
          disabled={busy}
          aria-label="Results CSV"
          style={{
            position: 'absolute',
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: 'hidden',
            clip: 'rect(0 0 0 0)',
            whiteSpace: 'nowrap',
            border: 0,
          }}
        />
        {/* No filename beside the button: the report below already has a
            File row, and repeating it made the same name appear twice. */}
        <Button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {fileName ? 'Choose a different file' : 'Choose results CSV'}
        </Button>
      </Box>

      {parsed && !parsed.ok && (
        <Callout.Root color="red" mt="3">
          <Callout.Text>{parsed.error}</Callout.Text>
        </Callout.Root>
      )}

      {parsed?.ok && (
        <Box mt="3">
          <DataList.Root size="2">
            <DataList.Item>
              <DataList.Label>File</DataList.Label>
              <DataList.Value>{fileName}</DataList.Value>
            </DataList.Item>
            <DataList.Item>
              <DataList.Label>Rows read</DataList.Label>
              <DataList.Value>
                {parsed.rows.length.toLocaleString()} of{' '}
                {parsed.dataRows.toLocaleString()}
              </DataList.Value>
            </DataList.Item>
            <DataList.Item>
              <DataList.Label>Columns</DataList.Label>
              <DataList.Value>
                <Flex direction="column">
                  <Text size="2">phone ← {parsed.columns.phone}</Text>
                  <Text size="2">message ← {parsed.columns.content}</Text>
                  <Text size="2">
                    received ←{' '}
                    {parsed.columns.receivedAt ??
                      'not in this file, defaults to upload time'}
                  </Text>
                </Flex>
              </DataList.Value>
            </DataList.Item>
          </DataList.Root>

          {/* Informational, not amber: the export is a message log, so the
              official's own outbound rows are expected and are the bulk of
              the file. Saying "could not be read" about them made a correct
              file look broken. */}
          {parsed.outboundRows > 0 && (
            <Callout.Root color="gray" mt="3">
              <Callout.Text>
                {parsed.outboundRows.toLocaleString()} outbound row
                {parsed.outboundRows === 1 ? '' : 's'} skipped — that is the
                official&apos;s own message to each recipient, not a reply.
              </Callout.Text>
            </Callout.Root>
          )}

          {parsed.skipped.length > 0 && (
            <Callout.Root color="amber" mt="3">
              <Callout.Text>
                {parsed.skipped.length.toLocaleString()} row
                {parsed.skipped.length === 1 ? '' : 's'} could not be read and
                will not be uploaded:{' '}
                {parsed.skipped
                  .slice(0, SKIPPED_SHOWN)
                  .map((row) => `line ${row.line} (${row.reason})`)
                  .join(', ')}
                {parsed.skipped.length > SKIPPED_SHOWN ? ', …' : ''}
              </Callout.Text>
            </Callout.Root>
          )}

          {blocker && (
            <Callout.Root color="red" mt="3">
              <Callout.Text>{blocker}</Callout.Text>
            </Callout.Root>
          )}
        </Box>
      )}

      {report && (
        <Callout.Root
          color={
            phase === 'committed'
              ? 'green'
              : // null for a poll: nothing was matched here because the file
                // was forwarded to the analysis pipeline rather than ingested,
                // so there is no "matched nobody" to warn about.
                (report.unmatched ?? 0) > 0
                ? 'amber'
                : 'blue'
          }
          mt="3"
        >
          <Callout.Text>
            <strong>{describeReport(report)}</strong>
            {phase === 'committed' ? (
              <> — saved to {sendLabel}.</>
            ) : (report.unmatched ?? 0) > 0 ? (
              <>
                {' '}
                — {(report.unmatched ?? 0).toLocaleString()} of these replies
                came from a number that was not on this send. They will not be
                attributed to anyone. Check you have the right file before
                saving.
              </>
            ) : (
              <> — nothing has been saved yet.</>
            )}
          </Callout.Text>
        </Callout.Root>
      )}

      {error && (
        <Callout.Root color="red" mt="3">
          <Callout.Text>{error}</Callout.Text>
        </Callout.Root>
      )}

      {/* Only a text send: a poll's results arrive in one file and tell
          the official through its own analysis. */}
      {phase === 'reported' && kind === 'sms' && (
        <Text as="label" size="2" mt="3" style={{ display: 'block' }}>
          <Flex gap="2" align="center">
            <Checkbox
              checked={final}
              onCheckedChange={(checked) => setFinal(checked === true)}
              disabled={busy}
            />
            This is the last file for this send. The official gets an email and
            a text that their results are in.
          </Flex>
        </Text>
      )}

      <Flex gap="3" mt="4" align="center">
        {phase === 'parsed' && parsed?.ok && blocker === null && (
          <Button onClick={handleDryRun} disabled={busy} loading={busy}>
            Check this file against the send
          </Button>
        )}
        {phase === 'reported' && (
          <>
            <Button
              color="green"
              onClick={handleCommit}
              disabled={busy}
              loading={busy}
            >
              Save {report?.rowsParsed.toLocaleString() ?? 0} rows to this send
            </Button>
            <Button variant="soft" color="gray" onClick={reset} disabled={busy}>
              Use a different file
            </Button>
          </>
        )}
        {phase === 'committed' && (
          <>
            <Badge color="green" size="2">
              Results saved
            </Badge>
            <Button variant="soft" color="gray" onClick={reset}>
              Upload another file
            </Button>
          </>
        )}
      </Flex>
    </Card>
  )
}
