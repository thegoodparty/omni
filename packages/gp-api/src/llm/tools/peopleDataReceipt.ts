import { isRecord } from './util/isRecord.util'

const PRIVATE_PEOPLE_TOOLS = new Set([
  'query_people_data',
  'get_district_issue_signals',
  'get_uploaded_contact_counts',
])

export const isPrivatePeopleTool = (name: string): boolean =>
  PRIVATE_PEOPLE_TOOLS.has(name)

export const PEOPLE_TOOL_RECEIPT = { retained: false } as const

export const peopleToolReceiptPart = <T>(part: T) => {
  if (
    !isRecord(part) ||
    typeof part.toolName !== 'string' ||
    typeof part.toolCallId !== 'string' ||
    !isPrivatePeopleTool(part.toolName)
  ) {
    return part
  }
  const { type, toolName, toolCallId } = part
  if (type === 'tool-call') {
    return { type, toolName, toolCallId, input: PEOPLE_TOOL_RECEIPT }
  }
  if (type === 'tool-result') {
    return {
      type,
      toolName,
      toolCallId,
      output: { type: 'json', value: PEOPLE_TOOL_RECEIPT },
    }
  }
  return part
}

export const hasPrivatePeopleToolParts = <T>(parts: T): boolean =>
  Array.isArray(parts) &&
  parts.some(
    (part) =>
      isRecord(part) &&
      (part.type === 'tool-call' || part.type === 'tool-result') &&
      typeof part.toolName === 'string' &&
      isPrivatePeopleTool(part.toolName),
  )
