/**
 * Dates the API accepts exist in the calendar. Date parsing rolls an impossible day over
 * (2025-02-31 -> 2025-03-03); a scoring window or a sample date must never be moved that way.
 */
import { isIsoDate } from '../../src/utils/isoDate'
import { validateMeasurementInput } from '../../src/score/measurements'

describe('isIsoDate', () => {
  it.each(['2025-01-31', '2024-02-29', '2025-03-10T08:30', '2025-03-10T08:30:15.25Z', '2025-03-10T23:59:59-03:00'])('accepts %s', (v) => {
    expect(isIsoDate(v)).toBe(true)
  })

  it.each(['2025-02-31', '2025-02-29', '2025-04-31', '2025-13-01', '2025-00-10', '2025-03-10T24:00', '2025-03-10T08:60',
    '2025-03-10T08:30:60', '2025-03-10T08:30+24:00', '10/03/2025', '', 20250310, null])('refuses %p', (v) => {
    expect(isIsoDate(v)).toBe(false)
  })
})

describe('measurement sample dates', () => {
  it('refuses a sample dated on a day that does not exist', () => {
    const errors = validateMeasurementInput({
      stationCode: 'MC0010', sampledAt: '2025-02-30', parameter: 'OD_mg_L_O2', value: 7.2, unit: 'mg/L O2', qualifier: null, source: 'MANUAL', sourceRef: 'laudo 42'
    } as never)
    expect(errors).toContain('sampledAt must be an ISO date that exists in the calendar')
  })
})
