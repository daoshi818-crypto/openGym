import storage from '@blueos.storage.storage'
import { appTimeout, cancelAppTimeout } from './app-timers.js'
import { runtime } from './runtime.js'
import { recordDiagnostic } from './diagnostic-log.js'
// 存储封装：内存缓存 + 按 key 串行写。
//
// 两个曾经被误当真的点（真机/测试都能复现）：
//  1) writeStored 立刻更新内存缓存，storage.set 是异步的 —— 马上 readStored 读到新值
//     不代表已经落盘；给 writeStored() 加 await 也不会等它。
//  2) storage.set 的回调如果永远不回来，旧的 drain 会把 q.busy 永久置为 true：
//     这个 key 之后所有写入都排在一条再也不会流动的链上，outbox 与 session 状态一起
//     停摆，且没有任何可见错误。现在加了超时看门狗，回调丢失按失败处理并允许重试。
//
// writeStoredConfirmed() 提供“该版本或更晚版本已写盘成功”的确认语义，
// 与 writeStored 共用同一条每 key 串行链（不另起第二条写链）。
const clone = v => JSON.parse(JSON.stringify(v))
const data = () => {
  if (runtime().destroyed) throw new Error('app_destroyed')
  return runtime().persistence ||= { values: {}, queues: {}, errors: {}, revisions: {}, dispose: disposeStorage }
}
function disposeStorage() {
  const state = runtime().persistence
  if (!state) return
  for (const q of Object.values(state.queues)) {
    q.cancelInFlight?.()
    for (const job of q.transactions || []) job.resolve({ ok: false, error: 'app_destroyed' })
    q.transactions = []
    settle(q, false)
  }
  state.values = {}; state.queues = {}
}
const WRITE_TIMEOUT_MS = 5000
const later = (fn, ms) => { try { return appTimeout(fn, ms) } catch { return null } }
const cancel = t => { try { if (t != null) cancelAppTimeout(t) } catch { /* 无定时器 */ } }
function notifyCommitted(key, value) {
  if (key === 'session_state') { try { runtime().trainingRuntime?.observe(value) } catch {} }
}
function storageKind(key) {
  if (key === 'session_state') return 'session'
  if (key === 'rpc_outbox') return 'outbox'
  if (key === 'watch_close_journal_v1') return 'close_journal'
  return 'other'
}
function traceStorageWrite(key, startedAt, ok) {
  try { recordDiagnostic('storage_write', { kind: storageKind(key), duration: Math.max(0, Date.now() - startedAt), ok }) } catch {}
}

// Nested maps select descendants; arrays select keys from the immediate object.
function selectProjection(source, projection) {
  if (!source || typeof source !== 'object') return source
  const selected = {}
  for (const [field, nested] of Object.entries(projection || {})) {
    if (!Object.prototype.hasOwnProperty.call(source, field) || !nested) continue
    const item = source[field]
    if (Array.isArray(nested) && item && typeof item === 'object') {
      selected[field] = {}
      for (const child of nested) if (Object.prototype.hasOwnProperty.call(item, child)) selected[field][child] = item[child]
    } else if (nested && typeof nested === 'object') selected[field] = selectProjection(item, nested)
    else selected[field] = item
  }
  return selected
}

// Project before cloning: clock ticks must not copy rows, snapshots and pending events.
// Both full reads and projections remain detached from the mutable shared cache.
export function readStored(key, fields) {
  const state = data()
  if (!Object.prototype.hasOwnProperty.call(state.values, key)) {
    const value = storage.getSync({ key })
    if (value == null) return value
    state.values[key] = clone(value)
  }
  const value = state.values[key]
  if (!fields || value == null) return clone(value)
  const projection = Array.isArray(fields) ? Object.fromEntries(fields.map(field => [field, true])) : fields
  return clone(selectProjection(value, projection))
}

export function writeStored(key, value) {
  const state = data()
  const before = state.queues[key]?.atomic ? readStored(key) : null
  const snapshot = clone(value)
  state.values[key] = snapshot
  if (state.queues[key]?.atomic) state.queues[key].atomic.overlays.push({ before, value: snapshot })
  state.revisions[key] = (state.revisions[key] || 0) + 1
  const q = state.queues[key] ||= { busy: false, dirty: false, confirmed: 0, waiters: [] }
  q.dirty = true
  drain(key, state, q)
  return state.revisions[key]
}

/** 写盘成功（该版本或更晚版本）后 resolve(true)；失败/超时 resolve(false)。 */
export function writeStoredConfirmed(key, value) {
  const state = data()
  // writeStored 可能已经同步写完（storage.set 的成功回调是同步的）：先登记等待者，
  // 再补一次结算，否则这个 promise 永远不会 settle。
  const revision = writeStored(key, value)
  const q = state.queues[key]
  return new Promise(resolve => {
    q.waiters.push({ revision, resolve })
    if (revision <= q.confirmed) settle(q, true)
    else if (state.errors[key] && !q.busy) settle(q, false)
  })
}

function settle(q, ok) {
  const keep = []
  for (const w of q.waiters) {
    if (w.revision <= q.confirmed) w.resolve(true)
    else if (ok) keep.push(w)
    else w.resolve(false)
  }
  q.waiters = keep
}

