import { beforeEach, expect, it, vi } from 'vitest'
const native = vi.hoisted(() => ({ events: {}, isSupported: vi.fn(), addListener: vi.fn(), connectHealth: vi.fn(), openHealthWatchApp: vi.fn(), sendHealthAck: vi.fn(), replyHealthBatch: vi.fn(), connect: vi.fn(), sendEvent: vi.fn(), disconnect: vi.fn() }))
const receiver = vi.hoisted(() => ({ receive: vi.fn() }))
vi.mock('./mobile.js', () => ({ MOBILE: true, isAndroid: async () => true }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => native }))
vi.mock('./watch-health.js', () => ({ receiveWatchHealth: receiver.receive }))
let link
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks(); native.events = {}
  native.addListener.mockImplementation((name, cb) => { native.events[name] = cb; return { remove: vi.fn() } })
  native.isSupported.mockResolvedValue({ available: true })
  native.connectHealth.mockResolvedValue({ state: 'ready' }); native.openHealthWatchApp.mockResolvedValue({ ok: true, watchPackage: 'com.zcode.gymhealth' })
  native.replyHealthBatch.mockResolvedValue({ ok: true }); native.sendHealthAck.mockResolvedValue({ ok: true })
  receiver.receive.mockImplementation((batch, { reply }) => reply({ t: 'health_batch_ack', targetPackage: 'com.zcode.gymhealth', batchId: batch.batchId, status: 'saved' }))
  link = await import('./watch-link.js')
})
it('binds health once independently of training and opens only health package', async () => {
  await Promise.all([link.connectHealthWatch(), link.connectHealthWatch()]); await link.openHealthWatchApp()
  expect(native.addListener.mock.calls.map(c => c[0])).toEqual(['watchHealthEvent'])
  expect(native.connect).not.toHaveBeenCalled(); expect(native.openHealthWatchApp).toHaveBeenCalledOnce()
  expect(link.watchState()).toBe('off'); expect(link.healthWatchState()).toBe('ready')
  expect(link.healthWatchDiagnostics().packageDownlinkConfirmed).toBe(false)
})
it('does not pass health batches through training handlers or training send API', async () => {
  await link.connectHealthWatch(); const training = vi.fn(); link.bindWatchEvents(training)
  await native.events.watchHealthEvent({ t: 'health_batch', appPackage: 'com.zcode.gymhealth', batchId: 'h1', _healthRequestId: 'r1' })
  expect(training).not.toHaveBeenCalled(); expect(native.sendEvent).not.toHaveBeenCalled()
  expect(JSON.parse(native.sendHealthAck.mock.calls[0][0].json)).toMatchObject({ targetPackage: 'com.zcode.gymhealth', batchId: 'h1', status: 'saved' })
  expect(native.replyHealthBatch.mock.calls[0][0].requestId).toBe('r1')
})
it('rejects packets from another package', async () => {
  await link.connectHealthWatch(); await native.events.watchHealthEvent({ t: 'health_batch', appPackage: 'com.zcode.gymtimer' })
  expect(receiver.receive).not.toHaveBeenCalled()
})
it('reports unavailable ACK delivery without a training fallback', async () => {
  native.sendHealthAck.mockResolvedValue({ ok: false }); native.replyHealthBatch.mockRejectedValue(new Error('expired'))
  await link.connectHealthWatch(); await native.events.watchHealthEvent({ t: 'health_batch', appPackage: 'com.zcode.gymhealth', batchId: 'h1', _healthRequestId: 'r1' })
  expect(link.healthWatchState()).toBe('error'); expect(link.healthWatchLastError()).toContain('watch will retry')
  expect(link.watchState()).toBe('off'); expect(native.sendEvent).not.toHaveBeenCalled()
})
it('retries a failed health listener without touching training', async () => {
  native.addListener.mockImplementationOnce(() => { throw new Error('bridge unavailable') })
  expect(await link.connectHealthWatch()).toBe(false); expect(await link.connectHealthWatch()).toBe(true)
  expect(native.connect).not.toHaveBeenCalled()
})
it('pauses health reception without disconnecting or mutating training', async () => {
  await link.connectHealthWatch(); link.pauseWatchHealthReception()
  await native.events.watchHealthEvent({ t: 'health_batch', appPackage: 'com.zcode.gymhealth', batchId: 'paused' })
  expect(receiver.receive).not.toHaveBeenCalled(); expect(native.disconnect).not.toHaveBeenCalled()
  expect(link.healthWatchState()).toBe('off')
  await link.initWatchHealthReception()
  expect(link.healthWatchState()).toBe('ready')
})

it('does not initialize the SDK on unsupported Android phones', async () => {
  native.isSupported.mockResolvedValue({ available: false, reason: 'notVivo' })
  expect(await link.initWatchHealthReception()).toBe(false)
  expect(native.connectHealth).not.toHaveBeenCalled()
  expect(link.healthWatchLastError()).toBe('notVivo')
})
