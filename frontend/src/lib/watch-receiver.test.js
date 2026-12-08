// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyEdit, applyRest, restOf, applyFocus } from '../../../watch-app/src/lib/protocol.js'
import { loadWatchModule, watchPersistence, watchInteractionDeps, queryWatchV4 } from './watch-test-harness.js'
import { effortScaleOf, effortValueOf, effortKindOf, stepEffortValue, effortMeaning, effortSummaryText, formatEffort } from '../../../watch-app/src/lib/effort-scale.js'
import { createDurableWatchLifecycle } from './watch-commit.js'

// Execute the shipped watch JS and page scripts with only the device APIs replaced.
const source = path => readFileSync(new URL('../../../watch-app/src/' + path, import.meta.url), 'utf8')
const imports = /^import[\s\S]*?from ['"][^'"]+['"]\r?$/gm
function transport(connection, extra = {}, shared = {}) {
  const { disk, ctx } = watchPersistence(new Map(), shared)
  Object.assign(ctx, {
    interconnect: { instance: () => connection },
    loadState: extra.loadState || (() => ({})), save: extra.save || (() => {}),
    closeSession: extra.closeSession || (() => {}),
    buildSessionSummary: extra.buildSessionSummary || (() => ({ sets: [] })),
    summaryEventOf: extra.summaryEventOf || (() => ({})),
    retryStorage() {}, WATCH_VERSION: 'test-watch', console, Date,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, ...extra,
  })
  loadWatchModule('event-id', ctx, ['allocateEventIdentity', 'rememberEventAt'])
  loadWatchModule('close-journal', ctx, ['pendingSummaries', 'pendingEntry', 'journalEntry', 'prepareClose', 'releaseCandidate', 'markPhase', 'markDelivered'])
  // rpc.js is loaded last so its own handlers win; it needs the session/dep surface above.
  loadWatchModule('rpc', ctx, ['startServer', 'sendControl', 'sendEvent', 'sendLiveValue', 'pendingCount', 'persistenceStatus', 'replayPendingEvents'])
  const { startServer, sendControl, sendEvent, sendLiveValue, pendingCount, persistenceStatus, replayPendingEvents } = ctx
  return { startServer, sendControl, sendEvent, sendLiveValue, pendingCount, persistenceStatus, replayPendingEvents, disk, sent: connection.sent }
}
function connection() {
  const sent = []
  return { sent, send({ data, success }) { sent.push(data); success() },
    getReadyState({ success }) { success({ status: 1 }) } }
}
function acknowledgePeer(c, protocolVersion = 2) {
  c.onMessage({ data: { t: 'hello_ack', protocolVersion } })
}
function page(path, deps) {
  const script = source(path).match(/<script>([\s\S]*?)<\/script>/)[1]
  const context = { ...watchInteractionDeps, phoneConflict: () => null, setInterval: () => 1, clearInterval() {}, replayPendingEvents() {}, setTimeout: () => 1, clearTimeout() {}, console, WATCH_VERSION: 'test-watch', applyEdit, applyRest, restOf, applyFocus, persistenceStatus: () => ({}), storageStatus: () => ({}), synchronizationStatus: () => ({}), pendingCount: () => 0,
    effortScaleOf, effortValueOf, effortKindOf, stepEffortValue, effortMeaning, effortSummaryText, formatEffort, crownTick: () => {},
    storage: { getSync: () => null, set() {} }, replacePlan() {}, ...deps }
  runInNewContext(script.replace(imports, '').replace('export default', 'this.page ='), context)
  return { ...context.page, ...context.page.data }
}
function session(shared = {}) {
  const { disk, ctx } = watchPersistence(new Map(), shared)
  Object.assign(ctx, { console, Date, applyEdit, applyRest })
  loadWatchModule('event-id', ctx, ['allocateEventIdentity', 'rememberEventAt'])
  loadWatchModule('close-journal', ctx, ['prepareClose', 'releaseCandidate', 'pendingSummaries', 'pendingEntry', 'journalEntry', 'markPhase', 'markDelivered'])
  loadWatchModule('session', ctx, ['loadState', 'startSession', 'save', 'replacePlan', 'applySync', 'nextUndone', 'nextUndoneFrom',
    'setRowValue', 'toggleSet', 'addSet', 'removeSet', 'addRestTime', 'calories', 'endSession', 'closeSession', 'buildSessionSummary', 'summaryEventOf'])
  return { ...ctx, disk, values: disk }
}
const plan = { t: 'plan', sid: 'today', planId: 'p1', workout: 'Leg day',
  exercises: [{ name: 'Squat', sets: 3, reps: '8', weight: '60' }] }
function training(sessions, rpc, extra = {}) {
  return page('Workout/index.ux', { ...sessions, ...rpc, router: { push: vi.fn() },
    startSessionHr() {}, stopSessionHr() {}, startHr() {}, stopHr() {}, restOver() {}, tick() {},
    setTimeout: () => 2, clearTimeout() {},
    setInterval: () => 1, clearInterval() {}, pendingCount: () => 0, isConnected: () => true, ...extra })
}
// Compatibility cases, not a claim that any particular one is the device's format.
const envelopes = [
  ['object', msg => msg],
  ['JSON', msg => JSON.stringify(msg)],
  ['data JSON', msg => ({ data: JSON.stringify(msg) })],
  ['data object', msg => ({ data: msg })],
  ['nested data JSON', msg => ({ data: { data: JSON.stringify(msg) } })],
  ['msg JSON', msg => ({ data: { msg: JSON.stringify(msg) } })],
  ['JSON msg object', msg => ({ data: JSON.stringify({ msg }) })],
  ['JSON data JSON', msg => ({ data: JSON.stringify({ data: JSON.stringify(msg) }) })],
  ['double JSON', msg => ({ data: JSON.stringify(JSON.stringify(msg)) })],
  ['BOM JSON', msg => ({ data: '\uFEFF' + JSON.stringify(msg) })],
]

