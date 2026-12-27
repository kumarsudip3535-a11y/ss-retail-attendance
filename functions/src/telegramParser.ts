// Turns one typed line into entries. Strict on purpose: any word it does not
// understand means nothing is saved.
export interface Person { id: string; name: string; code?: string }

export type Entry =
  | { kind: 'present'; person: Person }
  | { kind: 'absent'; person: Person }
  | { kind: 'advance'; person: Person; amount: number; emiMonths: number | null }
  | { kind: 'expense'; person: Person; amount: number; category: string }

export type Parsed = { ok: true; dateKey: string; entries: Entry[] } | { ok: false; error: string }

const CATEGORIES = ['petrol', 'diesel', 'food', 'travel', 'toll', 'parking', 'material', 'expense', 'other']
const FILLER = new Set(['rs', 'inr', 'rupees', 'rupaye', 'and', 'aur', 'is', 'ko', 'ne', 'ka', 'ke', 'liya', 'diya', 'today', 'aaj', 'hai', 'tha', 'for', 'make', 'mark', 'on', 'employees', 'staff'])

const MONTH = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec'
const monthNumber = (name: string) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(name.slice(0, 3)) + 1

/** "payroll", "total payroll for December month" -> "YYYY-MM"; null if not a payroll or report request. */
export function parseMonthRequest(text: string, today: string): { kind: 'payroll' | 'report'; month: string } | null {
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)
  const kind = words.includes('payroll') || words.includes('salary') ? 'payroll' : words.includes('report') ? 'report' : null
  if (!kind) return null
  let month = today.slice(0, 7)
  for (const word of words) {
    if (new RegExp(`^(${MONTH})$`).test(word)) {
      const m = String(monthNumber(word)).padStart(2, '0')
      const year = Number(today.slice(0, 4))
      month = `${`${year}-${m}` > today.slice(0, 7) ? year - 1 : year}-${m}`
    } else if (!['payroll', 'salary', 'report', 'total', 'for', 'of', 'the', 'month', 'show', 'give', 'me', 'ka', 'this'].includes(word)) return null
  }
  return { kind, month }
}

