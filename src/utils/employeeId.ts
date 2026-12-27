/**
 * Suggests the next Employee ID by following the most common
 * "<letters><zero-padded number>" pattern already in use (e.g. EMP001,
 * EMP002 -> EMP003). Looks at every ID that ends in digits, groups them by
 * their letter prefix, picks the prefix used by the most employees (ties
 * broken by the highest number seen, so a one-off like "TEMP007" doesn't
 * win over 50 "EMP0xx" records), and pads the next number to match the
 * widest digit-width seen for that prefix (so EMP001..EMP999 -> EMP1000,
 * not EMP1000 truncated or EMP01000 over-padded).
 *
 * Returns '' (admin just types their own) if there's no existing ID to
 * learn a pattern from.
 */
export function suggestNextEmployeeId(existingIds: string[]): string {
  const byPrefix = new Map<string, { max: number; width: number; count: number }>()

  for (const id of existingIds) {
    const match = /^(.*?)(\d+)$/.exec(id.trim())
    if (!match) continue
    const [, prefix, digits] = match
    const num = parseInt(digits, 10)
    const entry = byPrefix.get(prefix)
    if (!entry) {
      byPrefix.set(prefix, { max: num, width: digits.length, count: 1 })
    } else {
      entry.count += 1
      entry.width = Math.max(entry.width, digits.length)
      if (num > entry.max) entry.max = num
    }
  }

  if (byPrefix.size === 0) return ''

  let bestPrefix = ''
  let best: { max: number; width: number; count: number } | undefined
  for (const [prefix, entry] of byPrefix) {
    if (
      !best ||
      entry.count > best.count ||
      (entry.count === best.count && entry.max > best.max)
    ) {
      best = entry
      bestPrefix = prefix
    }
  }
  if (!best) return ''

  const nextNum = best.max + 1
  return bestPrefix + String(nextNum).padStart(best.width, '0')
}
