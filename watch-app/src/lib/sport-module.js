// BlueOS GT1 system-app strength session bridge.
// Verified on GT1 hardware:
// 1. system.resident + launcher.setKeep('pages/touchControl', 1) keeps workout on screen across palm/sleep.
// 2. SPORT_MODULE has an exclusive rpk lock; stop/finish idle com.vivo.sport before acquiring when SPORT_STATE == 0.
// 3. jni_EndSport writes the strength record even for short sessions; unRequireModule releases the lock on exit.
import { runtime } from './runtime.js'

const SPORT_KEY = 202
const KEEP_VIEW = 'pages/touchControl'
const OFFICIAL_SPORT_PKG = 'com.vivo.sport'

const call = (object, name, ...args) => {
  try { return typeof object?.[name] === 'function' ? object[name](...args) : undefined } catch { return undefined }
}

function nativeRequire(name) {
  try { return typeof requireModule === 'function' ? requireModule(name) : null } catch { return null }
}

function nativeUnrequire(name) {
  try { if (typeof unRequireModule === 'function') unRequireModule(name) } catch {}
}

function loadFeature(name, mockKey = name) {
  const shared = runtime()
  const override = shared?.[mockKey] ?? shared?.features?.[name] ?? globalThis?.[mockKey] ?? globalThis?.[name]
  if (override) return override
  try {
    if (typeof $app_require$ === 'function') {
      const feature = $app_require$('@app-module/' + name)
      if (feature) return feature
    }
  } catch {}
  return nativeRequire(name)
}

function isSportStateBusy(status) {
  if (status == null) return false
  const raw = typeof status === 'object' ? (status.value ?? status.state) : status
  if (raw == null || raw === '') return false
  const n = Number(raw)
  if (Number.isFinite(n)) return n > 0
  const s = String(raw).trim().toLowerCase()
  return s !== '' && !['0', 'idle', 'false', 'none', 'null', 'undefined'].includes(s)
}

export function setWorkoutScreenKeep(keep) {
  const appF = loadFeature('system.app')
  call(appF, 'startService', {
    package: 'com.vivo.launcher',
    method: 'setKeep',
    param: { keep: keep ? 1 : 0, view: KEEP_VIEW },
  })
}

function acquireSportModule() {
  let sport = nativeRequire('SPORT_MODULE')
  if (sport) return sport
  // Official com.vivo.sport holds SPORT_MODULE in background even when idle (SPORT_STATE == 0).
  const appF = loadFeature('system.app')
  if (appF) {
    call(appF, 'stopService', OFFICIAL_SPORT_PKG)
    call(appF, 'finishApp', OFFICIAL_SPORT_PKG)
    sport = nativeRequire('SPORT_MODULE')
  }
  return sport || null
}

function parseReportPayload(raw, depth = 0) {
  if (!raw || depth > 8) return null
  if (typeof raw === 'string') {
    try { return parseReportPayload(JSON.parse(raw), depth + 1) } catch { return null }
  }
  if (typeof raw !== 'object') return null
  if (raw.data == null) return raw
  const { data, ...outer } = raw
  return { ...outer, ...parseReportPayload(data, depth + 1) }
}

export function keepSportAlive() {
  const s = runtime().sportModule
  if (s?.active) call(s.sport, 'jni_wdg_keeplive')
}

export function playSportRemind(code = 3) {
  const s = runtime().sportModule
  if (s?.active) call(s.sport, 'jni_sendSkippingRemind', code)
}

export function sportModuleActive() { return !!runtime().sportModule?.active }
export function sportCalories() { const n = Number(runtime().sportModule?.kcal); return Number.isFinite(n) && n > 0 ? n : null }
export function sportHeartRate() { const n = Number(runtime().sportModule?.hr); return Number.isFinite(n) && n > 0 ? n : null }

