import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { watchPlanOf } from './watch-workout.js'
import { wireHash } from '../../../watch-app/src/lib/sync-wire.js'
import { applyEdit, applyRest, restOf } from '../../../watch-app/src/lib/protocol.js'
import { createDurableWatchLifecycle } from './watch-commit.js'
import { broadcastPhoneRest } from './watch-rest-broadcast.js'
import { loadWatchModule, watchPersistence } from './watch-test-harness.js'

const native = vi.hoisted(() => ({
  events: {},
  configureLiveWatch: vi.fn(), armLiveWatch: vi.fn(),
  addListener: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
  getDeviceInfo: vi.fn(), isSupported: vi.fn(),
  getVersion: vi.fn(),
  sendPlan: vi.fn(), sendEvent: vi.fn(), openWatchApp: vi.fn(),
  drainInbox: vi.fn(), completeInbox: vi.fn(),
  loadSyncTransfer: vi.fn(), saveSyncTransfer: vi.fn(),
  waitLang: Promise.resolve(),
}))
vi.mock('./mobile.js', () => ({ MOBILE: true, isAndroid: async () => true }))
vi.mock('./i18n.js', () => ({ waitForLangReady: () => native.waitLang }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => native }))

let link
afterEach(async () => { await link?.disconnectWatch(); vi.useRealTimers() })
beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  native.events = {}
  native.configureLiveWatch.mockResolvedValue({})
  native.armLiveWatch.mockResolvedValue({ armed: true })
  native.addListener.mockImplementation((name, cb) => { native.events[name] = cb })
  native.connect.mockResolvedValue({ connected: false })
  native.disconnect.mockResolvedValue({})
  native.sendPlan.mockReset().mockResolvedValue({ ok: true, code: 0 })
  native.openWatchApp.mockReset().mockResolvedValue({ ok: true, code: 0 })
  native.getVersion.mockResolvedValue({ initialized: true })
  native.drainInbox.mockReset().mockResolvedValue({ events: [], pending: 0 })
  native.completeInbox.mockReset().mockResolvedValue({})
  native.waitLang = Promise.resolve()
  link = await import('./watch-link.js')
})

describe('watch app and plan delivery', () => {
  const workout = name => ({ name, exercises: [{ name: 'Squat', sets: 3, reps: 8 }] })
  const drain = async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }
  it('negotiates generation fencing and narrow dependencies only when the peer advertises them', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { narrowDependencies: true, snapshotGenerations: true } })
    await drain()
    let hello = native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json)).filter(m => m.t === 'hello_ack').at(-1)
    expect(hello.capabilities).toMatchObject({ narrowDependencies: true, snapshotGenerations: true })
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: {} })
    await drain()
    hello = native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json)).filter(m => m.t === 'hello_ack').at(-1)
    expect(hello.capabilities).toMatchObject({ narrowDependencies: false, snapshotGenerations: false })
  })
  it('preserves Last time and effort capabilities in the actual native plan payload', async () => {
    const S = { unit: 'kg', effort: 'rir', active: { start: 1, name: 'Back', routineIds: ['back'], entries: [{ id: '0025', rid: 'back', sets: [{ w: 45, r: 8 }], target: { sets: 4 } }] },
      workouts: [{ d: '2026-11-01', routineIds: ['back'], entries: [{ id: '0025', rid: 'back', target: { sets: 4 }, sets: [{ w: 42, r: 8, done: true }] }] }] }
    const active = watchPlanOf(S), plan = { ...active.workout, effortScale: active.effortScale, capabilities: active.capabilities }, lastTime = plan.exercises[0].lastTime
    expect(lastTime).toMatchObject({ date: '2026-11-01', weightUnit: 'kg', sourceRoutineId: 'back', rows: [{ label: '42×8' }] })
    await link.pushPlanToWatch(plan, 'back')
    const sent = JSON.parse(native.sendPlan.mock.calls[0][0].json)
    expect(sent.exercises[0].lastTime).toEqual(lastTime)
    expect(sent.effortScale).toBe('rir')
    expect(sent.capabilities).toEqual({ setEffort: 1 })
  })
  it('holds background plan replay until the active language pack is ready', async () => {
    let ready
    native.waitLang = new Promise(resolve => { ready = resolve })
    const publication = link.pushPlanToWatch(workout('Localized'), 'locale-sid')
    await Promise.resolve(); await Promise.resolve()
    expect(native.sendPlan).not.toHaveBeenCalled()
    ready()
    await publication
    expect(native.sendPlan).toHaveBeenCalledOnce()
  })
  it('confirms the training shortcut only after a same-session business receipt', async () => {
    native.isSupported.mockResolvedValue({ available: true })
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    const status = vi.fn()
    const pending = link.continueOnWatch({ sid: 'today', workout: 'Today', exercises: workout('Today').exercises }, status)
    await drain()
    native.events.watchEvent({ t: 'hello', sid: 'other' })
    native.events.watchEvent({ t: 'sync_ack', sid: 'other', status: 'applied' })
    expect(status).not.toHaveBeenCalledWith('手表已确认，可继续训练')
    native.events.watchEvent({ t: 'sync_ack', sid: 'today', status: 'applied' })
    await drain()
    expect(status).not.toHaveBeenCalledWith('手表已确认，可继续训练')
    const plan = JSON.parse(native.sendPlan.mock.calls.at(-1)[0].json)
    native.events.watchEvent({ t: 'plan_ack', sid: plan.sid, planId: 'stale', status: 'applied' })
    await drain()
    expect(status).not.toHaveBeenCalledWith('手表已确认，可继续训练')
    native.events.watchEvent({ t: 'plan_ack', sid: plan.sid, planId: plan.planId, status: 'applied' })
    expect(await pending).toBe(true)
    expect(status).toHaveBeenLastCalledWith('手表已确认，可继续训练')
  })
  it('sends ended on phone completion and lets the global lifecycle reconcile hello before plan replay', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.pushPlanToWatch(workout('Today'), 'today')
    const global = vi.fn(() => true)
    link.bindWatchLifecycle(global)
    link.clearWatchPlan()
    await drain()
    expect(native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json))).toContainEqual(expect.objectContaining({ t: 'ended', sid: 'today' }))
    native.events.watchEvent({ t: 'hello', sid: 'today' })
    expect(global).toHaveBeenCalledWith({ t: 'hello', sid: 'today' })
    expect(native.sendPlan).toHaveBeenCalledOnce()
  })

  it('includes the resulting work-set count in phone group changes', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.pushAddSetToWatch('today', 0, 4)
    await link.pushRemoveSetToWatch('today', 0, 3)
    expect(native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json)))
      .toMatchObject([{ t: 'add_set', sets: 4 }, { t: 'remove_set', sets: 3 }])
  })

  it('opens the watch app after connecting and returns the SDK result', async () => {
    native.openWatchApp.mockResolvedValue({ ok: false, code: 4, data: 'offline' })
    expect(await link.openWatchApp()).toMatchObject({ ok: false, code: 4 })
    expect(native.connect).toHaveBeenCalledOnce()
    expect(native.openWatchApp).toHaveBeenCalledOnce()
    expect(native.events.watchEvent).toBeTypeOf('function')
  })

  it('sends a queued newer plan when the previous send fails', async () => {
    await link.connectWatch()
    let finish
    native.sendPlan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const first = link.pushPlanToWatch(workout('Old'), 'old')
    await drain()
    await link.pushPlanToWatch(workout('New'), 'new')
    expect(native.sendPlan).toHaveBeenCalledTimes(1)
    finish({ ok: false, code: 5 })
    await first
    await drain()
    expect(native.sendPlan).toHaveBeenCalledTimes(2)
    expect(JSON.parse(native.sendPlan.mock.calls[1][0].json).sid).toBe('new')
  })

  it('replays a hello that arrived during a send without overlapping sends', async () => {
    await link.connectWatch()
    let finish
    native.sendPlan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const first = link.pushPlanToWatch(workout('Today'), 'today')
    await drain()
    native.events.watchEvent({ t: 'hello', sid: '' })
    await drain()
    expect(native.sendPlan).toHaveBeenCalledTimes(1)
    finish({ ok: true, code: 0 })
    await first
    await drain()
    expect(native.sendPlan).toHaveBeenCalledTimes(2)
  })

  it('retains a failed plan for a later hello without retrying forever', async () => {
    await link.connectWatch()
    native.sendPlan.mockResolvedValue({ ok: false, code: 5 })
    await link.pushPlanToWatch(workout('Today'), 'today')
    await drain()
    expect(native.sendPlan).toHaveBeenCalledTimes(1)
    native.sendPlan.mockResolvedValue({ ok: true })
    native.events.watchEvent({ t: 'hello', sid: '' })
    await drain()
    expect(native.sendPlan).toHaveBeenCalledTimes(2)
    expect(link.watchLastError()).toBe('')
  })

  it('does not resurrect a finished workout when an in-flight send fails', async () => {
    await link.connectWatch()
    let finish
    native.sendPlan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const first = link.pushPlanToWatch(workout('Today'), 'today')
    await drain()
    link.clearWatchPlan()
    finish({ ok: false, code: 5 })
    await first
    native.events.watchEvent({ t: 'hello', sid: '' })
    await drain()
    expect(native.sendPlan).toHaveBeenCalledTimes(1)
  })

  it('keeps transport success unconfirmed until the current plan receipt arrives', async () => {
    await link.pushPlanToWatch(workout('Today'), 'today')
    const msg = JSON.parse(native.sendPlan.mock.calls[0][0].json)
    expect(msg.planId).toBeTypeOf('string')
    expect((await link.getWatchDiagnostics()).planDelivery).toBe('awaiting_receipt')
    native.events.watchEvent({ t: 'plan_ack', sid: msg.sid, planId: msg.planId,
      status: 'applied', page: 'Index', exercises: 1, watchVersion: '0.4.2' })
    expect(await link.getWatchDiagnostics()).toMatchObject({
      planDelivery: 'applied', watchVersion: '0.4.2',
      lastPlanReceipt: { status: 'applied', page: 'Index' },
    })
  })

  it('does not confirm a newer publication or session using a stale receipt', async () => {
    await link.pushPlanToWatch(workout('Old'), 'today')
    const old = JSON.parse(native.sendPlan.mock.calls[0][0].json)
    await link.pushPlanToWatch(workout('New'), 'today')
    native.events.watchEvent({ t: 'plan_ack', sid: old.sid, planId: old.planId, status: 'applied' })
    expect((await link.getWatchDiagnostics()).planDelivery).toBe('awaiting_receipt')
    const current = JSON.parse(native.sendPlan.mock.calls[1][0].json)
    native.events.watchEvent({ t: 'plan_ack', sid: 'another-session', planId: current.planId, status: 'applied' })
    expect((await link.getWatchDiagnostics()).planDelivery).toBe('awaiting_receipt')
  })

  it('records legacy hello, parse failure, rejection and why an active plan was cleared', async () => {
    await link.pushPlanToWatch(workout('Today'), 'today')
    native.events.watchEvent({ t: 'hello' })
    await drain()
    expect(await link.getWatchDiagnostics()).toMatchObject({
      watchVersion: 'not_reported', watchReceiptsSupported: false, planDelivery: 'awaiting_receipt',
    })
    native.events.watchEvent({ t: 'watch_rx', status: 'invalid_message', keys: ['data'] })
    const msg = JSON.parse(native.sendPlan.mock.calls.at(-1)[0].json)
    native.events.watchEvent({ t: 'plan_ack', sid: msg.sid, planId: msg.planId,
      status: 'rejected', reason: 'session_mismatch', page: 'Workout' })
    expect(await link.getWatchDiagnostics()).toMatchObject({ planDelivery: 'rejected',
      lastWatchRx: { status: 'invalid_message' } })
    link.clearWatchPlan(undefined, 'no_active_session')
    native.events.watchEvent({ t: 'hello' })
    await drain()
    expect(await link.getWatchDiagnostics()).toMatchObject({ planSid: '', planDelivery: 'idle',
      lastPlanClear: { sid: 'today', reason: 'no_active_session' },
      lastPublishedPlan: { sid: 'today', exercises: 1 } })
  })
})

