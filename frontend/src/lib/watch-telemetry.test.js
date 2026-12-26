import { describe, expect, it } from 'vitest'
import { applyWatchReportToState, applyWatchTelemetryToWorkout, interpolateSetHeartRates, normalizeWatchTelemetry } from './watch-telemetry.js'

describe('watch telemetry ingestion', () => {
  it('normalizes present metrics and leaves missing values absent', () => {
    expect(normalizeWatchTelemetry({ kcal: '42', avgHr: null, maxHr: 'bad', hrCurve: [100, 0, 120], aerobicEffect: '2.4' }))
      .toEqual({ kcal: 42, aerobicEffect: 2.4, hrCurve: [100, 120] })
    expect(normalizeWatchTelemetry(null)).toBeNull()
    expect(applyWatchTelemetryToWorkout(null, 'sid', {})).toBeNull()
    expect(applyWatchReportToState({}, 'sid', {})).toEqual({ matched: false, workoutId: null })
  })
  it('interpolates phone-ticked sets from the bounded curve', () => {
    const workout = { start: 1000, end: 5000, rows: [[{ done: true, at: 1000 }, { done: true, at: 3000 }, { done: true, at: 5000 }]] }
    interpolateSetHeartRates(workout, { hrCurve: [100, 120, 140] })
    expect(workout.rows[0].map(set => set.hr)).toEqual([100, 120, 140])
    expect(interpolateSetHeartRates({ rows: [] }, null).rows).toEqual([])
  })
  it('matches active and saved workouts and preserves calorie segment compatibility', () => {
    const active = { watchSid: 'live', rows: [] }
    const saved = { id: 'saved-id', watchSids: ['old'], rows: [] }
    const state = { active, workouts: [saved] }
    expect(applyWatchReportToState(state, 'live', { kcal: 12, updatedAt: 10 })).toEqual({ matched: true, workoutId: 'live' })
    expect(applyWatchReportToState(state, 'old', { kcal: 21, updatedAt: 11 })).toEqual({ matched: true, workoutId: 'saved-id' })
    expect(saved.watchSegments.old).toMatchObject({ calories: 21, at: 11 })
    expect(saved.watchTelemetry.kcal).toBe(21)
  })
})
