import { describe, expect, it } from 'vitest'
import { weeklyWeights, logWeighIn } from './bodyweight.js'

// Discord 'Weight': every weigh-in, week by week, with the week's mean.
describe('weeklyWeights', () => {
  // 2026-09-07 is a Monday, 2026-09-13 the Sunday after it.
  const log = [
    { d: '2026-09-01', w: 81 },
    { d: '2026-09-03', w: 80 },
    { d: '2026-09-07', w: 80.5 },
    { d: '2026-09-09', w: 79.5 },
    { d: '2026-09-13', w: 79 },
  ]

  it('groups by the profile\'s week, newest week and newest weigh-in first, with means and changes', () => {
    const weeks = weeklyWeights(log, 1)
    expect(weeks.map(w => w.key)).toEqual(['2026-09-07', '2026-08-31'])
    expect(weeks[0]).toMatchObject({ n: 3, avg: 79.66666666666667 })
    expect(weeks[0].entries.map(b => b.d)).toEqual(['2026-09-13', '2026-09-09', '2026-09-07'])
    expect(weeks[1]).toMatchObject({ n: 2, avg: 80.5, delta: null })
    expect(weeks[0].delta).toBeCloseTo(-0.8333, 3)
  })

  it('moves the boundary with a Sunday week start', () => {
    const weeks = weeklyWeights(log, 0)
    expect(weeks.map(w => [w.key, w.n])).toEqual([['2026-09-13', 1], ['2026-09-06', 2], ['2026-08-30', 2]])
  })

  it('compares with the last week that has weigh-ins, not the calendar week before', () => {
    const weeks = weeklyWeights([{ d: '2026-08-03', w: 82 }, { d: '2026-09-07', w: 80 }], 1)
    expect(weeks[0].delta).toBe(-2)
  })

  it('does not rely on the stored order and skips entries it cannot place', () => {
    const weeks = weeklyWeights([{ d: '2026-09-09', w: 79 }, { d: '2026-09-07', w: 81 }, { w: 70 }, { d: '2026-09-08', w: 0 }, null], 1)
    expect(weeks).toHaveLength(1)
    expect(weeks[0]).toMatchObject({ n: 2, avg: 80 })
    expect(weeks[0].entries.map(b => b.d)).toEqual(['2026-09-09', '2026-09-07'])
    expect(weeklyWeights(undefined, 1)).toEqual([])
  })
})

describe('logWeighIn', () => {
  const at = iso => new Date(iso).getTime()

  it('logs a weigh-in on its day and time, sorted', () => {
    const S = {}
    logWeighIn(S, 82.4, at('2026-10-15T07:00:00'))
    expect(S.bodyweight[0]).toMatchObject({ d: '2026-10-15', w: 82.4 })
    expect(S.bodyweight[0].ins[0]).toMatchObject({ at: '07:00', w: 82.4 })
  })

  // #859: a second weigh-in the same day joins the first, at its time; the morning one stays the day's.
  it('adds a second weigh-in to that day at its time, the first staying the day\'s value', () => {
    const S = { bodyweight: [{ d: '2026-10-15', w: 82, t: 1, src: 'health' }] }
    logWeighIn(S, 81, at('2026-10-15T21:00:00'))
    expect(S.bodyweight).toHaveLength(1)
    expect(S.bodyweight[0].ins.map(r => [r.id, r.at, r.w, r.src || null])).toEqual([['0', null, 82, 'health'], [S.bodyweight[0].ins[1].id, '21:00', 81, null]])
    expect(S.bodyweight[0]).toMatchObject({ d: '2026-10-15', w: 82, t: at('2026-10-15T21:00:00') })
    expect(S.bodyweight[0].src).toBeUndefined()
  })

  it('corrects the weigh-in of the same minute instead of adding one', () => {
    const S = {}
    logWeighIn(S, 81, at('2026-10-15T07:00:00'))
    logWeighIn(S, 80.6, at('2026-10-15T07:00:30'))
    expect(S.bodyweight[0].ins.map(r => [r.at, r.w])).toEqual([['07:00', 80.6]])
  })

  it('starts the list on a profile that has none', () => {
    const S = {}
    expect(logWeighIn(S, 80, at('2026-10-15T07:00:00'))).toBe(true)
    expect(S.bodyweight).toHaveLength(1)
  })

  it('refuses no weight', () => {
    const S = {}
    expect(logWeighIn(S, 0)).toBe(false)
    expect(S.bodyweight).toBeUndefined()
  })
})