describe('watch connection state', () => {
  it('retries a lost snapshot receipt and stops after an exact baseline receipt', async () => {
    vi.useFakeTimers()
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true } })
    await link.pushSyncToWatch({ sid: 's', commitRev: 1, exercises: [], rows: [], ackedEvents: [] })
    expect(native.sendEvent.mock.calls.map(([v]) => JSON.parse(v.json)).filter(v => v.t === 'sync')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(6500)
    expect(native.sendEvent.mock.calls.map(([v]) => JSON.parse(v.json)).filter(v => v.t === 'sync')).toHaveLength(2)
    const sent = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    native.events.watchEvent({ t: 'sync_ack', sid: 's', status: 'applied', wireHash: sent.wireHash, commitRev: sent.commitRev })
    await vi.advanceTimersByTimeAsync(65000)
    expect(native.sendEvent.mock.calls.map(([v]) => JSON.parse(v.json)).filter(v => v.t === 'sync')).toHaveLength(2)
  })
  it('drains persisted native events after bind and deletes only the committed id', async () => {
    const receive = vi.fn(() => true)
    native.drainInbox.mockResolvedValueOnce({ events: [{ t: 'set', sid: 's', eventId: 'A', _inboxId: 'native:A' }], pending: 1 })
    const unbind = link.bindWatchLifecycle(receive, { getState: () => ({}) })
    await link.connectWatch()
    await link.drainWatchInbox()
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ _inboxId: 'native:A' }))
    expect(native.completeInbox).not.toHaveBeenCalled()
    await link.completeWatchInbox('native:A')
    expect(native.completeInbox).toHaveBeenCalledWith({ id: 'native:A' })
    unbind()
  })

  it('does not redispatch a 40-record backlog while its native inbox entries are still being committed', async () => {
    const batch = Array.from({ length: 40 }, (_, i) => ({ t: 'set', sid: 's', eventId: 'A' + i, _inboxId: 'native:' + i }))
    native.drainInbox.mockImplementation(async () => ({ events: batch.slice(0, 32), pending: batch.length }))
    native.completeInbox.mockImplementation(async ({ id }) => { const i = batch.findIndex(e => e._inboxId === id); if (i >= 0) batch.splice(i, 1) })
    const receive = vi.fn(() => true)
    link.bindWatchLifecycle(receive, { getState: () => ({}) })
    await link.connectWatch(); await link.drainWatchInbox()
    expect(receive).toHaveBeenCalledTimes(32)
    for (let i = 0; i < 32; i++) {
      await link.completeWatchInbox('native:' + i)
      await link.drainWatchInbox()
    }
    expect(receive).toHaveBeenCalledTimes(40)
    expect(new Set(receive.mock.calls.map(([e]) => e.eventId)).size).toBe(40)
  })

  it('releases an inbox claim after native deletion fails and retries the durable entry', async () => {
    vi.useFakeTimers()
    const event = { t: 'set', sid: 's', eventId: 'A', _inboxId: 'native:A' }
    native.drainInbox.mockResolvedValue({ events: [event], pending: 1 })
    native.completeInbox.mockRejectedValueOnce(new Error('disk busy'))
    const receive = vi.fn(() => true)
    const unbind = link.bindWatchLifecycle(receive, { getState: () => ({}) })
    await link.connectWatch(); await link.drainWatchInbox()
    expect(receive).toHaveBeenCalledTimes(1)
    await expect(link.completeWatchInbox('native:A')).rejects.toThrow('disk busy')
    await vi.advanceTimersByTimeAsync(1000)
    expect(receive).toHaveBeenCalledTimes(2)
    native.drainInbox.mockResolvedValue({ events: [], pending: 0 })
    await link.completeWatchInbox('native:A')
    await vi.advanceTimersByTimeAsync(1000)
    expect(receive).toHaveBeenCalledTimes(2)
    unbind()
  })

  it('blocks plan and state messages until a durable commit releases the barrier', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    const release = link.holdWatchOutbound()
    await link.pushPlanToWatch({ name: 'Today', exercises: [] }, 's')
    const sending = link.pushSyncToWatch({ sid: 's', exercises: [], rows: [] })
    expect(native.sendPlan).not.toHaveBeenCalled()
    expect(native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json)).filter(m => m.t !== 'link_discover')).toHaveLength(0)
    release(); await sending
    expect(native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json)).filter(m => m.t !== 'link_discover')).toHaveLength(1)
  })

  it('negotiates deltas only after a verified watch baseline and falls back for old watches', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true } })
    const snapshot = { sid: 's', commitRev: 1, exercises: [{ name: 'Bench'.repeat(250), sets: 1 }], rows: [[{ setId: 'a', done: false }]], ackedEvents: [] }
    await link.pushSyncToWatch(snapshot)
    const full = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    expect(full).toMatchObject({ t: 'sync', protocolVersion: 3 })
    native.events.watchEvent({ t: 'sync_ack', sid: 's', status: 'applied', wireHash: full.wireHash, commitRev: 1 })
    await link.pushSyncToWatch({ ...snapshot, commitRev: 2, rows: [[{ setId: 'a', done: true }]] })
    expect(JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)).toMatchObject({ t: 'sync_delta', baseCommitRev: 1 })
    native.events.watchEvent({ t: 'sync_request' })
    for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json).t).toBe('sync')
    native.events.watchEvent({ t: 'hello', protocolVersion: 2 })
    await link.pushSyncToWatch(snapshot)
    expect(JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)).toMatchObject({ t: 'sync', commitRev: 1 })
  })
  it('reads device fields from the SDK device envelope', async () => {
    native.getDeviceInfo.mockResolvedValue({
      ok: true, data: JSON.stringify({ device: { deviceName: 'WATCH', connected: true } }),
    })
    await link.connectWatch()
    const result = await link.getWatchDeviceInfo()
    expect(result.deviceName).toBe('WATCH')
    expect(link.watchDevice()).toMatchObject({ deviceName: 'WATCH', connected: true })
    expect(link.watchState()).toBe('connected')
  })

  it('shares overlapping device-info reads and discards a late result after disconnect', async () => {
    await link.connectWatch()
    let reply
    native.getDeviceInfo.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
    const first = link.getWatchDeviceInfo()
    const second = link.getWatchDeviceInfo()
    expect(first).toBe(second)
    await vi.waitFor(() => expect(native.getDeviceInfo).toHaveBeenCalledTimes(1))
    await link.disconnectWatch()
    reply({ ok: true, data: JSON.stringify({ device: { deviceName: 'STALE WATCH', connected: true } }) })
    expect(await first).toBeNull()
    expect(await link.getWatchDeviceInfo()).toBeNull()
    expect(native.getDeviceInfo).toHaveBeenCalledTimes(1)
    expect(link.watchDevice()).toMatchObject({ connected: false })
    expect(link.watchDevice()).not.toHaveProperty('deviceName')
  })

  it('clears cached connection on a native disconnect and explicit disconnect', async () => {
    await link.connectWatch()
    native.events.watchState({ state: 'connected', connected: true })
    native.events.watchState({ state: 'ready', connected: false })
    expect(link.watchDevice().connected).toBe(false)
    native.events.watchState({ state: 'connected', connected: true })
    await link.disconnectWatch()
    expect(link.watchState()).toBe('off')
    expect(link.watchDevice().connected).toBe(false)
  })

  it('clears an initialization error after a successful retry', async () => {
    native.connect.mockRejectedValueOnce(new Error('health service unavailable'))
    expect(await link.connectWatch()).toBe(false)
    expect(link.watchLastError()).toBe('health service unavailable')
    expect(await link.connectWatch()).toBe(true)
    expect(link.watchState()).toBe('ready')
    expect(link.watchLastError()).toBe('')
  })

  it('does not report a watch connected when only SDK initialization succeeded', async () => {
    await link.connectWatch()
    expect(link.watchState()).toBe('ready')
    expect(link.watchDevice()?.connected).not.toBe(true)
  })

  it('retries listener registration instead of staying half-bound and deaf to the watch', async () => {
    native.addListener.mockImplementationOnce(() => { throw new Error('bridge not ready') })
    expect(await link.connectWatch()).toBe(true)
    expect(native.events.watchEvent).toBeUndefined()      // nothing was silently "bound"
    expect(link.watchLastError()).toContain('bridge not ready')
    expect(await link.connectWatch()).toBe(true)
    expect(native.events.watchEvent).toBeTypeOf('function')
    expect(native.events.watchState).toBeTypeOf('function')
  })

  it('keeps delivering other messages when one lifecycle handler throws', async () => {
    await link.connectWatch()
    link.bindWatchLifecycle(() => { throw new Error('boom') })
    const seen = []
    link.bindWatchSync(ev => seen.push(ev.t))
    native.events.watchEvent({ t: 'focus', sid: 'today', ex: 1, set: 2, at: 10 })
    expect(seen).toEqual(['focus'])
    expect(link.watchLastError()).toContain('boom')
  })
})


