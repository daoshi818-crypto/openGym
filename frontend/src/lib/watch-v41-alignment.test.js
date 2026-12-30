// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { watchPlanOf, watchSnapshotOf, watchWorkoutDTOOf } from './watch-workout.js'
import { applyWatchEvent } from './watch-events.js'
import { withExUnit, shownWeight } from './ex-unit.js'
import { summarizeWorkoutRows } from '../../../watch-app/src/lib/workout-summary.js'
import { loadWatchModule, watchPersistence } from './watch-test-harness.js'
import { applyEdit, applyRest } from '../../../watch-app/src/lib/protocol.js'

const BENCH = '0025'
const CURL = '0294'

function watchRuntime() {
  const { disk, ctx } = watchPersistence()
  Object.assign(ctx, { Date, console, applyEdit, applyRest })
  loadWatchModule('event-id', ctx, ['allocateEventIdentity', 'rememberEventAt'])
  loadWatchModule('close-journal', ctx, ['prepareClose', 'journalEntry'])
  loadWatchModule('session', ctx, ['loadState', 'save', 'startSession', 'toggleSet', 'checkSetPr',
    'buildSessionSummary', 'applySync', 'replacePlan'])
  return { ...ctx, disk }
}

const row = (extra = {}) => ({ w: 60, r: '8', done: false, at: 0, ...extra })
const lift = (id, rows, extra = {}) => ({
  id, entryInstanceId: id, name: id, sets: rows.length, reps: '8', weight: '60', rows, ...extra,
})
function startLift(h, exercises) {
  return h.startSession({ sid: 'rest-session', name: 'Rest', weightUnit: 'kg', protocolVersion: 2, exercises })
}
function complete(h, s, exIdx, setIdx) {
  s.exIdx = exIdx
  s.setIdx = setIdx
  return h.toggleSet(s, true)
}

describe('per-exercise weight units on the watch', () => {
  it('displays each exercise in its own unit and round-trips storedWeight without drift', () => {
    const state = {
      unit: 'kg', restSec: 90, workouts: [],
      exUnit: withExUnit({}, CURL, 'lb', 1),
      active: {
        start: 1234, name: 'Mixed units',
        entries: [
          { id: BENCH, entryInstanceId: 'e-bench', sets: [{ setId: 'b1', w: 60, r: 5 }] },
          { id: CURL, entryInstanceId: 'e-curl', sets: [{ setId: 'c1', w: 20.4117, r: 10 }] },
        ],
      },
    }

    const plan = watchPlanOf(state)
    expect(plan.workout.exercises.map(e => [e.weightUnit, e.weight, e.rows[0].w]))
      .toEqual([['kg', 60, 60], ['lb', 45, 45]])

    const snap = watchSnapshotOf(state, null, 2000)
    expect(snap.exercises.map(e => e.weightUnit)).toEqual(['kg', 'lb'])
    expect(snap.rows.map(rows => rows[0].w)).toEqual([60, 45])

    const active = state.active
    const entry = active.entries[1]
    const storedRow = entry.sets[0]
    const sendWeight = (weight, eventId, at) => applyWatchEvent(state, {
      sid: String(active.start), t: 'weight', ex: 1, set: 1,
      entryInstanceId: entry.entryInstanceId, setId: storedRow.setId,
      weight, weightUnit: 'lb', protocolVersion: 3, at, eventId,
    })

    expect(sendWeight('45', 'w1', 1)).toBe(true)
    expect(storedRow.w).toBe(20.4117)
    expect(shownWeight(state, CURL, storedRow.w)).toBe(45)

    expect(sendWeight('50', 'w2', 2)).toBe(true)
    expect(storedRow.w).toBe(22.6796)
    expect(shownWeight(state, CURL, storedRow.w)).toBe(50)

    expect(sendWeight('45', 'w3', 3)).toBe(true)
    expect(storedRow.w).toBe(20.4117)
    expect(shownWeight(state, CURL, storedRow.w)).toBe(45)
  })
})

