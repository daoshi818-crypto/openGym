import { MOBILE, isAndroid, readJsonFile, writeJsonFile } from './mobile.js'
import { loadWatchHealth, onWatchHealthChange } from './watch-health.js'
import { validHealthRecord } from '../../../watch-health-app/src/lib/health-data.js'
import { recordKey } from './health-connect.js'
import { isOn } from './modules.js'

export const WATCH_HEALTH_CONNECT_FILE = 'opengym-watch-health-connect.json'
export const WATCH_HEALTH_CONNECT_TYPES = ['HEART_RATE_RESTING', 'SPO2', 'STEP_COUNT', 'DISTANCE', 'CALORIES', 'HEART_RATE', 'WALKING_SPEED']
// Series require two genuine points within one UTC five-minute bucket. No
// synthetic intervals, sleep sessions, active calories, or extrema samples.
export function watchHealthConnectRecords(data) {
  if (data?.source !== 'blueos-local') return []
  const latest = new Map()
  for (const row of data.records || []) {
    if (!validHealthRecord(row) || row.at > Date.now() + 300000 || !WATCH_HEALTH_CONNECT_TYPES.includes(row.type)) continue
    const paired = ['HEART_RATE', 'WALKING_SPEED'].includes(row.type)
    if (paired) {
      const prev = row.previous
      if (row.kind !== 'sample' || !prev || !validHealthRecord({ type: row.type, kind: 'sample', at: prev.at, value: prev.value }) ||
          !(prev.at < row.at) || Math.floor(prev.at / 300000) !== Math.floor(row.at / 300000) ||
          (row.type === 'HEART_RATE' && (!Number.isSafeInteger(prev.value) || !Number.isSafeInteger(row.value)))) continue
      const id = 'opengym-watch-health-' + row.type + '-' + Math.floor(row.at / 300000)
      const next = { id, source: 'blueos-local', type: row.type, at: row.at, value: row.value, previous: { at: prev.at, value: prev.value } }
      if (!latest.has(id) || latest.get(id).at < row.at) latest.set(id, next)
      continue
    }
    const total = ['STEP_COUNT', 'DISTANCE', 'CALORIES'].includes(row.type)
    if (total ? row.kind !== 'sum' || !(row.startTime < row.at) : row.kind !== 'sample') continue
    if (['STEP_COUNT', 'HEART_RATE_RESTING'].includes(row.type) && !Number.isSafeInteger(row.value)) continue
    // Cumulative snapshots for the SAME source interval replace, never add up.
    const id = 'opengym-watch-health-' + row.type + '-' + (total ? row.startTime : row.at)
    const next = { id, source: 'blueos-local', type: row.type, at: row.at, value: row.value, ...(total ? { startTime: row.startTime } : {}) }
    if (!latest.has(id) || latest.get(id).at < row.at) latest.set(id, next)
  }
  // A changed interval origin could overlap an earlier aggregate. Decline such
  // ambiguous data rather than count both. Exact intervals were coalesced above.
  const rows = [...latest.values()].sort((a, b) => a.at - b.at)
  return rows.filter(row => !row.startTime || !rows.some(other => other !== row && other.type === row.type && other.startTime && other.startTime < row.at && row.startTime < other.at))
}

let cached, pluginP, chain = Promise.resolve(), getState = null
const listeners = new Set()
const plugin = () => pluginP || (pluginP = (async () => {
  if (!MOBILE || !(await isAndroid())) return null
  const { registerPlugin } = await import('@capacitor/core')
  return { HC: registerPlugin('HealthConnect') }
})())
export async function loadWatchHealthConnect() {
  if (cached) return cached
  const data = await readJsonFile(WATCH_HEALTH_CONNECT_FILE, { strict: true })
  cached = { on: data?.on === true, written: data?.written || {}, at: Number(data?.at) || 0, error: data?.error || null }
  return cached
}
async function save(data) {
  await writeJsonFile(WATCH_HEALTH_CONNECT_FILE, data, { strict: true })
  cached = data
  for (const cb of listeners) { try { cb(data) } catch {} }
  return data
}
export function onWatchHealthConnectChange(cb) { listeners.add(cb); return () => listeners.delete(cb) }
export async function watchHealthConnectStatus() {
  const p = await plugin()
  return p ? p.HC.status() : { status: 'unsupported', watchGranted: false }
}
const queue = task => { const next = chain.catch(() => {}).then(task); chain = next; return next }
export function syncWatchHealthConnect() {
  return queue(async () => {
    const state = await loadWatchHealthConnect()
    if (!state.on || (getState && !isOn(getState(), 'health'))) return state
    try {
      const p = await plugin()
      if (!p) throw Object.assign(new Error('unavailable'), { code: 'unavailable' })
      const status = await p.HC.status()
      if (status.status !== 'available') throw Object.assign(new Error(status.status), { code: 'unavailable' })
      if (!status.watchGranted) throw Object.assign(new Error('permission'), { code: 'permission' })
      const rows = watchHealthConnectRecords(await loadWatchHealth())
      const pending = rows.filter(row => {
        if ((state.written[row.id]?.h || state.written[row.id]) === recordKey(row)) return false
        // Compare durable export history too: a watch timezone/origin change
        // must not leave an older overlapping aggregate in Health Connect.
        return !row.startTime || !Object.entries(state.written).some(([id, old]) => id !== row.id && old?.type === row.type && old.startTime && old.startTime < row.at && row.startTime < old.at)
      })
      // Persist fingerprints only after native success. Retrying a partial native
      // batch uses identical client ids/versions and cannot duplicate measurements.
      if (pending.length) await p.HC.writeWatchHealth({ records: pending })
      const cutoff = Date.now() - 91 * 86400000
      const written = Object.fromEntries(Object.entries(state.written).filter(([, old]) => typeof old === 'object' && old.at >= cutoff))
      for (const row of pending) written[row.id] = { h: recordKey(row), at: row.at, type: row.type, ...(row.startTime ? { startTime: row.startTime } : {}) }
      return save({ ...state, written, at: Date.now(), error: null })
    } catch (error) {
      return save({ ...state, error: ['permission', 'unavailable'].includes(error?.code) ? error.code : 'failed' })
    }
  })
}
export async function enableWatchHealthConnect() {
  const p = await plugin()
  if (!p) return { ok: false, reason: 'unsupported' }
  const status = await p.HC.status()
  if (status.status !== 'available') return { ok: false, reason: status.status }
  if (!status.watchGranted && !(await p.HC.requestWatchPermissions()).granted) return { ok: false, reason: 'denied' }
  await queue(async () => save({ ...await loadWatchHealthConnect(), on: true, error: null }))
  const health = await syncWatchHealthConnect()
  return { ok: !health.error, reason: health.error, health }
}
// Turning off retains already exported records and all private phone snapshots.
export function disableWatchHealthConnect() {
  return queue(async () => save({ ...await loadWatchHealthConnect(), on: false, error: null }))
}
let started = false
export function initWatchHealthConnect(readState) {
  getState = readState
  if (!MOBILE || started) return
  started = true
  const retry = () => { void syncWatchHealthConnect().catch(() => {}) }
  onWatchHealthChange(retry)
  import('@capacitor/app').then(({ App }) => App.addListener('appStateChange', ({ isActive }) => { if (isActive) retry() })).catch(() => {})
  retry()
}