describe('explicit watch transport diagnostics', () => {
  const drain = async () => { for (let i = 0; i < 25; i++) await Promise.resolve() }
  async function selectPeer() {
    await link.connectWatch()
    const id = 'watch-selected'
    native.events.watchEvent({ t: 'hello', installationId: id, sourceInstallationId: id,
      protocolVersion: 3, capabilities: { deviceSelection: true } })
    await drain()
    const request = native.sendEvent.mock.calls.map(([arg]) => JSON.parse(arg.json)).findLast(msg => msg.t === 'link_probe')
    expect(request).toBeTruthy()
    native.events.watchEvent({ t: 'link_probe_ack', requestId: request.requestId,
      installationId: id, sourceInstallationId: id })
    await drain()
    expect(link.watchConnection().selectedId).toBe(id)
    return id
  }
  async function probe() {
    const result = link.requestWatchDiagnostics()
    await drain()
    const sent = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    return { result, sent }
  }
  beforeEach(() => {
    vi.useFakeTimers()
    native.sendEvent.mockReset().mockResolvedValue({ ok: true, code: 0 })
  })

  it('accepts live diagnostics and log pages through selected-device source filtering', async () => {
    const installationId = await selectPeer()
    const diagnostic = link.requestWatchDiagnostics()
    await drain()
    const diagnosticRequest = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    expect(diagnosticRequest.targetInstallationId).toBe(installationId)
    native.events.watchEvent({ t: 'watch_diagnostics', requestId: diagnosticRequest.requestId, pending: 1 })
    expect((await link.getWatchDiagnostics()).watchDiagnosticRequest.status).toBe('pending')
    native.events.watchEvent({ t: 'watch_diagnostics', requestId: diagnosticRequest.requestId,
      sourceInstallationId: installationId, pending: 1, events: [] })
    expect(await diagnostic).toBe(true)

    const logRequestPromise = link.requestWatchLog()
    await drain()
    const logRequest = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    expect(logRequest.targetInstallationId).toBe(installationId)
    native.events.watchEvent({ t: 'watch_log', requestId: logRequest.requestId, offset: 0,
      status: 'ok', total: 0, nextOffset: 0, events: [] })
    native.events.watchEvent({ t: 'watch_log', requestId: logRequest.requestId, offset: 0,
      sourceInstallationId: installationId, status: 'ok', watchVersion: 'test', boot: 'b', total: 0, nextOffset: 0, events: [] })
    expect(await logRequestPromise).toMatchObject({ status: 'received', watchVersion: 'test', events: [] })
  })

  it('requires the matching reply and keeps diagnostic events out of training handlers', async () => {
    const lifecycle = vi.fn(() => true), sync = vi.fn(), events = vi.fn()
    link.bindWatchLifecycle(lifecycle)
    link.bindWatchSync(sync)
    link.bindWatchEvents(events)
    const { result, sent } = await probe()
    expect(sent).toEqual({ t: 'watch_diagnostics_request', requestId: expect.any(String) })
    native.events.watchEvent({ t: 'watch_diagnostics', requestId: 'old', pending: 8 })
    expect((await link.getWatchDiagnostics()).watchDiagnosticRequest.status).toBe('pending')
    native.events.watchEvent({ t: 'watch_diagnostics', requestId: sent.requestId, pending: 2,
      events: [{ stage: 'send_fail', code: '77' }] })
    expect(await result).toBe(true)
    expect(await link.getWatchDiagnostics()).toMatchObject({
      watchDiagnosticRequest: { id: sent.requestId, status: 'received' },
      lastWatchTransport: { pending: 2, receivedAt: expect.any(Number), events: [{ code: '77' }] },
    })
    expect(lifecycle).not.toHaveBeenCalled()
    expect(sync).not.toHaveBeenCalled()
    expect(events).not.toHaveBeenCalled()
    expect(native.connect).not.toHaveBeenCalled()
    expect(native.sendPlan).not.toHaveBeenCalled()
    expect(native.openWatchApp).not.toHaveBeenCalled()
  })

  it('does not treat SDK success as a reply and times out without reconnecting', async () => {
    const { result } = await probe()
    let done = false
    result.then(() => { done = true })
    await vi.advanceTimersByTimeAsync(2499)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toBe(false)
    expect((await link.getWatchDiagnostics()).watchDiagnosticRequest.status).toBe('timeout')
    expect(native.connect).not.toHaveBeenCalled()
  })

  it.each(['rejected', 'failed'])('reports %s SDK sends without changing training state', async mode => {
    if (mode === 'rejected') native.sendEvent.mockRejectedValueOnce(new Error('offline'))
    else native.sendEvent.mockResolvedValueOnce({ ok: false, code: 5 })
    const { result } = await probe()
    expect(await result).toBe(false)
    expect((await link.getWatchDiagnostics()).watchDiagnosticRequest.status).toBe('send_failed')
    expect(native.sendEvent).toHaveBeenCalledOnce()
    expect(native.connect).not.toHaveBeenCalled()
  })

  it('coalesces simultaneous probes and settles them on disconnect', async () => {
    const first = link.requestWatchDiagnostics(), second = link.requestWatchDiagnostics()
    await drain()
    expect(native.sendEvent).toHaveBeenCalledOnce()
    await link.disconnectWatch()
    expect(await first).toBe(false)
    expect(await second).toBe(false)
    expect((await link.getWatchDiagnostics()).watchDiagnosticRequest.status).toBe('disconnected')
  })

  it('does not confirm a new request using a late reply to the previous probe', async () => {
    const first = await probe()
    await vi.advanceTimersByTimeAsync(2500)
    expect(await first.result).toBe(false)
    const second = await probe()
    expect(second.sent.requestId).not.toBe(first.sent.requestId)
    native.events.watchEvent({ t: 'watch_diagnostics', requestId: first.sent.requestId })
    expect((await link.getWatchDiagnostics()).watchDiagnosticRequest.status).toBe('pending')
    native.events.watchEvent({ t: 'watch_diagnostics', requestId: second.sent.requestId })
    expect(await second.result).toBe(true)
  })
})


