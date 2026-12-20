import { describe, it, expect } from 'vitest'
import { finishCompare, trendOf } from './finish-compare.js'

const set = (w, r, extra = {}) => ({ w, r, done: true, ...extra })
const routine = { id: 'r1', name: 'A', prog: 'linear', ex: [{ id: 'bench', sets: 3, reps: 5, weight: 60, mode: 'reps' }] }
const workout = (id, d, sets, more = {}) => ({ id, d, start: Date.parse(d + 'T10:00:00'), end: Date.parse(d + 'T11:00:00'),
  entries: [{ id: 'bench', rid: 'r1', target: { ...routine.ex[0] }, sets }], ...more })

describe('last time and next time on the finish summary (#324)', () => {
  it('compares by the heaviest set, then by reps', () => {
    expect(trendOf([set(62.5, 5)], [set(60, 6)])).toBe(1)
    expect(trendOf([set(60, 5), set(60, 5)], [set(60, 5), set(60, 6)])).toBe(-1)
    expect(trendOf([set(60, 5)], [set(60, 5)])).toBe(0)
    expect(trendOf([set(60, 5)], null)).toBeNull()
  })
  it('uses the lightest assistance for trends and preserves assisted next-step direction', () => {
    const id = 'custom-assisted-pull-up'
    const cfg = { id, assisted: true, mode: 'reps', sets: 1, reps: 5, weight: 20, inc: 5, prog: 'linear' }
    const routine = { id: 'assist-routine', name: 'Pull-ups', ex: [cfg] }
    const prev = { id: 'w1', d: '2026-10-01', start: Date.parse('2026-10-01T10:00:00Z'), entries: [
      { id, rid: routine.id, target: cfg, sets: [set(30, 5)] },
    ] }
    const now = { id: 'w2', d: '2026-10-03', start: Date.parse('2026-10-03T10:00:00Z'), entries: [
      { id, rid: routine.id, target: cfg, sets: [set(20, 5)] },
    ] }
    const [row] = finishCompare({ unit: 'kg', routines: [routine], workouts: [prev, now] }, now)
    expect(trendOf([set(20, 5)], [set(30, 5)], cfg)).toBe(1)
    expect(row.trend).toBe(1)
    expect(row.next).toMatchObject({ w: 15, kind: 'up' })
  })
  it('finds the previous session of the exercise and leaves warm-ups out', () => {
    const prev = workout('w1', '2026-10-01', [set(20, 5, { phase: 'warmup' }), set(60, 5), set(60, 5), set(60, 4)])
    const now = workout('w2', '2026-10-03', [set(60, 5), set(60, 5), set(60, 5)])
    const st = { unit: 'kg', routines: [routine], workouts: [prev, now], exWeights: {} }
    const [row] = finishCompare(st, now)
    expect(row.last).toEqual([{ w: 60, r: 5 }, { w: 60, r: 5 }, { w: 60, r: 4 }])
    expect(row.trend).toBe(1)
    expect(row.next).toBeTruthy()
    expect(row.next.w).toBeGreaterThanOrEqual(60)
  })
  it('a first time has no last, and a workout out of progression has no next', () => {
    const now = workout('w1', '2026-10-03', [set(60, 5)], { noProg: true })
    const [row] = finishCompare({ unit: 'kg', routines: [routine], workouts: [now] }, now)
    expect(row.last).toBeNull()
    expect(row.trend).toBeNull()
    expect(row.next).toBeNull()
  })
})