/** "employees", "staff list", "total employee number with name" -> true. */
export function isStaffListRequest(text: string): boolean {
  const words = text.toLowerCase().replace(/[^a-z ]+/g, ' ').trim().split(/\s+/)
  const allowed = ['total', 'employee', 'employees', 'staff', 'number', 'no', 'count', 'name', 'names', 'list', 'with', 'and', 'of', 'all', 'show', 'give', 'me', 'how', 'many']
  return !/\d/.test(text) && words.some((w) => /^(employees?|staff)$/.test(w)) && words.every((w) => allowed.includes(w))
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function parseMessage(line: string, people: Person[], today: string): Parsed {
  const parts = line.split(/\b(?:except|accept)\b/i)
  if (parts.length === 1) return parseLine(line, people, today)
  const bad: Parsed = { ok: false, error: 'Write it like: everyone absent except Mamta' }
  if (parts.length > 2 || !/\b(all|everyone|everybody|sab)\b/i.test(parts[0])) return bad
  // The part after "except" must be names only, or nothing is saved.
  const left = parseLine(`${parts[1]} present`, people, today)
  if (!left.ok) return left
  if (left.dateKey !== today || left.entries.some((e) => e.kind !== 'present') || /\b(all|everyone|everybody|sab|yesterday|today)\b/i.test(parts[1])) return bad
  const main = parseLine(parts[0], people, today)
  if (!main.ok) return main
  if (main.entries.some((e) => e.kind !== 'present' && e.kind !== 'absent')) return bad
  const skip = new Set(left.entries.map((e) => e.person.id))
  return { ...main, entries: main.entries.filter((e) => !skip.has(e.person.id)) }
}

function parseLine(line: string, people: Person[], today: string): Parsed {
  let text = ' ' + line.toLowerCase().replace(/₹/g, ' ').replace(/(\d),(?=\d{2,3}\b)/g, '$1').replace(/[,;:=+&.-]+/g, ' ') + ' '
  text = text.replace(/\s+/g, ' ')
  const take = (re: RegExp) => {
    const m = text.match(re)
    if (m) text = text.replace(m[0], ' ')
    return m
  }

  let dateKey = today
  const num = take(/ (\d{1,2})\/(\d{1,2}) /)
  const dayFirst = num ? null : take(new RegExp(` (\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTH}) `))
  const monthFirst = num || dayFirst ? null : take(new RegExp(` (${MONTH}) (\\d{1,2})(?:st|nd|rd|th)? `))
  const dm = num ? [Number(num[1]), Number(num[2])]
    : dayFirst ? [Number(dayFirst[1]), monthNumber(dayFirst[2])]
    : monthFirst ? [Number(monthFirst[2]), monthNumber(monthFirst[1])]
    : null
  if (dm) {
    const [d, m] = dm
    let year = Number(today.slice(0, 4))
    const key = () => `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    if (key() > today) year -= 1
    const check = new Date(`${key()}T00:00:00Z`)
    if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== key()) return { ok: false, error: 'That date is not valid.' }
    dateKey = key()
  } else if (take(/ yesterday /)) {
    dateKey = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
  }

  // Names: full name or employee code first, then first name if only one person has it.
  const found: Person[] = []
  for (const p of people) {
    for (const key of [p.name, p.code]) {
      if (key && take(new RegExp(` ${esc(key.toLowerCase().replace(/[.\s-]+/g, ' ').trim())} `))) { found.push(p); break }
    }
  }
  const first = (p: Person) => p.name.toLowerCase().trim().split(/\s+/)[0]
  for (const word of text.trim().split(' ')) {
    const matches = people.filter((p) => !found.includes(p) && first(p) === word)
    if (matches.length > 1) return { ok: false, error: `More than one "${word}". Type the full name.` }
    if (matches.length === 1 && take(new RegExp(` ${esc(word)} `))) found.push(matches[0])
  }
  const everyone = !found.length && !!take(/ (all|everyone|everybody|sab) /)
  if (everyone) found.push(...people)
  if (!found.length) return { ok: false, error: `I could not find an employee name. I know: ${people.map((p) => p.name).join(', ') || 'nobody'}` }

  let status: 'present' | 'absent' | null = null
  if (take(/ (absent|nahi aaya|nahin aaya|not present) /)) status = 'absent'
  if (take(/ (present|aaya) /)) {
    if (status) return { ok: false, error: 'Both present and absent in one message.' }
    status = 'present'
  }

  let emiMonths: number | null = null
  const emi = take(/ emi (\d{1,2})( months?)? /)
  if (emi) emiMonths = Number(emi[1])

  const money: { word: string; amount: number }[] = []
  const words = ['advance', ...CATEGORIES].join('|')
  for (;;) {
    const m = take(new RegExp(` (${words}) (?:rs )?(\\d+) `)) ?? take(new RegExp(` (\\d+) (?:rs )?(${words}) `))
    if (!m) break
    const wordFirst = Number.isNaN(Number(m[1]))
    money.push({ word: wordFirst ? m[1] : m[2], amount: Number(wordFirst ? m[2] : m[1]) })
  }

  const unknown = text.trim().split(' ').filter((w) => w && !FILLER.has(w))
  if (unknown.length) return { ok: false, error: `I did not understand: ${unknown.join(' ')}` }
  if (!status && !money.length) return { ok: false, error: 'Say present, absent, advance or an expense with amount.' }
  if (money.length && found.length > 1) return { ok: false, error: 'Money entries: one employee per line.' }
  if (money.some((x) => x.amount <= 0 || x.amount > 500000)) return { ok: false, error: 'Check the amount.' }
  if (emiMonths !== null && (emiMonths < 1 || !money.some((x) => x.word === 'advance'))) return { ok: false, error: 'EMI goes with an advance, like: advance 6000 emi 3' }

  const entries: Entry[] = []
  for (const person of found) if (status) entries.push({ kind: status, person } as Entry)
  for (const x of money) {
    entries.push(x.word === 'advance'
      ? { kind: 'advance', person: found[0], amount: x.amount, emiMonths }
      : { kind: 'expense', person: found[0], amount: x.amount, category: x.word })
  }
  return { ok: true, dateKey, entries }
}
