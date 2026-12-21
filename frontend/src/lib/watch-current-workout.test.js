// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wireHash } from '../../../watch-app/src/lib/sync-wire.js'

const native = vi.hoisted(() => ({ events: {}, addListener: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), openWatchApp: vi.fn(),
  cancelWorkoutStart: vi.fn(), sendEvent: vi.fn(), sendPlan: vi.fn(), drainInbox: vi.fn() }))
vi.mock('./mobile.js', () => ({ MOBILE: true, isAndroid: async () => true }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => native }))
const selected = 'watch-gt-selected'
const state = { unit: 'kg', routines: [{ id: 'r-private', name: 'Unrelated private routine' }], workouts: [], watchClosed: {} }
const makeWorkout = (sid = 'current', completed = false) => ({ name: 'Today', start: 1234, watchSid: sid, watchSessionGeneration: 1, entries: [
  { id: 'bench', entryInstanceId: 'exercise-a', sets: completed
    ? [{ setId: 'row-a', w: 50, r: 10, done: true, at: 9 }, { setId: 'row-b', w: 52.5, r: 10, done: false }]
    : [{ setId: 'row-a', w: 50, r: 10 }] },
] })
let link, handoff, stop, stopLifecycle, foreground, onStore
const update = active => { state.active = active; onStore() }
const settle = async () => { for (let i = 0; i < 90; i++) await Promise.resolve() }
const sent = () => native.sendEvent.mock.calls.map(([input]) => JSON.parse(input.json))
const starts = () => sent().filter(m => m.t === 'START_SESSION' || m.transferId?.startsWith('start:'))
const emit = (message, sourceInstallationId = selected) => {
  const routed = message.t === 'SESSION_ACCEPTED' ? { linkEpoch: sent().findLast(m => m.t === 'STATE_QUERY')?.linkEpoch, ...message } : message
  native.events.watchEvent({ ...routed, sourceInstallationId })
}
const online = connected => native.events.watchState({ state: connected ? 'connected' : 'ready', connected })
const hello = async (epoch = 'one', protocolVersion = 4) => {
  emit({ t: 'hello', helloId: epoch, linkEpoch: epoch, installationId: selected, protocolVersion,
    capabilities: { deviceSelection: true, stateSnapshot: protocolVersion === 4, sessionPresence: true, planCatalogChunks: true } })
  await settle()
  const probe = sent().findLast(m => m.t === 'link_probe')
  if (probe) emit({ t: 'link_probe_ack', requestId: probe.requestId })
  await settle()
}
const confirmOpenWatch = async () => {
  const probe = sent().findLast(m => m.t === 'link_probe')
  emit({ t: 'link_probe_ack', requestId: probe.requestId })
  await settle()
}
const snapshot = (data = {}, source = selected) => {
  const query = sent().findLast(m => m.t === 'STATE_QUERY')
  const value = { t: 'STATE_SNAPSHOT', protocolVersion: 4, requestId: query.requestId, linkEpoch: query.linkEpoch, sid: '', active: false, ...data }
  emit({ ...value, wireHash: wireHash(value) }, source)
}

