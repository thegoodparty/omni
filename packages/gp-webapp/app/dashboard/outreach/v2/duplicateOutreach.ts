// Every channel's name field holds at most 60 characters (contracts'
// PHONE_BANKING_NAME_MAX_LENGTH, the SMS and robocall schedule steps), so
// the original's name is cut to leave room for the prefix.
const NAME_MAX_LENGTH = 60
const PREFIX = 'Duplicate - '

// What a duplicated outreach is called before the candidate renames it.
export const duplicateName = (name: string | null | undefined): string =>
  `${PREFIX}${(name?.trim() || 'Untitled outreach').slice(0, NAME_MAX_LENGTH - PREFIX.length).trimEnd()}`
