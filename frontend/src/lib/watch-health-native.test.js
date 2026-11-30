import { beforeEach, expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), legacyRead: vi.fn(), legacyWrite: vi.fn(), thenTrap: vi.fn() }))
vi.mock('./mobile.js', () => ({ isAndroid: async () => true, readJsonFile: disk.legacyRead, writeJsonFile: disk.legacyWrite }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => new Proxy({ readHealthHistory: disk.read, writeHealthHistory: disk.write }, { get(target, key) { if (key === 'then') { disk.thenTrap(); throw new Error('Capacitor proxy must never be assimilated as a thenable') } return target[key] } }) }))
let health
const at = Date.now()
const history = { version: 1, source: 'blueos-local', receivedAt: at - 1000, records: [{ type: 'HEART_RATE', kind: 'sample', value: 70, at: at - 1000 }] }
const batch = { appPackage: 'com.zcode.gymhealth', version: 1, source: 'blueos-local', batchId: 'native', records: [{ type: 'HEART_RATE', kind: 'sample', value: 75, at }] }
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks()
  disk.read.mockResolvedValue({ json: JSON.stringify(history) }); disk.write.mockReset().mockResolvedValue()
  health = await import('./watch-health.js')
})
it('uses fixed native atomic storage and never legacy overwrite on Android', async () => {
  await health.receiveWatchHealth(batch)
  expect(disk.read).toHaveBeenCalledWith()
  const args = disk.write.mock.calls[0][0]
  expect(Object.keys(args)).toEqual(['json'])
  expect(JSON.parse(args.json).records[0].value).toBe(75)
  expect(disk.legacyRead).not.toHaveBeenCalled(); expect(disk.legacyWrite).not.toHaveBeenCalled()
})
it('preserves acknowledged cache and emits storage_failed when atomic replacement fails', async () => {
  const old = await health.loadWatchHealth(); disk.write.mockRejectedValue(new Error('interrupted'))
  const reply = vi.fn(); await health.receiveWatchHealth(batch, { reply })
  expect(await health.loadWatchHealth()).toBe(old)
  expect(old.records[0].value).toBe(70)
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 'storage_failed' }))
  expect(disk.legacyWrite).not.toHaveBeenCalled()
})
it('keeps malformed native history strict and retries reading after failure', async () => {
  disk.read.mockResolvedValueOnce({ json: '{broken' })
  await expect(health.loadWatchHealth()).rejects.toThrow()
  expect((await health.loadWatchHealth()).records[0].value).toBe(70)
})

it('never reads then from the Capacitor proxy across lazy initialization and atomic writes', async () => {
  await Promise.all([health.loadWatchHealth(), health.loadWatchHealth()])
  await health.receiveWatchHealth(batch)
  expect(disk.read).toHaveBeenCalledOnce()
  expect(disk.write).toHaveBeenCalledOnce()
  expect(disk.thenTrap).not.toHaveBeenCalled()
})
