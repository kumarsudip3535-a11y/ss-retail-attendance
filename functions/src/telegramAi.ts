// Fallback for messages the simple parser cannot read (English, Hindi, Hinglish).
// Gemini only says what the message means. Everything it returns is checked here,
// and the bot saves nothing until the owner replies "haan".
import { parseMessage, type Person, type Entry } from './telegramParser'

export const MODEL = 'gemini-3.5-flash-lite'
/** Tried in order if the main model is busy, rate-limited or unavailable. */
/** Paid last resort, used only when every free Gemini model above has failed. */
export const CLAUDE_MODEL = 'claude-haiku-5-5'
const FALLBACK_MODELS = ['gemini-2.5-flash-lite', 'gemini-2.5-flash']
const CATEGORIES = ['petrol', 'diesel', 'food', 'travel', 'toll', 'parking', 'material', 'expense', 'other']

export type Action =
  | { action: 'entries'; items: { dateKey: string; entry: Entry }[] }
  | { action: 'staff' }
  | { action: 'report' | 'payroll'; month: string }
  | { action: 'none' }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Replaces names the bot recognises with codes E1, E2... The staff list is never sent. */
export function maskNames(text: string, people: Person[]): string {
  let out = text
  const firstNames = people.map((p) => p.name.trim().split(/\s+/)[0].toLowerCase())
  people.forEach((p, i) => {
    const words = p.name.trim().split(/\s+/)
    const keys = [words.join('\\s+')]
    if (firstNames.filter((f) => f === firstNames[i]).length === 1) keys.push(esc(words[0]))
    for (const key of keys) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${key}(?![\\p{L}\\p{N}])`, 'giu'), `E${i + 1}`)
  })
  return out
}

export function buildPrompt(today: string): string {
  return `You turn an Indian business owner's message about staff into JSON. The message may be English, Hindi (Devanagari) or Hinglish. Today is ${today}.
Return only JSON: {"action":"entries"|"staff"|"report"|"payroll"|"none","month":"YYYY-MM" or null,"items":[{"who":[],"except":[],"type":"present"|"absent"|"advance"|"expense","amount":null,"category":null,"date":"YYYY-MM-DD","emiMonths":null}]}
Rules:
- Employees appear as codes like E1. Keep codes exactly. A name that is not a code: write it in English letters, unchanged otherwise.
- "everyone", "sab", "सब": who = ["ALL"]; people left out go in except.
- expense category is one of ${CATEGORIES.join(', ')}.
- "kal" means yesterday when the verb is past, otherwise use action "none". Never use a future date.
- "staff" = list employees. "report" = monthly totals. "payroll" = salary calculation.
- If the message is a question you cannot map, is unclear, negated ("do not mark"), or asks for anything else (delete, change salary, leave request), use action "none". Never guess a name or an amount.`
}

function who(value: unknown, people: Person[]): Person[] | null {
  if (!Array.isArray(value)) return null
  const out: Person[] = []
  for (const raw of value) {
    const code = /^E(\d+)$/i.exec(String(raw).trim())
    let person = code ? people[Number(code[1]) - 1] : undefined
    if (!code) {
      const found = parseMessage(`${String(raw)} present`, people, '2000-01-01')
      if (found.ok && found.entries.length === 1 && !/^(all|sab|everyone|everybody)$/i.test(String(raw).trim())) person = found.entries[0].person
    }
    if (!person) return null
    out.push(person)
  }
  return out
}

/** Checks Gemini's answer. Anything doubtful becomes "none", so nothing is saved. */
export function readAnswer(json: string, people: Person[], today: string): Action {
  const none: Action = { action: 'none' }
  let data: any
  try {
    data = JSON.parse(json)
  } catch {
    return none
  }
  if (data?.action === 'staff') return { action: 'staff' }
  if (data?.action === 'report' || data?.action === 'payroll') {
    const month = data.month ?? today.slice(0, 7)
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= today.slice(0, 7) ? { action: data.action, month } : none
  }
  if (data?.action !== 'entries' || !Array.isArray(data.items) || !data.items.length) return none

  const items: { dateKey: string; entry: Entry }[] = []
  for (const item of data.items) {
    const dateKey = String(item?.date ?? today)
    const time = Date.parse(`${dateKey}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== dateKey || dateKey > today) return none
    const all = Array.isArray(item.who) && item.who.length === 1 && String(item.who[0]).toUpperCase() === 'ALL'
    const except = who(item.except ?? [], people)
    const named = all ? people : who(item.who, people)
    if (!named || !except || (except.length && !all)) return none
    const list = named.filter((p) => !except.includes(p))
    if (!list.length) return none

    if (item.type === 'present' || item.type === 'absent') {
      for (const person of list) items.push({ dateKey, entry: { kind: item.type, person } as Entry })
      continue
    }
    const amount = Number(item.amount)
    if (all || list.length !== 1 || !Number.isInteger(amount) || amount <= 0 || amount > 500000) return none
    if (item.type === 'advance') {
      const emi = item.emiMonths ?? null
      if (emi !== null && (!Number.isInteger(emi) || emi < 1 || emi > 99)) return none
      items.push({ dateKey, entry: { kind: 'advance', person: list[0], amount, emiMonths: emi } })
    } else if (item.type === 'expense') {
      const category = CATEGORIES.includes(item.category) ? item.category : 'other'
      items.push({ dateKey, entry: { kind: 'expense', person: list[0], amount, category } })
    } else return none
  }
  return { action: 'entries', items }
}

async function callGemini(model: string, text: string, people: Person[], today: string, apiKey: string): Promise<string> {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: buildPrompt(today) }] },
      contents: [{ role: 'user', parts: [{ text: maskNames(text, people) }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    }),
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error(`${model} HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  const body: any = await response.json()
  return (body.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('')
}

async function callClaude(text: string, people: Person[], today: string, apiKey: string): Promise<string> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 800,
      temperature: 0,
      system: buildPrompt(today),
      messages: [{ role: 'user', content: maskNames(text, people) }],
    }),
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error(`${CLAUDE_MODEL} HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  const body: any = await response.json()
  const out = (body.content ?? []).map((part: any) => part.text ?? '').join('')
  // Claude may wrap the JSON in text or a code fence; readAnswer needs the bare object.
  return out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)
}

/**
 * Asks Gemini. A busy or rate-limited answer is retried once, then the next
 * model is tried. If all free models fail and a Claude key is set, Claude
 * answers as the paid backup. If every attempt fails, the error names each model and its
 * HTTP status so the owner can see the real reason.
 */
export async function askGemini(text: string, people: Person[], today: string, apiKey: string, claudeKey = ''): Promise<Action> {
  const problems: string[] = []
  for (const model of [MODEL, ...FALLBACK_MODELS]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return readAnswer(await callGemini(model, text, people, today, apiKey), people, today)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        problems.push(message)
        const retryable = /HTTP (429|500|502|503|504)\b|timeout|aborted/i.test(message)
        if (!retryable) break // e.g. 400/403/404: a retry will not help, go to the next model
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
    }
  }
  if (claudeKey) {
    // Everything free failed: use the paid backup.
    try {
      return readAnswer(await callClaude(text, people, today, claudeKey), people, today)
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(problems.join(' | '))
}
