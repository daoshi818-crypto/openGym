import { HEALTH_METRICS, HEALTH_BATCH_LIMIT, healthRecordKey, healthPendingKey, healthRecordId, validHealthRecord, retainHealthSnapshots } from './health-data.js'

// Foreground-only owner. No imports from session, training sensors or the training outbox.
// Captures latest snapshots, coalesced by type/kind; it is not a continuous medical trace.
export function createHealthCapture({ health, isTraining = () => false, isConnected, canSend, send, readPending, savePending,
  onChange = () => {}, now = () => Date.now(), every = setInterval, cancel = clearInterval, subscribe = true, background = false }) {
  let running = false, generation = 0, timer = null, subscribed = [], pending = {}, latest = {}, errors = {}
  let flight = null, saving = false, lastFlush = 0, lastSweep = 0, query = null, tasks = [], sequence = 0
  let savedAt = 0, uploaded = 0, notice = ''
  const notify = () => onChange({ running, pending: Object.keys(pending).length, savedAt, uploaded, notice, latest: { ...latest }, errors: { ...errors } })
  const alive = token => {
    if (!running || token !== generation) return false
    if (isTraining()) { stop('训练已开始，采集已停止'); return false }
    return true
  }
  const supported = type => health.DATA_TYPES?.[type] != null
  function accept(type, kind, value, token) {
    if (!alive(token) || !value) return
    const row = { type, kind, value: value.value, at: kind === 'sample' ? value.timeStamp : value.endTime,
      ...(kind === 'sample' ? {} : { startTime: value.startTime }) }
    if (!validHealthRecord(row)) return
    const key = healthRecordKey(row)
    delete errors[key]
    if (latest[key] && latest[key].at > row.at) return
    if (latest[key] && healthRecordId(latest[key]) === healthRecordId(row)) return
    const previous = latest[key]
    if (kind === 'sample' && ['HEART_RATE', 'WALKING_SPEED'].includes(type) && previous) {
      const earlier = previous.at < row.at ? previous : previous.previous
      if (earlier && earlier.at < row.at && Math.floor(earlier.at / 300000) === Math.floor(row.at / 300000)) row.previous = { at: earlier.at, value: earlier.value }
    }
    latest[key] = row; pending[healthPendingKey(row)] = row
  }
  function sweep() {
    lastSweep = now()
    tasks = []
    for (const metric of [...HEALTH_METRICS].sort((a, b) => Number(b.total) - Number(a.total))) {
      if (!supported(metric.type)) continue
      if (!metric.total) tasks.push({ type: metric.type, kind: 'sample' })
      if (metric.total) tasks.push({ type: metric.type, kind: 'sum' })
      if (!background && ['HEART_RATE', 'SPO2', 'STRESS'].includes(metric.type)) {
        tasks.push({ type: metric.type, kind: 'min' }, { type: metric.type, kind: 'max' })
      }
    }
  }
  function poll(token) {
    if (!alive(token)) return
    if (query && now() - query.at < 4000) return
    if (query) { errors[healthRecordKey(query.task)] = '读取超时'; query = null }
    const task = tasks.shift()
    if (!task) return
    const current = { task, at: now() }; query = current
    const fail = () => { if (alive(token) && query === current) { errors[healthRecordKey(task)] = '无数据或未授权'; query = null } }
    try {
      if (task.kind === 'sample') health.getRecentSamples({
        dataTypes: [health.DATA_TYPES[task.type]],
        success: rows => {
          if (!alive(token) || query !== current) return
          for (const row of rows || []) if (row.dataType === health.DATA_TYPES[task.type]) accept(task.type, task.kind, row.data, token)
          query = null
        }, fail,
      })
      else health.getTodayStatistic({ dataType: health.DATA_TYPES[task.type], statisticType: health.STATISTIC_TYPES[task.kind.toUpperCase()],
        success: value => { if (alive(token) && query === current) { accept(task.type, task.kind, value, token); query = null } }, fail })
    } catch { fail() }
  }
  async function flush(token) {
    if (!alive(token) || saving) return
    pending = Object.fromEntries(retainHealthSnapshots(Object.values(pending), 7, now()).map(row => [healthPendingKey(row), row]))
    const durableRows = Object.values(pending).map(row => JSON.parse(JSON.stringify(row)))
    saving = true
    let ok = false
    try { ok = await savePending(durableRows) } catch {}
    saving = false
    if (!alive(token)) return
    if (!ok) { notice = '手表保存失败，等待重试'; notify(); return }
    if (!isConnected() || !canSend()) return
    if (flight && now() - flight.sentAt < 12000) return
    if (!flight) {
      const records = durableRows.slice(0, HEALTH_BATCH_LIMIT)
      if (!records.length) return
      flight = { id: 'health-' + now() + '-' + (++sequence), records, sentAt: 0 }
    }
    const batch = flight
    notice = ''; batch.sentAt = now()
    send({ t: 'health_batch', version: 1, source: 'blueos-local', batchId: batch.id, records: batch.records })
  }
  function tick(token) {
    if (!alive(token)) return
    if (!tasks.length && !query && now() - lastSweep >= 60000) sweep()
    poll(token)
    if (now() - lastFlush >= 10000) { lastFlush = now(); void flush(token) }
    notify()
  }
  function start() {
    if (running) return true
    if (isTraining()) { notice = '训练中不可采集'; notify(); return false }
    pending = {}; latest = {}; errors = {}; notice = ''; flight = null; query = null
    for (const row of retainHealthSnapshots(readPending() || [], 7, now())) { pending[healthPendingKey(row)] = row; latest[healthRecordKey(row)] = row }
    running = true; const token = ++generation
    subscribed = []
    for (const metric of HEALTH_METRICS.filter(m => subscribe && !m.total)) {
      if (!supported(metric.type)) { errors[metric.type + ':sample'] = '设备不支持'; continue }
      // Register ownership before calling the API, including synchronous failure paths.
      subscribed.push(health.DATA_TYPES[metric.type])
      try { health.subscribeSample({ dataType: health.DATA_TYPES[metric.type],
        callback: row => accept(metric.type, 'sample', row, token),
        fail: () => { if (alive(token)) errors[metric.type + ':sample'] = '订阅不可用' },
      }) } catch { errors[metric.type + ':sample'] = '订阅不可用' }
    }
    lastFlush = now() - 10000; sweep(); poll(token)
    timer = every(() => tick(token), 1000); notify(); return true
  }
  function stop(reason = '') {
    if (!running) return
    running = false; ++generation; cancel(timer); timer = null; tasks = []; query = null; flight = null
    // Unsubscribe only this page's subscriptions, before any new training owner starts.
    for (const dataType of subscribed) { try { health.unsubscribeSample({ dataType }) } catch {} }
    subscribed = []; notice = reason
    try { void Promise.resolve(savePending(Object.values(pending))).catch(() => {}) } catch {}
    notify()
  }
  function acknowledge(msg) {
    if (!running || !flight || msg.batchId !== flight.id) return
    if (msg.status === 'training') { notice = '手机训练中，稍后重试上传'; notify(); return }
    if (msg.status !== 'saved') { notice = '手机尚未保存，等待重试'; notify(); return }
    for (const row of flight.records) {
      const key = healthPendingKey(row)
      if (pending[key] && healthRecordId(pending[key]) === healthRecordId(row)) delete pending[key]
    }
    uploaded += flight.records.length; savedAt = now(); flight = null; notice = ''
    try { void Promise.resolve(savePending(Object.values(pending))).catch(() => {}) } catch {}
    notify()
  }
  return { start, stop, acknowledge }
}
