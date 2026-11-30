// How much of an AI draft the candidate changed before sending: the
// character edit distance over the longer of the two, 0 (sent as drafted) to
// 1 (rewritten). Analytics only, so two decimals is plenty.
export const editShare = (draft: string, sent: string): number => {
  const a = draft.trim()
  const b = sent.trim()
  const longest = Math.max(a.length, b.length)
  if (longest === 0) return 0
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    previous = current
  }
  return Math.round(((previous[b.length] ?? 0) / longest) * 100) / 100
}
