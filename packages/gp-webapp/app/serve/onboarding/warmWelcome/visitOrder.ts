// A visit that put Residents before Priorities keeps that order when the
// page is loaded again. The checkpoint gp-api holds is a step id, which
// cannot say which of the two came first.
const key = (officeId: string): string =>
  `serve-warm-welcome-residents-first-${officeId}`

export const tookResidentsFirst = (officeId: string): boolean => {
  try {
    return window.sessionStorage.getItem(key(officeId)) === '1'
  } catch {
    return false
  }
}

export const rememberResidentsFirst = (officeId: string): void => {
  try {
    window.sessionStorage.setItem(key(officeId), '1')
  } catch {
    // Storage is off in this browser: the order holds until a reload.
  }
}