describe('paged persistent watch diagnostic retrieval', () => {
  const drain = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
  beforeEach(() => {
    vi.useFakeTimers()
    native.sendEvent.mockReset().mockResolvedValue({ ok: true })
  })
  it('retrieves exact matching pages without invoking workout handlers', async () => {
    const lifecycle = vi.fn(), sync = vi.fn(), event = vi.fn()
    link.bindWatchLifecycle(lifecycle); link.bindWatchSync(sync); link.bindWatchEvents(event)
    const result = link.requestWatchLog()
    expect(link.requestWatchLog()).toBe(result)
    await drain()
    const first = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    expect(first).toMatchObject({ t: 'watch_log_request', offset: 0 })
    native.events.watchEvent({ t: 'watch_log', requestId: 'old', offset: 0, status: 'ok', events: [] })
    native.events.watchEvent({ t: 'watch_log', requestId: first.requestId, offset: 0, status: 'ok', boot: 'b',
      watchVersion: 'test', dropped: 138, droppedInteractions: 0, total: 2, nextOffset: 1, events: [{ at: 1, stage: 'dot_tap', setId: 'one', secret: 'private' }] })
    await drain()
    const second = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    expect(second).toEqual({ ...first, offset: 1 })
    native.events.watchEvent({ t: 'watch_log', requestId: first.requestId, offset: 1, status: 'ok', boot: 'b',
      total: 2, nextOffset: 2, events: [{ at: 2, stage: 'app_start' }] })
    const log = await result
    expect(log).toMatchObject({ status: 'received', watchVersion: 'test', dropped: 138, droppedInteractions: 0, events: [{ stage: 'dot_tap' }, { stage: 'app_start' }] })
    expect(JSON.stringify(log)).not.toContain('private')
    expect(lifecycle).not.toHaveBeenCalled(); expect(sync).not.toHaveBeenCalled(); expect(event).not.toHaveBeenCalled()
    expect(native.sendPlan).not.toHaveBeenCalled(); expect(native.connect).not.toHaveBeenCalled()
  })
  it('accepts the expanded 128-event journal and retains diagnostic metadata', async () => {
    const result = link.requestWatchLog()
    const events = []
    for (let offset = 0; offset < 65;) {
      await drain()
      const request = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
      const count = Math.min(12, 65 - offset)
      const pageEvents = Array.from({ length: count }, (_, index) => ({ stage: 'diagnostic', at: offset + index,
        phase: 'maintenance', attempts: 3, sampleCount: 9, active: true }))
      native.events.watchEvent({ t: 'watch_log', requestId: request.requestId, offset, status: 'ok', boot: 'boot-test',
        total: 65, nextOffset: offset + count, events: pageEvents })
      events.push(...pageEvents)
      offset += count
    }
    await drain()
    const log = await result
    expect(log.status).toBe('received')
    expect(log.total).toBe(65)
    expect(log.events[0]).toMatchObject({ stage: 'diagnostic', phase: 'maintenance', attempts: 3, sampleCount: 9, active: true })
    expect(events).toHaveLength(65)
  })
  it('marks retention counts unknown for older watch journals', async () => {
    const result = link.requestWatchLog()
    await drain()
    const req = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    native.events.watchEvent({ t: 'watch_log', requestId: req.requestId, offset: 0, status: 'ok', boot: 'legacy', total: 0, nextOffset: 0, events: [] })
    expect(await result).toMatchObject({ status: 'received', dropped: null, droppedInteractions: null, events: [] })
  })
  it('retries a dropped page once with the same identity, then reports timeout', async () => {
    const result = link.requestWatchLog()
    await drain()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toMatchObject({ status: 'timeout', events: [] })
    expect(native.sendEvent).toHaveBeenCalledTimes(2)
    expect(native.sendEvent.mock.calls[0]).toEqual(native.sendEvent.mock.calls[1])
    expect(native.connect).not.toHaveBeenCalled()
  })
  it('rejects malformed offsets instead of looping or accepting a changed export', async () => {
    const result = link.requestWatchLog()
    await drain()
    const req = JSON.parse(native.sendEvent.mock.calls.at(-1)[0].json)
    native.events.watchEvent({ t: 'watch_log', requestId: req.requestId, offset: 0, status: 'ok', total: 10, nextOffset: 0, events: [] })
    expect(await result).toMatchObject({ status: 'invalid_reply' })
    expect(native.sendEvent).toHaveBeenCalledOnce()
  })
})

describe('independent bilateral snapshot capabilities',()=>{
  it.each([[false,false],[true,false],[false,true],[true,true]])('negotiates selective=%s persistent=%s independently',async(selective,persistent)=>{
    native.isSupported.mockResolvedValue({available:true}); native.sendEvent.mockResolvedValue({ok:true,code:0})
    await link.connectWatch()
    native.events.watchEvent({t:'hello',protocolVersion:3,capabilities:{durableCommit:true,snapshotChunks:true,dependencyEvents:false,selectiveChunkAck:selective,persistentTransfers:persistent}})
    for(let i=0;i<20;i++) await Promise.resolve()
    const hello=native.sendEvent.mock.calls.map(([m])=>JSON.parse(m.json)).find(m=>m.t==='hello_ack')
    expect(hello.capabilities).toMatchObject({dependencyEvents:false,selectiveChunkAck:selective,persistentTransfers:persistent})
  })
})


describe('persistent phone adapter does not occupy the coordinator',()=>{
  it('persists TX through the native adapter and sends a business commit while a large transfer awaits its begin ACK',async()=>{
    vi.useFakeTimers()
    let saved={generation:0,active:null,queued:null}
    native.loadSyncTransfer.mockImplementation(async()=>({json:JSON.stringify(saved)}))
    native.saveSyncTransfer.mockImplementation(async({json})=>{saved=JSON.parse(json);return{ok:true}})
    native.sendEvent.mockResolvedValue({ok:true,code:0})
    await link.connectWatch()
    native.events.watchEvent({t:'hello',protocolVersion:3,capabilities:{durableCommit:true,snapshotChunks:true,dependencyEvents:true,selectiveChunkAck:true,persistentTransfers:true}})
    await vi.advanceTimersByTimeAsync(0)
    expect(await link.pushSyncToWatch({sid:'s',commitRev:2,padding:'x'.repeat(19500)})).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    const begin=native.sendEvent.mock.calls.map(([m])=>JSON.parse(m.json)).find(m=>m.t==='sync_begin')
    expect(begin.count).toBeGreaterThanOrEqual(20)
    expect(saved.active.meta.transferId).toBe(begin.transferId)
    expect(saved.active.chunks.join('')).toContain('xxxxx')
    await link.sendToWatch({t:'committed',sid:'s',eventId:'business-during-transfer',status:'applied',commitRev:3})
    expect(native.sendEvent.mock.calls.map(([m])=>JSON.parse(m.json)).at(-1)).toMatchObject({t:'committed',eventId:'business-during-transfer'})
    expect(saved.active.acknowledged).toEqual([])
    await link.disconnectWatch()
    const calls=native.sendEvent.mock.calls.length
    await vi.advanceTimersByTimeAsync(65000)
    expect(native.sendEvent).toHaveBeenCalledTimes(calls)
    expect(saved.active.meta.transferId).toBe(begin.transferId)
  })
})

it('waits for hello and boots training from complete phone rows and revision', async () => {
  native.sendEvent.mockResolvedValue({ ok: true })
  const state = { unit: 'kg', workouts: [], active: { start: 1, watchSid: 's', name: 'Boot', syncRev: 7,
    entries: [{ id: 'plain-bench', entryInstanceId: 'e', sets: [{ setId: 'r', w: 75, r: 9, done: true }] }] } }
  const unbind = link.bindWatchLifecycle(() => false, { getState: () => state, getTimer: () => null, checkpoint: async () => {} })
  try {
    await link.pushPlanToWatch({ name: 'Boot', exercises: [{ name: 'Bench', sets: 1, weight: 50, reps: 8 }] }, 's')
    expect(native.sendPlan).not.toHaveBeenCalled()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true } })
    for (let i = 0; i < 80; i++) await Promise.resolve()
    expect(native.sendPlan).not.toHaveBeenCalled()
    expect(native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json))).toContainEqual(expect.objectContaining({
      t: 'sync', sid: 's', commitRev: 7, rows: [[{ setId: 'r', w: 75, r: 9, done: true, at: 0 }]]
    }))
  } finally { unbind() }
})


it('confirms atomic bootstrap only after an exact applied persistent snapshot receipt', async () => {
  vi.useFakeTimers()
  native.isSupported.mockResolvedValue({ available: true })
  native.sendEvent.mockResolvedValue({ ok: true })
  let saved = { generation: 0, active: null, queued: null }
  native.loadSyncTransfer.mockImplementation(async () => ({ json: JSON.stringify(saved) }))
  native.saveSyncTransfer.mockImplementation(async ({ json }) => { saved = JSON.parse(json); return { ok: true } })
  const state = { unit: 'kg', workouts: [], active: { start: 1, watchSid: 's', name: 'Boot', syncRev: 7,
    entries: [{ id: 'plain-bench', entryInstanceId: 'e', sets: [{ setId: 'r', w: 75, r: 9, done: true }] }] } }
  const unbind = link.bindWatchLifecycle(() => true, { getState: () => state, getTimer: () => null, checkpoint: async () => {} })
  try {
    const status = vi.fn()
    const pending = link.continueOnWatch({ sid: 's', workout: 'Boot', exercises: [{ name: 'Bench', sets: 1 }] }, status)
    await vi.advanceTimersByTimeAsync(0)
    expect(native.sendPlan).not.toHaveBeenCalled()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true, selectiveChunkAck: true, persistentTransfers: true } })
    await vi.advanceTimersByTimeAsync(0)
    const meta = saved.active.meta
    native.events.watchEvent({ t: 'sync_applied', ...meta, status: 'applied', hash: 'bad' })
    await vi.advanceTimersByTimeAsync(0)
    expect(status).not.toHaveBeenCalledWith('手表已确认，可继续训练')
    native.events.watchEvent({ ...meta, t: 'sync_applied', status: 'applied' })
    await vi.advanceTimersByTimeAsync(0)
    expect(await pending).toBe(true)
    expect((await link.getWatchDiagnostics()).planDelivery).toBe('applied')
    expect(native.sendPlan).not.toHaveBeenCalled()
  } finally { unbind() }
})