function chartOf(data) {
  const charts = Array.isArray(data?.normal_chart) ? data.normal_chart : Array.isArray(data?.normalChart) ? data.normalChart : []
  const chart = charts.find(item => item?.type === 'sport_ui_hr_chart')
  const source = chart?.array ?? chart?.data ?? chart?.values
  if (!Array.isArray(source) || !source.length) return null
  const points = source.map(item => Number(typeof item === 'object' ? (item?.value ?? item?.hr ?? item?.y) : item))
    .filter(value => Number.isFinite(value) && value > 0).map(Math.round)
  if (!points.length) return null
  const count = Math.min(120, points.length)
  const sampled = count === points.length ? points : Array.from({ length: count }, (_, i) => points[Math.round(i * (points.length - 1) / (count - 1))])
  return { hrCurve: sampled, hrSampleCount: points.length }
}
function zoneData(data, positive) {
  const section = data?.hr_section_set ?? data?.hrSectionSet ?? data?.hr_section ?? data?.hrSection
  let bounds = Array.isArray(section) ? section : section && typeof section === 'object'
    ? Object.keys(section).sort((a, b) => Number(a) - Number(b)).map(key => section[key]) : []
  bounds = bounds.map(v => Number(typeof v === 'object' ? (v?.min ?? v?.value ?? v?.bound) : v)).filter(v => Number.isFinite(v) && v > 0).slice(0, 5)
  const names = [
    ['easy_run', 'warn_up_time'], ['marathon_run', 'fat_burning_time'],
    ['lactate_threshold_intensity', 'aerobic_time'], ['anaerobic_endurance', 'anaerobic_time'],
    ['vo2_max_intensity', 'limit_time'],
  ]
  const seconds = names.map(keys => {
    const nested = data?.hr_zone_time ?? data?.hrZoneTime ?? data?.hr_zones ?? data?.hrZones
    const nestedValue = keys.map(key => nested?.[key]).find(value => value != null)
    return nestedValue == null ? positive(...keys) : positive(nestedValue)
  })
  return bounds.length || seconds.some(v => v != null) ? { bounds, seconds: seconds.map(v => v ?? 0) } : null
}

export function registerSportModule() {
  const r = runtime()
  r.keepSportAlive = keepSportAlive; r.playSportRemind = playSportRemind
  r.readSportCalories = sportCalories; r.finishSportModule = finishSportModule
  r.startSportModule = startSportModule; r.isSportModuleActive = sportModuleActive
  r.readSportHeartRate = sportHeartRate; r.recordSportSet = recordSportSet
  r.pauseSportModule = pauseSportModule; r.setWorkoutScreenKeep = setWorkoutScreenKeep
}
registerSportModule()

function listen(session, eventName, fallback, receive) {
  const sport = session.sport
  if (typeof sport?.on === 'function') {
    try {
      const result = sport.on(eventName, receive)
      session.listeners.push([eventName, receive])
      if (typeof result === 'function') session.off.push(result)
      return
    } catch {}
  }
  if (typeof sport?.[fallback] === 'function') {
    try {
      const result = sport[fallback](receive)
      if (typeof result === 'function') session.off.push(result)
    } catch {}
  }
}

function removeListeners(s) {
  for (const off of s.off || []) { try { off() } catch {} }
  for (const [eventName, cb] of s.listeners || []) {
    if (typeof s.sport?.removeListener === 'function') call(s.sport, 'removeListener', eventName, cb)
    else call(s.sport, 'removeAllListener', eventName)
  }
  if (!s.listeners?.length) call(s.sport, 'removeAllListener', 'onReceive')
}

function hasReportMetrics(data) {
  if (!data || typeof data !== 'object') return false
  return ['average_rate', 'max_rate', 'min_hr_str', 'min_rate', 'training_indicator', 'fat_burn_duration', 'fat_burn_percentage', 'fat_burn_effect', 'hr_section_set', 'normal_chart', 'aerobic_training', 'anaerobic_training', 'aerobic', 'anaerobic', 'aerobicEffect', 'anaerobicEffect', 'recovery_time_hh', 'recovery_time_mm', 'recovery_time', 'recoveryTime', 'recovery_time_sec', 'calorie_str', 'tmp_total_kcal', 'total_kcal', 'kcal', 'calories', 'energy', 'average_hr_str', 'avg_hr', 'avgHr', 'averageHeartRate', 'avg_heart_rate', 'max_hr_str', 'maxHr', 'maxHeartRate', 'max_heart_rate', 'duration', 'durationSec', 'sport_time'].some(k => data[k] != null && data[k] !== '')
}

function clearPendingTimers(pending) {
  if (!pending?.timers) return
  for (const id of pending.timers) clearTimeout(id)
  pending.timers.length = 0
}

