import { onSchedule } from 'firebase-functions/v2/scheduler'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions'
import { getFirestore, Timestamp } from 'firebase-admin/firestore'
import { istDayRange } from './geo'

const botToken = defineSecret('TELEGRAM_BOT_TOKEN')
const ownerId = defineSecret('TELEGRAM_OWNER_ID')

const WORKDAY_HOURS = 8
const HOUR = 3600000
/** After "Not yet", ask again after this long. */
const REASK_AFTER_MS = 2 * HOUR
/** Only open punch-ins from the last 36 hours are asked about (older ones are left for the dashboard). */
const LOOKBACK_MS = 36 * HOUR

const istTime = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })

async function sendTelegram(method: string, body: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(`https://api.telegram.org/bot${botToken.value().trim()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) logger.error(`telegram ${method} failed`, res.status, await res.text())
  return res.ok
}

/** 11 AM IST: who has not punched in yet today. Silent when everyone is in. */
export const telegramMorningCheck = onSchedule(
  { schedule: '0 11 * * *', timeZone: 'Asia/Kolkata', region: 'us-central1', secrets: [botToken, ownerId] },
  async () => {
    const db = getFirestore()
    const { from, to } = istDayRange(new Date())
    const [staffSnap, logsSnap] = await Promise.all([
      db.collection('employees').get(),
      db.collection('attendanceLogs')
        .where('loginTime', '>=', Timestamp.fromDate(from))
        .where('loginTime', '<=', Timestamp.fromDate(to))
        .get(),
    ])
    const inIds = new Set(logsSnap.docs.map((d) => String(d.data().employeeId)))
    const missing = staffSnap.docs.filter((d) => !d.data().disabled && !inIds.has(d.id)).map((d) => String(d.data().name))
    if (missing.length === 0) {
      logger.info('telegramMorningCheck: everyone has punched in.')
      return
    }
    await sendTelegram('sendMessage', {
      chat_id: ownerId.value().trim(),
      text: `⏰ ${missing.length} not punched in yet (11 AM):\n${missing.map((n) => `• ${n}`).join('\n')}`,
    })
  }
)

/**
 * Every 15 minutes: finds anyone still punched in 8+ hours after login and
 * asks the owner, with buttons, whether to punch them out. Each person is
 * asked once; "Not yet" asks again after 2 hours. Tracked in
 * telegramPunchAsks/{attendanceLogId} so a restart never double-asks.
 */
export const telegramPunchOutCheck = onSchedule(
  { schedule: '*/15 * * * *', timeZone: 'Asia/Kolkata', region: 'us-central1', secrets: [botToken, ownerId] },
  async () => {
    const db = getFirestore()
    const now = Date.now()
    const open = await db.collection('attendanceLogs').where('logoutTime', '==', null).get()
    for (const d of open.docs) {
      const log = d.data()
      const loginMs = (log.loginTime as Timestamp).toMillis()
      if (now - loginMs < WORKDAY_HOURS * HOUR || now - loginMs > LOOKBACK_MS) continue

      const askRef = db.doc(`telegramPunchAsks/${d.id}`)
      const ask = (await askRef.get()).data()
      if (ask && !(ask.status === 'keep' && now >= ask.nextAskAt)) continue

      const emp = (await db.doc(`employees/${log.employeeId}`).get()).data()
      const name = String(emp?.name ?? 'An employee')
      const hours = Math.round(((now - loginMs) / HOUR) * 10) / 10
      const sent = await sendTelegram('sendMessage', {
        chat_id: ownerId.value().trim(),
        text: `⚠️ ${name} punched in at ${istTime(loginMs)} and is still punched in (${hours} hours). Punch out?`,
        reply_markup: {
          inline_keyboard: [
            [{ text: `✅ Punch out at ${WORKDAY_HOURS} hrs (${istTime(loginMs + WORKDAY_HOURS * HOUR)})`, callback_data: `po:8:${d.id}` }],
            [{ text: `⏱ Punch out now (${istTime(now)})`, callback_data: `po:now:${d.id}` }],
            [{ text: '❌ Not yet', callback_data: `po:keep:${d.id}` }],
          ],
        },
      })
      if (sent) await askRef.set({ status: 'pending', askedAt: now, employeeId: log.employeeId })
    }
  }
)

/**
 * Handles a tap on one of the buttons above (callback_data "po:<8|now|keep>:<logId>").
 * Returns the text to show in place of the question.
 */
export async function handlePunchOutCallback(data: string): Promise<string> {
  const db = getFirestore()
  const [, action, logId] = data.split(':')
  if (!logId || !['8', 'now', 'keep'].includes(action)) return 'Unknown button.'

  const logRef = db.doc(`attendanceLogs/${logId}`)
  const log = (await logRef.get()).data()
  if (!log) return 'That attendance record no longer exists.'
  const emp = (await db.doc(`employees/${log.employeeId}`).get()).data()
  const name = String(emp?.name ?? 'Employee')
  if (log.logoutTime) return `${name} is already punched out (${istTime((log.logoutTime as Timestamp).toMillis())}). Nothing changed.`

  if (action === 'keep') {
    await db.doc(`telegramPunchAsks/${logId}`).set({ status: 'keep', nextAskAt: Date.now() + REASK_AFTER_MS }, { merge: true })
    return `👍 ${name} stays punched in. I will ask again in 2 hours.`
  }

  const loginMs = (log.loginTime as Timestamp).toMillis()
  const outMs = action === '8' ? loginMs + WORKDAY_HOURS * HOUR : Date.now()
  const totalHours = Math.round(((outMs - loginMs) / HOUR) * 100) / 100
  const overtimeHours = Math.round(Math.max(totalHours - WORKDAY_HOURS, 0) * 100) / 100
  await logRef.update({
    logoutTime: Timestamp.fromMillis(outMs),
    logoutLat: log.loginLat,
    logoutLng: log.loginLng,
    totalHours,
    overtimeHours,
    punchedOutBy: 'telegram',
  })

  // Close the live-tracking session too, so the route is computed and GPS stops counting.
  const sessions = await db.collection('trackingSessions').where('attendanceLogId', '==', logId).where('status', '==', 'active').get()
  for (const s of sessions.docs) await s.ref.update({ endTime: Timestamp.fromMillis(outMs), status: 'completed' })

  await db.doc(`telegramPunchAsks/${logId}`).set({ status: 'done', doneAt: Date.now() }, { merge: true })
  return `✅ ${name} punched out at ${istTime(outMs)} (${totalHours} hours).`
}
