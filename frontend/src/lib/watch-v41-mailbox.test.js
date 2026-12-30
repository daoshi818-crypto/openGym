import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindRuntime, runtime } from '../../../watch-app/src/lib/runtime.js'
import { applyWatchReportToState, normalizeWatchTelemetry } from './watch-telemetry.js'
import { workoutCaloriesOf } from './workout-calories.js'

afterEach(() => {
  vi.useRealTimers()
  bindRuntime({})
})

describe('Watch V4.1 zero-queue single-slot & telemetry contracts', () => {
  it('coalesces 5 rapid same-slot weight edits into at most 1 in-flight + 1 final dirty value (zero queue)', async () => {
    vi.resetModules()
    const callbacks = []
    const sent = []
    const mem = new Map()
    const storage = {
      getSync: ({ key }) => mem.get(key),
      set: ({ key, value, success }) => { mem.set(key, JSON.parse(JSON.stringify(value))); success?.() },
    }
    const connect = {
      getReadyState: ({ success }) => success({ status: 1 }),
      send: ({ data, success }) => {
        sent.push(data)
        if (data.t === 'weight' && data.phoneLed) callbacks.push(success)
        else success?.()
      },
    }
    vi.doMock('@blueos.storage.storage', () => ({ default: storage }))
    vi.doMock('@blueos.bluexlink.connectionManager', () => ({ default: { instance: () => connect } }))
    bindRuntime({})
    const rpc = await import('../../../watch-app/src/lib/rpc.js')
    const session = await import('../../../watch-app/src/lib/session.js')
    session.startSession({ sid: 's1', name: 'Push', protocolVersion: 4, sessionOrigin: 'phone',
      phoneSession: { sid: 's1', generation: 's1' },
      exercises: [{ entryInstanceId: 'e1', name: 'Bench', sets: 1, setIds: ['r1'], reps: 8, weight: 60, restSec: 60 }] })
    rpc.startServer({})
    connect.onOpen?.()
    const hello = sent.find(m => m.t === 'hello')
    expect(hello).toMatchObject({ protocolVersion: 4, v41: true })
    expect(typeof hello.watchTs).toBe('number')

    // Simulate phone HELLO_ACK with clock calibration & lightweight todayRoutine
    connect.onMessage?.({ data: {
      t: 'hello_ack', protocolVersion: 4, v41: true, linkEpoch: hello.linkEpoch,
      phoneTs: Date.now() + 2500,
      todayRoutine: { rid: 'r-push', name: 'Push A', exCount: 5, setCount: 18 },
      capabilities: { stateSnapshot: true, deviceSelection: true, sessionPresence: true },
    } })
    expect(Math.abs(runtime().clockOffsetMs - 2500)).toBeLessThan(200)
    expect(runtime().todayRoutine).toEqual({ rid: 'r-push', name: 'Push A', exCount: 5, setCount: 18 })
    runtime().phoneSessionPresence = { active: true, sid: 's1', generation: 's1', lastSeenAt: Date.now() }

    // Fire 5 rapid weight edits on the same set while the first packet is still in flight
    for (const w of [60, 62.5, 65, 67.5, 70]) {
      rpc.sendControl({
        t: 'weight', sid: 's1', eventId: 'ev-' + w, entryInstanceId: 'e1', setId: 'r1',
        ex: 0, set: 1, weight: w, source: 'watch', phoneLed: true, protocolVersion: 4,
        phoneSessionGeneration: 's1', linkEpoch: hello.linkEpoch,
      })
    }
    // Strictly 1 packet in flight, and dirty map holds only the final value (70) — zero queue!
    expect(callbacks).toHaveLength(1)
    expect(runtime().rpc.liveDirty.size).toBe(1)
    expect([...runtime().rpc.liveDirty.values()][0].msg.weight).toBe(70)

    // Drain in-flight packets
    while (callbacks.length) callbacks.shift()()
    const weights = sent.filter(m => m.t === 'weight').map(m => m.weight)
    expect(weights).toEqual([60, 70])
  })

  it('keeps phone-only workout finish & calories completely safe without watch telemetry', () => {
    const phoneOnlyWorkout = {
      id: 'w-phone-only', d: '2026-12-26', start: 1000, end: 3601000,
      entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: true, at: 500000 }] }],
    }
    expect(normalizeWatchTelemetry(null)).toBeNull()
    expect(normalizeWatchTelemetry(undefined)).toBeNull()
    expect(normalizeWatchTelemetry({})).toBeNull()
    expect(workoutCaloriesOf(phoneOnlyWorkout)).toEqual({ status: 'missing', kcal: null, source: null, updatedAt: null })
    expect(applyWatchReportToState({ active: null, workouts: [phoneOnlyWorkout] }, 'nonexistent', { kcal: 120 })).toEqual({ matched: false, workoutId: null })
  })

  it('ingests full GT1 telemetry into saved history workout and interpolates phone-ticked set HR', () => {
    const saved = {
      id: 'w-gt1', watchSid: 'sid-gt1', d: '2026-12-26', start: 1000, end: 11000,
      entries: [{
        id: '0025',
        sets: [
          { w: 80, r: 8, done: true, at: 3500, hr: 142 }, // watch-ticked: keep exact hr
          { w: 80, r: 8, done: true, at: 8500 },           // phone-ticked: interpolate from curve
        ],
      }],
    }
    const S = { active: null, workouts: [saved] }
    const res = applyWatchReportToState(S, 'sid-gt1', {
      kcal: 318, avgHr: 134, maxHr: 171, minHr: 92,
      aerobicEffect: 2.8, anaerobicEffect: 1.4, trainingLoad: 74, recoveryMinutes: 180,
      fatBurnDuration: 900, fatBurnPercent: 48, fatBurnEffect: 2.1,
      hrCurve: [100, 120, 140, 160, 150],
      hrZones: { bounds: [110, 130, 150, 170, 190], seconds: [120, 480, 720, 300, 60] },
    })
    expect(res).toEqual({ matched: true, workoutId: 'w-gt1' })
    expect(saved.watchTelemetry).toMatchObject({
      kcal: 318, avgHr: 134, maxHr: 171, minHr: 92,
      aerobicEffect: 2.8, anaerobicEffect: 1.4, trainingLoad: 74, recoveryMinutes: 180,
    })
    expect(saved.entries[0].sets[0].hr).toBe(142)
    expect(saved.entries[0].sets[1].hr).toBe(160)
    expect(workoutCaloriesOf(saved)).toMatchObject({ status: 'available', kcal: 318, source: 'watch_estimate' })
  })
})