describe('0.1 / 0.25 weightStep propagation', () => {
  const S = {
    unit: 'kg', wstep: { kg: 0.25, lb: 0.1 }, restSec: 90, workouts: [],
    exUnit: withExUnit({}, CURL, 'lb', 1),
    active: {
      start: 2234, name: 'Steps',
      entries: [
        { id: BENCH, entryInstanceId: 'e1', sets: [{ setId: 's1', w: 60, r: 5 }] },
        { id: CURL, entryInstanceId: 'e2', sets: [{ setId: 's2', w: 35, r: 8 }] },
        { id: BENCH, entryInstanceId: 'e3', target: { inc: 0.1 }, sets: [{ setId: 's3', w: 60, r: 5 }] },
      ],
    },
  }

  it('emits session and per-exercise steps in plan, snapshot and START_SESSION DTO', () => {
    const plan = watchPlanOf(S)
    expect(plan.weightStep).toBe(0.25)
    expect(plan.workout.exercises.map(e => e.weightStep)).toEqual([0.25, 0.1, 0.1])

    const snap = watchSnapshotOf(S, null, 2000)
    expect(snap.weightStep).toBe(0.25)
    expect(snap.exercises.map(e => e.weightStep)).toEqual([0.25, 0.1, 0.1])

    const dto = watchWorkoutDTOOf({ ...snap, name: snap.workout }, snap.sid, 'req-step')
    expect(dto.weightStep).toBe(0.25)
    expect(dto.exercises.map(e => e.weightStep)).toEqual([0.25, 0.1, 0.1])
  })

  it('preserves session and exercise steps through watch start, sync and plan replacement', () => {
    const h = watchRuntime()
    const plan = watchPlanOf(S)
    const s = h.startSession({ ...plan, name: plan.workout.name, exercises: plan.workout.exercises }, null)
    expect(s.weightStep).toBe(0.25)
    expect(s.workout.exercises.map(e => e.weightStep)).toEqual([0.25, 0.1, 0.1])

    const synced = plan.workout.exercises.map((e, i) => ({ ...e, weightStep: i === 0 ? 0.1 : 0.25 }))
    h.applySync(s, {
      sid: plan.sid, protocolVersion: 2, rev: 4, weightUnit: 'kg', weightStep: 0.1,
      workout: 'Steps', exercises: synced, rows: [],
    })
    expect(s.weightStep).toBe(0.1)
    expect(s.workout.exercises.map(e => e.weightStep)).toEqual([0.1, 0.25, 0.25])

    const replaced = plan.workout.exercises.map((e, i) => ({ ...e, weightStep: i === 1 ? 0.1 : 0.25 }))
    h.replacePlan(s, { sid: plan.sid, protocolVersion: 2, weightUnit: 'kg', weightStep: 0.25, name: 'Steps', exercises: replaced })
    expect(s.weightStep).toBe(0.25)
    expect(s.workout.exercises.map(e => e.weightStep)).toEqual([0.25, 0.1, 0.25])
  })
})

describe('toggleSet rest rules on the watch', () => {
  it('sets rest to 0 when completing the final undone set', () => {
    const h = watchRuntime()
    const s = startLift(h, [lift('A', [row(), row()], { restSec: 90 })])
    complete(h, s, 0, 0)
    expect(s.restTargetSec).toBe(90)
    complete(h, s, 0, 1)
    expect(s.restTargetSec).toBe(0)
    expect(s.restLeftSec).toBe(0)
    expect(s.restUntil).toBe(0)
  })

  it('lets a per-row restSec override the exercise rest', () => {
    const h = watchRuntime()
    const s = startLift(h, [lift('A', [row({ restSec: 42 }), row()], { restSec: 90 })])
    complete(h, s, 0, 0)
    expect(s.restTargetSec).toBe(42)
    expect(s.restLeftSec).toBe(42)
    expect(s.restUntil).toBeGreaterThan(0)
  })

  it('uses warmupRestSec between consecutive warmups, then the normal rest', () => {
    const h = watchRuntime()
    const s = startLift(h, [lift('A', [
      row({ warmup: true }), row({ warmup: true }), row(),
    ], { restSec: 90, warmupRestSec: 45 })])
    complete(h, s, 0, 0)
    expect(s.restTargetSec).toBe(45)
    complete(h, s, 0, 1)
    expect(s.restTargetSec).toBe(90)
  })

  it('uses sgGap mid-round and 0 when no gap is configured', () => {
    const h = watchRuntime()
    const pair = gap => startLift(h, [
      lift('A', [row()], { restSec: 120, sg: 'G', sgGap: gap, sgRest: 60 }),
      lift('B', [row()], { restSec: 90, sg: 'G', sgGap: gap, sgRest: 60 }),
      lift('C', [row()], { restSec: 80 }),
    ])

    const withGap = pair(15)
    complete(h, withGap, 0, 0)
    expect(withGap.restTargetSec).toBe(15)

    const noGap = pair(0)
    complete(h, noGap, 0, 0)
    expect(noGap.restTargetSec).toBe(0)
    expect(noGap.restUntil).toBe(0)
  })

  it('uses sgRest, then the max group rest, then the default at round end', () => {
    const h = watchRuntime()
    const make = ({ sgRest, aRest, bRest } = {}) => startLift(h, [
      lift('A', [row()], { restSec: aRest, sg: 'G', sgGap: 15, ...(sgRest != null ? { sgRest } : {}) }),
      lift('B', [row()], { restSec: bRest, sg: 'G', sgGap: 15, ...(sgRest != null ? { sgRest } : {}) }),
      lift('C', [row()], { restSec: 80 }),
    ])

    const withSgRest = make({ sgRest: 60, aRest: 120, bRest: 90 })
    complete(h, withSgRest, 0, 0)
    expect(withSgRest.restTargetSec).toBe(15)
    complete(h, withSgRest, 1, 0)
    expect(withSgRest.restTargetSec).toBe(60)

    const maxGroup = make({ aRest: 120, bRest: 90 })
    complete(h, maxGroup, 0, 0)
    complete(h, maxGroup, 1, 0)
    expect(maxGroup.restTargetSec).toBe(120)

    const fallback = make()
    complete(h, fallback, 0, 0)
    complete(h, fallback, 1, 0)
    expect(fallback.restTargetSec).toBe(90)
  })
})