describe('watch completed sets and rest clock', () => {
  afterEach(() => vi.useRealTimers())

  function resting() {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-19T12:00:00Z'))
    const sessions = session(), sendControl = vi.fn(), sendEvent = vi.fn()
    const state = sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    state.restUntil = Date.now() + 60000
    sessions.save(state)
    const brightness = { setKeepScreenOn: vi.fn() }, restOver = vi.fn()
    const workout = training(sessions, { startServer() {}, sendControl, sendEvent }, {
      Date, setTimeout, clearTimeout, setInterval, clearInterval, brightness, restOver,
      router: { push: vi.fn(), replace: vi.fn() },
    })
    workout.onInit()
    workout.onReady()
    const writes = vi.spyOn(sessions.storage, 'set')
    return { sessions, workout, sendControl, sendEvent, brightness, restOver, writes }
  }

  it('persists a second crown input arriving during a slow write before pause can succeed', async () => {
    const {workout,sessions,sendEvent}=resting(), original=sessions.storage.set, delayed=[]
    const initial=workout.state.restUntil
    sessions.storage.set=item=> item.key==='session_state' ? delayed.push(item) : original(item)
    await workout.onRotation({delta:1,state:2})
    const flush=workout.flushRestNudge()
    expect(delayed).toHaveLength(1); expect(sendEvent).not.toHaveBeenCalled()
    vi.advanceTimersByTime(120)
    await workout.onRotation({delta:1,state:2})
    const pause=workout.onPause()
    original(delayed[0]); for(let i=0;i<20;i++) await Promise.resolve()
    expect(delayed).toHaveLength(2); expect(workout.state.pausedAt).toBeFalsy()
    original(delayed[1]); for(let i=0;i<20;i++) await Promise.resolve()
    expect(delayed).toHaveLength(3)
    original(delayed[2]); await flush; await pause
    expect(sessions.loadState().pausedAt).toBeTruthy()
    expect(sendEvent.mock.calls.filter(([m])=>m.t==='rest').slice(0,2).map(([m])=>m.endsAt)).toEqual([initial+5000,initial+10000])
  })

  it('allows deliberate undo after completion protection expires', async () => {
    const { workout, sessions, sendEvent } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    workout.state.workout.rows[0] = [workout.state.workout.rows[0][0]]
    workout.state.workout.exercises[0].sets = 1
    sessions.save(workout.state)
    await workout.onCurrentSetAction()
    vi.advanceTimersByTime(1001)
    workout.cancelClose()
    await workout.onCurrentSetAction()
    expect(workout.rowDone).toBe(false)
    expect(sendEvent.mock.calls.filter(([m]) => m.t === 'set')).toHaveLength(1)
    expect(sendEvent.mock.calls.filter(([m]) => m.t === 'unset')).toHaveLength(1)
    const beforePaused = sendEvent.mock.calls.length
    workout.paused = true
    await workout.onCurrentSetAction()
    expect(sendEvent.mock.calls).toHaveLength(beforePaused)
    expect(workout.rowDone).toBe(false)
    workout.paused = false
    vi.advanceTimersByTime(1001); await workout.onCurrentSetAction()
    expect(workout.rowDone).toBe(true)
    expect(sendEvent.mock.calls.filter(([m]) => m.t === 'set')).toHaveLength(2)
  })

  it('updates a crown burst immediately and saves/sends only after rotation settles', async () => {
    const { workout, sessions, writes, sendEvent: sendControl } = resting()
    const initial = workout.state.restUntil
    for (let i = 0; i < 80; i++) {
      await workout.onRotation({ delta: 1, state: 2 })
      if (i < 79) vi.advanceTimersByTime(120)
    }
    expect(workout.state.restUntil).toBe(initial + 400000)
    expect(workout.restLabel).toBe('7:31')
    expect(writes).not.toHaveBeenCalled()
    expect(sendControl).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(writes.mock.calls.filter(([w]) => w.key === 'session_state')).toHaveLength(1)
    expect(sendControl).toHaveBeenCalledOnce()
    expect(sendControl.mock.calls[0][0]).toMatchObject({ t: 'rest', leftSec: 451 })
  })

  it('keeps crown edits responsive during a pending write and flushes only the latest value', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-19T12:00:00Z'))
    const sessions = session(), connection = transport({ sent: [], send({ data, success }) { this.sent.push(data); success() }, getReadyState({ success }) { success({ status: 1 }) } })
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, connection, { Date, setTimeout, clearTimeout, setInterval, clearInterval })
    workout.onInit(); workout.showCurrent(); workout.editReps()
    const writes = [], originalSet = sessions.storage.set
    sessions.storage.set = item => item.key === 'session_state' ? writes.push(item) : originalSet(item)

    workout.onRotation({ delta: 1, state: 2 })
    expect(workout.repsNum).toBe('9')
    await vi.advanceTimersByTimeAsync(350)
    expect(writes).toHaveLength(1)

    workout.localCommitPending = true
    workout.onRotation({ delta: 1, state: 2 })
    expect(workout.repsNum).toBe('10')
    workout.localCommitPending = false
    await vi.advanceTimersByTimeAsync(350)
    writes.shift().success()
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    writes.shift().success()
    await vi.waitFor(() => expect(sessions.loadState().workout.rows[0][0].r).toBe('10'))
    expect(connection.sent.some(message => message.t === 'set')).toBe(false)
  })

  it('flushes a dirty crown draft on page hide without sending a set event', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-19T12:00:00Z'))
    const sessions = session(), c = connection(), rpc = transport(c)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc, { Date, setTimeout, clearTimeout, setInterval, clearInterval })
    workout.onInit(); workout.showCurrent(); workout.editReps()
    const writes = vi.spyOn(sessions.storage, 'set')
    workout.onRotation({ delta: 1, state: 2 })
    vi.advanceTimersByTime(160)
    workout.onRotation({ delta: 1, state: 2 })
    expect(writes).not.toHaveBeenCalled()

    await workout.onHide()
    expect(writes.mock.calls.filter(([item]) => item.key === 'session_state')).toHaveLength(1)
    expect(sessions.loadState().workout.rows[0][0].r).toBe('10')
    expect(c.sent.some(message => message.t === 'set')).toBe(false)
  })

  it('keeps rest rendering at a display-sized cadence and batches a crown focus save', async () => {
    const { workout, writes } = resting()
    expect(workout.clockPeriod).toBe(500)
    writes.mockClear()
    await workout.stepSet(1)
    expect(writes).toHaveBeenCalledOnce()
  })

  it('prompts on the final set without closing, ignores trailing taps and continues once', async () => {
    const { workout, sessions, sendEvent } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    workout.state.workout.rows[0] = [workout.state.workout.rows[0][0]]
    workout.state.workout.exercises[0].sets = 1
    sessions.save(workout.state)
    await workout.onComplete()
    expect(workout.closeMode).toBe('complete')
    expect(sessions.loadState().active).toBe(true)
    await workout.saveEnd(); workout.cancelClose(); await workout.onCurrentSetAction()
    expect(workout.closeMode).toBe('complete')
    expect(workout.rowDone).toBe(true)
    expect(sendEvent.mock.calls.some(([m]) => m.t === 'session_close')).toBe(false)
    vi.advanceTimersByTime(1001)
    workout.cancelClose()
    workout.refresh(); workout.onShow()
    expect(workout.closeMode).toBe('')
    const restored = training(sessions, { startServer() {}, sendEvent })
    restored.onInit()
    expect(restored.closeMode).toBe('')
    await workout.onMenuAddSet()
    expect(workout.allFinished).toBe(false)
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001); await workout.onComplete()
    expect(workout.closeMode).toBe('complete')
    vi.advanceTimersByTime(1001)
    await workout.saveEnd()
    expect(sessions.loadState().active).toBe(false)
    // Saving completes locally; the App replays the durable close after navigation.
    expect(sessions.journalEntry(plan.sid).closeEvent).toMatchObject({ t: 'session_close', disposition: 'saved' })
  })

  it('prompts once for restored or synced completion and re-arms after undo', async () => {
    const { workout, sessions } = resting()
    workout.state.workout.rows[0].forEach(r => { r.done = true })
    sessions.save(workout.state)
    workout.visible = false; workout.refresh()
    expect(workout.closeMode).toBe('')
    workout.onShow()
    expect(workout.closeMode).toBe('complete')
    vi.advanceTimersByTime(1001); workout.cancelClose()
    const snapshot = { ...plan, rows: workout.state.workout.rows }
    workout.onSyncUpdate(snapshot); workout.tickClock()
    expect(workout.closeMode).toBe('')
    workout.onRemoteUnset({ sid: plan.sid, ex: 0, set: 1 })
    workout.onRemoteSet({ sid: plan.sid, ex: 0, set: 1 })
    expect(workout.closeMode).toBe('complete')
    workout.state.workout.rows = [[]]; workout.refresh()
    expect(workout.allFinished).toBe(false)
    expect(workout.closeMode).toBe('')
  })

  it('shows the completion choice for a real phone snapshot and isolates crown/swipes', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const router = { push: vi.fn(), replace: vi.fn() }, workout = training(sessions, rpc, { router })
    workout.onInit()
    c.onMessage({ data: { ...plan, t: 'sync', rows: [[0, 1, 2].map(() => ({ done: true, w: '60', r: '8' }))] } })
    expect(workout.closeMode).toBe('complete')
    const position = [workout.state.exIdx, workout.state.setIdx]
    await workout.onRotation({ delta: 1, state: 1 })
    workout.touchStart({ touches: [{ clientX: 50, clientY: 180 }] })
    workout.touchEnd({ changedTouches: [{ clientX: 200, clientY: 180 }] })
    expect([workout.state.exIdx, workout.state.setIdx]).toEqual(position)
    expect(router.push).not.toHaveBeenCalled()
    expect(sessions.loadState().active).toBe(true)
    expect(source('Workout/index.ux')).toContain('if="{{ closeMode && !effortOn }}"')
    expect(source('Workout/index.ux')).toMatch(/value="[^"]*继续训练[^"]*" onclick="cancelClose"/)
  })

  it('does not complete the next set when a second click arrives during rest', async () => {
    const { workout, sendEvent } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    await workout.onCurrentSetAction()
    expect(workout.state.setIdx).toBe(1)
    await workout.onCurrentSetAction()
    expect(workout.state.workout.rows[0].filter(row => row.done)).toHaveLength(1)
    expect(sendEvent.mock.calls.filter(([m]) => m.t === 'set')).toHaveLength(1)
  })

  it('shows the actual upcoming set and restores completed context after reopening', async () => {
    const { workout, sessions } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    workout.state.workout.rows[0][1].w = '65'
    workout.state.workout.rows[0][1].r = '6'
    sessions.save(workout.state)
    await workout.onCurrentSetAction()
    expect(workout.nextDetails).toBe('第 2 / 3 组 · 65kg × 6次')
    expect(workout.restExerciseName).toBe('Squat')
    expect(workout.nextLabel).toBe('下一组')
    const reopened = training(sessions, { startServer() {}, pendingCount: () => 0 })
    reopened.onInit()
    expect(reopened.restExerciseName).toBe(workout.restExerciseName)
    expect(reopened.nextDetails).toBe(workout.nextDetails)
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    await workout.onCurrentSetAction()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    await workout.onCurrentSetAction()
    expect(workout.nextLabel).toBe('本次训练已完成')
  })

  it('names the upcoming exercise only when it changes', async () => {
    const { workout, sessions } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    workout.state.workout.exercises.push({ name: 'Row', sets: 1, reps: '10' })
    workout.state.workout.rows.push([{ w: '30', r: '10', done: false, at: 0 }])
    workout.state.workout.rows[0][0].done = true
    workout.state.workout.rows[0][1].done = true
    workout.state.setIdx = 2
    sessions.save(workout.state)
    workout.refresh()
    vi.advanceTimersByTime(1001); await workout.onCurrentSetAction()
    expect(workout.restExerciseName).toBe('Squat')
    expect(workout.nextLabel).toBe('下一动作 · Row')
    expect(workout.nextDetails).toBe('第 1 / 1 组 · 30kg × 10次')
  })

  it('updates local wall time across midnight even while elapsed time is paused', async () => {
    const { workout, sessions } = resting()
    vi.setSystemTime(new Date(2026, 9, 20, 23, 59, 30))
    workout.state.startedAt = Date.now() - 60000
    workout.state.segmentStartedAt = workout.state.startedAt
    workout.state.restUntil = 0
    sessions.save(workout.state)
    workout.refresh()
    expect(workout.clockLabel).toBe('23:59')
    expect(workout.elapsedLabel).toBe('1:00')
    await workout.onPause()
    vi.advanceTimersByTime(60000)
    expect(workout.clockLabel).toBe('00:00')
    expect(workout.elapsedLabel).toBe('1:00')
  })

  it('keeps rest in the Set pager while allowing Overview / Metrics and crown adjustment', async () => {
    const { workout } = resting()
    for (const dy of [-100,100]) {
      workout.touchStart({ touches:[{clientX:180,clientY:180}] })
      workout.touchEnd({ changedTouches:[{clientX:180,clientY:180+dy}] })
      expect(workout.pageIndex).toBe(1)
    }
    const before=workout.state.restUntil
    workout.touchStart({ touches:[{clientX:180,clientY:180}] })
    workout.touchEnd({ changedTouches:[{clientX:80,clientY:180}] })
    expect(workout.pageIndex).toBe(2); expect(workout.state.restUntil).toBe(before)
    workout.showCurrent(); await workout.onRotation({delta:1,state:2})
    expect(workout.state.restUntil).toBe(before+5000)
  })

  it('does not route crown events to hidden, operation or paused training pages', async () => {
    const { workout } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    workout.onHide()
    await workout.onRotation({ delta: 1, state: 2 })
    expect(workout.state.setIdx).toBe(0)
    workout.onShow()
    workout.openActions()
    await workout.onRotation({ delta: 1, state: 2 })
    expect(workout.state.setIdx).toBe(0)
    workout.pageIndex = 0
    await workout.onPause()
    await workout.onRotation({ delta: 1, state: 2 })
    expect(workout.state.setIdx).toBe(0)
  })

  it.each(['saved', 'abandoned'])('closes from the action list once with %s semantics', async disposition => {
    const { workout, sessions } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    await workout.onCurrentSetAction()
    workout.onHide()
    const sendEvent = vi.fn(), router = { replace: vi.fn() }
    const list = page('ExerciseList/index.ux', { ...sessions, sendEvent, router })
    list.onInit()
    const closing = list.closeWorkout(disposition)
    list.closeWorkout(disposition)
    await closing
    expect(sessions.loadState().active).toBe(false)
    expect(sendEvent.mock.calls.filter(([m]) => m.t === 'session_close')).toHaveLength(1)
    expect(sendEvent.mock.calls[0][0]).toMatchObject({ t: 'session_close', sid: plan.sid, disposition })
    if (disposition === 'saved') {
      expect(sendEvent.mock.calls[0][0].completedSets).toHaveLength(1)
      expect(sessions.storage.getSync({ key: 'summary_last' }).sets).toBe(1)
      expect(router.replace.mock.calls[0][0].uri).toBe('/Summary')
    } else {
      expect(sendEvent.mock.calls[0][0].completedSets).toBeUndefined()
      expect(sessions.storage.getSync({ key: 'summary_last' })).toBeNull()
      expect(router.replace.mock.calls[0][0].uri).toBe('/Index')
    }
  })

  it('keeps an in-progress crown edit across a phone snapshot and rest echo', async () => {
    const { workout, sessions, sendEvent: sendControl } = resting()
    await workout.onRotation({ delta: 1, state: 2 })
    workout.onSyncUpdate({ ...plan, restUntil: Date.now() + 60000 })
    workout.onRemoteRest({ sid: plan.sid, leftSec: 60, seq: 1 })
    expect(workout.restLabel).toBe('1:05')
    await vi.advanceTimersByTimeAsync(300)
    expect(sessions.loadState().restUntil).toBe(workout.state.restUntil)
    expect(sendControl.mock.calls[0][0].leftSec).toBe(65)
  })

  it('sends zero when crown adjustment ends the rest and does not resurrect it', async () => {
    const { workout, sendEvent: sendControl, brightness } = resting()
    for (let i = 0; i < 12; i++) { await workout.onRotation({ delta: -1, state: 2 }); vi.advanceTimersByTime(120) }
    expect(workout.state.restUntil).toBe(0)
    await vi.advanceTimersByTimeAsync(300)
    expect(sendControl).toHaveBeenCalledOnce()
    expect(sendControl.mock.calls[0][0]).toMatchObject({ t: 'rest', leftSec: 0 })
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: false }))
  })

  it('clamps long crown rotations to the phone maximum of fifteen minutes', async () => {
    const { workout, sendEvent: sendControl } = resting()
    for (let i = 0; i < 200; i++) { await workout.onRotation({ delta: 1, state: 2 }); vi.advanceTimersByTime(120) }
    expect(workout.restLabel).toBe('15:00')
    await vi.advanceTimersByTimeAsync(300)
    expect(sendControl.mock.calls[0][0].leftSec).toBe(900)
  })

  it('waits until the display API is ready before acquiring the screen lock', async () => {
    const sessions = session(), brightness = { setKeepScreenOn: vi.fn() }
    const state = sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    state.restUntil = Date.now() + 10000
    sessions.save(state)
    const workout = training(sessions, { startServer() {} }, { brightness })
    workout.onInit()
    expect(brightness.setKeepScreenOn).not.toHaveBeenCalled()
    workout.onReady()
    expect(brightness.setKeepScreenOn).toHaveBeenCalledWith(expect.objectContaining({ keepScreenOn: true }))
  })

  it('cancels a queued crown change when skipping and starting a different rest', async () => {
    const { workout, sendEvent: sendControl } = resting()
    await workout.onRotation({ delta: 1, state: 2 })
    await workout.onSkipRest()
    workout.onRemoteRest({ sid: plan.sid, leftSec: 20, seq: Date.now() + 1 })
    vi.advanceTimersByTime(1000)
    expect(sendControl.mock.calls.map(([m]) => m.leftSec)).toEqual([0])
    expect(workout.restLabel).toBe('0:19')
  })

  it('reconciles elapsed sleep by deadline and releases the screen on natural expiration', async () => {
    const { workout, brightness, restOver } = resting()
    vi.setSystemTime(Date.now() + 17250)
    workout.onShow()
    expect(workout.restLabel).toBe('0:43')
    vi.setSystemTime(Date.now() + 50000)
    workout.onShow()
    expect(workout.state.restUntil).toBe(0)
    expect(workout.isRest).toBe(false)
    expect(restOver).toHaveBeenCalledOnce()
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: false }))
    workout.tickClock()
    expect(restOver).toHaveBeenCalledOnce()
  })

  it('flushes crown edits on hide and restores the rest screen lock on show', async () => {
    const { workout, sendEvent: sendControl, brightness } = resting()
    await workout.onRotation({ delta: 1, state: 2 })
    await workout.onHide()
    expect(sendControl).toHaveBeenCalledOnce()
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: false }))
    workout.onShow()
    expect(workout.restLabel).toBe('1:05')
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: true }))
    await vi.advanceTimersByTimeAsync(300)
    expect(sendControl).toHaveBeenCalledOnce()
  })

  it('acquires/relinquishes the screen lock for authoritative rest snapshots', async () => {
    const { workout, brightness } = resting()
    vi.advanceTimersByTime(1001); await workout.onSkipRest(); vi.advanceTimersByTime(1001)
    workout.onSyncUpdate({ ...plan, rest: { leftSec: 10, totalSec: 10, seq: Date.now() + 1 } })
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: true }))
    vi.advanceTimersByTime(10000)
    expect(workout.state.restUntil).toBe(0)
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: false }))
  })

  it('drops delayed crown work when a session ends', async () => {
    const { workout, sendControl, sessions, brightness } = resting()
    await workout.onRotation({ delta: 1, state: 2 })
    await workout.onEnd()
    vi.advanceTimersByTime(1000)
    expect(sendControl).not.toHaveBeenCalled()
    expect(sessions.loadState().active).toBe(false)
    expect(brightness.setKeepScreenOn).toHaveBeenLastCalledWith(expect.objectContaining({ keepScreenOn: false }))
  })
})