beforeEach(async () => {
  vi.useFakeTimers(); vi.resetModules(); vi.resetAllMocks()
  const disk = new Map([['opengym_blueos_devices_v1', JSON.stringify({ selectedId: selected, devices: [{ id: selected }] })]])
  vi.stubGlobal('localStorage', { getItem: k => disk.get(k), setItem: (k, value) => disk.set(k, value) })
  state.active = null; state.watchClosed = {}
  native.events = {}
  native.connect.mockResolvedValue({ connected: true }); native.disconnect.mockResolvedValue({})
  native.openWatchApp.mockResolvedValue({ ok: true }); native.sendEvent.mockResolvedValue({ ok: true })
  native.drainInbox.mockResolvedValue({ events: [] })
  native.addListener.mockImplementation(async (name, cb) => { native.events[name] = cb; return { remove() {} } })
  link = await import('./watch-link.js'); handoff = await import('./watch-current-workout.js')
  stopLifecycle = link.bindWatchLifecycle(() => true, { getState: () => state, update: fn => fn(state), currentWorkoutOnly: true, checkpoint: async () => {} })
  stop = handoff.bindCurrentWorkoutWatchHandoff({ getState: () => state, getTimer: () => null,
    subscribe: cb => { onStore = cb; return () => {} }, subscribeForeground: cb => { foreground = cb; cb(true) } })
  await link.connectWatch()
})
afterEach(async () => { stop(); stopLifecycle(); await link.disconnectWatch(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('current phone workout watch handoff', () => {
  it('releases a verification interrupted by a route change before the next notification', async () => {
    let online = true
    const start = vi.fn(async () => true)
    const flow = handoff.createCurrentWorkoutWatchHandoff({
      getState: () => ({ active: makeWorkout() }), getSnapshot: () => ({ sid: 'current' }),
      getConnection: () => ({ sdkConnected: online, selectedId: selected, peerId: selected, appConnected: true, canStartWorkout: true }),
      verifyOpenWatch: vi.fn(async () => true), start, publish() {},
    })
    flow.setForeground(true)
    online = false
    await settle()
    expect(start).not.toHaveBeenCalled()
    online = true
    flow.refresh(); await settle()
    expect(start).toHaveBeenCalledOnce()
    flow.dispose()
  })
  it('re-acks a resync hello, queries fresh state and retries a failed start only after idle proof', async () => {
    update(makeWorkout()); await hello()
    native.sendEvent.mockImplementation(async ({ json }) => ({ ok: JSON.parse(json).t !== 'START_SESSION' }))
    snapshot(); await settle(); await confirmOpenWatch()
    expect(starts()).toHaveLength(1)
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('failed')
    native.sendEvent.mockResolvedValue({ ok: true })
    emit({ t: 'hello', helloId: 'one', linkEpoch: 'one', installationId: selected, protocolVersion: 4, requestSync: true,
      capabilities: { deviceSelection: true, stateSnapshot: true, sessionPresence: true, planCatalogChunks: true } })
    await settle()
    expect(sent().filter(m => m.t === 'hello_ack')).toHaveLength(2)
    expect(sent().findLast(m => m.t === 'STATE_QUERY').reason).toBe('watch_resync')
    snapshot(); await settle(); await confirmOpenWatch()
    expect(starts()).toHaveLength(2)
    expect(native.openWatchApp).not.toHaveBeenCalled()
  })
  it('retries a lost hello acknowledgement on a verified probe without waking the watch', async () => {
    let drop = true
    native.sendEvent.mockImplementation(async ({ json }) => {
      if (JSON.parse(json).t === 'hello_ack' && drop) { drop = false; return { ok: false } }
      return { ok: true }
    })
    update(makeWorkout()); await hello()
    expect(sent().filter(m => m.t === 'hello_ack')).toHaveLength(2)
    snapshot(); await settle(); await confirmOpenWatch()
    expect(starts()).toHaveLength(1)
    expect(native.openWatchApp).not.toHaveBeenCalled()
  })
  it('coalesces dropped edits and repairs from the latest phone state on a verified heartbeat', async () => {
    update(makeWorkout()); await hello(); snapshot({ active: true, sid: 'current' }); await settle()
    native.sendEvent.mockClear()
    native.sendEvent.mockResolvedValue({ ok: false })
    await link.pushSetToWatch('current', 0, 1)
    await link.pushWeightToWatch('current', 0, 1, 70)
    await link.pushRepsToWatch('current', 0, 1, 8)
    await link.pushRestToWatch('current', 30)
    await link.sendToWatch({ t: 'pause', sid: 'current' })
    state.active.entries[0].sets[0].w = 75
    native.sendEvent.mockResolvedValue({ ok: true })
    const probe = link.probeWatchConnection(); await settle(); await confirmOpenWatch(); await probe
    await link.reconcileWatchEdits()
    const syncs = sent().filter(m => m.t === 'SYNC_STATE')
    expect(syncs).toHaveLength(1)
    expect(syncs[0].exercises[0].sets[0].weight).toBe(75)
  })
  it('does not launch on phone start; the explicit training-page action launches and syncs', async () => {
    expect(link.watchConnection()).toMatchObject({ sdkConnected: true, appConnected: false, peerId: '' })
    expect(native.openWatchApp).not.toHaveBeenCalled()
    update(makeWorkout()); await settle()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('ready')
    handoff.retryCurrentWorkoutOnWatch(); await settle()
    expect(native.openWatchApp).toHaveBeenCalledExactlyOnceWith({ requireOnline: true, workoutStartToken: expect.any(String) })
    expect(starts()).toEqual([])
    await hello()
    snapshot({}, 'different-watch'); await settle()
    expect(starts()).toEqual([])
    state.active.entries[0].sets[0].w = 52.5; onStore()
    snapshot(); await settle()
    const [start] = starts()
    expect(start).toMatchObject({ t: 'START_SESSION', sid: 'current', workout: 'Today', targetInstallationId: selected,
      exercises: [{ entryInstanceId: 'exercise-a', sets: [{ setId: 'row-a', weight: 52.5, reps: '10' }] }] })
    expect(JSON.stringify(sent())).not.toContain('Unrelated private routine')
    expect(start).not.toHaveProperty('profile')
    expect(native.sendPlan).not.toHaveBeenCalled()
    emit({ t: 'SESSION_ACCEPTED', protocolVersion: 4, requestId: start.requestId, sid: start.sid, status: 'accepted' })
    await settle()
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('synced')
    onStore(); foreground(false); foreground(true); await settle()
    expect(starts()).toHaveLength(1)
    expect(native.openWatchApp).toHaveBeenCalledTimes(1)
  })
  it('syncs a still-active workout when the watch app opens after the manual launch times out', async () => {
    update(makeWorkout('current', true))
    handoff.retryCurrentWorkoutOnWatch()
    await settle()
    await vi.advanceTimersByTimeAsync(21000)
    expect(native.openWatchApp).toHaveBeenCalledTimes(1)
    expect(starts()).toEqual([])
    await hello(); snapshot(); await settle()
    expect(starts()).toHaveLength(1)
    expect(starts()[0]).toMatchObject({ sid: 'current', exercises: [{ sets: [
      { setId: 'row-a', done: true },
      { setId: 'row-b', weight: 52.5, reps: '10' },
    ] }] })
    expect(native.openWatchApp).toHaveBeenCalledTimes(1)
  })

  it('syncs the active phone workout and completed sets when the watch app opens by itself', async () => {
    update(makeWorkout('current', true)); await settle()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    await hello(); snapshot(); await settle()
    expect(starts()).toEqual([])
    await confirmOpenWatch()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    const [start] = starts()
    expect(start).toMatchObject({ t: 'START_SESSION', sid: 'current', exercises: [{ sets: [
      { setId: 'row-a', done: true, weight: 50, reps: '10' },
      { setId: 'row-b', weight: 52.5, reps: '10' },
    ] }] })
  })
  it('syncs a new phone workout once when the selected watch app is already verified and idle', async () => {
    await hello(); snapshot(); await settle()
    expect(starts()).toEqual([])
    update(makeWorkout()); await settle()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    expect(starts()).toEqual([])
    await confirmOpenWatch()
    expect(starts()).toHaveLength(1)
    const [start] = starts()
    expect(start).toMatchObject({ t: 'START_SESSION', sid: 'current', targetInstallationId: selected })
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('starting')
    onStore(); await settle()
    emit({ t: 'SESSION_ACCEPTED', protocolVersion: 4, requestId: start.requestId, sid: start.sid, status: 'accepted' })
    await settle()
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('synced')
    expect(starts()).toHaveLength(1)
  })

  it('waits for the watch app to reopen when its cached connection no longer responds', async () => {
    await hello(); snapshot(); await settle()
    expect(link.watchConnection().canStartWorkout).toBe(true)
    update(makeWorkout()); await settle()
    await vi.advanceTimersByTimeAsync(5001)
    expect(native.openWatchApp).not.toHaveBeenCalled()
    expect(starts()).toEqual([])
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('ready')
    await hello('reopened'); snapshot(); await settle(); await confirmOpenWatch()
    expect(starts()).toHaveLength(1)
  })

  it('keeps the workout button available when a ready notification still reports a connected watch', async () => {
    update(makeWorkout()); await settle()
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('ready')
    native.events.watchState({ state: 'ready', connected: true })
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('ready')
    online(false)
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('waiting')
  })
  it('automatically recovers a failed pre-start wake after a genuine disconnect and reconnect, without looping', async () => {
    native.openWatchApp.mockResolvedValueOnce({ ok: false })
    update(makeWorkout()); handoff.retryCurrentWorkoutOnWatch(); await settle()
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('failed')
    for (let i = 0; i < 4; i++) { online(true); onStore() }
    await settle(); expect(native.openWatchApp).toHaveBeenCalledTimes(1)
    online(false); online(true); await settle()
    expect(native.openWatchApp).toHaveBeenCalledTimes(2)
    await hello('reconnect'); snapshot(); await settle()
    expect(starts()).toHaveLength(1)
  })
  it('keeps an in-flight start at most once across reconnection and reconciles when the watch is already training', async () => {
    update(makeWorkout()); handoff.retryCurrentWorkoutOnWatch(); await settle(); await hello(); snapshot(); await settle()
    expect(starts()).toHaveLength(1)
    online(false); online(true); await settle(); await hello('after'); snapshot({ sid: 'current', active: true }); await settle()
    expect(starts()).toHaveLength(1)
    expect(native.openWatchApp).toHaveBeenCalledTimes(1)
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('synced')
  })
  it('never wakes a background, ended, watch-led or history-edit workout', async () => {
    foreground(false); update(makeWorkout()); await settle()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    update(null); foreground(true); await settle()
    state.watchClosed.current = { sid: 'current' }
    update(makeWorkout()); await settle()
    update({ ...makeWorkout('editor'), editingWorkoutId: 'old' }); await settle()
    update({ ...makeWorkout('watch-led'), watchStarted: true }); await settle()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    expect(starts()).toEqual([])
  })
  it('resumes a foreground workout after a background interruption before any start was sent', async () => {
    let complete
    native.openWatchApp.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    update(makeWorkout()); handoff.retryCurrentWorkoutOnWatch(); await settle()
    foreground(false); await settle()
    complete({ ok: true }); await settle()
    expect(native.openWatchApp).toHaveBeenCalledTimes(1)
    expect(starts()).toEqual([])
    foreground(true); await settle(); await hello(); snapshot(); await settle()
    expect(native.openWatchApp).toHaveBeenCalledTimes(2)
    expect(starts()).toHaveLength(1)
  })
  it('cancels a queued launch on stop and ignores a late launch completion or watch idle', async () => {
    let complete
    native.openWatchApp.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    update(makeWorkout()); handoff.retryCurrentWorkoutOnWatch(); await settle()
    const token = native.openWatchApp.mock.calls[0][0].workoutStartToken
    update(null); await settle()
    expect(native.cancelWorkoutStart).toHaveBeenCalledWith({ token })
    complete({ ok: true }); await settle(); await hello(); snapshot(); await settle()
    expect(starts()).toEqual([])
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('idle')
  })
  it('invalidates a start already queued in the native bridge when the phone workout stops', async () => {
    let complete
    native.sendEvent.mockImplementation(({ json }) => JSON.parse(json).t === 'START_SESSION'
      ? new Promise(resolve => { complete = resolve }) : Promise.resolve({ ok: true }))
    update(makeWorkout()); handoff.retryCurrentWorkoutOnWatch(); await settle(); await hello(); snapshot(); await settle()
    const [start] = starts()
    const [input] = native.sendEvent.mock.calls.find(([arg]) => JSON.parse(arg.json).t === 'START_SESSION')
    expect(input.workoutStartToken).toBe(start.requestId)
    update(null); await settle()
    expect(native.cancelWorkoutStart).toHaveBeenCalledWith({ token: start.requestId })
    complete({ ok: true })
    emit({ t: 'SESSION_ACCEPTED', protocolVersion: 4, requestId: start.requestId, sid: start.sid, status: 'accepted' })
    await settle(); snapshot(); await settle()
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('idle')
    expect(starts()).toHaveLength(1)
  })
  it('ignores an SDK connection result that arrives after explicit disconnect', async () => {
    online(false)
    let complete
    native.connect.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const reconnect = link.connectWatch(); update(makeWorkout()); await settle()
    await link.disconnectWatch()
    complete({ connected: true }); expect(await reconnect).toBe(false)
    online(true); await settle()
    expect(native.openWatchApp).not.toHaveBeenCalled()
    expect(link.watchConnection().sdkConnected).toBe(false)
  })
  it('offers explicit retry after failure, rejects a legacy hello and does not overwrite another watch session', async () => {
    native.openWatchApp.mockResolvedValueOnce({ ok: false })
    update(makeWorkout()); handoff.retryCurrentWorkoutOnWatch(); await settle()
    handoff.retryCurrentWorkoutOnWatch(); await settle()
    expect(native.openWatchApp).toHaveBeenCalledTimes(2)
    await hello('legacy', 3)
    expect(await link.pushSyncToWatch({ sid: 'current' })).toBe(false)
    expect(starts()).toEqual([])
    await hello('modern'); snapshot({ sid: 'watch-other', active: true }); await settle()
    expect(starts()).toEqual([])
    expect(handoff.currentWorkoutWatchStatus().phase).toBe('conflict')
  })
})
