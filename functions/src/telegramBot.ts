import { onRequest } from 'firebase-functions/v2/https'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions'
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore'
import { toISTDateKey, istDayRange } from './geo'
import { askGemini } from './telegramAi'
import { daysCounted, leaveCut, PAID_LEAVES } from './telegramPay'
import { buildDailySummary } from './telegramDaily'
import { handlePunchOutCallback } from './telegramAlerts'
import { isStaffListRequest, parseMessage, parseMonthRequest, type Person, type Entry } from './telegramParser'

const botToken = defineSecret('TELEGRAM_BOT_TOKEN')
const webhookSecret = defineSecret('TELEGRAM_WEBHOOK_SECRET')
const ownerId = defineSecret('TELEGRAM_OWNER_ID')
const geminiKey = defineSecret('GEMINI_API_KEY')
const claudeKey = defineSecret('ANTHROPIC_API_KEY')

const HELP = `Type one employee per line:
Ramesh present
Ramesh absent
Ramesh petrol 300
Ramesh advance 2000
Ramesh advance 6000 emi 3
Ramesh present, petrol 300
all present
Add "yesterday" or a date like 24/12.
"employees" = staff list.\n"today" = today's summary (also sent automatically every day at 8 PM).\n"report" or "report November" = totals.
"payroll December" = salary after advances. "undo" = remove the last message's entries.`

type Staff = Person & { lat: number; lng: number; salary: number }

async function loadStaff(): Promise<Staff[]> {
  const snap = await getFirestore().collection('employees').get()
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }) as any)
    .filter((e) => !e.disabled)
    .map((e) => ({ id: e.id, name: String(e.name), code: e.employeeId, lat: e.officeLat ?? 0, lng: e.officeLng ?? 0, salary: e.baseSalary ?? 0 }))
}

/** Saves one entry. Returns the reply line and, if something was written, its path. */
async function save(entry: Entry, dateKey: string, key: string, staff: Staff[]): Promise<{ text: string; path?: string }> {
  const db = getFirestore()
  const who = entry.person.name
  const { from: start, to: end } = istDayRange(new Date(`${dateKey}T12:00:00+05:30`))
  const at = (hour: number) => Timestamp.fromMillis(start.getTime() + hour * 3600000)

  if (entry.kind === 'present' || entry.kind === 'absent') {
    const logs = await db.collection('attendanceLogs')
      .where('employeeId', '==', entry.person.id)
      .where('loginTime', '>=', Timestamp.fromDate(start))
      .where('loginTime', '<=', Timestamp.fromDate(end))
      .orderBy('loginTime', 'desc')
      .get()
    if (entry.kind === 'present') {
      if (!logs.empty) return { text: `${who}: already marked present` }
      const s = staff.find((p) => p.id === entry.person.id)!
      // Closed 9 to 5 shift, so the app never treats it as still punched in.
      const ref = db.collection('attendanceLogs').doc(`tg_${entry.person.id}_${dateKey}`)
      await ref.set({
        employeeId: entry.person.id, loginTime: at(9), loginLat: s.lat, loginLng: s.lng,
        logoutTime: at(17), logoutLat: s.lat, logoutLng: s.lng, totalHours: 8, overtimeHours: 0,
        source: 'telegram',
      })
      return { text: `${who}: present`, path: ref.path }
    }
    if (logs.docs.some((d) => d.data().source !== 'telegram')) return { text: `${who}: punched in on the app, NOT changed. Check the dashboard.` }
    for (const d of logs.docs) await d.ref.delete()
    return { text: `${who}: absent` }
  }

  if (entry.kind === 'advance') {
    const ref = db.collection('advances').doc(key)
    await ref.create({
      employeeId: entry.person.id, amount: entry.amount, date: at(12), reason: null,
      repaymentType: entry.emiMonths ? 'emi' : 'lump_sum', emiMonths: entry.emiMonths,
      monthlyDeduction: entry.emiMonths ? Math.ceil((entry.amount / entry.emiMonths) * 100) / 100 : entry.amount,
      remainingBalance: entry.amount, status: 'outstanding', createdBy: 'telegram',
      createdAt: FieldValue.serverTimestamp(),
    })
    return { text: `${who}: advance ₹${entry.amount}${entry.emiMonths ? ` (${entry.emiMonths} EMIs)` : ''}`, path: ref.path }
  }

  const ref = db.collection('expenses').doc(key)
  await ref.create({
    employeeId: entry.person.id, amount: entry.amount, category: entry.category,
    dateKey, source: 'telegram', createdAt: FieldValue.serverTimestamp(),
  })
  return { text: `${who}: ${entry.category} ₹${entry.amount}`, path: ref.path }
}