function bindSportSession(session, sport) {
  const shared = session.shared
  if (!sport || shared.destroyed || shared.sportModulePending !== session || !session.sid) return false
  clearPendingTimers(session)
  session.sport = sport
  shared.sportModule = session
  const receive = raw => {
    if (shared.sportModule !== session || !session.active) return
      const data = parseReportPayload(raw) || raw || {}
    if (data.eventType && data.eventType !== 'realTimeData') return
    const hr = Number(data.hr ?? data.heartRate ?? data.bpm)
    const kcal = Number(data.clr ?? data.kcal ?? data.calories ?? data.energy ?? data.tmp_total_kcal ?? data.calorie_str)
    if (Number.isFinite(hr) && hr > 0) {
      session.hr = hr
      const now = Date.now()
      if (now - session.lastHrPushAt >= 1500) {
        session.lastHrPushAt = now
        import('./session.js').then(({ addHr, flushHr, loadState }) => {
          if (shared.sportModule !== session || !session.active) return
          const latest = loadState('hr')
          if (latest?.active && latest.sid === session.sid && !latest.pausedAt) { addHr(latest, hr); flushHr() }
        }).catch(() => {})
      }
    }
    if (Number.isFinite(kcal) && kcal >= 0) session.kcal = kcal
  }
  listen(session, 'onReceive', 'onReceive', receive)
  listen(session, 'onHeartRate', 'onHeartRate', receive)
  listen(session, 'onReport', 'onReport', report => { session.report = parseReportPayload(report) || report; session.reportResolve?.(session.report) })
  call(sport, 'jni_PrepareSport', { key: SPORT_KEY })
  call(sport, 'jni_PreSubHr', { key: SPORT_KEY })
  const begun = call(sport, 'jni_BeginSport', { key: SPORT_KEY })
  if (begun === false) { removeListeners(session); shared.sportModule = null; shared.sportModulePending = null; nativeUnrequire('SPORT_MODULE'); return false }
  call(sport, 'jni_setMeta', JSON.stringify({ key: SPORT_KEY, resident: true }))
  session.active = true
  call(sport, 'jni_setSportAODState', 1)
  call(sport, 'jni_wdg_keeplive')
  try { shared.showWatchfaceBadge?.('com.zcode.gymtimer', { force: true }) } catch {}
  shared.sportModulePending = null
  try { shared.hrCapture?.stop?.() } catch {}
  for (const set of session.pendingSets.splice(0)) recordSportSet(...set)
  return true
}

export function startSportModule(state) {
  if (!state?.active || !state.sid) return false
  const shared = runtime()
  if (shared.sportModule?.sid === state?.sid && shared.sportModule?.active) return true
  if (shared.sportModulePending?.sid === state?.sid) return false
  clearPendingTimers(shared.sportModulePending)
  shared.sportModulePending = null
  shared.sportModuleFinal = null

  const resident = loadFeature('system.resident')
  call(resident, 'start')
  setWorkoutScreenKeep(true)
  try { shared.showWatchfaceBadge?.() } catch {}

  const exchange = loadFeature('service.exchange')
  const status = call(exchange, 'getSync', { key: 'exchange.vivo.SPORT_STATE', scope: 'vendor' })
  if (isSportStateBusy(status)) return false

  const session = {
    sid: state.sid, sessionStartedAt: Number(state.startedAt) || null, shared, resident, sport: null, kcal: null, hr: null,
    active: false, listeners: [], off: [], report: null, lastHrPushAt: 0, pendingSets: [], recordedSetKeys: new Set(), timers: [],
  }
  shared.sportModulePending = session
  const sport = nativeRequire('SPORT_MODULE')
  if (sport) return bindSportSession(session, sport)
  const appF = loadFeature('system.app')
  call(appF, 'stopService', OFFICIAL_SPORT_PKG)
  call(appF, 'finishApp', OFFICIAL_SPORT_PKG)
  call(appF, 'finishApp', { package: OFFICIAL_SPORT_PKG })
  const immediate = nativeRequire('SPORT_MODULE')
  if (immediate) return bindSportSession(session, immediate)
  const delays = [350, 800, 1500]
  delays.forEach(delay => {
    const timer = setTimeout(() => {
      session.timers = session.timers.filter(id => id !== timer)
      if (shared.destroyed || shared.sportModulePending !== session || (shared.sportModule?.sid === session.sid && shared.sportModule.active)) return
      const acquired = nativeRequire('SPORT_MODULE')
      if (acquired) bindSportSession(session, acquired)
    }, delay)
    session.timers.push(timer)
  })
  return false
}

