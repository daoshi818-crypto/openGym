import { describe, it, expect } from 'vitest'
import { watchHealthConnectRecords } from './watch-health-connect.js'

const at = Date.now() - 10000
const sum = (type, value, end = at) => ({ type, kind: 'sum', value, startTime: at - 3600000, at: end })
const data = records => ({ source: 'blueos-local', records })
describe('watch health export semantics', () => {
  it('coalesces cumulative totals by source interval instead of accumulating them', () => {
    const rows = watchHealthConnectRecords(data([sum('STEP_COUNT', 100, at - 1000), sum('STEP_COUNT', 110)]))
    expect(rows).toHaveLength(1)
    expect(rows[0].value).toBe(110)
    expect(rows[0].id).toBe(watchHealthConnectRecords(data([sum('STEP_COUNT', 100)]))[0].id)
  })
  it('keeps total calories as total calories with the original interval', () => {
    expect(watchHealthConnectRecords(data([sum('CALORIES', 900)]))[0]).toMatchObject({ type: 'CALORIES', startTime: at - 3600000, at, value: 900 })
  })
  it('does not manufacture intervals, sleep, intensity, cadence or extrema samples', () => {
    const records = ['HEART_RATE', 'HEART_RATE_STEP', 'SLEEP_STATUS', 'WALKING_STATUS', 'WALKING_SPEED', 'STRESS'].map(type => ({ type, kind: 'sample', at, value: type.startsWith('HEART') ? 70 : 1 }))
    records.push({ type: 'SPO2', kind: 'min', startTime: at - 1000, at, value: 90 }, sum('STANDING', 4), sum('INTENSITY_SPORT', 20))
    expect(watchHealthConnectRecords(data(records))).toEqual([])
  })
  it('requires direct watch provenance and rejects malformed records', () => {
    expect(watchHealthConnectRecords({ records: [sum('STEP_COUNT', 10)] })).toEqual([])
    expect(watchHealthConnectRecords({ source: 'health-connect', records: [sum('STEP_COUNT', 10)] })).toEqual([])
    expect(watchHealthConnectRecords(data([sum('STEP_COUNT', 1.5), { ...sum('DISTANCE', 10), startTime: at }]))).toEqual([])
  })
  it('exports only actual resting heart rate and oxygen sample points', () => {
    const rows = watchHealthConnectRecords(data([{ type: 'SPO2', kind: 'sample', at, value: 97 }, { type: 'HEART_RATE_RESTING', kind: 'sample', at, value: 62 }]))
    expect(rows).toHaveLength(2)
    expect(rows.every(row => !('startTime' in row))).toBe(true)
  })
  it('declines overlapping totals from changed source interval origins', () => {
    expect(watchHealthConnectRecords(data([sum('DISTANCE', 100), { ...sum('DISTANCE', 200, at + 1000), startTime: at - 1000 }]))).toEqual([])
  })
  it('exports paired heart rate and cadence with actual timestamps in one bucket', () => {
    const start = Math.floor(at / 300000) * 300000 + 1000
    for (const type of ['HEART_RATE', 'WALKING_SPEED']) {
      const first = { type, kind: 'sample', at: start + 1000, value: 80, previous: { at: start, value: 75 } }
      const second = { ...first, at: start + 2000, value: 85 }
      const rows = watchHealthConnectRecords(data([first, second]))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ at: second.at, previous: first.previous, value: 85 })
      expect(rows[0].id).toBe(watchHealthConnectRecords(data([first]))[0].id)
      expect(watchHealthConnectRecords(data([{ ...first, previous: { at: start - 2000, value: 75 } }]))).toEqual([])
    }
  })
})