async function monthData(month: string) {
  const db = getFirestore()
  const { from } = istDayRange(new Date(`${month}-01T12:00:00+05:30`))
  const [y, m] = month.split('-').map(Number)
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7)
  const to = istDayRange(new Date(`${next}-01T12:00:00+05:30`)).from
  const [logs, expenses, advances] = await Promise.all([
    db.collection('attendanceLogs').where('loginTime', '>=', Timestamp.fromDate(from)).where('loginTime', '<', Timestamp.fromDate(to)).get(),
    db.collection('expenses').where('dateKey', '>=', `${month}-01`).where('dateKey', '<', `${next}-01`).get(),
    db.collection('advances').where('status', '==', 'outstanding').get(),
  ])
  return {
    days: (id: string, before = `${next}-01`) => new Set(logs.docs.filter((d) => d.data().employeeId === id)
      .map((d) => toISTDateKey(d.data().loginTime.toDate())).filter((key) => key < before)).size,
    spent: (id: string) => expenses.docs.filter((d) => d.data().employeeId === id).reduce((t, d) => t + d.data().amount, 0),
    advances: (id: string) => advances.docs.map((d) => d.data()).filter((d) => d.employeeId === id),
  }
}

async function report(staff: Staff[], month: string): Promise<string> {
  const data = await monthData(month)
  const lines = staff.map((p) => {
    const due = data.advances(p.id).reduce((t, a) => t + a.remainingBalance, 0)
    return `${p.name}: ${data.days(p.id)} days, expense ₹${data.spent(p.id)}, advance due now ₹${due}`
  })
  return `${month}\n${lines.join('\n')}`
}

/** Monthly salary minus extra leave (see telegramPay.ts) minus advance instalments. Read only. */
async function payroll(staff: Staff[], month: string, today: string): Promise<string> {
  const db = getFirestore()
  const data = await monthData(month)
  const counted = daysCounted(month, today)
  const before = month === today.slice(0, 7) ? today : undefined
  let total = 0
  const lines: string[] = []
  for (const p of staff) {
    const paid = (await db.doc(`payrollRecords/${p.id}_${month}`).get()).data()
    let salary = p.salary
    let cut = 0
    const leave = leaveCut(salary, counted, data.days(p.id, before))
    if (paid) {
      salary = paid.baseSalary
      cut = paid.totalAdvanceDeducted
      leave.cut = Math.max(Math.round((salary - cut - paid.netPayable) * 100) / 100, 0)
    } else {
      for (const a of data.advances(p.id)) cut += Math.min(a.monthlyDeduction, a.remainingBalance, salary - leave.cut - cut)
    }
    const net = paid ? paid.netPayable : Math.round((salary - leave.cut - cut) * 100) / 100
    total += net
    const absence = paid ? '' : ` - leave ₹${leave.cut} (${leave.absent} absent, ${leave.extra} extra)`
    lines.push(`${p.name}: salary ₹${salary}${absence} - advance ₹${Math.round(cut * 100) / 100} = ₹${net}${paid ? ' (paid)' : ''}, expense ₹${data.spent(p.id)}`)
  }
  return `Payroll ${month}\n${lines.join('\n')}\n\nTotal net salary: ₹${Math.round(total * 100) / 100}\nDays counted: ${counted}. Any day with no attendance is absent. ${PAID_LEAVES} leaves free, then salary/30 per day. Expenses are not included.`
}

type Pending = { dateKey: string; entry: Entry }[]
const YES = /^(haan|han|ha|yes|y|ok|save|हाँ|हां|हा)[.!]*$/i
const NO = /^(nahi|nahin|no|n|cancel|नहीं|नही)[.!]*$/i

function describe({ dateKey, entry }: Pending[number]): string {
  const detail = entry.kind === 'advance' ? `advance ₹${entry.amount}${entry.emiMonths ? ` (${entry.emiMonths} EMIs)` : ''}`
    : entry.kind === 'expense' ? `${entry.category} ₹${entry.amount}` : entry.kind
  return `${entry.person.name}: ${detail} (${dateKey})`
}

async function saveAll(items: Pending, chatId: string, messageId: number, staff: Staff[]): Promise<string> {
  const out: string[] = []
  const paths: string[] = []
  for (const [i, { dateKey, entry }] of items.entries()) {
    try {
      const done = await save(entry, dateKey, `tg_${chatId}_${messageId}_ai_${i}`, staff)
      out.push(`✅ ${done.text} (${dateKey})`)
      if (done.path) paths.push(done.path)
    } catch (error) {
      logger.error('telegramBot save failed', error)
      out.push(`❌ ${entry.person.name}: could not save ${entry.kind}`)
    }
  }
  if (paths.length) await getFirestore().doc(`telegramState/${chatId}`).set({ paths })
  return out.join('\n')
}

async function undo(chatId: string): Promise<string> {
  const db = getFirestore()
  const stateRef = db.doc(`telegramState/${chatId}`)
  const paths: string[] = (await stateRef.get()).data()?.paths ?? []
  if (!paths.length) return 'Nothing to undo. (Absent entries cannot be undone, just send present.)'
  let removed = 0
  for (const path of paths) {
    const ref = db.doc(path)
    const data = (await ref.get()).data()
    if (!data) continue
    if (path.startsWith('advances/') && data.remainingBalance !== data.amount) continue // already deducted in payroll
    await ref.delete()
    removed++
  }
  await stateRef.delete()
  return `Removed ${removed} of ${paths.length} entries.`
}