describe('watch direct workout entry', () => {
  function home(sessions, params) {
    const router = { replace: vi.fn() }
    const index = page('Index/index.ux', { ...sessions, router, startServer() {}, sendEvent() {} })
    index.onInit(params)
    return { index, router }
  }

  it('opens an already active session on launch without a continue tap', async () => {
    const sessions = session()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const { index, router } = home(sessions)
    index.onShow()
    index.onReady()
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({ uri: '/Workout' })
  })

  it('navigates once when native ready fires before show', async () => {
    const sessions = session()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const { index, router } = home(sessions)
    index.onReady()
    index.onShow()
    expect(router.replace).toHaveBeenCalledOnce()
  })

  it('persists a phone plan and opens it once when the page is ready', async () => {
    const sessions = session(), { index, router } = home(sessions)
    index.onPlan(plan)
    expect(sessions.loadState()).toMatchObject({ active: true, sid: plan.sid })
    expect(router.replace).not.toHaveBeenCalled()
    index.onReady()
    index.onSync({ ...plan, t: 'sync', rows: [[{ w: '75', r: '6', done: true }]] })
    expect(sessions.loadState().workout.rows[0][0]).toMatchObject({ w: '75', done: true })
    expect(router.replace).toHaveBeenCalledOnce()
  })

  it('opens a sync-only phone session without resetting its rows', async () => {
    const sessions = session(), { index, router } = home(sessions)
    index.onReady()
    index.onSync({ ...plan, t: 'sync', rows: [[{ w: '75', r: '6', done: true }]] })
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({ uri: '/Workout' })
    expect(sessions.loadState().workout.rows[0][0].done).toBe(true)
  })

  it('preserves conflict confirmation and rejects a different active session', async () => {
    const sessions = session()
    sessions.startSession({ sid: 'local', exercises: plan.exercises })
    await sessions.recordPhoneConflict(plan)
    const { index, router } = home(sessions, { conflict: JSON.stringify(plan) })
    index.onReady()
    expect(index.onPlan(plan).status).toBe('conflict')
    expect(index.onSync({ ...plan, t: 'sync' }).status).toBe('conflict')
    expect(sessions.loadState().sid).toBe('local')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('stays idle and waits until the hidden home page is visible to open a phone workout', async () => {
    const sessions = session(), { index, router } = home(sessions)
    index.onReady()
    expect(index.canResume).toBe(false)
    expect(sessions.loadState().active).toBe(false)
    index.onHide()
    index.onPlan(plan)
    expect(router.replace).not.toHaveBeenCalled()
    index.onShow()
    expect(router.replace).toHaveBeenCalledExactlyOnceWith({ uri: '/Workout' })
  })
})

describe('watch business message boundary', () => {
  it('selects an explicit action-list row using the documented bound item parameter', async () => {
    const sessions = session(), back = vi.fn()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const list = page('ExerciseList/index.ux', { ...sessions, sendEvent() {}, router: { back } })
    list.onInit(); list.toggleEx(0)
    expect(list.expanded).toBe(0)
    await list.pickRow({ exIdx: 0, setIdx: 2 })
    expect(sessions.loadState().setIdx).toBe(2)
    expect(back).toHaveBeenCalledOnce()
  })
  it('opens the action-list end panel with the second right swipe and exposes explicit end actions', async () => {
    const sessions = session(), sendEvent = vi.fn(), replace = vi.fn(), back = vi.fn()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const list = page('ExerciseList/index.ux', { ...sessions, sendEvent, router: { back, replace } })
    list.onInit()
    list.touchStart({ touches: [{ clientX: 80, clientY: 180 }] })
    list.touchEnd({ changedTouches: [{ clientX: 170, clientY: 182 }] })
    expect(list.endOn).toBe(true)
    // The same swipe may emit a system back and a click on the newly mounted button.
    list.onBackPress()
    list.backToExercises()
    expect(list.endOn).toBe(true)
    list.trailingTapBlockedUntil = 0   // a fresh gesture clears the trailing protection
    list.backToExercises()
    expect(list.endOn).toBe(false)
    const ux = source('ExerciseList/index.ux')
    expect(ux.match(/value="结束训练"/g)).toHaveLength(2)
    expect(ux.match(/value="放弃训练"/g)).toHaveLength(2)
    expect(ux).toContain('onclick="backToExercises"><image class="back-icon" src="/common/icons/back.svg" /><text class="back-label">返回动作</text>')
    expect(ux).toContain('onclick="onExit"><image class="back-icon" src="/common/icons/back.svg" /><text class="back-label">返回训练</text>')
    expect(ux).toContain('ontouchend="touchEnd"')
    expect(ux).toContain('<div class="page" id="page" touch-focusable="true"')
    expect(ux).toContain('<list class="scroll" id="exercises" touch-focusable="true">')
    expect(ux.match(/ontouchmove="touchMove"/g)).toHaveLength(1)
    expect(ux).toContain("item.done ? '完' : item.no")
    list.touchStart({ touches: [{ clientX: 80, clientY: 180 }] })
    list.touchMove({ touches: [{ clientX: 135, clientY: 182 }] })
    expect(list.endOn).toBe(true)
    list.touchCancel()
    list.touchEnd({ touches: [] })
    expect(list.endOn).toBe(true)
    list.touchStart({ touches: [{ clientX: 80, clientY: 180 }] })
    list.touchEnd({ changedTouches: [{ clientX: 170, clientY: 182 }] })
    expect(JSON.parse(source('manifest.json')).router.pages.ExerciseList.followHand).toBe('disable')
    list.saveWorkout()
    list.abandonWorkout()
    expect(sendEvent).not.toHaveBeenCalled()
    list.trailingTapBlockedUntil = 0   // a fresh gesture clears the trailing protection
    list.saveWorkout()
    expect(sendEvent).not.toHaveBeenCalled()
    expect(back).toHaveBeenCalledOnce()
    expect(sessions.runtime().finishRequest).toEqual({ sid: plan.sid })
    expect(replace).not.toHaveBeenCalled()
  })

  it('keeps the end panel through a long swipe and accepts a later deliberate return', async () => {
    const sessions = session(), back = vi.fn()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    let now = Date.now()
    const list = page('ExerciseList/index.ux', { ...sessions, Date: { now: () => now }, router: { back } })
    list.onInit()
    list.touchStart({ touches: [{ clientX: 60, clientY: 180 }] })
    list.touchMove({ touches: [{ clientX: 140, clientY: 181 }] })
    now += 1000
    list.touchMove({ touches: [{ clientX: 210, clientY: 182 }] })
    list.onBackPress()
    expect(list.endOn).toBe(true)
    list.touchEnd({ touches: [] })
    list.backToExercises()
    expect(list.endOn).toBe(true)
    now += 500
    list.onBackPress()
    expect(list.endOn).toBe(false)
    expect(back).not.toHaveBeenCalled()
    list.touchStart({ touches: [{ clientX: 60, clientY: 180 }] })
    list.touchEnd({ changedTouches: [{ clientX: 140, clientY: 180 }] })
    now += 500
    list.touchStart({ touches: [{ clientX: 200, clientY: 180 }] })
    list.touchEnd({ changedTouches: [{ clientX: 100, clientY: 180 }] })
    expect(list.endOn).toBe(false)
  })

  it('crosses the action boundary with crown or button navigation and syncs the phone focus', async () => {
    const sessions = session(), sendEvent = vi.fn()
    const state = sessions.startSession({ name: 'two', sid: 'two', exercises: [
      { name: 'Squat', sets: 1, reps: '8', weight: '60' },
      { name: 'Row', sets: 2, reps: '10', weight: '30' },
    ] })
    const workout = training(sessions, { startServer() {}, sendEvent, pendingCount: () => 0, isConnected: () => true })
    workout.onInit()
    await workout.stepSet(1)
    expect(workout.state.exIdx).toBe(1)
    expect(workout.state.setIdx).toBe(0)
    expect(sendEvent.mock.calls.at(-1)[0]).toMatchObject({ t: 'focus', ex: 1, set: 1 })
    await workout.stepSet(-1)
    expect(workout.state.exIdx).toBe(0)
    expect(workout.state.setIdx).toBe(0)
    expect(sendEvent.mock.calls.at(-1)[0]).toMatchObject({ t: 'focus', ex: 0, set: 1 })
  })

  it('keeps the main set focused and moves workout statistics to the official Metrics pager', () => {
    const ux=source('Workout/index.ux')
    const main=ux.slice(ux.indexOf('<div class="screen live-screen"'),ux.indexOf('<div class="screen metrics-screen"'))
    expect(main).not.toContain('<list ')
    for(const field of ['weightNum','repsNum','lastLine']) expect(main).toContain('{{ '+field+' }}')
    for(const field of ['elapsedLabel','volumeLabel','kcalLabel','hrNumber']) expect(ux).toContain('{{ '+field+' }}')
    expect(ux).toContain('onclick="onPrevSet"'); expect(ux).toContain('onclick="onNextSet"')
    expect(ux).toContain('class="primary-button"'); expect(ux).toContain('class="rest-content"')
  })

  it('finalizes on a delayed phone end, sends energy reliably and refuses stale plans for the closed session', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    const state = sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    state.startedAt = Date.now() - 600000
    sessions.save(state)
    const replace = vi.fn(), workout = training(sessions, rpc, { router: { replace } })
    workout.onInit()
    acknowledgePeer(c)
    workout.hrDirty = true
    c.onMessage({ data: { t: 'ended', sid: plan.sid, endedAt: Date.now() - 300000, reason: 'finished' } })
    // The close is committed through the durable journal before the session is cleared.
    await new Promise(r => setTimeout(r, 300))
    expect(sessions.loadState().active).toBe(false)
    expect(replace).toHaveBeenCalledWith({ uri: '/Index' })
    const summary = c.sent.find(m => m.t === 'summary')
    expect(summary.minutes).toBeCloseTo(5, 1)
    expect(summary.calories).toBeGreaterThan(0)
    c.onMessage({ data: plan })
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.at(-1)).toMatchObject({ t: 'plan_ack', status: 'closed' })
    expect(sessions.loadState().active).toBe(false)
    c.onClose(); c.onOpen()
    acknowledgePeer(c)
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.filter(m => m.t === 'summary')).toHaveLength(2)
  })

  it('leaves another session active when an old end arrives', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    rpc.startServer({ onEnded: vi.fn() })
    c.onMessage({ data: { t: 'ended', sid: 'old', endedAt: Date.now() } })
    expect(sessions.loadState().active).toBe(true)
    expect(c.sent.some(m => m.t === 'summary')).toBe(false)
  })

  it('intercepts system back and gives the crown selected-field editing and rest adjustment', async () => {
    const sessions = session(), rpc = transport(connection())
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const requestFocus = vi.fn(), workout = training(sessions, rpc, { $element: () => ({ requestFocus }) })
    workout.$element = () => ({ requestFocus })
    workout.onInit(); workout.onReady()
    expect(requestFocus).toHaveBeenCalledWith(true)
    expect(JSON.parse(source('manifest.json')).router.pages.Workout.followHand).toBe('disable')
    expect(workout.onBackPress()).toBe(true)
    expect(workout.menuOn).toBe(false)
    await workout.onRotation({ delta: 1, state: 1 })
    expect(workout.state.setIdx).toBe(0) // no selected field: crown is inert
    workout.showCurrent(); workout.editReps(); await workout.onRotation({ delta: 1, state: 1 })
    expect(workout.repsNum).toBe('9'); expect(workout.state.workout.rows[0][0].r).toBe('8')
    workout.state.restUntil = Date.now() + 30000
    workout.refresh()
    const before = workout.state.restUntil
    await workout.onRotation({ delta: 1, state: 2 })
    expect(workout.state.restUntil).toBeGreaterThanOrEqual(before + 4000)
    const after = workout.state.restUntil
    await workout.onRotation({ delta: 1, state: 3 })
    expect(workout.state.restUntil).toBe(after)
  })

  it('retries a transient V4 live send failure before reporting an error', async () => {
    vi.useFakeTimers()
    const shared = { phoneSessionPresence: null }, sessions = session(shared)
    let liveAttempts = 0
    const sent = []
    const c = {
      sent,
      getReadyState({ success }) { success({ status: 1 }) },
      send({ data, success, fail }) {
        sent.push(data)
        if (data.t === 'weight' && liveAttempts++ === 0) {
          fail({ message: 'bg_pause' }, -1)
          return
        }
        success()
      },
    }
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const s = sessions.loadState()
    s.sessionOrigin = 'phone'; s.protocolVersion = 4
    s.phoneSession = { sid: s.sid, generation: s.sid }
    s.workout.rows[0][0].setId = 'bench-1'
    sessions.save(s)
    const onError = vi.fn()
    const rpc = transport(c, sessions, shared)
    rpc.startServer({ onError }); c.onOpen()
    queryWatchV4(c, c.sent, 'retry-route')
    shared.phoneSessionPresence = { active: true, sid: s.sid, generation: s.sid, lastSeenAt: Date.now() }
    try {
      expect(rpc.sendLiveValue({ t: 'weight', sid: s.sid, ex: 0, set: 1, entryInstanceId: 'e1', setId: 'bench-1', weight: '65' })).toBe(true)
      expect(liveAttempts).toBe(1)
      expect(onError).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(700)
      expect(liveAttempts).toBe(2)
      expect(onError).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('lets the crown fine tune an inline keyboard draft without persisting it', () => {
    const sessions = session(), rpc = transport(connection())
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc); workout.onInit()
    workout.editWeight(); workout.openSelectedKeypad()
    workout.onRotation({ delta: 1, state: 1 }); workout.saveNumberKeypad()
    expect(workout.weightNum).toBe('60.5')
    expect(sessions.loadState().workout.rows[0][0].w).toBe('60')
  })

  it.each([[-100, 2], [100, 0]])(
    'ignores a canceled swipe and opens the horizontal panel for a BlueOS touches-only gesture (%s)', (dx, panel) => {
      const sessions = session(), rpc = transport(connection())
      sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
      const workout = training(sessions, rpc)
      workout.onInit()
      const start = { touches: [{ clientX: 180, clientY: 160 }] }
      const move = { touches: [{ clientX: 180 + dx, clientY: 165 }] }
      workout.touchStart(start)
      workout.touchMove(move)
      workout.touchCancel()
      workout.touchEnd({ touches: [] })
      expect(workout.pageIndex).toBe(1)
      workout.touchStart(start)
      workout.touchMove(move)
      workout.touchEnd({ touches: [] })
      expect(workout.pageIndex).toBe(panel)
      if (dx > 0) expect(workout.menuOn).toBe(false)
      workout.refresh()
      expect(workout.pageIndex).toBe(panel)
      expect(source('Workout/index.ux')).toContain('ontouchmove="touchMove"')
      expect(source('Workout/index.ux')).toContain('ontouchcancel="touchCancel"')
    })

  it('locks a diagonal gesture to the first deliberate swipe axis', async () => {
    const sessions = session(), rpc = transport(connection()), router = { push: vi.fn() }
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc, { router })
    workout.onInit()
    workout.touchStart({ touches: [{ clientX: 100, clientY: 180 }] })
    workout.touchMove({ touches: [{ clientX: 130, clientY: 185 }] })
    workout.touchEnd({ changedTouches: [{ clientX: 180, clientY: 300 }] })
    expect(router.push).not.toHaveBeenCalled()
    expect(workout.pageIndex).toBe(0)
  })

  it('ignores taps and canceled gestures and keeps changedTouches compatibility', async () => {
    const sessions = session(), rpc = transport(connection())
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc)
    workout.onInit()
    workout.touchStart({ touches: [{ clientX: 180, clientY: 160 }] })
    workout.touchEnd({ touches: [] })
    expect(workout.menuOn).toBe(false)
    expect(workout.leaveChoice).toBe(false)
    workout.touchStart({ touches: [{ clientX: 180, clientY: 160 }] })
    workout.touchMove?.({ touches: [{ clientX: 60, clientY: 160 }] })
    workout.touchCancel?.()
    workout.touchEnd({ touches: [] })
    expect(workout.menuOn).toBe(false)
    workout.touchStart({ touches: [{ clientX: 180, clientY: 160 }] })
    workout.touchEnd({ changedTouches: [{ clientX: 60, clientY: 160 }] })
    expect(workout.pageIndex).toBe(2)
  })

  it('opens on the first set and preserves the cursor across repeated plan deliveries', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc)
    workout.onInit()
    expect(workout.groupLabel).toBe('第 1 组，共 3 组')
    c.onMessage({ data: plan })
    c.onMessage({ data: plan })
    expect(workout.groupLabel).toBe('第 1 组，共 3 组')
    await workout.onComplete()
    expect(workout.groupLabel).toBe('第 2 组，共 3 组')
    c.onMessage({ data: plan })
    expect(workout.groupLabel).toBe('第 2 组，共 3 组')
  })

  it('sends the real Workout completion edge through the v4 phone receiver and commits by stable set ID', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const shared = { phoneSessionPresence: null }, sessions = session(shared), c = connection()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const watchState = sessions.loadState()
    watchState.sessionOrigin = 'phone'; watchState.protocolVersion = 4
    watchState.phoneSession = { sid: watchState.sid, generation: watchState.sid }
    sessions.save(watchState)
    shared.phoneSessionPresence = { active: true, sid: watchState.sid, generation: watchState.sid, lastSeenAt: Date.now() }
    const rows = watchState.workout.rows, exercise = watchState.workout.exercises[0]
    exercise.entryInstanceId ||= 'bench-entry'
    rows[0].forEach((row,index)=>{ row.setId ||= `bench-set-${index+1}` })
    sessions.save(watchState)
    const phone = { unit:'kg', active:{ start:Date.now(), watchSid:watchState.sid, watchPhoneSession:true,
      watchSessionGeneration:watchState.sid, cur:0, entries:[{ id:'bench', entryInstanceId:exercise.entryInstanceId,
        sets:rows[0].map(row=>({setId:row.setId,w:row.w,r:row.r,done:false})) }] } }
    const receiver = createDurableWatchLifecycle({ getState:()=>phone, update:mutate=>mutate(phone), isForeground:()=>true,
      checkpoint:async()=>{}, finish:()=>{}, rest:()=>{}, stop:()=>{}, send:()=>{}, sendSync:()=>{} })
    try {
      const rpc = transport(c, sessions, shared)
      rpc.startServer({}); c.onOpen()
      queryWatchV4(c, c.sent, 'phone-route')
      shared.phoneSessionPresence = { active:true,sid:watchState.sid,generation:watchState.sid,lastSeenAt:Date.now() }
      const workout = training(sessions, rpc); workout.onInit()
      workout.selectField('w'); workout.adjustSelectedField(1)
      workout.selectField('r'); workout.openSelectedKeypad()
      workout.numberKey9(); workout.saveNumberKeypad()
      const liveValues = () => c.sent.filter(message => ['weight', 'reps'].includes(message.t) && message.phoneLed === true)
      expect(liveValues()).toHaveLength(0)
      await workout.flushNumberDraft()
      const valueFrames = liveValues()
      expect(valueFrames.map(({ t, entryInstanceId, setId, weight, reps }) => [t, entryInstanceId, setId, weight ?? reps]))
        .toEqual(rows[0].flatMap(row => [
          ['weight', exercise.entryInstanceId, row.setId, '60.5'],
          ['reps', exercise.entryInstanceId, row.setId, '9'],
        ]))
      expect(valueFrames.every(message=>Object.keys(message).filter(key=>['weight','reps'].includes(key)).length===1)).toBe(true)
      valueFrames.forEach(frame=>receiver(frame)); await receiver.idle()
      expect(phone.active.entries[0].sets.map(({ w, r }) => [w, r])).toEqual(rows[0].map(() => [60.5, '9']))
      await workout.onComplete()
      const frames = c.sent.filter(message=>message.t==='set'&&message.phoneLed===true)
      expect(frames).toHaveLength(1)
      expect(frames[0]).toMatchObject({ protocolVersion:4,sid:watchState.sid,setId:rows[0][0].setId,entryInstanceId:exercise.entryInstanceId })
      expect(frames[0]).not.toHaveProperty('weight')
      expect(frames[0]).not.toHaveProperty('reps')
      expect(frames[0]).not.toHaveProperty('rest')
      const restFrame = c.sent.find(message => message.t === 'rest' && message.phoneLed === true)
      expect(restFrame?.leftSec).toBeGreaterThan(0)
      const focusFrame = c.sent.find(message => message.t === 'focus' && message.phoneLed === true)
      expect(focusFrame.setId).toBe(rows[0][1].setId)
      vi.setSystemTime(Date.now() + 1001)
      await workout.onSkipRest()
      const skipped = c.sent.findLast(message => message.t === 'rest' && message.phoneLed === true)
      expect(skipped.leftSec).toBe(0)
      for (const frame of [skipped, focusFrame, restFrame, frames[0]]) receiver(frame)
      await receiver.idle()
      expect(phone.watchRest).toBe(null)
      expect(phone.active.watchFocus.set).toBe(2)
      expect(phone.active.entries[0].sets[0]).toMatchObject({ done: true, w: 60.5, r: '9' })
      expect(phone.active.entries[0].sets[1].done).toBe(false)
      expect(liveValues()).toEqual(valueFrames)
    } finally { receiver.dispose(); vi.useRealTimers() }
  })

  it('keeps two real v4 watch adds in watch order when the phone receives them in reverse', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const shared = { phoneSessionPresence: null }, sessions = session(shared), c = connection()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const watchState = sessions.loadState()
    watchState.sessionOrigin = 'phone'; watchState.protocolVersion = 4
    watchState.phoneSession = { sid: watchState.sid, generation: watchState.sid }
    const exercise = watchState.workout.exercises[0]
    exercise.entryInstanceId ||= 'squat-entry'
    const rows = watchState.workout.rows[0]
    rows.forEach((row, index) => { row.setId ||= 'squat-set-' + (index + 1) })
    sessions.save(watchState)
    const phone = { unit: 'kg', active: { start: Date.now(), watchSid: watchState.sid, watchPhoneSession: true,
      watchSessionGeneration: watchState.sid, cur: 0, entries: [{ id: 'squat', entryInstanceId: exercise.entryInstanceId,
        sets: rows.map(row => ({ setId: row.setId, w: row.w, r: row.r, done: false })) }] } }
    const receiver = createDurableWatchLifecycle({ getState: () => phone, update: mutate => mutate(phone),
      isForeground: () => true, checkpoint: async () => {}, send: () => {} })
    try {
      const rpc = transport(c, sessions, shared)
      rpc.startServer({}); c.onOpen()
      queryWatchV4(c, c.sent, 'phone-route')
      shared.phoneSessionPresence = { active: true, sid: watchState.sid, generation: watchState.sid, lastSeenAt: Date.now() }
      const workout = training(sessions, rpc); workout.onInit()
      await workout.onMenuAddSet()
      vi.setSystemTime(Date.now() + 1000)
      await workout.onMenuAddSet()
      const frames = c.sent.filter(frame => frame.t === 'add_set' && frame.phoneLed === true)
      expect(frames).toHaveLength(2)
      expect(frames[0].at).toBeLessThan(frames[1].at)
      const watchIds = sessions.loadState().workout.rows[0].map(row => row.setId)
      expect(frames.map(frame => frame.newSetIds)).toEqual(watchIds.slice(-2).map(id => [id]))
      for (const frame of frames.reverse()) {
        receiver(frame)
        await receiver.idle()
      }
      expect(phone.active.entries[0].sets.map(row => row.setId)).toEqual(watchIds)
    } finally { receiver.dispose(); vi.useRealTimers() }
  })
  it.each([['w', 'weight', '72.5'], ['r', 'reps', '12']])(
    'completes the inline %s draft in one set event while preserving other rows', async (field, type, value) => {
      const sessions = session(), c = connection()
      sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
      const rpc = transport(c, { loadState: sessions.loadState })
      const workout = training(sessions, rpc); workout.onInit()
      acknowledgePeer(c)
      workout.selectField(field); workout.openSelectedKeypad()
      const changed = sessions.loadState(); sessions.setRowValue(changed, 0, 1, 'w', '90')
      for (const key of value) workout.numberKey(key)
      workout.saveNumberKeypad()
      expect(sessions.loadState().workout.rows[0][1].w).toBe('90')
      expect(field === 'w' ? workout.weightNum : workout.repsNum).toBe(value)
      expect(c.sent.some(m => m.t === type && m.liveValue)).toBe(false)
      await workout.onComplete()
      expect(sessions.loadState().workout.rows[0][0]).toMatchObject({ [field]: value, done: true })
      expect(c.sent.find(m => m.t === 'set')).toMatchObject({ set: 1 })
      expect(c.sent.some(m => m.t === type && m.liveValue)).toBe(false)
    })

  it('drains a real V4 cascade beyond the live in-flight limit without losing eligible sets', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const shared = { phoneSessionPresence: null }, sessions = session(shared), c = connection()
    const callbacks = [], errors = vi.fn()
    c.send = ({ data, success }) => { c.sent.push(data); if (data.phoneLed) callbacks.push(success); else success() }
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: [{ id: 'bench', entryInstanceId: 'e-bench', name: 'Bench', sets: 14, reps: '10', weight: '60' }] })
    const watchState = sessions.loadState()
    watchState.sessionOrigin = 'phone'; watchState.protocolVersion = 4
    watchState.phoneSession = { sid: watchState.sid, generation: watchState.sid }
    const rows = watchState.workout.rows[0]
    rows.forEach((row, index) => { row.setId = 'bench-' + (index + 1) })
    rows[1].warmup = true
    rows[3].w = '80'
    rows[4].done = true
    sessions.save(watchState)
    const phone = { unit: 'kg', active: { start: Date.now(), watchSid: watchState.sid, watchPhoneSession: true,
      watchSessionGeneration: watchState.sid, cur: 0, entries: [{ id: 'bench', entryInstanceId: 'e-bench',
        sets: rows.map(row => ({ setId: row.setId, w: row.w, r: row.r, done: row.done, warmup: !!row.warmup })) }] } }
    const receiver = createDurableWatchLifecycle({ getState: () => phone, update: mutate => mutate(phone), isForeground: () => true,
      checkpoint: async () => {}, finish: () => {}, rest: () => {}, stop: () => {}, send: () => {}, sendSync: () => {} })
    try {
      const rpc = transport(c, sessions, shared)
      rpc.startServer({ onError: errors }); c.onOpen()
      const { linkEpoch } = queryWatchV4(c, c.sent, 'cascade-route')
      shared.phoneSessionPresence = { active: true, sid: watchState.sid, generation: watchState.sid, lastSeenAt: Date.now() }
      const workout = training(sessions, rpc); workout.onInit()
      workout.editWeight(); workout.editWeight()
      expect(workout.keypadOn).toBe(true)
      workout.numberKey('7'); workout.numberKey('0'); workout.saveNumberKeypad()
      await workout.flushNumberDraft()
      expect(callbacks).toHaveLength(8)
      expect(shared.rpc.liveQueue).toHaveLength(4)
      while (callbacks.length) callbacks.shift()()
      const expected = rows.map((row, i) => i === 1 || i === 4 ? row.w : '70')
      expect(sessions.loadState().workout.rows[0].map(row => row.w)).toEqual(expected)
      const weightFrames = c.sent.filter(m => m.t === 'weight' && m.phoneLed === true)
      expect(weightFrames.map(m => m.setId)).toEqual(rows.filter((_, i) => i !== 1 && i !== 4).map(row => row.setId))
      expect(weightFrames.every((m, i) => m.linkEpoch === linkEpoch && (!i || m.rev > weightFrames[i - 1].rev))).toBe(true)
      weightFrames.forEach(frame => receiver(frame)); await receiver.idle()
      expect(phone.active.entries[0].sets.map(s => String(s.w))).toEqual(expected)
      expect(errors).not.toHaveBeenCalled()
      expect(rpc.pendingCount()).toBe(0)
    } finally { receiver.dispose(); vi.useRealTimers() }
  })


  it('keeps the shown value when the inline keyboard is confirmed without typing', () => {
    const sessions = session(); sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, transport(connection())); workout.onInit()
    workout.editWeight(); workout.openSelectedKeypad(); workout.saveNumberKeypad()
    expect(workout.weightNum).toBe('60')
    expect(sessions.loadState().pendingEdits || []).toHaveLength(0)
  })

  it('retains a deliberate local draft across repeated snapshots without sending per-digit messages', () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc); workout.onInit()
    workout.editWeight(); workout.openSelectedKeypad(); workout.numberKey8(); workout.numberKey0(); workout.saveNumberKeypad()
    for (let i = 0; i < 3; i++) c.onMessage({ data: { ...plan, t: 'sync', rows: [[{ w: '60', r: '8', done: false }]] } })
    expect(workout.weightNum).toBe('80')
    expect(c.sent.filter(m => m.t === 'weight' && m.liveValue)).toHaveLength(0)
  })

  it('retries unacknowledged edits after reconnecting instead of leaving them permanently sent', async () => {
    const c = connection(), rpc = transport(c)
    rpc.startServer({})
    acknowledgePeer(c)
    rpc.sendEvent({ t: 'weight', sid: plan.sid, ex: 0, set: 1, weight: '80', at: 100 })
    c.onClose(); c.onOpen()
    acknowledgePeer(c)
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.filter(m => m.t === 'weight')).toHaveLength(2)
    c.onMessage({ data: { t: 'ack', eventId: c.sent.find(m => m.t === 'weight').eventId, upto: 100 } })
    await new Promise(r => setTimeout(r, 0))
    c.onClose(); c.onOpen()
    acknowledgePeer(c)
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.filter(m => m.t === 'weight')).toHaveLength(2)
  })

  it('converges to the phone set count when a refreshed plan precedes a repeated group change', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc)
    workout.onInit()
    c.onMessage({ data: { ...plan, exercises: [{ ...plan.exercises[0], sets: 4 }] } })
    c.onMessage({ data: { t: 'add_set', sid: plan.sid, ex: 0, sets: 4 } })
    c.onMessage({ data: { t: 'add_set', sid: plan.sid, ex: 0, sets: 4 } })
    expect(sessions.loadState().workout.rows[0]).toHaveLength(4)
    c.onMessage({ data: { t: 'remove_set', sid: plan.sid, ex: 0, sets: 3 } })
    c.onMessage({ data: { t: 'remove_set', sid: plan.sid, ex: 0, sets: 3 } })
    expect(sessions.loadState().workout.rows[0]).toHaveLength(3)
  })

  it('applies phone completion once and advances the matching current set', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises })
    const workout = training(sessions, rpc)
    workout.onInit()
    c.onMessage({ data: { t: 'set', sid: plan.sid, ex: 0, set: 1 } })
    expect(sessions.loadState().workout.rows[0][0].done).toBe(true)
    expect(workout.groupLabel).toBe('第 2 组，共 3 组')
    c.onMessage({ data: { t: 'set', sid: plan.sid, ex: 0, set: 1 } })
    expect(workout.groupLabel).toBe('第 2 组，共 3 组')
  })

  it('advances past a phone-completed set from another exercise', async () => {
    const sessions = session(), c = connection(), rpc = transport(c, sessions)
    const exercises = Array.from({ length: 4 }, (_, i) => ({ name: 'Exercise ' + i, sets: 4, reps: '8', weight: '60' }))
    const state = sessions.startSession({ name: 'Four exercises', sid: 'four', exercises })
    state.workout.rows[0].forEach(row => { row.done = true })
    state.exIdx = 0
    state.setIdx = 3
    sessions.save(state)
    const workout = training(sessions, rpc)
    workout.onInit()

    workout.onRemoteSet({ sid: 'four', ex: 1, set: 1, at: 200 })

    expect(workout.state.exIdx).toBe(1)
    expect(workout.state.setIdx).toBe(1)
    expect(workout.state.workout.rows[0][3].done).toBe(true)
    await workout.onCurrentSetAction()
    expect(workout.state.workout.rows[0][3].done).toBe(true)
  })

  it.each(envelopes)(
    'delivers %s to the Index page and starts phone training directly', (_name, envelope) => {
      const c = connection()
      const sessions = session(), startSession = vi.spyOn(sessions, 'startSession')
      const rpc = transport(c, { loadState: sessions.loadState })
      const router = { replace: vi.fn() }
      const home = page('Index/index.ux', { ...sessions, startServer: rpc.startServer, router })
      home.onInit()
      home.onReady()
      c.onMessage(envelope(plan))
      expect(home.workoutName).toBe('Leg day')
      expect(home.exerciseCount).toBe(1)
      expect(home.canResume).toBe(true)
      expect(c.sent.find(m => m.t === 'plan_ack')).toMatchObject({
        sid: 'today', planId: 'p1', status: 'applied', page: 'Index', exercises: 1,
      })
      expect(startSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'Leg day', sid: 'today', exercises: plan.exercises }), undefined)
      expect(router.replace).toHaveBeenCalledExactlyOnceWith({ uri: '/Workout' })
      expect(c.sent.find(m => m.t === 'hello')).toMatchObject({ watchVersion: 'test-watch', receipts: true })
    })

  it('reports invalid envelopes and handler failures instead of claiming delivery', async () => {
    const c = connection()
    transport(c).startServer({ onPlan() { throw new Error('render failed') } })
    c.onMessage({ data: '{bad json' })
    expect(c.sent.find(m => m.t === 'watch_rx')).toMatchObject({ status: 'invalid_message' })
    c.onMessage({ data: JSON.stringify(plan) })
    expect(c.sent.find(m => m.t === 'plan_ack')).toMatchObject({
      status: 'error', error: 'render failed', planId: 'p1',
    })
  })

  it('reports bounded inner structure and a stable failure reason without workout contents', async () => {
    const c = connection(), onPlan = vi.fn()
    transport(c).startServer({ onPlan })
    c.onMessage({ data: JSON.stringify({ unexpected: { secret: 'private workout' } }) })
    expect(c.sent.at(-1)).toMatchObject({ t: 'watch_rx', status: 'invalid_message',
      reason: 'missing_type', decodePath: 'event.data.json',
      layers: [{ type: 'object', keys: ['data'] }, { type: 'string' },
        { type: 'object', keys: ['unexpected'] }] })
    expect(JSON.stringify(c.sent.at(-1))).not.toContain('private workout')
    c.onMessage({ data: '{private workout' })
    expect(c.sent.at(-1)).toMatchObject({ reason: 'invalid_json', decodePath: 'event.data' })
    const cycle = {}; cycle.data = cycle
    c.onMessage(cycle)
    expect(c.sent.at(-1)).toMatchObject({ reason: 'envelope_depth_limit' })
    expect(c.sent.at(-1).layers.length).toBeLessThanOrEqual(8)
    c.onMessage({ data: new Uint8Array([123, 125]) })
    expect(c.sent.at(-1)).toMatchObject({ reason: 'unsupported_binary' })
    expect(onPlan).not.toHaveBeenCalled()
  })

  it('keeps business data fields and file events intact and never unwraps an invalid type', async () => {
    const c = connection(), onPlan = vi.fn(), onFile = vi.fn()
    transport(c).startServer({ onPlan, onFile })
    const business = { ...plan, data: { note: 'keep me' } }
    c.onMessage({ data: business })
    expect(onPlan).toHaveBeenCalledWith(business)
    c.onMessage({ isFileType: true, fileName: 'demo.bin', fileUri: 'internal://demo.bin' })
    expect(onFile).toHaveBeenCalledWith(expect.objectContaining({ t: 'file', fileName: 'demo.bin' }))
    onPlan.mockClear()
    c.onMessage({ data: { t: 1, data: plan } })
    expect(c.sent.at(-1)).toMatchObject({ reason: 'invalid_type' })
    expect(onPlan).not.toHaveBeenCalled()
  })

  it('does not claim applied when no page handler can process the plan', async () => {
    const c = connection()
    transport(c).startServer({})
    c.onMessage({ data: plan })
    expect(c.sent.find(m => m.t === 'plan_ack')).toMatchObject({ status: 'no_handler' })
  })

  it('updates subscribers across page modules sharing the App runtime and SDK instance', async () => {
    const c = connection(), shared = {}
    const indexRpc = transport(c, {}, shared), workoutRpc = transport(c, {}, shared)
    const home = vi.fn(() => ({ status: 'applied' }))
    const workout = vi.fn(() => ({ status: 'applied' }))
    indexRpc.startServer({ onPlan: home })
    workoutRpc.startServer({ onPlan: workout })
    indexRpc.startServer({ onPlan: home })
    c.onMessage({ data: plan })
    expect(home).toHaveBeenCalledOnce()
    expect(workout).not.toHaveBeenCalled()
  })

  it('refreshes Index handlers when the page becomes visible again', async () => {
    const startServer = vi.fn()
    const home = page('Index/index.ux', { startServer, storage: { getSync: () => [] }, loadState: () => ({}),
      router: {}, startSession() {} })
    home.onInit()
    startServer.mockClear()
    home.onShow()
    expect(startServer).toHaveBeenCalledOnce()
  })

  it('distinguishes an existing resumable session and an empty plan from an applied plan', async () => {
    const c = connection(), rpc = transport(c)
    const home = page('Index/index.ux', { startServer: rpc.startServer,
      loadState: () => ({ active: true, sid: 'today', workout: { name: 'Saved', exercises: plan.exercises } }) })
    home.onInit()
    c.onMessage({ data: plan })
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.at(-1)).toMatchObject({ t: 'plan_ack', status: 'retained', page: 'Index' })
    c.onMessage({ data: { ...plan, sid: 'new', exercises: [] } })
    expect(c.sent.at(-1)).toMatchObject({ status: 'rejected', reason: 'empty_exercises' })
  })

  it('applies plan and authoritative rows on Workout and reports a different-session rejection', async () => {
    const sessions = session()
    sessions.startSession({ name: plan.workout, sid: plan.sid, exercises: plan.exercises }, null)
    const c = connection(), rpc = transport(c, { loadState: sessions.loadState, recordPhoneConflict: sessions.recordPhoneConflict, phoneConflict: sessions.phoneConflict })
    const workout = page('Workout/index.ux', { ...sessions, startServer: rpc.startServer,
      router: { push: vi.fn(), replace: vi.fn() }, startSessionHr() {}, stopSessionHr() {}, startHr() {}, stopHr() {}, restOver() {},
      setInterval: () => 1, clearInterval() {}, pendingCount: () => 0, isConnected: () => true })
    workout.onInit()
    c.onMessage({ data: { ...plan, exercises: [{ ...plan.exercises[0], name: 'Bench' }] } })
    expect(workout.exName).toBe('Bench')
    expect(c.sent.at(-1)).toMatchObject({ t: 'plan_ack', status: 'applied', page: 'Workout' })
    c.onMessage({ data: JSON.stringify({ msg: JSON.stringify({ ...plan, t: 'sync', rev: 42,
      rows: [[{ w: '75', r: '6', done: false }]] }) }) })
    expect(workout.weightVal).toBe('75 kg')
    expect(workout.repsVal).toBe('6 次')
    expect(c.sent.at(-1)).toMatchObject({ t: 'sync_ack', status: 'applied', page: 'Workout', rev: 42 })
    const beforeRest = Date.now()
    c.onMessage({ data: { msg: JSON.stringify({ t: 'rest', sid: plan.sid, leftSec: 30 }) } })
    expect(sessions.loadState().restUntil).toBeGreaterThanOrEqual(beforeRest + 30000)
    expect(sessions.loadState().restUntil).toBeLessThanOrEqual(Date.now() + 30000)
    workout.onShow()
    expect(sessions.loadState().workout.rows[0][0].w).toBe('75')
    c.onMessage({ data: { ...plan, sid: 'other' } })
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.at(-1)).toMatchObject({ status: 'conflict', activeSid: 'today' })
  })

  it('reports the same watch version that is declared in the installable manifest', async () => {
    const manifest = JSON.parse(source('manifest.json'))
    const context = {}
    runInNewContext(source('lib/version.js').replace('export const WATCH_VERSION', 'this.WATCH_VERSION'), context)
    expect(context.WATCH_VERSION).toBe(manifest.versionName)
  })
})


