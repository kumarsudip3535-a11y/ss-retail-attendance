import { afterEach, describe, expect, it, vi } from 'vitest'
import { Timestamp } from 'firebase/firestore'
import { computePunchOut } from '@/services/attendanceService'
import type { AttendanceLog } from '@/types'

const LOGIN = new Date('2026-12-28T04:00:00Z').getTime()
const log = (ms: number) =>
  ({ id: 'L1', employeeId: 'E1', loginTime: Timestamp.fromMillis(ms), loginLat: 1, loginLng: 2 }) as unknown as AttendanceLog

describe('computePunchOut', () => {
  afterEach(() => vi.useRealTimers())

  it('no overtime at exactly 8 hours', () => {
    vi.useFakeTimers().setSystemTime(LOGIN + 8 * 3600000)
    const r = computePunchOut(log(LOGIN), 0, 0)
    expect(r.totalHours).toBe(8)
    expect(r.overtimeHours).toBe(0)
  })
  it('counts overtime past 8 hours', () => {
    vi.useFakeTimers().setSystemTime(LOGIN + 10.5 * 3600000)
    const r = computePunchOut(log(LOGIN), 0, 0)
    expect(r.totalHours).toBe(10.5)
    expect(r.overtimeHours).toBe(2.5)
  })
  it('never reports negative overtime for a short day', () => {
    vi.useFakeTimers().setSystemTime(LOGIN + 3 * 3600000)
    expect(computePunchOut(log(LOGIN), 0, 0).overtimeHours).toBe(0)
  })
})
