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

function parseReportPayload(raw) {
  if (!raw) return null
  let parsed = raw
  if (typeof raw?.data === 'string') {
    try { parsed = JSON.parse(raw.data) } catch { parsed = raw }
  } else if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch { parsed = null }
  }
  if (parsed && typeof parsed.data === 'object' && parsed.data) return parsed.data
  return parsed && typeof parsed === 'object' ? parsed : null
}

export function sportModuleActive() { return !!runtime().sportModule?.active }
export function sportCalories() { const n = Number(runtime().sportModule?.kcal); return Number.isFinite(n) && n > 0 ? n : null }
export function sportHeartRate() { const n = Number(runtime().sportModule?.hr); return Number.isFinite(n) && n > 0 ? n : null }

runtime().readSportCalories = sportCalories
runtime().finishSportModule = finishSportModule
runtime().startSportModule = startSportModule
runtime().isSportModuleActive = sportModuleActive
runtime().readSportHeartRate = sportHeartRate
runtime().recordSportSet = recordSportSet
runtime().pauseSportModule = pauseSportModule
runtime().setWorkoutScreenKeep = setWorkoutScreenKeep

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

export function startSportModule(state) {
  const shared = runtime()
  if (shared.sportModule?.sid === state?.sid && shared.sportModule?.active) return true
  shared.sportModuleFinal = null

  const resident = loadFeature('system.resident')
  call(resident, 'start')
  setWorkoutScreenKeep(true)
  try { shared.showWatchfaceBadge?.() } catch {}

  const exchange = loadFeature('service.exchange')
  const status = call(exchange, 'getSync', { key: 'exchange.vivo.SPORT_STATE', scope: 'vendor' })
  if (isSportStateBusy(status)) return false

  const sport = acquireSportModule()
  if (!sport) return false

  const session = {
    sid: state.sid, sport, resident, kcal: null, hr: null,
    active: false, listeners: [], off: [], report: null, lastHrPushAt: 0,
  }
  shared.sportModule = session

  const receive = raw => {
    if (shared.sportModule !== session || !session.active) return
    const data = raw?.data || raw || {}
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
  listen(session, 'onReport', 'onReport', report => { session.report = parseReportPayload(report) || report })

  call(sport, 'jni_PrepareSport', { key: SPORT_KEY })
  const begun = call(sport, 'jni_BeginSport', { key: SPORT_KEY })
  if (begun === false) {
    removeListeners(session)
    shared.sportModule = null
    nativeUnrequire('SPORT_MODULE')
    return false
  }
  call(sport, 'jni_setMeta', JSON.stringify({ key: SPORT_KEY, resident: true }))
  session.active = true
  return true
}

export function recordSportSet(exercise, row, durationSec, groupCount, unit) {
  const s = runtime().sportModule
  if (!s?.active) return false
  return call(s.sport, 'jni_sportPowerfulAction', {
    action_name: exercise?.name || '',
    weightValue: Number(row?.w) || 0,
    weightType: unit === 'lb' ? 1 : 0,
    repeat: Number(row?.r) || 0,
    duts: Math.max(0, Math.round(durationSec || 0)),
    groups: groupCount || 1,
  }) !== undefined
}

export function pauseSportModule(paused) {
  const s = runtime().sportModule
  if (s?.active) call(s.sport, paused ? 'jni_PauseSport' : 'jni_ResumeSport', 1)
}

export function finishSportModule(options = {}) {
  const shared = runtime()
  const s = shared.sportModule
  const resident = s?.resident || loadFeature('system.resident')
  setWorkoutScreenKeep(false)
  call(resident, 'stop')
  try { shared.hideWatchfaceBadge?.() } catch {}

  if (!s?.active) return shared.sportModuleFinal || null
  const save = options.save ?? (options.disposition !== 'discarded' && options.disposition !== 'abandoned')
  s.active = false

  if (save) call(s.sport, 'jni_EndSport')
  else call(s.sport, 'jni_AbortSport')

  removeListeners(s)
  nativeUnrequire('SPORT_MODULE')

  let summary = save ? parseReportPayload(call(s.sport, 'jni_GetSportReportSummary')) : null
  if (save && !summary) {
    const records = nativeRequire('SPORT_RECORD_MODULE')
    const response = call(records, 'jni_GetSportRecordList')
    const list = Array.isArray(response) ? response : response?.list
    const item = Array.isArray(list) ? list[0] : null
    if (item && (item.type === SPORT_KEY || item.type == null)) {
      const id = item.id ?? item.tag, startTime = item.rtc_start_time
      const report = call(records, 'jni_GetSportReportByTag', id, startTime)
      summary = parseReportPayload(report) || s.report
    } else summary = s.report
    nativeUnrequire('SPORT_RECORD_MODULE')
  }

  const data = summary || {}
  const num = (...keys) => {
    for (const k of keys) {
      const v = Number(data[k])
      if (Number.isFinite(v) && v >= 0) return v
    }
    return null
  }
  const estimated = Number(s.estimatedKcal) || 0
  const nativeKcal = num('calorie_str', 'tmp_total_kcal', 'total_kcal', 'kcal', 'calories', 'energy')
  const result = {
    kcal: nativeKcal > 0 ? nativeKcal : (s.kcal > 0 ? s.kcal : (estimated > 0 ? estimated : nativeKcal)),
    avgHr: num('average_hr_str', 'avg_hr', 'avgHr', 'averageHeartRate', 'avg_heart_rate'),
    maxHr: num('max_hr_str', 'maxHr', 'maxHeartRate', 'max_heart_rate'),
    duration: num('duration', 'durationSec', 'sport_time'),
  }
  if (result.kcal == null) result.kcal = s.kcal
  shared.sportModule = null
  shared.sportModuleFinal = result
  return result
}
