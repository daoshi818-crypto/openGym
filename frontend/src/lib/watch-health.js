import { isAndroid, readJsonFile, writeJsonFile } from './mobile.js'
import { HEALTH_BATCH_LIMIT, healthRecordKey, retainHealthSnapshots, validHealthRecord } from '../../../watch-health-app/src/lib/health-data.js'

export const WATCH_HEALTH_FILE = 'opengym-watch-health.json'
const empty = () => ({ version: 1, receivedAt: 0, records: [] })
let cached = null, loading = null, chain = Promise.resolve(), nativeStorage = null
const listeners = new Set()
export function onWatchHealthChange(cb) { listeners.add(cb); return () => listeners.delete(cb) }
async function healthStorage() {
  if (!(await isAndroid())) return null
  // Capacitor proxies expose arbitrary method names, including then. Never let a
  // Promise assimilate the proxy itself; only return this plain wrapper.
  if (!nativeStorage) nativeStorage = import('@capacitor/core').then(({ registerPlugin }) => ({ native: registerPlugin('WatchRpc') })).catch(error => { nativeStorage = null; throw error })
  return nativeStorage
}
async function readHistory() {
  const storage = await healthStorage()
  if (!storage) return readJsonFile(WATCH_HEALTH_FILE, { strict: true })
  const result = await storage.native.readHealthHistory()
  return result?.json ? JSON.parse(result.json) : null
}
async function writeHistory(next) {
  const storage = await healthStorage()
  if (storage) return storage.native.writeHealthHistory({ json: JSON.stringify(next) })
  return writeJsonFile(WATCH_HEALTH_FILE, next, { strict: true })
}
export async function loadWatchHealth() {
  if (cached) return cached
  if (loading) return loading
  loading = (async () => {
    const data = await readHistory()
    cached = { ...empty(), ...(data?.source === 'blueos-local' ? { source: data.source } : {}), receivedAt: Number(data?.receivedAt) || 0, records: retainHealthSnapshots(Array.isArray(data?.records) ? data.records : [], 90) }
    return cached
  })()
  try { return await loading } finally { loading = null }
}

// Only a successful private-file write produces a saved receipt. Duplicate retries are
// idempotent; a late batch cannot replace newer measurements. Never writes training state.
export function receiveWatchHealth(batch, { reply = () => {} } = {}) {
  const task = chain.catch(() => {}).then(async () => {
    const receipt = { t: 'health_batch_ack', targetPackage: 'com.zcode.gymhealth', batchId: batch?.batchId || '' }
    if (batch?.appPackage !== 'com.zcode.gymhealth' || batch?.version !== 1 || batch?.source !== 'blueos-local' || typeof batch.batchId !== 'string' ||
        !batch.batchId || batch.batchId.length > 100 || !Array.isArray(batch.records) || !batch.records.length ||
        batch.records.length > HEALTH_BATCH_LIMIT || batch.records.some(row => !validHealthRecord(row) || row.at > Date.now() + 300000)) {
      await reply({ ...receipt, status: 'invalid' }); return { status: 'invalid' }
    }
    if (retainHealthSnapshots(batch.records, 90).length === 0) {
      await reply({ ...receipt, status: 'expired' }); return { status: 'expired' }
    }
    try {
      const old = await loadWatchHealth()
      const records = retainHealthSnapshots([...old.records, ...batch.records], 90)
        .map(({ type, kind, value, at, startTime, previous }) => ({ type, kind, value, at, ...(previous ? { previous: { at: previous.at, value: previous.value } } : {}), ...(kind === 'sample' ? {} : { startTime }) }))
      const next = { version: 1, source: 'blueos-local', receivedAt: Date.now(), records }
      await writeHistory(next)
      cached = next
    } catch { await reply({ ...receipt, status: 'storage_failed' }); return { status: 'storage_failed' } }
    // ACK failure must never be relabelled storage_failed after the disk write succeeded.
    try { await reply({ ...receipt, status: 'saved', receivedAt: cached.receivedAt }) }
    finally { for (const cb of listeners) { try { cb(cached) } catch { /* isolated subscriber */ } } }
    return { status: 'saved', receivedAt: cached.receivedAt }
  })
  chain = task
  return task
}
export function latestWatchHealth(data) {
  const latest = {}
  for (const row of data?.records || []) {
    const key = healthRecordKey(row)
    if (!latest[key] || row.at >= latest[key].at) latest[key] = row
  }
  return latest
}
