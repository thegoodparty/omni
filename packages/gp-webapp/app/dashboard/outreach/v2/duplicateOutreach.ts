// What a duplicated outreach is called before the candidate renames it.
export const duplicateName = (name: string | null | undefined): string =>
  `Duplicate - ${name?.trim() || 'Untitled outreach'}`
