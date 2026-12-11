'use client'

import { useState } from 'react'
import {
  Box,
  Button,
  Card,
  Code,
  Flex,
  Grid,
  Select,
  Text,
  TextField,
} from '@radix-ui/themes'
import type { DispatchableJob } from '@goodparty_org/contracts'
import { useToast } from '@/components/Toast'
import { describeActionFailure } from '@/shared/util/actionFailure.util'
import { dispatchJob } from '../actions'
import { jobFields, jobPayload, type FormValues } from '../schemaForm'

interface DispatchJobCardProps {
  job: DispatchableJob
}

export function DispatchJobCard({ job }: DispatchJobCardProps) {
  const { showToast } = useToast()
  const fields = jobFields(job.inputSchema)
  const [values, setValues] = useState<FormValues>({})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [queuedId, setQueuedId] = useState<string | null>(null)

  const set = (name: string, value: string) =>
    setValues((current) => ({ ...current, [name]: value }))

  const handleDispatch = async () => {
    const { data, missing } = jobPayload(fields, values)
    if (missing.length > 0) {
      setFailure(`Fill in ${missing.join(', ')}.`)
      return
    }
    setBusy(true)
    setFailure(null)
    setQueuedId(null)
    const result = await dispatchJob(job.name, data).catch((error) => ({
      jobId: '',
      error: describeActionFailure(error, 'Failed to queue the job'),
    }))
    setBusy(false)
    if (result.error) {
      setFailure(result.error)
      return
    }
    setQueuedId(result.jobId)
    showToast(`Queued ${job.name}`)
  }

  return (
    <Card size="2">
      <Flex direction="column" gap="3">
        <Box>
          <Text as="p" size="3" weight="bold">
            <Code variant="ghost">{job.name}</Code>
          </Text>
        </Box>

        {fields.length === 0 ? (
          <Text size="2" color="gray">
            This job takes no payload. Dispatching it queues one run.
          </Text>
        ) : (
          <Grid columns={{ initial: '1', sm: '2' }} gap="3">
            {fields.map((field) => (
              <Box key={field.name}>
                <Text as="label" size="2" weight="medium">
                  <Code variant="ghost">{field.name}</Code>
                  {field.required ? '' : ' (optional)'}
                </Text>
                {field.kind === 'select' ? (
                  <Select.Root
                    value={values[field.name] ?? ''}
                    onValueChange={(next) => set(field.name, next)}
                  >
                    <Select.Trigger
                      placeholder={`Pick ${field.name}`}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                    <Select.Content>
                      {field.options?.map((option) => (
                        <Select.Item
                          key={String(option)}
                          value={String(option)}
                        >
                          {String(option)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                ) : field.kind === 'boolean' ? (
                  <Select.Root
                    value={values[field.name] ?? ''}
                    onValueChange={(next) => set(field.name, next)}
                  >
                    <Select.Trigger
                      placeholder={`Pick ${field.name}`}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                    <Select.Content>
                      <Select.Item value="true">true</Select.Item>
                      <Select.Item value="false">false</Select.Item>
                    </Select.Content>
                  </Select.Root>
                ) : field.kind === 'json' ? (
                  <TextField.Root
                    placeholder="JSON"
                    value={values[field.name] ?? ''}
                    onChange={(event) => set(field.name, event.target.value)}
                    style={{ marginTop: 4 }}
                  />
                ) : (
                  <TextField.Root
                    type={
                      field.kind === 'date'
                        ? 'date'
                        : field.kind === 'text'
                          ? 'text'
                          : 'number'
                    }
                    placeholder={field.hint}
                    value={values[field.name] ?? ''}
                    onChange={(event) => set(field.name, event.target.value)}
                    style={{ marginTop: 4 }}
                  />
                )}
                {field.hint && field.kind !== 'text' && (
                  <Text as="p" size="1" color="gray" mt="1">
                    {field.hint}
                  </Text>
                )}
              </Box>
            ))}
          </Grid>
        )}

        <Flex align="center" gap="3" wrap="wrap">
          <Button onClick={handleDispatch} disabled={busy} loading={busy}>
            Queue it
          </Button>
          {queuedId && (
            <Text size="2" color="green">
              Queued as <Code variant="ghost">{queuedId}</Code>
            </Text>
          )}
          {failure && (
            <Text size="2" color="red">
              {failure}
            </Text>
          )}
        </Flex>
      </Flex>
    </Card>
  )
}
