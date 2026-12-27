import { onSchedule } from 'firebase-functions/v2/scheduler'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { istDayRange } from './geo'

const botToken = defineSecret('TELEGRAM_BOT_TOKEN')
const ownerId = defineSecret('TELEGRAM_OWNER_ID')

const rupees = (n: number) => `₹${Math.round(n * 100) / 100}`

/** "2026-12-27" -> "27 Dec 2026" */
function prettyDate(dateKey: string): string {
  const d = new Date(`${dateKey}T12:00:00+05:30`)
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', weekday: 'short', timeZone: 'Asia/Kolkata' })
}

/**
 * Builds the owner's end-of-day message for one IST date: who is present or
 * absent, what was spent, and which advances were given. Read only.
 * Used by the 8 PM schedule below and by the "today" command in telegramBot.ts.
 */
export async function buildDailySummary(dateKey: string): Promise<string> {
  const db = getFirestore()
  const { from, to } = istDayRange(new Date(`${dateKey}T12:00:00+05:30`))
  const fromTs = Timestamp.fromDate(from)
  const toTs = Timestamp.fromDate(to)

  const [staffSnap, logsSnap, expensesSnap, advancesSnap, claimsSnap] = await Promise.all([
    db.collection('employees').get(),
    db.collection('attendanceLogs').where('loginTime', '>=', fromTs).where('loginTime', '<=', toTs).get(),
    db.collection('expenses').where('dateKey', '==', dateKey).get(),
    db.collection('advances').where('date', '>=', fromTs).where('date', '<=', toTs).get(),
    db.collection('travelClaims').where('date', '>=', fromTs).where('date', '<=', toTs).get(),
  ])

  const staff = staffSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }))
    .filter((e) => !e.disabled)
  const nameOf = new Map<string, string>(staffSnap.docs.map((d) => [d.id, String(d.data().name ?? d.id)]))
  const who = (id: string) => nameOf.get(id) ?? 'Unknown'

  // --- Attendance ---
  const presentIds = new Set(logsSnap.docs.map((d) => String(d.data().employeeId)))
  const present = staff.filter((e) => presentIds.has(e.id))
  const absent = staff.filter((e) => !presentIds.has(e.id))
  const stillIn = logsSnap.docs.filter((d) => !d.data().logoutTime).length

  // --- Expenses (Telegram entries + submitted/approved travel claims) ---
  const perPerson = new Map<string, { total: number; parts: string[] }>()
  const add = (id: string, amount: number, label: string) => {
    const row = perPerson.get(id) ?? { total: 0, parts: [] }
    row.total += amount
    row.parts.push(`${label} ${rupees(amount)}`)
    perPerson.set(id, row)
  }
  let expenseTotal = 0
  for (const d of expensesSnap.docs) {
    const e = d.data()
    const amount = Number(e.amount) || 0
    expenseTotal += amount
    add(String(e.employeeId), amount, String(e.category ?? 'expense'))
  }
  let claimTotal = 0
  for (const d of claimsSnap.docs) {
    const c = d.data()
    if (c.status !== 'submitted' && c.status !== 'approved') continue
    const amount = Number(c.totalClaim) || 0
    claimTotal += amount
    add(String(c.employeeId), amount, `travel claim (${c.status})`)
  }

  // --- Advances given that day ---
  let advanceTotal = 0
  const advanceLines: string[] = []
  for (const d of advancesSnap.docs) {
    const a = d.data()
    const amount = Number(a.amount) || 0
    advanceTotal += amount
    advanceLines.push(`• ${who(String(a.employeeId))}: ${rupees(amount)}${a.emiMonths ? ` (${a.emiMonths} EMIs)` : ''}`)
  }

  const lines: string[] = []
  lines.push(`📊 Daily summary — ${prettyDate(dateKey)}`)
  lines.push('')
  lines.push(`👥 Attendance: ${present.length} present, ${absent.length} absent (of ${staff.length})`)
  if (stillIn > 0) lines.push(`   ${stillIn} not punched out yet`)
  if (present.length) lines.push(`✅ Present: ${present.map((e) => e.name).join(', ')}`)
  if (absent.length) lines.push(`❌ Absent: ${absent.map((e) => e.name).join(', ')}`)
  lines.push('')
  const spent = expenseTotal + claimTotal
  lines.push(`💸 Expenses today: ${rupees(spent)}`)
  if (perPerson.size === 0) lines.push('   None recorded')
  for (const [id, row] of perPerson) lines.push(`• ${who(id)}: ${rupees(row.total)} (${row.parts.join(', ')})`)
  lines.push('')
  lines.push(`🏦 Advances given today: ${rupees(advanceTotal)}`)
  if (advanceLines.length === 0) lines.push('   None')
  else lines.push(...advanceLines)
  return lines.join('\n')
}

/** Every evening at 8 PM IST. Sends only to the owner's private chat. */
export const telegramDailySummary = onSchedule(
  { schedule: '0 20 * * *', timeZone: 'Asia/Kolkata', region: 'us-central1', secrets: [botToken, ownerId] },
  async () => {
    const dateKey = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10) // today in IST
    const text = await buildDailySummary(dateKey)
    const res = await fetch(`https://api.telegram.org/bot${botToken.value().trim()}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: ownerId.value().trim(), text }),
    })
    if (!res.ok) logger.error('telegramDailySummary send failed', res.status, await res.text())
    else logger.info(`telegramDailySummary sent for ${dateKey}`)
  }
)