// Transactions share the existing per-key SDK chain. Their candidate is NEVER a read cache.
// Ordinary concurrent writes are rebased as changes, rather than rolling the cache backward.
export function writeStoredAtomic(key, transform) {
  const state = data()
  const q = state.queues[key] ||= { busy: false, dirty: false, confirmed: 0, waiters: [] }
  return new Promise(resolve => {
    ;(q.transactions ||= []).push({ transform, resolve })
    drain(key, state, q)
  })
}
function rebase(before, after, onto) {
  if (JSON.stringify(before) === JSON.stringify(after)) return onto
  if (before && after && onto && typeof before === 'object' && typeof after === 'object' && typeof onto === 'object') {
    if (Array.isArray(after)) {
      if (!Array.isArray(before) || !Array.isArray(onto)) return clone(after)
      const key = ['eventId', 'setId', 'entryInstanceId'].find(k => [...before, ...after, ...onto].length && [...before, ...after, ...onto].every(v => v && typeof v[k] === 'string'))
      if (key) {
        const removed = new Set(before.filter(v => !after.some(a => a[key] === v[key])).map(v => v[key]))
        const out = onto.filter(v => !removed.has(v[key])).map(v => clone(v))
        for (const value of after) {
          const prior = before.find(v => v[key] === value[key]), index = out.findIndex(v => v[key] === value[key])
          if (index < 0) out.push(clone(value))
          else out[index] = rebase(prior, value, out[index])
        }
        return out
      }
      if (before.length !== after.length || onto.length !== before.length) return clone(after)
      return after.map((v, i) => rebase(before[i], v, onto[i]))
    }
    const out = { ...onto }
    for (const k of Object.keys(before)) if (!(k in after)) delete out[k]
    for (const k of Object.keys(after)) out[k] = rebase(before[k], after[k], onto[k])
    return out
  }
  return after == null ? after : clone(after)
}
function sameSessionSegment(a, b) {
  return (a?.sid || '') === (b?.sid || '') &&
    (a?.segmentStartedAt || a?.startedAt || 0) === (b?.segmentStartedAt || b?.startedAt || 0)
}
function atomicDrain(key, state, q) {
  const job = q.transactions.shift(), overlays = []
  const startedAt = Date.now()
  let value
  try { value = clone(job.transform(readStored(key))) }
  catch (error) { job.resolve({ ok: false, error: String(error?.message || error) }); drain(key, state, q); return }
  q.busy = true; q.atomic = { overlays }
  let finished = false, timer = null
  const done = ok => {
    if (finished) return
    if (runtime().destroyed) ok = false
    finished = true; cancel(timer); q.busy = false; q.atomic = null
    q.cancelInFlight = null
    traceStorageWrite(key, startedAt, ok)
    if (ok) {
      let published = value
      for (const overlay of overlays) {
        const onto = published
        // Missing pendingEdits is the same empty baseline as []; initializing it
        // must not delete intentions from a concurrently committed first action.
        const before = key === 'session_state' && overlay.before && overlay.before.pendingEdits == null && Array.isArray(overlay.value?.pendingEdits)
          ? { ...overlay.before, pendingEdits: [] } : overlay.before
        // Different sessions (including clear) replace the old document. A new
        // segment of the SAME training must retain in-flight row/event commits.
        published = key === 'session_state' && (overlay.before?.sid || '') !== (overlay.value?.sid || '')
          ? clone(overlay.value) : rebase(before, overlay.value, published)
        if (key === 'session_state' && published && typeof published === 'object') {
          // HR is one aggregate owned by the FINAL session/segment, even when a
          // reset to zero looks unchanged against the pre-transaction cache.
          // Keep row/event rebasing above; never splice individual HR fields.
          let hr = null
          for (const source of [onto, overlay.value]) {
            if (published.sid && sameSessionSegment(source, published) &&
                source.hr && (!hr || (source.hr.count || 0) > (hr.count || 0))) hr = source.hr
          }
          published.hr = clone(hr || { sum: 0, count: 0, max: 0 })
        }
      }
      state.values[key] = published
      delete state.errors[key]
      notifyCommitted(key, value)
    } else state.errors[key] = 'write_failed'
    job.resolve({ ok, value: ok ? clone(value) : null })
    drain(key, state, q)
  }
  q.cancelInFlight = () => done(false)
  try {
    timer = later(() => done(false), WRITE_TIMEOUT_MS)
    storage.set({ key, value, success: () => done(true), fail: () => done(false) })
  } catch { done(false) }
}
function drain(key, state, q) {
  if (runtime().destroyed) return
  if (q.busy) return
  if (!q.dirty) { if (q.transactions?.length) atomicDrain(key, state, q); return }
  q.busy = true; q.dirty = false
  const revision = state.revisions[key] || 0
  const startedAt = Date.now()
  const value = clone(state.values[key])
  let settled = false, timer = null
  const done = ok => {
    if (settled) return
    if (runtime().destroyed) ok = false
    settled = true
    q.cancelInFlight = null
    cancel(timer)
    q.busy = false
    traceStorageWrite(key, startedAt, ok)
    if (ok) {
      delete state.errors[key]
      q.confirmed = Math.max(q.confirmed || 0, revision)
      notifyCommitted(key, value)
      settle(q, true)
      drain(key, state, q)
    } else {
      q.dirty = true
      state.errors[key] = 'write_failed'
      settle(q, false)
    }
  }
  q.cancelInFlight = () => done(false)
  try {
    timer = later(() => done(false), WRITE_TIMEOUT_MS)
    storage.set({ key, value, success: () => done(true), fail: () => done(false) })
  } catch { done(false) }
}

export function retryStorage() {
  const state = data()
  for (const key of Object.keys(state.queues)) drain(key, state, state.queues[key])
}

export function storageStatus() {
  const state = data()
  return { failed: Object.keys(state.errors).length > 0, pending: Object.values(state.queues).some(q => q.busy || q.dirty || q.transactions?.length) }
}
