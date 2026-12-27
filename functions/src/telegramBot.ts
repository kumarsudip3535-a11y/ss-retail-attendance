import { onRequest } from 'firebase-functions/v2/https'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions'
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore'
import { toISTDateKey, istDayRange } from './geo'
import { daysCounted, leaveCut, PAID_LEAVES } from './telegramPay'
import { isStaffListRequest, parseMessage, parseMonthRequest, type Person, type Entry } from './telegramParser'

const botToken = defineSecret('TELEGRAM_BOT_TOKEN')
const webhookSecret = defineSecret('TELEGRAM_WEBHOOK_SECRET')
const ownerId = defineSecret('TELEGRAM_OWNER_ID')

const HELP = `Type one employee per line:
Ramesh present
Ramesh absent
Ramesh petrol 300
Ramesh advance 2000
Ramesh advance 6000 emi 3
Ramesh present, petrol 300
all present
Add "yesterday" or a date like 24/12.
"employees" = staff list.\n"report" or "report November" = totals.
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
  { region: 'us-central1', invoker: 'public', maxInstances: 1, concurrency: 1, secrets: [botToken, webhookSecret, ownerId] },
  async (req, res) => {
    if (req.get('X-Telegram-Bot-Api-Secret-Token') !== webhookSecret.value().trim()) {
      res.sendStatus(403)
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
        if (command === 'start' || command === 'help') await reply(HELP)
        else if (command === 'undo') await reply(await undo(chatId))
        else {
          const staff = await loadStaff()
          const ask = parseMonthRequest(text, today)
          if (isStaffListRequest(text)) {
            const names = staff.map((p, i) => `${i + 1}. ${p.name}${p.code ? ` (${p.code})` : ''}`)
            await reply(`Total employees: ${staff.length}\n${names.join('\n')}`)
          } else if (ask) await reply(ask.kind === 'payroll' ? await payroll(staff, ask.month, today) : await report(staff, ask.month))
          else {
            const out: string[] = []
            const paths: string[] = []
            const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
            for (const [i, line] of lines.entries()) {
              const parsed = parseMessage(line, staff, today)
              if (!parsed.ok) {
                out.push(`❌ "${line}" not saved. ${parsed.error}`)
                continue
              }
              for (const [j, entry] of parsed.entries.entries()) {
                try {
                  const done = await save(entry, parsed.dateKey, `tg_${chatId}_${message.message_id}_${i}_${j}`, staff)
                  out.push(`✅ ${done.text} (${parsed.dateKey})`)
                  if (done.path) paths.push(done.path)
                } catch (error) {
                  logger.error('telegramBot save failed', error)
                  out.push(`❌ ${entry.person.name}: could not save ${entry.kind}`)
                }
              }
            }
            if (paths.length) await getFirestore().doc(`telegramState/${chatId}`).set({ paths })
            await reply(out.join('\n'))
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
