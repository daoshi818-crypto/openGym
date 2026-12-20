// BlueOS system-app strength session bridge.
import { runtime } from './runtime.js'

const SPORT_KEY = 202
const call = (object, name, ...args) => {
  try { return typeof object?.[name] === 'function' ? object[name](...args) : undefined } catch { return undefined }
}
function nativeRequire(name) { try { return typeof requireModule === 'function' ? requireModule(name) : null } catch { return null } }
function loadFeature(name, mockKey = name) {
  const shared = runtime()
  const override = shared?.[mockKey] ?? shared?.features?.[name] ?? globalThis?.[mockKey] ?? globalThis?.[name]
  if (override) return override
  try { if (typeof $app_require$ === 'function') { const feature = $app_require$('@app-module/' + name); if (feature) return feature } } catch {}
  return nativeRequire(name)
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

function listen(session, eventName, fallback, receive) {
  const sport = session.sport
  if (typeof sport?.on === 'function') {
    try { const result = sport.on(eventName, receive); session.listeners.push([eventName, receive]); if (typeof result === 'function') session.off.push(result); return } catch {}
  }
  if (typeof sport?.[fallback] === 'function') {
    try { const result = sport[fallback](receive); if (typeof result === 'function') session.off.push(result) } catch {}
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
  if (shared.sportModule?.sid === state?.sid) return !!shared.sportModule.active
  shared.sportModuleFinal = null
  const exchange = loadFeature('service.exchange')
  const status = call(exchange, 'getSync', { key: 'exchange.vivo.SPORT_STATE', scope: 'vendor' })
  if (status != null && !['0', 'idle', 'IDLE', 'false'].includes(String(status?.value ?? status?.state ?? status))) return false
  const sport = nativeRequire('SPORT_MODULE'), resident = loadFeature('system.resident')
  if (!sport) return false
  const session = { sid: state.sid, sport, resident, kcal: null, hr: null, active: false, listeners: [], off: [] }
  shared.sportModule = session
  call(sport, 'jni_PrepareSport', { key: SPORT_KEY }); call(resident, 'start')
  const begun = call(sport, 'jni_BeginSport', { key: SPORT_KEY })
  if (begun === false) { shared.sportModule = null; call(resident, 'stop'); return false }
  session.active = true
  const receive = raw => {
    if (shared.sportModule !== session || !session.active) return
    const data = raw?.data || raw || {}
    const hr = Number(data.hr ?? data.heartRate ?? data.bpm)
    const kcal = Number(data.clr ?? data.kcal ?? data.calories ?? data.energy ?? data.tmp_total_kcal ?? data.calorie_str)
    if (Number.isFinite(hr) && hr > 0) {
      session.hr = hr
      import('./session.js').then(({ addHr, flushHr, loadState }) => {
        if (shared.sportModule !== session || !session.active) return
        const state = loadState('hr')
        if (state?.active && state.sid === session.sid && !state.pausedAt) { addHr(state, hr); flushHr() }
      }).catch(() => {})
    }
    if (Number.isFinite(kcal) && kcal >= 0) session.kcal = kcal
  }
  listen(session, 'onReceive', 'onReceive', receive)
  listen(session, 'onHeartRate', 'onHeartRate', receive)
  listen(session, 'onReport', 'onReport', report => { session.report = report?.data || report || null })
  return true
}
export function recordSportSet(exercise, row, durationSec, groupCount, unit) {
  const s = runtime().sportModule
  if (!s?.active) return false
  return call(s.sport, 'jni_sportPowerfulAction', { action_name: exercise?.name || '', weightValue: Number(row?.w) || 0, weightType: unit === 'lb' ? 1 : 0, repeat: Number(row?.r) || 0, duts: Math.max(0, Math.round(durationSec || 0)), groups: groupCount || 1 }) !== undefined
}
export function pauseSportModule(paused) { const s = runtime().sportModule; if (s?.active) call(s.sport, paused ? 'jni_PauseSport' : 'jni_ResumeSport', 1) }
export function finishSportModule(options = {}) {
  const s = runtime().sportModule
  if (!s?.active) return runtime().sportModuleFinal || null
  const save = options.save ?? (options.disposition !== 'discarded')
  s.active = false; removeListeners(s); call(s.resident, 'stop')
  if (!save) call(s.sport, 'jni_AbortSport')
  else if (call(s.sport, 'jni_IsValid')) call(s.sport, 'jni_EndSport')
  else call(s.sport, 'jni_AbortSport')
  let summary = save ? call(s.sport, 'jni_GetSportReportSummary') : null
  if (save && !summary) {
    const records = nativeRequire('SPORT_RECORD_MODULE')
    const response = call(records, 'jni_GetSportRecordList')
    const list = Array.isArray(response) ? response : response?.list
    const item = Array.isArray(list) ? list[0] : null
    if (item) {
      const id = item.id ?? item.tag, startTime = item.rtc_start_time
      let report = call(records, 'jni_GetSportReportByTag', id, startTime)
      if (typeof report === 'string') { try { report = JSON.parse(report) } catch { report = null } }
      summary = report || s.report
    } else summary = s.report
  }
  const data = summary?.data || summary || {}
  const num = (...keys) => { for (const k of keys) { const v = Number(data[k]); if (Number.isFinite(v) && v >= 0) return v } return null }
  const estimated = Number(s.estimatedKcal) || 0, nativeKcal = num('calorie_str', 'tmp_total_kcal', 'total_kcal', 'kcal', 'calories', 'energy')
  const result = { kcal: nativeKcal > 0 ? nativeKcal : (estimated > 0 ? estimated : (s.kcal > 0 ? s.kcal : nativeKcal)),
    avgHr: num('avg_hr', 'avgHr', 'averageHeartRate', 'avg_heart_rate'), maxHr: num('max_hr_str', 'maxHr', 'maxHeartRate', 'max_heart_rate'), duration: num('duration', 'durationSec', 'sport_time') }
  if (result.kcal == null) result.kcal = s.kcal
  runtime().sportModule = null; runtime().sportModuleFinal = result
  return result
}
