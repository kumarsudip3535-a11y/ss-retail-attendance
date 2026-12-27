import { describe, expect, it } from 'vitest'
import { suggestNextEmployeeId } from '@/utils/employeeId'

describe('suggestNextEmployeeId', () => {
  it('continues the EMP001 pattern', () => {
    expect(suggestNextEmployeeId(['EMP001', 'EMP002', 'EMP007'])).toBe('EMP008')
  })
  it('grows past 999 without losing the prefix', () => {
    expect(suggestNextEmployeeId(['EMP999'])).toBe('EMP1000')
  })
  it('uses the most common prefix', () => {
    expect(suggestNextEmployeeId(['EMP001', 'EMP002', 'X9'])).toBe('EMP003')
  })
  it('returns empty when there is nothing to learn from', () => {
    expect(suggestNextEmployeeId([])).toBe('')
    expect(suggestNextEmployeeId(['abc'])).toBe('')
  })
})