describe('warmups and mixed units in summary volume', () => {
  const workout = {
    weightUnit: 'kg',
    exercises: [{ reps: '8', weightUnit: 'kg' }, { reps: '8', weightUnit: 'lb' }],
    rows: [
      [
        { w: '100', r: '10', done: true, at: 1, warmup: true, pr: ['weight'] },
        { w: '100', r: '5', done: true, at: 2, pr: ['weight'] },
        { w: '100', r: '5', done: false, at: 0 },
      ],
      [
        { w: '100', r: '10', done: true, at: 3, pr: ['e1rm'] },
      ],
    ],
  }

  it('excludes warmups and converts lb volume to kg in summarizeWorkoutRows', () => {
    expect(summarizeWorkoutRows(workout)).toEqual({
      totalSets: 3,
      doneSets: 2,
      completedVolume: 953.592,
      completed: { exIdx: 1, setIdx: 0, at: 3 },
      prCount: 2,
    })
  })

  it('excludes warmups from buildSessionSummary volume and converts mixed units to kg', () => {
    const h = watchRuntime()
    const summary = h.buildSessionSummary({
      sid: 'summary-1',
      startedAt: Date.now() - 600000,
      segmentStartedAt: Date.now() - 600000,
      weightUnit: 'kg',
      workout,
    }, null, Date.now())

    expect(summary.volume).toBe(953.592)
    expect(summary.prCount).toBe(2)
    expect(summary.sets.filter(s => s.warmup !== true)).toHaveLength(2)
    expect(summary.sets.filter(s => s.warmup === true)).toHaveLength(1)
  })
})

describe('checkSetPr detection and prCount', () => {
  it('detects weight and e1rm PRs with rep-limit and warmup guards', () => {
    const h = watchRuntime()
    const ex = { prBase: { bestWeight: 100, bestE1rm: 120 } }

    expect(h.checkSetPr(ex, { w: 105, r: '8' })).toEqual(['weight', 'e1rm'])
    expect(h.checkSetPr(ex, { w: 100, r: '8' })).toEqual(['e1rm'])
    expect(h.checkSetPr(ex, { w: 101, r: '15' })).toEqual(['weight'])
    expect(h.checkSetPr(ex, { w: 95, r: '5' })).toBeNull()
    expect(h.checkSetPr(ex, { w: 200, r: '5', warmup: true })).toBeNull()
  })

  it('stores PRs on completed work sets and counts them in both summaries', () => {
    const h = watchRuntime()
    const s = startLift(h, [lift('A', [
      row({ w: 105, r: '8' }),
      row({ w: 100, r: '8' }),
    ], { prBase: { bestWeight: 100, bestE1rm: 120 } })])

    expect(complete(h, s, 0, 0).pr).toEqual(['weight', 'e1rm'])
    expect(complete(h, s, 0, 1).pr).toEqual(['e1rm'])
    expect(summarizeWorkoutRows(s.workout).prCount).toBe(3)
    expect(h.buildSessionSummary(s, null, Date.now()).prCount).toBe(3)
  })
})