export const telegramBot = onRequest(
  { region: 'us-central1', invoker: 'public', maxInstances: 1, concurrency: 1, secrets: [botToken, webhookSecret, ownerId, geminiKey, claudeKey] },
  async (req, res) => {
    if (req.get('X-Telegram-Bot-Api-Secret-Token') !== webhookSecret.value().trim()) {
      res.sendStatus(403)
      return
    }
    // Button taps from the punch-out question (see telegramAlerts.ts). Owner only.
    const tap = req.body?.callback_query
    if (tap) {
      const api = (method: string, body: object) =>
        fetch(`https://api.telegram.org/bot${botToken.value().trim()}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      try {
        if (String(tap.from?.id) === ownerId.value().trim() && String(tap.data ?? '').startsWith('po:')) {
          const text = await handlePunchOutCallback(String(tap.data))
          await api('answerCallbackQuery', { callback_query_id: tap.id })
          // No reply_markup here, so the buttons disappear once answered.
          await api('editMessageText', { chat_id: tap.message.chat.id, message_id: tap.message.message_id, text })
        } else {
          await api('answerCallbackQuery', { callback_query_id: tap.id, text: 'Not allowed.' })
        }
      } catch (error) {
        logger.error('telegramBot button failed', error)
        await api('answerCallbackQuery', { callback_query_id: tap.id, text: 'Something went wrong. Try again.' })
      }
      res.sendStatus(200)
      return
    }
    const message = req.body?.message
    if (!message?.text) {
      res.sendStatus(200)
      return
    }
    const chatId = String(message.chat.id)
    const reply = (text: string) =>
      fetch(`https://api.telegram.org/bot${botToken.value().trim()}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      })

    try {
      // Only the owner, in a private chat.
      if (chatId !== ownerId.value().trim()) {
        await reply(`Not allowed. Your Telegram ID is ${chatId}`)
      } else {
        const text = String(message.text).trim()
        const command = text.toLowerCase().replace(/^\//, '')
        const today = toISTDateKey(new Date(message.date * 1000))
        // An AI-read entry waits here for "haan". Any other message drops it.
        const pendingRef = getFirestore().doc(`telegramPending/${chatId}`)
        const pending = (await pendingRef.get()).data()
        if (pending) await pendingRef.delete()
        const staffList = (staff: Staff[]) =>
          `Total employees: ${staff.length}\n${staff.map((p, i) => `${i + 1}. ${p.name}${p.code ? ` (${p.code})` : ''}`).join('\n')}`

        if (command === 'start' || command === 'help') await reply(HELP)
        else if (command === 'undo') await reply(await undo(chatId))
        else if (['today', 'summary', 'aaj'].includes(command)) await reply(await buildDailySummary(today))
        else if (YES.test(command) || NO.test(command)) {
          if (!pending) await reply('Nothing is waiting to be saved.')
          else if (NO.test(command)) await reply('Cancelled. Nothing saved.')
          else if (message.date - pending.askedAt > 600) await reply('That was more than 10 minutes ago. Send it again.')
          else await reply(await saveAll(pending.items, chatId, pending.messageId, await loadStaff()))
        } else {
          const staff = await loadStaff()
          const ask = parseMonthRequest(text, today)
          const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
          const parsed = lines.map((line) => parseMessage(line, staff, today))
          if (isStaffListRequest(text)) await reply(staffList(staff))
          else if (ask) await reply(ask.kind === 'payroll' ? await payroll(staff, ask.month, today) : await report(staff, ask.month))
          else if (parsed.every((p) => p.ok)) {
            // Simple commands are saved at once, without AI.
            const items = parsed.flatMap((p) => (p.ok ? p.entries.map((entry) => ({ dateKey: p.dateKey, entry })) : []))
            await reply(await saveAll(items, chatId, message.message_id, staff))
          } else {
            let answer
            let aiProblem = ''
            try {
              answer = await askGemini(text, staff, today, geminiKey.value().trim(), claudeKey.value().trim())
            } catch (error) {
              logger.error('telegramBot Gemini failed', error)
              // Show the real reason (HTTP status of each model) so it can be fixed, not guessed.
              aiProblem = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 350)
            }
            const why = parsed.map((p) => (p.ok ? '' : p.error)).filter(Boolean)[0]
            if (!answer) await reply(`Nothing saved. The AI is not reachable right now. ${why}${aiProblem ? `\n\nReason: ${aiProblem}` : ''}`)
            else if (answer.action === 'staff') await reply(staffList(staff))
            else if (answer.action === 'report') await reply(await report(staff, answer.month))
            else if (answer.action === 'payroll') await reply(await payroll(staff, answer.month, today))
            else if (answer.action === 'entries') {
              await pendingRef.set({ items: answer.items, messageId: message.message_id, askedAt: message.date })
              await reply(`I understood:\n${answer.items.map(describe).join('\n')}\n\nSave? Reply haan or nahi.`)
            } else await reply(`Nothing saved. I did not understand that. ${why}`)
          }
        }
      }
    } catch (error) {
      logger.error('telegramBot failed', error)
      await reply('Something went wrong. Send "report" to check what got saved.')
    }
    res.sendStatus(200)
  }
)
