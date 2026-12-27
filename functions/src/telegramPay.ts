export const PAID_LEAVES = 4

/** Days counted so far: the whole past month, or up to yesterday in the current month. */
export function daysCounted(month: string, today: string): number {
  if (month < today.slice(0, 7)) {
    const [y, m] = month.split('-').map(Number)
    return new Date(Date.UTC(y, m, 0)).getUTCDate()
  }
  return Number(today.slice(8, 10)) - 1
}

/** 4 leaves a month are free; every further absent day costs salary / 30. */
export function leaveCut(salary: number, counted: number, present: number) {
  const absent = Math.max(counted - present, 0)
  const extra = Math.max(absent - PAID_LEAVES, 0)
  const cut = Math.min(Math.round((salary / 30) * extra * 100) / 100, salary)
  return { absent, extra, cut }
}