it('does not restart an acknowledged transfer begin on repeated discovery in the same connection epoch', async () => {
  vi.useFakeTimers()
  native.sendEvent.mockResolvedValue({ ok: true })
  let saved = null
  native.loadSyncTransfer.mockImplementation(async () => ({ json: JSON.stringify(saved) }))
  native.saveSyncTransfer.mockImplementation(async ({ json }) => { saved = JSON.parse(json); return { ok: true } })
  const hello = { t: 'hello', linkEpoch: 'connection-one', protocolVersion: 3,
    capabilities: { durableCommit: true, snapshotChunks: true, selectiveChunkAck: true, persistentTransfers: true } }
  await link.connectWatch()
  const off = link.bindWatchLifecycle(() => true)
  native.events.watchEvent(hello); await vi.advanceTimersByTimeAsync(0)
  await link.pushSyncToWatch({ sid: 'session', workout: '训练', commitRev: 1, exercises: [], rows: [], large: 'x'.repeat(9000) })
  await vi.advanceTimersByTimeAsync(0)
  native.events.watchEvent({ ...saved.active.meta, t: 'sync_begin_ack', received: [0, 1] })
  await vi.advanceTimersByTimeAsync(0)
  expect(saved.active.begun).toBe(true)
  const id = saved.active.meta.transferId
  native.events.watchEvent(hello); await vi.advanceTimersByTimeAsync(0)
  expect(saved.active.begun).toBe(true)
  expect(saved.active.acknowledged).toEqual([0, 1])
  expect(saved.active.meta.transferId).toBe(id)
  off()
})


it('keeps the negotiated legacy plan path for older watches', async () => {
  native.sendEvent.mockResolvedValue({ ok: true })
  const state = { active: { start: 1, watchSid: 'old', name: 'Old', entries: [] } }
  const unbind = link.bindWatchLifecycle(() => true, { getState: () => state, checkpoint: async () => {} })
  try {
    await link.pushPlanToWatch({ name: 'Old', exercises: [{ name: 'Bench', sets: 1 }] }, 'old')
    expect(native.sendPlan).not.toHaveBeenCalled()
    native.events.watchEvent({ t: 'hello', protocolVersion: 2 })
    for (let i = 0; i < 50; i++) await Promise.resolve()
    expect(JSON.parse(native.sendPlan.mock.calls[0][0].json)).toMatchObject({ sid: 'old', t: 'plan' })
  } finally { unbind() }
})

it('does not publish a superseded training snapshot after checkpoint resumes', async () => {
  native.sendEvent.mockResolvedValue({ ok: true })
  let state = { unit: 'kg', active: { start: 1, watchSid: 'old', name: 'Old', entries: [] } }, release
  const checkpoint = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve })).mockResolvedValue(undefined)
  const unbind = link.bindWatchLifecycle(() => true, { getState: () => state, getTimer: () => null, checkpoint })
  try {
    await link.pushPlanToWatch({ name: 'Old', exercises: [] }, 'old')
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true } })
    for (let i = 0; i < 40; i++) await Promise.resolve()
    state = { unit: 'kg', active: { start: 2, watchSid: 'new', name: 'New', syncRev: 3, entries: [] } }
    await link.pushPlanToWatch({ name: 'New', exercises: [] }, 'new')
    release()
    for (let i = 0; i < 80; i++) await Promise.resolve()
    const snapshots = native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json)).filter(m => m.t === 'sync')
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({ sid: 'new', commitRev: 3 })
    expect(native.sendPlan).not.toHaveBeenCalled()
  } finally { unbind() }
})


describe('negotiated compact command baselines', () => {
  const caps = { durableCommit: true, snapshotChunks: true, commandReceipts: true }
  const initial = () => ({ sid: 's', commitRev: 1, exercises: [{ name: 'Bench'.repeat(80), sets: 1 }], rows: [[{ setId: 'a', done: false }]], ackedEvents: [] })
  const messages = () => native.sendEvent.mock.calls.map(([m]) => JSON.parse(m.json))
  it('opts in explicitly and adopts an exact inline ACK without regressing on an older ACK', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { ...caps, commandReceipts: false } })
    await link.pushSyncToWatch(initial())
    const base = messages().at(-1), event = { t: 'set', protocolVersion: 3, eventId: 'click', sid: 's', baseCommitRev: 1, appliedRev: 1, appliedHash: base.wireHash }
    const next = { ...initial(), commitRev: 2, rows: [[{ setId: 'a', done: true }]] }
    expect(link.prepareWatchCommandState(event, next)).toBeNull()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: caps })
    for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(messages().findLast(m => m.t === 'hello_ack').capabilities.commandReceipts).toBe(true)
    const correction = link.prepareWatchCommandState(event, next)
    expect(correction.t).toBe('sync_delta')
    native.events.watchEvent({ t: 'sync_ack', status: 'applied', sid: 's', commitRev: 2, wireHash: 'invalid' })
    await link.pushSyncToWatch(next)
    expect(messages().at(-1).t).toBe('sync')
    native.events.watchEvent({ t: 'sync_ack', status: 'applied', sid: 's', commitRev: 2, wireHash: correction.wireHash })
    native.events.watchEvent({ t: 'sync_ack', status: 'applied', sid: 's', commitRev: 1, wireHash: base.wireHash })
    await link.pushSyncToWatch({ ...next, commitRev: 3 })
    expect(messages().at(-1)).toMatchObject({ t: 'sync_delta', baseCommitRev: 2, baseHash: correction.wireHash })
    native.events.watchEvent({ t: 'hello', protocolVersion: 2, capabilities: caps })
    expect(link.prepareWatchCommandState(event, next)).toBeNull()
  })
  it('recovers with fresh phone state after a persistent-only transfer', async () => {
    vi.useFakeTimers()
    let saved = { generation: 0, active: null, queued: null }
    native.loadSyncTransfer.mockImplementation(async () => ({ json: JSON.stringify(saved) }))
    native.saveSyncTransfer.mockImplementation(async ({ json }) => { saved = JSON.parse(json); return { ok: true } })
    native.sendEvent.mockResolvedValue({ ok: true })
    const state = { unit: 'kg', workouts: [], active: { start: 1, watchSid: 's', name: 'Recovery', syncRev: 1,
      entries: [{ entryInstanceId: 'e', name: 'Bench', sets: [{ setId: 'a', w: 60, r: 8, done: false }] }] } }
    const unbind = link.bindWatchLifecycle(() => true, { getState: () => state, getTimer: () => null })
    try {
      await link.connectWatch()
      native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { ...caps, selectiveChunkAck: true, persistentTransfers: true } })
      await vi.advanceTimersByTimeAsync(0)
      const { watchSnapshotOf } = await import('./watch-workout.js')
      await link.pushSyncToWatch(watchSnapshotOf(state, null))
      await vi.advanceTimersByTimeAsync(0)
      const oldMeta = { ...saved.active.meta }
      state.active.syncRev = 4; state.active.entries[0].sets[0].done = true
      native.events.watchEvent({ t: 'sync_request', sid: 's' })
      await vi.advanceTimersByTimeAsync(0)
      expect(saved.queued.authoritativeSnapshot || saved.queued.snapshot).toMatchObject({ sid: 's', commitRev: 4, rows: [[{ done: true }]] })
      native.events.watchEvent({ ...oldMeta, t: 'sync_applied', status: 'applied' })
      await vi.advanceTimersByTimeAsync(0)
      expect(saved.active.meta.revision).toBe(4)
    } finally { unbind() }
  })
  it('keeps a newer inline baseline when an older persistent transfer is acknowledged late', async () => {
    vi.useFakeTimers()
    let saved = { generation: 0, active: null, queued: null }
    native.loadSyncTransfer.mockImplementation(async () => ({ json: JSON.stringify(saved) }))
    native.saveSyncTransfer.mockImplementation(async ({ json }) => { saved = JSON.parse(json); return { ok: true } })
    native.sendEvent.mockResolvedValue({ ok: true })
    await link.connectWatch()
    native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { ...caps, selectiveChunkAck: true, persistentTransfers: true } })
    await vi.advanceTimersByTimeAsync(0)
    await link.pushSyncToWatch(initial())
    await vi.advanceTimersByTimeAsync(0)
    const oldMeta = { ...saved.active.meta }, oldSnapshot = saved.active.authoritativeSnapshot || saved.active.snapshot
    const next = { ...initial(), commitRev: 2, rows: [[{ setId: 'a', done: true }]] }
    const correction = link.prepareWatchCommandState({ t: 'set', protocolVersion: 3, eventId: 'click', sid: 's', appliedRev: 1, appliedHash: oldSnapshot.wireHash }, next)
    native.events.watchEvent({ t: 'sync_ack', status: 'applied', sid: 's', commitRev: 2, wireHash: correction.wireHash })
    native.events.watchEvent({ ...oldMeta, t: 'sync_applied', status: 'applied' })
    await vi.advanceTimersByTimeAsync(0)
    await link.pushSyncToWatch({ ...next, commitRev: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(saved.active.snapshot).toMatchObject({ t: 'sync_delta', baseCommitRev: 2, baseHash: correction.wireHash })
  })
})


