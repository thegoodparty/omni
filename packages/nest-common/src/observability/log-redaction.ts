import { isNotNil } from 'es-toolkit'

const MIN_SECRET_LENGTH = 8
const REDACTED = '[REDACTED]'

// Authorization credentials reach logs in two shapes: the raw header
// (`Authorization: Bearer x`) and the JSON-serialized header bag pino emits
// when an Axios error is logged (`"authorization":"JWT x"`). Match both, for
// any scheme (Bearer, JWT, Basic, Token, or one we've never seen), and keep
// the scheme itself in the output — it aids debugging and leaks nothing.
// The `\\*` before each quote covers callers that JSON.stringify an error
// into a log message, which escapes the quotes one or more levels deep.
// Deliberately biased toward over-redaction: prose that happens to contain
// `authorization:` loses its tail rather than risking a live credential.
const AUTH_HEADER_PATTERN =
  /("authorization\\*"[ \t]*:[ \t]*\\*"|authorization:[ \t]*)([a-z][a-z0-9-]*[ \t]+)?[^"\\\n]+/gi

const URL_CREDENTIAL_PATTERN =
  /(?<=[?&](?:token|key|secret|password|access_token|api_key|apiKey|client_secret|credentials)=)[^&"\\]+|(?<=:\/\/[^:]*:)[^@"\\]+(?=@)/g

// V8 can include a regex's source in profile symbols. Keep secret values in
// literal string searches, including their escaped form in JSON log lines.
const secretValues = new Set(
  (process.env.SECRETS_MANAGER_KEYS ?? '')
    .split(',')
    .map((name) => process.env[name])
    .filter(isNotNil)
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]),
)

export const redactLine = (line: string): string => {
  const matches: { start: number; end: number }[] = []
  for (const match of line.matchAll(AUTH_HEADER_PATTERN)) {
    const [header, prefix, scheme = ''] = match
    matches.push({
      start: match.index + prefix.length + scheme.length,
      end: match.index + header.length,
    })
  }

  for (const match of line.matchAll(URL_CREDENTIAL_PATTERN)) {
    matches.push({ start: match.index, end: match.index + match[0].length })
  }

  for (const secret of secretValues) {
    for (
      let start = line.indexOf(secret);
      start !== -1;
      start = line.indexOf(secret, start + 1)
    ) {
      matches.push({ start, end: start + secret.length })
    }
  }

  if (matches.length === 0) return line

  // Match on the original line so replacing one credential cannot hide part
  // of an overlapping credential from a later search.
  matches.sort((a, b) => a.start - b.start)
  let result = ''
  let redactedThrough = 0
  for (const { start, end } of matches) {
    if (start >= redactedThrough) {
      result += line.slice(redactedThrough, start) + REDACTED
    }
    redactedThrough = Math.max(redactedThrough, end)
  }
  return result + line.slice(redactedThrough)
}