export function recordSportSet(exercise, row, durationSec, groupIndex, unit) {
  const pending = runtime().sportModulePending
  const s = runtime().sportModule
  const key = row?.setId ? 'id:' + String(row.setId) : null
  if (key && (s?.recordedSetKeys?.has(key) || pending?.recordedSetKeys?.has(key))) return false
  if (key) (s?.active ? s : pending)?.recordedSetKeys?.add(key)
  if (!s?.active) {
    if (pending?.sid) { pending.pendingSets.push([exercise, row, durationSec, groupIndex, unit]); return true }
    return false
  }
  const rawW = Number(row?.w)
  const rawR = Number(row?.r)
  return call(s.sport, 'jni_sportPowerfulAction', {
    action_name: exercise?.name || '',
    weightValue: Number.isFinite(rawW) && rawW > 0 ? Math.round(rawW * 100) : -1,
    weightType: unit === 'lb' ? 1 : 0,
    repeat: Number.isFinite(rawR) && rawR > 0 ? Math.round(rawR) : -1,
    duts: Math.max(0, Math.round(durationSec || 0)),
    groups: Number.isFinite(groupIndex) ? Math.max(0, Math.round(groupIndex)) : 0,
  }) !== undefined
}

export function pauseSportModule(paused) {
  const s = runtime().sportModule
  if (s?.active) call(s.sport, paused ? 'jni_PauseSport' : 'jni_ResumeSport', 1)
}