describe('App automatic plan refresh after a durable command', () => {
  it('cancels an automatic plan already awaiting storage without suppressing a later revision', async () => {
    native.sendEvent.mockResolvedValue({ ok: true })
    const { watchPlanOf, watchSnapshotOf } = await import('./watch-workout.js')
    const { ensureWatchIdentity } = await import('./watch-identity.js')
    const S = { unit: 'kg', workouts: [], active: { start: 1, watchSid: 's', name: 'Bench', syncRev: 1,
      entries: [{ entryInstanceId: 'e', name: 'Bench', sets: [{ setId: 'a', w: 60, r: 8 }] }] } }
    ensureWatchIdentity(S.active, 's')
    let resume, waiting = false
    const unbind = link.bindWatchLifecycle(() => true, { getState: () => S, getTimer: () => null,
      checkpoint: () => waiting ? new Promise(resolve => { resume = resolve }) : Promise.resolve() })
    const publish = () => { const p = watchPlanOf(S); return link.pushPlanToWatch({ ...p.workout,
      protocolVersion: p.protocolVersion, weightUnit: p.weightUnit, structureRevision: p.structureRevision,
      effortScale: p.effortScale, capabilities: p.capabilities }, p.sid, p.profile, { automatic: true }) }
    try {
      await link.connectWatch()
      native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true, commandReceipts: true } })
      await link.pushSyncToWatch(watchSnapshotOf(S, null))
      const base = native.sendEvent.mock.calls.map(([v]) => JSON.parse(v.json)).findLast(m => m.t === 'sync')
      S.active.syncRev = 2; S.active.entries[0].sets[0].w = 62.5
      const correction = link.prepareWatchCommandState({ t: 'weight', sid: 's', protocolVersion: 3,
        eventId: 'w:1', appliedHash: base.wireHash, appliedRev: 1 }, watchSnapshotOf(S, null))
      expect(correction).not.toBeNull()
      waiting = true
      const publication = publish()
      for (let i = 0; i < 30; i++) await Promise.resolve()
      expect(resume).toBeTypeOf('function')
      native.sendEvent.mockClear()
      link.coverWatchCommandPlan(correction)
      waiting = false; resume(); await publication
      expect(native.sendEvent).not.toHaveBeenCalled()
      S.active.syncRev = 3
      await publish()
      expect(native.sendEvent).toHaveBeenCalledOnce()
    } finally { unbind() }
  })
  it.each(['during', 'after'])('does not echo first-row edits when the effect runs %s checkpoint', async timing => {
    native.sendEvent.mockResolvedValue({ ok: true })
    const { watchPlanOf } = await import('./watch-workout.js')
    const { createDurableWatchLifecycle } = await import('./watch-commit.js')
    const { stampWatchRevision } = await import('./watch-revision.js')
    const S = { unit: 'kg', workouts: [], active: { start: 1, watchSid: 's', name: 'Bench day', syncRev: 1,
      entries: [{ entryInstanceId: 'e', name: 'Bench', sets: [{ setId: 'a', w: 60, r: 8, done: false }] }] } }
    const { ensureWatchIdentity } = await import('./watch-identity.js')
    ensureWatchIdentity(S.active, 's')
    const publish = automatic => {
      const p = watchPlanOf(S)
      return link.pushPlanToWatch({ ...p.workout, protocolVersion: p.protocolVersion, weightUnit: p.weightUnit,
        structureRevision: p.structureRevision, effortScale: p.effortScale, capabilities: p.capabilities }, p.sid, p.profile, { automatic })
    }
    let effect = false
    const receive = createDurableWatchLifecycle({ getState: () => S, getTimer: () => null,
      update: (fn, ev) => { const before = structuredClone(S); fn(S); stampWatchRevision(before, S, ev?.installationId || 'watch', ev?.eventId) },
      checkpoint: async () => { if (effect && timing === 'during') { effect = false; await publish(true) } },
      commandState: link.prepareWatchCommandState, commandStateCommitted: link.coverWatchCommandPlan,
      holdOutbound: link.holdWatchOutbound, send: link.sendToWatch, sendSync: link.pushSyncToWatch,
      sendAck: link.pushAckToWatch, sendEnded: link.pushEndedToWatch, finish() {},
    })
    const unbind = link.bindWatchLifecycle(receive, { getState: () => S, getTimer: () => null })
    try {
      await link.connectWatch()
      native.events.watchEvent({ t: 'hello', protocolVersion: 3, capabilities: { durableCommit: true, snapshotChunks: true, commandReceipts: true } })
      await publish(false)
      for (let i = 0; i < 50; i++) await Promise.resolve()
      const messages = () => native.sendEvent.mock.calls.map(([v]) => JSON.parse(v.json))
      const base = messages().findLast(m => m.t === 'sync')
      native.events.watchEvent({ t: 'sync_ack', status: 'applied', sid: 's', commitRev: 1, wireHash: base.wireHash })
      native.sendEvent.mockClear()
      const event = { t: 'weight', sid: 's', protocolVersion: 3, eventId: 'watch:1', installationId: 'watch', seq: 1,
        entryInstanceId: 'e', setId: 'a', ex: 0, set: 1, weight: '62.5', at: Date.now(), baseCommitRev: 1, appliedRev: 1, appliedHash: base.wireHash }
      effect = true
      receive(event); await receive.idle()
      if (timing === 'after') await publish(true)
      for (let i = 0; i < 50; i++) await Promise.resolve()
      expect(S.active.entries[0].sets[0].w).toBe(62.5)
      const commit = messages().find(m => m.t === 'committed')
      expect(commit.state?.t).toBe('sync_delta')
      expect(messages().map(m => m.t)).toEqual(['committed'])
      native.events.watchEvent({ t: 'sync_ack', status: 'applied', sid: 's', commitRev: commit.commitRev, wireHash: commit.state.wireHash })
      expect((await link.getWatchDiagnostics()).planDelivery).toBe('applied')
      await publish(false)
      expect(messages().filter(m => m.t === 'sync' || m.t === 'sync_delta')).toHaveLength(1)
      S.active.entries[0].name = 'New exercise'
      await publish(true)
      expect(messages().filter(m => m.t === 'sync' || m.t === 'sync_delta')).toHaveLength(2)
    } finally { receive.dispose(); unbind() }
  })
})