describe('watch local diagnostic viewer', () => {
  function viewer(events = []) {
    const snapshot = { connected: true, readyState: 1, peerProtocol: 3, pending: 2, phonePending: 0,
      head: { type: 'set', attempts: 3 }, events }
    const deps = { transportDiagnostics: vi.fn(() => snapshot), sendEvent: vi.fn(), save: vi.fn() }
    const watch = page('Workout/index.ux', deps)
    watch.focusCrown = vi.fn()
    return { watch, deps, snapshot }
  }
  const event = (stage, extra = {}) => ({ at: Date.parse('2026-10-27T10:10:00Z'), stage, type: 'set', ...extra })

  it('shows a fixed newest-first snapshot, error code, UTC time and wrapping pages', async () => {
    const { watch, deps, snapshot } = viewer([event('send_attempt'), event('send_success'), event('send_fail', { code: '77', detail: 'offline' })])
    watch.showDiagnostics()
    expect(watch.diagnosticOn).toBe(true)
    expect(watch.diagnosticTitle).toContain('1/2')
    expect(watch.diagnosticText).toContain('10:10:00Z send_fail set')
    expect(watch.diagnosticText).toContain('code=77')
    expect(watch.diagnosticText).toContain('offline')
    expect(watch.diagnosticText).not.toContain('send_attempt')
    watch.nextDiagnostic()
    expect(watch.diagnosticTitle).toContain('2/2')
    expect(watch.diagnosticText).toContain('send_attempt')
    watch.nextDiagnostic()
    expect(watch.diagnosticTitle).toContain('1/2')
    expect(deps.transportDiagnostics).toHaveBeenCalledOnce()
    expect(snapshot.events[0].stage).toBe('send_attempt')
    expect(deps.sendEvent).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
  })

  it('handles an empty snapshot and closes with the back key', async () => {
    const { watch, deps } = viewer()
    watch.showDiagnostics()
    expect(watch.diagnosticTitle).toContain('1/1')
    expect(watch.onBackPress()).toBe(true)
    expect(watch.diagnosticOn).toBe(false)
    expect(watch.focusCrown).toHaveBeenCalledOnce()
    expect(deps.sendEvent).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
  })

  it('blocks crown and swipe workout actions while viewing diagnostics', async () => {
    const { watch, deps } = viewer()
    watch.showDiagnostics()
    watch.touch = { x: 100, y: 100 }
    watch.touchLast = { x: 0, y: 100 }
    watch.onRotation({ state: 1, delta: 1 })
    watch.touchEnd({ changedTouches: [{ clientX: 0, clientY: 100 }] })
    expect(watch.touch).toBeNull()
    expect(watch.diagnosticOn).toBe(true)
    expect(deps.sendEvent).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
  })
})

