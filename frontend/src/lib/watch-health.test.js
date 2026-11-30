import { beforeEach, describe, expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('./mobile.js', () => ({ isAndroid: async () => false, readJsonFile: disk.read, writeJsonFile: disk.write }))
let health
const batch = () => ({ t: 'health_batch', appPackage: 'com.zcode.gymhealth', version: 1, source: 'blueos-local', batchId: 'batch-1', records: [{ type: 'HEART_RATE', kind: 'sample', value: 76, at: Date.now() }] })
beforeEach(async () => { vi.resetModules(); disk.read.mockReset().mockResolvedValue(null); disk.write.mockReset().mockResolvedValue(); health = await import('./watch-health.js') })
describe('independent durable health receipt', () => {
  it('saves during training and only ACKs after persistence', async () => {
    let finish
    disk.write.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const reply = vi.fn(), pending = health.receiveWatchHealth(batch(), { isTraining: () => true, reply })
    await vi.waitFor(() => expect(disk.write).toHaveBeenCalled())
    expect(reply).not.toHaveBeenCalled(); finish(); await pending
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 'saved', targetPackage: 'com.zcode.gymhealth', batchId: 'batch-1' }))
  })
  it('never sends saved on failed storage', async () => {
    disk.write.mockRejectedValue(new Error('disk full')); const reply = vi.fn()
    await health.receiveWatchHealth(batch(), { reply })
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 'storage_failed' }))
    expect((await health.loadWatchHealth()).records).toEqual([])
  })
  it('keeps a successful save when ACK transport fails and notifies exporters', async () => {
    const cb = vi.fn(); health.onWatchHealthChange(cb)
    await expect(health.receiveWatchHealth(batch(), { reply: () => Promise.reject(new Error('offline')) })).rejects.toThrow('offline')
    expect(cb).toHaveBeenCalled(); expect((await health.loadWatchHealth()).source).toBe('blueos-local')
  })
  it('reloads provenance from private storage', async () => {
    disk.read.mockResolvedValue({ version: 1, source: 'blueos-local', records: batch().records })
    expect((await health.loadWatchHealth()).source).toBe('blueos-local')
  })
  it('rejects malformed values without writing', async () => {
    const msg = batch(); msg.records[0].value = null; const reply = vi.fn()
    await health.receiveWatchHealth(msg, { reply }); expect(disk.write).not.toHaveBeenCalled()
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 'invalid' }))
  })
  it('is idempotent for retries', async () => {
    const msg = batch(); await health.receiveWatchHealth(msg); await health.receiveWatchHealth(msg)
    expect((await health.loadWatchHealth()).records).toHaveLength(1)
  })
})
it('preserves validated pairs from real samples for later export', async () => {
  const at = Math.floor(Date.now() / 300000) * 300000 + 2000
  const msg = batch(); msg.records[0] = { type: 'HEART_RATE', kind: 'sample', value: 76, at, previous: { value: 74, at: at - 1000 } }
  await health.receiveWatchHealth(msg)
  expect((await health.loadWatchHealth()).records[0].previous).toEqual({ value: 74, at: at - 1000 })
})

it('does not acknowledge an entirely expired batch as saved', async () => {
  const msg = batch(); msg.records[0].at = Date.now() - 91 * 86400000
  const reply = vi.fn(); await health.receiveWatchHealth(msg, { reply })
  expect(disk.write).not.toHaveBeenCalled()
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 'expired' }))
})
it('shares initial history reads across concurrent callers', async () => {
  await Promise.all([health.loadWatchHealth(), health.loadWatchHealth(), health.loadWatchHealth()])
  expect(disk.read).toHaveBeenCalledOnce()
})
