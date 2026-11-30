import { describe, expect, it } from 'vitest'
import { analyzeStaleWorkout, STALE_IDLE_MS, STALE_OVERNIGHT_MS, INFERRED_FINISH_BUFFER_MS } from './stale-workout.js'

const H = 60 * 60 * 1000
const M = 60 * 1000

describe('analyzeStaleWorkout (phone overnight P1 recovery)', () => {
  it('returns null for a fresh active workout', () => {
    const start = new Date(2026, 10, 29, 19, 0, 0).getTime()
    const active = { start, name: '推日', entries: [{ sets: [{ done: true, at: start + 20 * M }] }] }
    expect(analyzeStaleWorkout(active, start + 50 * M)).toBeNull()
  })

  it('auto-discards a stale empty workout with zero completed sets', () => {
    const start = new Date(2026, 10, 28, 20, 0, 0).getTime()
    const now = new Date(2026, 10, 29, 9, 0, 0).getTime()
    const active = { start, name: '腿日', entries: [{ sets: [{ done: false }, { done: false }] }] }
    const info = analyzeStaleWorkout(active, now)
    expect(info).toMatchObject({ action: 'auto_discard', doneSets: 0, totalSets: 2, crossedDay: true })
  })

  it('prompts save with inferred real duration based on last completed set + 2 min buffer', () => {
    const start = new Date(2026, 10, 28, 19, 0, 0).getTime()
    const lastSet = start + 52 * M
    const now = new Date(2026, 10, 29, 10, 0, 0).getTime()
    const active = {
      start,
      name: '推日',
      entries: [{ sets: [{ done: true, at: start + 10 * M }, { done: true, at: lastSet }, { done: false }] }],
    }
    const info = analyzeStaleWorkout(active, now)
    expect(info).toMatchObject({
      action: 'prompt_save',
      doneSets: 2,
      totalSets: 3,
      inferredEnd: lastSet + INFERRED_FINISH_BUFFER_MS,
      inferredDurationMin: 54,
      crossedDay: true,
    })
  })

  it('triggers after crossing midnight once >= 2 hours idle even if < 4 hours total', () => {
    const start = new Date(2026, 10, 28, 22, 30, 0).getTime()
    const lastSet = new Date(2026, 10, 28, 23, 10, 0).getTime()
    const now = lastSet + STALE_OVERNIGHT_MS + 60_000
    const active = { start, entries: [{ sets: [{ done: true, at: lastSet }] }] }
    expect(analyzeStaleWorkout(active, now)?.action).toBe('prompt_save')
  })

  it('triggers on same day when idle >= 4 hours', () => {
    const start = new Date(2026, 10, 29, 8, 0, 0).getTime()
    const lastSet = start + 30 * M
    const now = lastSet + STALE_IDLE_MS
    const active = { start, entries: [{ sets: [{ done: true, at: lastSet }] }] }
    expect(analyzeStaleWorkout(active, now)?.action).toBe('prompt_save')
  })

  it('ignores workout editor or backfill sessions', () => {
    const start = new Date(2026, 10, 20, 8, 0, 0).getTime()
    const now = new Date(2026, 10, 29, 8, 0, 0).getTime()
    expect(analyzeStaleWorkout({ start, editingWorkoutId: 'w1', entries: [] }, now)).toBeNull()
    expect(analyzeStaleWorkout({ start, backfill: { date: '2026-11-20' }, entries: [] }, now)).toBeNull()
  })
})