export function finishSportModule(options = {}) {
  const shared = runtime()
  const s = shared.sportModule
  const pending = shared.sportModulePending
  if (pending?.timers) { for (const id of pending.timers) clearTimeout(id); pending.timers.length = 0 }
  shared.sportModulePending = null
  const resident = s?.resident || loadFeature('system.resident')
  setWorkoutScreenKeep(false)
  call(resident, 'stop')
  try { shared.hideWatchfaceBadge?.() } catch {}

  if (!s?.active) return shared.sportModuleFinal || null
  call(s.sport, 'jni_setSportAODState', 0)
  const save = options.save ?? (options.disposition !== 'discarded' && options.disposition !== 'abandoned')
  if (!save) {
    s.active = false
    call(s.sport, 'jni_AbortSport')
    removeListeners(s)
    nativeUnrequire('SPORT_MODULE')
    shared.sportModule = null
    return shared.sportModuleFinal || null
  }

  call(s.sport, 'jni_EndSport')
  const summarize = summary => {
      const data = parseReportPayload(summary) || {}
    const num = (...keys) => { for (const k of keys) { const v = Number(data[k]); if (Number.isFinite(v) && v >= 0) return v } return null }
    const positive = (...keys) => {
      for (const key of keys) {
        const value = Number(data[key])
        if (Number.isFinite(value) && value > 0) return value
      }
      return null
    }
    const effect = value => {
      if (!value || value > 50) return null
      // GT1/GT2 firmware stores aerobic/anaerobic training effect as x10 integers (e.g. 4 -> 0.4, 32 -> 3.2).
      // Preserve explicit decimal inputs (e.g. 2.4) while scaling integer firmware values by 1/10.
      const scaled = Number.isInteger(value) ? value / 10 : value
      return Math.round(scaled * 10) / 10 || null
    }
    const seconds = positive('recovery_time_sec')
    const recovery = positive('recovery_time', 'recoveryTime')
    const minutes = data.recovery_time_hh != null || data.recovery_time_mm != null
      ? positive('recovery_time_hh') * 60 + (positive('recovery_time_mm') || 0)
      : seconds ? seconds / 60 : recovery > 1440 ? recovery / 60 : recovery
    const estimated = Number(s.estimatedKcal) || 0
    const nativeKcal = num('calorie_str', 'tmp_total_kcal', 'total_kcal', 'kcal', 'calories', 'energy')
    const curve = chartOf(data)
    const zones = zoneData(data, positive)
    const minHr = positive('min_hr_str', 'min_rate', 'minHr', 'minHeartRate', 'min_heart_rate') ?? positive(data.hrChart?.min, data.hrCurve?.min)
    const result = { kcal: nativeKcal > 0 ? nativeKcal : (s.kcal > 0 ? s.kcal : (estimated > 0 ? estimated : nativeKcal)),
      aerobicEffect: effect(positive('aerobic_training', 'aerobic', 'aerobicEffect')),
      anaerobicEffect: effect(positive('anaerobic_training', 'anaerobic', 'anaerobicEffect')),
      recoveryMinutes: Math.round(minutes) || null,
      avgHr: positive('average_hr_str', 'average_rate', 'avg_hr', 'avgHr', 'averageHeartRate', 'avg_heart_rate'),
      maxHr: positive('max_hr_str', 'max_rate', 'maxHr', 'maxHeartRate', 'max_heart_rate'), minHr,
      trainingLoad: positive('training_indicator', 'trainingIndicator', 'training_load', 'trainingLoad'),
      fatBurnDuration: positive('fat_burn_duration'), fatBurnPercent: positive('fat_burn_percentage'), fatBurnEffect: positive('fat_burn_effect'),
      duration: num('duration', 'durationSec', 'sport_time'), hrZones: zones, ...(curve ? curve : {}) }
    if (result.kcal == null) result.kcal = s.kcal
    return result
  }
  const immediateSummary = parseReportPayload(call(s.sport, 'jni_GetSportReportSummary'))
  const finalize = summary => {
    s.active = false
    s.reportResolve = null
    let result
    try {
      result = summarize(summary)
    } finally {
      removeListeners(s)
      nativeUnrequire('SPORT_MODULE')
      shared.sportModule = null
    }
    shared.sportModuleFinal = result
    return result
  }
  const readLatestRecord = () => {
    const records = nativeRequire('SPORT_RECORD_MODULE')
    if (!records) return s.report
    try {
      const response = call(records, 'jni_GetSportRecordList')
      const list = Array.isArray(response) ? response : response?.list
      const item = Array.isArray(list) ? list[0] : null
      if (item && (item.type === SPORT_KEY || item.type == null)) {
        const start = Number(item.rtc_start_time)
        const startMs = Number.isFinite(start) ? (start < 1e12 ? start * 1000 : start) : null
        const matchesSession = !s.sessionStartedAt || item.rtc_start_time == null || (startMs != null && startMs >= s.sessionStartedAt - 60000)
        if (matchesSession) {
          return parseReportPayload(call(records, 'jni_GetSportReportByTag', item.id ?? item.tag, item.rtc_start_time)) || s.report
        }
      }
    } finally { nativeUnrequire('SPORT_RECORD_MODULE') }
    return s.report
  }
  const resolveReport = raw => {
    const report = parseReportPayload(raw)
    const id = report?.id ?? report?.tag ?? (typeof raw === 'number' ? raw : null)
    const start = report?.startTime ?? report?.rtc_start_time ?? Math.floor(s.sessionStartedAt / 1000)
    if (id != null) {
      for (const name of ['SPORT_REPORT_MODULE', 'SPORT_RECORD_MODULE']) {
        const api = nativeRequire(name)
        if (!api) continue
        try {
          const full = parseReportPayload(call(api, 'jni_GetSportReportByTag', id, start))
          if (hasReportMetrics(full)) return { ...immediateSummary, ...report, ...full }
        } finally { nativeUnrequire(name) }
      }
    }
    if (hasReportMetrics(report)) return { ...immediateSummary, ...report }
    return hasReportMetrics(immediateSummary) ? immediateSummary : readLatestRecord()
  }
  if (s.report) return finalize(resolveReport(s.report))
  const canReport = typeof s.sport.on === 'function' || typeof s.sport.onReport === 'function'
  if (!canReport && hasReportMetrics(immediateSummary)) return finalize(immediateSummary)
  const waitMs = options.reportWaitMs ?? 850
  if (waitMs <= 0) return finalize(resolveReport(null))
  return new Promise(resolve => {
    let settled = false
    const complete = report => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(finalize(resolveReport(report)))
    }
    s.reportResolve = complete
    const timer = setTimeout(() => complete(null), waitMs)
    if (s.report) complete(s.report)
  })
}