describe('WATCH GT v4 selected route', () => {
  const id = 'watch-gt-v4'
  const hello = epoch => ({ t: 'hello', protocolVersion: 4, installationId: id, sourceInstallationId: id,
    helloId: epoch, linkEpoch: epoch, capabilities: { deviceSelection: true, stateSnapshot: true, sessionPresence: true,
      durableCommit: true, snapshotChunks: true, selectiveChunkAck: true, persistentTransfers: true } })
  const sent = () => native.sendEvent.mock.calls.map(([arg]) => JSON.parse(arg.json))
  const settle = async () => { for (let i = 0; i < 45; i++) await Promise.resolve() }
  const query = () => sent().findLast(msg => msg.t === 'STATE_QUERY')
  const state = (requestId, fields = {}, wire = {}) => {
    const value = { t: 'STATE_SNAPSHOT', protocolVersion: 4, requestId, linkEpoch: query()?.linkEpoch, active: false, sid: '', rev: 0, ...fields }
    native.events.watchEvent({ ...value, wireHash: wireHash(value), _kind: 'business', sourceInstallationId: id, ...wire })
  }
  const workout = { sid: 'a', workout: 'Push', weightUnit: 'kg', profile: { birthYear: 1990 }, exercises: [
    { id: 'bench', name: 'Bench', entryInstanceId: 'e1', setIds: ['r1'], sets: 1, lastTime: { date: '2026-11-01' } },
  ], rows: [[{ setId: 'r1', w: 51, r: 9, done: true, at: 42 }]] }
  async function select() {
    native.sendEvent.mockReset().mockResolvedValue({ ok: true })
    await link.connectWatch()
    native.events.watchEvent(hello('first'))
    await settle()
    const proof = sent().findLast(msg => msg.t === 'link_probe')
    expect(proof.targetInstallationId).toBe(id)
    native.events.watchEvent({ t: 'link_probe_ack', requestId: proof.requestId, sourceInstallationId: id })
    await settle()
    expect(native.configureLiveWatch).toHaveBeenLastCalledWith({ active: false, sid: '', owner: '', deviceId: id })
    expect(native.armLiveWatch).not.toHaveBeenCalled()
    expect(sent().findLast(msg => msg.t === 'hello_ack')).toMatchObject({ targetInstallationId: id, linkEpoch: 'first' })
    expect(query()).toMatchObject({ targetInstallationId: id, linkEpoch: 'first' })
    expect(link.watchConnection()).toMatchObject({ appConnected: true, canStartWorkout: false })
  }
  it('waits for the current routed idle snapshot and exact acceptance before reporting success', async () => {
    await select()
    const request = query().requestId
    state('stale')
    state(request, {}, { sourceInstallationId: 'other' })
    expect(link.watchConnection().canStartWorkout).toBe(false)
    state(request, {}, { wireHash: 'bad' })
    await settle()
    expect(query()).toMatchObject({ requestId: request, reason: 'snapshot_checksum' })
    state(request)
    await settle()
    expect(native.armLiveWatch).toHaveBeenLastCalledWith({ deviceId: id, linkEpoch: 'first' })
    expect(link.watchConnection().canStartWorkout).toBe(true)
    const report = vi.fn()
    const pending = link.continueOnWatch(workout, report)
    await settle()
    const start = sent().find(msg => msg.t === 'START_SESSION')
    expect(start).toMatchObject({ protocolVersion: 4, targetInstallationId: id, sid: 'a', exercises: [
      { exerciseId: 'bench', entryInstanceId: 'e1', sets: [{ setId: 'r1', weight: 51, reps: '9', done: true, at: 42 }] },
    ] })
    expect(start).toHaveProperty('profile', { birthYear: 1990 })
    expect(start.exercises[0]).not.toHaveProperty('lastTime')
    expect(link.watchConnection().canStartWorkout).toBe(false)
    const accepted = { t: 'SESSION_ACCEPTED', protocolVersion: 4, requestId: start.requestId, linkEpoch: start.linkEpoch, sid: 'a', status: 'accepted', sourceInstallationId: id }
    native.events.watchEvent({ ...accepted, requestId: 'old-start' })
    native.events.watchEvent({ ...accepted, sourceInstallationId: 'other' })
    expect(report).not.toHaveBeenCalledWith('手表已确认，可继续训练')
    native.events.watchEvent(accepted)
    expect(await pending).toBe(true)
    expect(report).toHaveBeenLastCalledWith('手表已确认，可继续训练')
    expect(native.sendPlan).not.toHaveBeenCalled()
  })
  it('reconnects with compact watch state only, with no automatic start or offline edits', async () => {
    const received = vi.fn(() => true)
    link.bindWatchLifecycle(received)
    await select()
    state(query().requestId, { active: true, sid: 'a', rev: 9 })
    expect(link.watchConnection().canStartWorkout).toBe(false)
    await link.pushWeightToWatch('a', 0, 1, 71, 99)
    expect(sent().find(msg => msg.t === 'weight')).toMatchObject({ protocolVersion: 4, weight: '71' })
    native.events.watchState({ state: 'ready', connected: false })
    await link.pushWeightToWatch('a', 0, 1, 72, 100)
    await link.pushPlanToWatch(workout, 'a', null, { automatic: true })
    const boundary = sent().length
    native.events.watchState({ state: 'connected', connected: true })
    native.events.watchEvent(hello('second'))
    native.events.watchEvent(hello('second'))
    await settle()
    expect(await link.pushSyncToWatch(workout)).toBe(false)
    const current = query()
    state(current.requestId, { active: true, sid: 'a', rev: 11, exIdx: 2, setIdx: 3 })
    expect(received).not.toHaveBeenCalled()
    expect(sent().slice(boundary).filter(msg => ['START_SESSION', 'plan', 'sync', 'sync_chunk', 'weight'].includes(msg.t))).toHaveLength(0)
    expect(sent().filter(msg => msg.t === 'weight')).toHaveLength(1)
    expect(sent().slice(boundary).filter(msg => msg.t === 'STATE_QUERY')).toHaveLength(1)
    expect(native.sendPlan).not.toHaveBeenCalled()
  })
  it('applies compact live edits from the selected watch and sends the phone rest stop back', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-27T01:30:00Z') })
    const first = { setId: 'r1', w: 51, r: '9', done: false }
    const S = { unit: 'kg', workouts: [], active: { start: Date.now(), watchSid: 'a', watchPhoneSession: true,
      watchSessionGeneration: 'a', entries: [{ entryInstanceId: 'e1', id: 'bench', sets: [first] }], cur: 0 } }
    const update = mut => mut(S)
    const rest = vi.fn()
    const receive = createDurableWatchLifecycle({ getState: () => S, update, rest, send: link.sendToWatch,
      isForeground: () => true, checkpoint: async () => {} })
    const off = link.bindWatchLifecycle(receive, { getState: () => S, update, currentWorkoutOnly: true })
    const { ctx: watch } = watchPersistence()
    const frames = []
    const heldCallbacks = []
    const sdk = {
      getReadyState: () => {},
      send({ data, success }) {
        const wire = JSON.parse(JSON.stringify(data))
        frames.push(wire)
        native.events.watchEvent({ ...wire, _kind: 'business' })
        if (wire.t === 'weight' || wire.t === 'set') heldCallbacks.push(success)
        else success()
      },
    }
    Object.assign(watch, { interconnect: { instance: () => sdk }, applyEdit, applyRest })
    loadWatchModule('session', watch, ['startSession', 'commitPhoneStart', 'loadState', 'save', 'toggleSet', 'setRowValue', 'addSet', 'removeSet'])
    loadWatchModule('rpc', watch, ['startServer', 'stopServer', 'sendEvent', 'sendLiveValue', 'pendingCount'])
    native.connect.mockResolvedValue({ connected: true })
    native.sendEvent.mockReset().mockImplementation(async ({ json }) => {
      sdk.onMessage(JSON.parse(json))
      return { ok: true }
    })
    await link.connectWatch()
    watch.startServer({ onRest: frame => {
      const state = watch.loadState()
      if (applyRest(state, frame)) watch.save(state)
    } })
    try {
      sdk.onOpen()
      await vi.advanceTimersByTimeAsync(200)
      const deviceId = frames.find(frame => frame.t === 'hello').installationId
      expect(link.watchConnection()).toMatchObject({ selectedId: deviceId, canStartWorkout: true })
      const started = link.continueOnWatch({ ...workout, rows: [[first]] })
      await vi.advanceTimersByTimeAsync(2000)
      expect(sent().find(frame => frame.t === 'START_SESSION')).toBeTruthy()
      expect(frames.find(frame => frame.t === 'SESSION_ACCEPTED')).toMatchObject({ status: 'accepted' })
      expect(await started).toBe(true)

      expect(watch.sendLiveValue({ t: 'weight', sid: 'a', ex: 0, set: 1, entryInstanceId: 'e1', setId: 'r1', weight: 52 })).toBe(true)
      expect(heldCallbacks).toHaveLength(1)
      expect(watch.sendLiveValue({ t: 'reps', sid: 'a', ex: 0, set: 1, entryInstanceId: 'e1', setId: 'r1', reps: '11' })).toBe(true)
      // Single-slot V4.1 keeps at most 1 packet in flight; once the first completes, the dirty slot flushes immediately.
      while (heldCallbacks.length) heldCallbacks.shift()()
      await receive.idle()
      expect(S.active.entries[0].sets[0]).toMatchObject({ done: false, w: 52, r: '11' })
      const complete = await watch.commitSessionAction('a', state => {
        watch.setRowValue(state, 0, 0, 'w', '52')
        watch.setRowValue(state, 0, 0, 'r', '11')
        const row = watch.toggleSet(state, true)
        watch.sendEvent({ t: 'set', sid: 'a', ex: 0, set: 1, at: row.at, weight: row.w, reps: row.r, rest: restOf(state) })
        watch.sendEvent({ t: 'rest', sid: 'a', ...restOf(state) })
      })
      expect(complete.ok).toBe(true)
      let addedId
      const add = await watch.commitSessionAction('a', state => {
        watch.addSet(state, 0)
        addedId = state.workout.rows[0][1].setId
        watch.sendEvent({ t: 'add_set', sid: 'a', ex: 0, set: 2, sets: 2 })
      })
      expect(add.ok).toBe(true)
      while (heldCallbacks.length) heldCallbacks.shift()()
      await receive.idle()
      expect(S.active.entries[0].sets.map(row => row.setId)).toEqual(['r1', addedId])
      const remove = await watch.commitSessionAction('a', state => {
        watch.removeSet(state, 0)
        watch.sendEvent({ t: 'remove_set', sid: 'a', ex: 0, set: 2, sets: 1, removedSetIds: [addedId] })
      })
      expect(remove.ok).toBe(true)
      expect(watch.loadState().workout.rows[0]).toEqual([expect.objectContaining({ done: true })])
      while (heldCallbacks.length) heldCallbacks.shift()()
      await receive.idle()
      expect(S.active.entries[0].sets[0]).toMatchObject({ done: true, w: 52, r: '11' })
      expect(rest).toHaveBeenLastCalledWith(expect.objectContaining({ sid: 'a', leftSec: 60 }))
      expect(S.active.entries[0].sets.map(row => row.setId)).toEqual(['r1'])
      const live = frames.filter(frame => ['weight', 'reps', 'set', 'rest', 'add_set', 'remove_set'].includes(frame.t))
      expect(live.map(frame => frame.t)).toEqual(['weight', 'reps', 'set', 'rest', 'add_set', 'remove_set'])
      expect(live.every(frame => frame.sourceInstallationId === deviceId)).toBe(true)
      expect(live.find(frame => frame.t === 'add_set').newSetIds).toEqual([addedId])
      expect(live.find(frame => frame.t === 'remove_set').removedSetIds).toEqual([addedId])
      for (const completeSend of heldCallbacks.reverse()) completeSend()
      expect(frames.find(frame => frame.t === 'set')).not.toHaveProperty('weight')
      expect(frames.find(frame => frame.t === 'set')).not.toHaveProperty('reps')
      expect(frames.find(frame => frame.t === 'set')).not.toHaveProperty('rest')

      const stop = { sid: 'a', source: 'phone', seq: watch.loadState().restVersion + 1 }
      broadcastPhoneRest({ enabled: true, active: S.active, timer: null, stopIntent: stop, update, send: link.pushRestToWatch })
      await vi.advanceTimersByTimeAsync(0)
      expect(sent().findLast(frame => frame.t === 'rest')).toMatchObject({
        targetInstallationId: deviceId, sid: 'a', leftSec: 0, endsAt: 0, seq: stop.seq,
      })
      expect(watch.loadState().restUntil).toBe(0)

      broadcastPhoneRest({ enabled: true, active: S.active, timer: { sid: 'a', seq: stop.seq + 1,
        endsAt: Date.now() + 60_000, total: 60 }, update, send: link.pushRestToWatch })
      await vi.advanceTimersByTimeAsync(0)
      const skip = await watch.commitSessionAction('a', state => {
        state.restUntil = 0; state.restTargetSec = 0; state.restLeftSec = 0; state.restVersion++
        watch.sendEvent({ t: 'rest', sid: 'a', ...restOf(state) })
      })
      expect(skip.ok).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      await receive.idle()
      expect(rest).toHaveBeenLastCalledWith(expect.objectContaining({ sid: 'a', leftSec: 0 }))
      expect(S.watchRest).toBeNull()
      expect(watch.pendingCount()).toBe(0)
    } finally {
      watch.stopServer()
      off()
      receive.dispose()
    }
  })
  it('drops an in-flight explicit start on disconnect and ignores a late acceptance', async () => {
    await select()
    state(query().requestId)
    const report = vi.fn()
    const pending = link.continueOnWatch(workout, report)
    await settle()
    const start = sent().find(msg => msg.t === 'START_SESSION')
    native.events.watchState({ state: 'ready', connected: false })
    expect(await pending).toBe(false)
    native.events.watchState({ state: 'connected', connected: true })
    native.events.watchEvent(hello('reconnect'))
    await settle()
    native.events.watchEvent({ t: 'SESSION_ACCEPTED', protocolVersion: 4, requestId: start.requestId,
      sid: start.sid, status: 'accepted', sourceInstallationId: id })
    state(query().requestId, { active: true, sid: 'a', rev: 1 })
    expect(report).not.toHaveBeenCalledWith('手表已确认，可继续训练')
    expect(sent().filter(msg => msg.t === 'START_SESSION')).toHaveLength(1)
  })
  it('stays live without heartbeat while locked, aligns diverged state on reconnect via single-shot SYNC_STATE, and syncs mid-workout exercise changes', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T02:00:00Z') })
    const first = { setId: 'r1', w: 60, r: '8', done: false }
    const S = { unit: 'kg', workouts: [], active: { start: Date.now(), watchSid: 'a', watchPhoneSession: true,
      watchSessionGeneration: 'a', entries: [{ entryInstanceId: 'e1', id: 'bench', name: '卧推', sets: [first] }], cur: 0 } }
    const update = mut => mut(S)
    const receive = createDurableWatchLifecycle({ getState: () => S, update, send: link.sendToWatch,
      isForeground: () => false, checkpoint: async () => {} })
    const off = link.bindWatchLifecycle(receive, { getState: () => S, update, currentWorkoutOnly: true })
    const { ctx: watch } = watchPersistence()
    const frames = []
    let watchOnSyncCalls = 0
    const sdk = {
      getReadyState: () => {},
      send({ data, success }) {
        const wire = JSON.parse(JSON.stringify(data))
        frames.push(wire)
        native.events.watchEvent({ ...wire, _kind: 'business' })
        success()
      },
    }
    Object.assign(watch, { interconnect: { instance: () => sdk }, applyEdit, applyRest })
    loadWatchModule('session', watch, ['startSession', 'commitPhoneStart', 'commitPhoneSyncV4', 'loadState', 'save', 'toggleSet', 'setRowValue', 'addSet', 'removeSet'])
    loadWatchModule('rpc', watch, ['startServer', 'stopServer', 'sendEvent', 'sendLiveValue', 'isPhoneConnected', 'pendingCount'])
    native.connect.mockResolvedValue({ connected: true })
    native.sendEvent.mockReset().mockImplementation(async ({ json }) => {
      sdk.onMessage(JSON.parse(json))
      return { ok: true }
    })
    await link.connectWatch()
    watch.startServer({ onSync: () => { watchOnSyncCalls++ } })
    try {
      sdk.onOpen()
      await vi.advanceTimersByTimeAsync(200)
      const started = link.continueOnWatch({ ...workout, rows: [[first]] })
      await vi.advanceTimersByTimeAsync(2000)
      expect(await started).toBe(true)

      // 1. Lockscreen: advance 90 seconds with zero presence heartbeats — V4 stays connected and live.
      await vi.advanceTimersByTimeAsync(90_000)
      expect(watch.isPhoneConnected()).toBe(true)
      expect(watch.sendLiveValue({ t: 'weight', sid: 'a', ex: 0, set: 1, entryInstanceId: 'e1', setId: 'r1', weight: 65 })).toBe(true)
      await receive.idle()
      expect(S.active.entries[0].sets[0].w).toBe(65)

      // 2. Option 2A Reconnect Alignment: disconnect, edit watch locally, then reconnect.
      sdk.onClose()
      native.events.watchState({ state: 'ready', connected: false })
      const offline = watch.loadState()
      offline.workout.rows[0][0].w = 99
      offline.workout.rows[0][0].done = true
      offline.restUntil = Date.now() + 45_000
      watch.save(offline)

      // Reconnect: STATE_SNAPSHOT hash diverges from phone (65kg undone vs 99kg done) -> single SYNC_STATE snaps watch back.
      const beforeSyncCount = sent().filter(m => m.t === 'SYNC_STATE').length
      native.events.watchState({ state: 'connected', connected: true })
      sdk.onOpen()
      await vi.advanceTimersByTimeAsync(300)
      await receive.idle()
      expect(sent().filter(m => m.t === 'SYNC_STATE')).toHaveLength(beforeSyncCount + 1)
      expect(watch.loadState().workout.rows[0][0]).toMatchObject({ setId: 'r1', w: 65, done: false })
      expect(watch.loadState().startedAt).toBe(S.active.start)
      expect(watch.loadState().restUntil).toBe(0)
      expect(S.active.entries[0].sets[0]).toMatchObject({ w: 65, done: false })
      expect(watchOnSyncCalls).toBeGreaterThanOrEqual(1)

      // Second reconnect with matching stateHash -> 0 additional SYNC_STATE messages.
      const afterFirstSync = sent().filter(m => m.t === 'SYNC_STATE').length
      sdk.onClose()
      native.events.watchState({ state: 'ready', connected: false })
      native.events.watchState({ state: 'connected', connected: true })
      sdk.onOpen()
      await vi.advanceTimersByTimeAsync(300)
      expect(sent().filter(m => m.t === 'SYNC_STATE')).toHaveLength(afterFirstSync)

      // 3. Mid-workout exercise change on phone: add a second exercise and push single-shot SYNC_STATE.
      S.active.entries.push({ entryInstanceId: 'e2', id: 'squat', name: '深蹲', sets: [{ setId: 's2-1', w: 100, r: '5', done: false }] })
      expect(await link.pushV4SyncState('a')).toBe(true)
      await vi.advanceTimersByTimeAsync(100)
      expect(watch.loadState().workout.exercises.map(e => e.entryInstanceId)).toEqual(['e1', 'e2'])
      expect(watch.loadState().workout.rows[1][0]).toMatchObject({ setId: 's2-1', w: 100, r: '5', done: false })
      expect(watch.loadState().exIdx).toBe(0)
      expect(watch.pendingCount()).toBe(0)

      // A stale event left in the native inbox and the watch's locally completed row
      // must both be discarded. The next connection takes the committed phone rows.
      const beforeDisconnectSync = sent().filter(m => m.t === 'SYNC_STATE').length
      const firstSet = watch.loadState().workout.rows[0][0]
      const watchInstallId = frames.find(f => f.sourceInstallationId)?.sourceInstallationId
      const setPayload = {
        t: 'set', sid: 'a', ex: 0, set: 1, at: Date.now(), rev: (watch.loadState().rev || 1) + 1,
        protocolVersion: 4, phoneLed: true, phoneSessionGeneration: S.active.watchSessionGeneration,
        entryInstanceId: 'e1', setId: firstSet.setId, rest: { mode: 'none', leftSec: 0, targetSec: 0, totalSec: 0 },
        eventId: 'bg-set-1', linkEpoch: query().linkEpoch, sourceInstallationId: watchInstallId, _inboxId: 'inbox-bg-set-1',
      }
      // An obsolete event delivered while disconnected is deleted.
      sdk.onClose()
      native.events.watchState({ state: 'ready', connected: false })
      native.completeInbox.mockClear()
      native.events.watchEvent({ ...setPayload, _kind: 'business' })
      await settle()
      expect(native.completeInbox).toHaveBeenCalledWith({ id: 'inbox-bg-set-1' })

      // Watch also holds the completed set locally and reports matching snapshot on reconnect.
      const doneLocally = watch.loadState()
      doneLocally.workout.rows[0][0].done = true
      doneLocally.rev = setPayload.rev
      watch.save(doneLocally)

      native.drainInbox.mockResolvedValueOnce({ events: [{ ...setPayload, _kind: 'business' }] })
      native.events.watchState({ state: 'connected', connected: true })
      sdk.onOpen()
      await vi.advanceTimersByTimeAsync(300)
      await receive.idle()
      expect(S.active.entries[0].sets[0].done).toBe(false)
      expect(watch.loadState().workout.rows[0][0].done).toBe(false)
      expect(sent().filter(m => m.t === 'SYNC_STATE')).toHaveLength(beforeDisconnectSync + 1)

      sdk.onClose()
      native.events.watchState({ state: 'ready', connected: false })
      expect((await watch.commitLocalClose('a', 'discarded')).ok).toBe(true)
      native.events.watchState({ state: 'connected', connected: true })
      sdk.onOpen()
      await vi.advanceTimersByTimeAsync(300)
      expect(S.active.watchSid).toBe('a')
      expect(watch.loadState()).toMatchObject({ active: true, sid: 'a' })
      expect(watch.sendLiveValue({ t: 'reps', sid: 'a', ex: 0, set: 1, entryInstanceId: 'e1', setId: 'r1', reps: 12 })).toBe(true)
      await receive.idle()
      expect(S.active.entries[0].sets[0].r).toBe('12')
    } finally {
      watch.stopServer()
      off()
      receive.dispose()
    }
  })
})
