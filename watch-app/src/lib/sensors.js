// 传感器：心率订阅 + 近期样本兜底 + 震动。训练中采集心率用于展示与热量估算，震动用于"休息结束"提醒。
import health from '@blueos.health.health'
import vibrator from '@blueos.hardware.vibrator.vibrator'
import { runtime } from './runtime.js'
import { loadState, addHr, flushHr } from './session.js'
import { appTimeout, cancelAppTimeout } from './app-timers.js'
import { recordDiagnostic } from './diagnostic-log.js'

const HR_FALLBACK_TYPE = 0 // BlueOS HealthManager HEART_RATE 枚举值
const HR_MIN_BPM = 30
const HR_MAX_BPM = 220
const HR_SILENCE_POLL_MS = 25000
const HR_POKE_MIN_AGE_MS = 10000
const HR_FALLBACK_MAX_AGE_MS = 15 * 60 * 1000
const HR_RETRY_DELAYS_MS = [3000, 10000, 30000]

export function resolveHrType(healthApi = health) {
  const value = healthApi && healthApi.DATA_TYPES && healthApi.DATA_TYPES.HEART_RATE
  return value == null ? HR_FALLBACK_TYPE : value
}

function matchesHrType(rawType, expectedType) {
  if (rawType == null) return true
  const s = String(rawType).toUpperCase()
  return s === String(expectedType).toUpperCase() || s === 'HEART_RATE' || s === 'HEART' || s === 'HR'
}

function normalizeEpoch(ts) {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n >= 1e9 && n < 1e11 ? n * 1000 : n
}

// 兼容 subscribeSample({ value, timeStamp }) 与 getRecentSamples([{ dataType, data: { value, timeStamp } }])
// 及不同蓝河固件字段变体；对直接传入的非数字值（如字符串 '120'）保持严格拒绝。
export function extractHeartSample(raw, expectedType = resolveHrType(), inheritedTs = 0, allowStringNumber = false) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return extractHeartSample(JSON.parse(trimmed), expectedType, inheritedTs, allowStringNumber)
      } catch (e) {
        return null
      }
    }
    if (!allowStringNumber) return null
    const value = Number(trimmed)
    return Number.isFinite(value) && value >= HR_MIN_BPM && value <= HR_MAX_BPM
      ? { value, ts: normalizeEpoch(inheritedTs) }
      : null
  }
  if (Array.isArray(raw)) {
    let latest = null
    for (let i = 0; i < raw.length; i++) {
      const sample = extractHeartSample(raw[i], expectedType, inheritedTs, allowStringNumber)
      if (sample && (!latest || sample.ts >= latest.ts)) latest = sample
    }
    return latest
  }
  if (raw && typeof raw === 'object') {
    if (!matchesHrType(raw.dataType, expectedType)) return null
    const ts = normalizeEpoch(
      raw.timeStamp ?? raw.timestamp ?? raw.last_timestamp ?? raw.time ?? raw.endTime ?? raw.startTime ?? inheritedTs
    )
    const keys = ['value', 'heartRate', 'hr', 'bpm', 'current_hr', 'last_hr', 'heart_rate', 'lastValue', 'val', 'data', 'samples', 'list', 'records']
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      if (raw[k] === undefined || raw[k] === null) continue
      const sample = extractHeartSample(raw[k], expectedType, ts, allowStringNumber)
      if (sample) return sample
    }
    return null
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= HR_MIN_BPM && raw <= HR_MAX_BPM) {
    return { value: raw, ts: normalizeEpoch(inheritedTs) }
  }
  return null
}

export function readFallbackHr(sid, segmentStartedAt, at = Date.now()) {
  const fb = runtime().hrFallback
  if (!fb || !sid || fb.sid !== sid) return null
  if (segmentStartedAt && fb.segmentStartedAt && fb.segmentStartedAt !== segmentStartedAt) return null
  if (!Number.isFinite(fb.bpm) || fb.bpm < HR_MIN_BPM || fb.bpm > HR_MAX_BPM) return null
  const ageAnchor = fb.sampleTs || fb.fetchedAt || 0
  if (!ageAnchor || at - ageAnchor > HR_FALLBACK_MAX_AGE_MS) return null
  return { bpm: Math.round(fb.bpm), sampleTs: fb.sampleTs || 0, fetchedAt: fb.fetchedAt || 0 }
}

function captureActive(state, capture) {
  return state.active && !state.pausedAt && !state.closeIntent && state.sid === capture.sid &&
    (state.segmentStartedAt || state.startedAt) === capture.segmentStartedAt
}

function persistCaptureHr(capture, state) {
  cancelAppTimeout(capture.timer)
  capture.timer = null
  capture.persistedAt = Date.now(); capture.persistedBpm = state.hr.last
  const sampleCount = capture.sampleCount || 0, startedAt = capture.lastFlushStartedAt || capture.startedAt
  capture.sampleCount = 0; capture.lastFlushStartedAt = Date.now()
  return flushHr(state).then(result => {
    try { recordDiagnostic('hr_samples_flushed', { sampleCount, duration: Math.max(0, Date.now() - startedAt), ok: !!result.ok }) } catch {}
    if (!result.ok) capture.persistedAt = null
  })
}

function recordSessionBpm(capture, bpm, sampleTs) {
  const shared = runtime()
  if (shared.hrCapture !== capture) return
  // A failed close must leave the subscription usable; a successful freeze stops it.
  if (shared.closingSid === capture.sid) return
  const latest = loadState('hr')
  if (!captureActive(latest, capture)) { stopSessionHr(); return }
  if (!Number.isFinite(bpm) || bpm < HR_MIN_BPM || bpm > HR_MAX_BPM) return
  if (sampleTs > 0 && capture.lastSampleTs > 0 && sampleTs <= capture.lastSampleTs) return
  if (sampleTs > 0) capture.lastSampleTs = sampleTs
  capture.lastReceivedAt = Date.now()
  capture.retryAttempt = 0
  if (shared.hrFallback?.sid === capture.sid) delete shared.hrFallback
  addHr(latest, bpm)
  capture.sampleCount++
  const at = Date.now()
  if (capture.persistedAt == null || at - capture.persistedAt >= 10000 || Math.abs(bpm - capture.persistedBpm) >= 10) {
    persistCaptureHr(capture, latest)
  } else if (capture.timer == null) {
    // App-owned deadline also flushes the tail if the sensor stops reporting.
    capture.timer = appTimeout(() => {
      capture.timer = null
      if (shared.hrCapture !== capture) return
      const current = loadState('hr')
      if (!captureActive(current, capture)) { stopSessionHr(); return }
      persistCaptureHr(capture, current)
    }, 10000 - (at - capture.persistedAt))
  }
  armSilencePoll(capture)
}

function armSilencePoll(capture) {
  cancelAppTimeout(capture.pollTimer)
  capture.pollTimer = null
  if (typeof health?.getRecentSamples !== 'function') return
  const shared = runtime()
  if (shared.hrCapture !== capture) return
  capture.pollTimer = appTimeout(() => {
    capture.pollTimer = null
    if (shared.hrCapture !== capture || shared.closingSid === capture.sid) return
    const latest = loadState('hr')
    if (!captureActive(latest, capture)) { stopSessionHr(); return }
    const idleMs = Date.now() - (capture.lastReceivedAt || capture.startedAt)
    if (idleMs >= HR_SILENCE_POLL_MS - 500) probeRecentHr(capture)
    armSilencePoll(capture)
  }, HR_SILENCE_POLL_MS)
}

function probeRecentHr(capture) {
  const shared = runtime()
  const nowStart = Date.now()
  if (shared.hrCapture !== capture) return
  if (capture.recentInFlight && nowStart - (capture.recentStartedAt || 0) < 4000) return
  if (typeof health?.getRecentSamples !== 'function') return
  capture.recentInFlight = true
  capture.recentStartedAt = nowStart
  const hrType = capture.hrType
  try {
    health.getRecentSamples({
      dataTypes: [hrType],
      success: (raw) => {
        capture.recentInFlight = false
        if (shared.hrCapture !== capture || shared.closingSid === capture.sid) return
        const latest = loadState('hr')
        if (!captureActive(latest, capture)) { stopSessionHr(); return }
        const sample = extractHeartSample(raw, hrType, 0, true)
        if (!sample) return
        const nowAt = Date.now()
        if (sample.ts > 0 && sample.ts < capture.segmentStartedAt) {
          // 训练开始前的系统近期样本：仅做首屏展示兜底，绝不污染本场 avgHr / 区间 / 热量统计。
          if (!latest.hr?.count && nowAt - sample.ts <= HR_FALLBACK_MAX_AGE_MS) {
            shared.hrFallback = {
              sid: capture.sid,
              segmentStartedAt: capture.segmentStartedAt,
              bpm: Math.round(sample.value),
              sampleTs: sample.ts,
              fetchedAt: nowAt,
            }
          }
          return
        }
        // 训练期间产生的新样本（带严格时间戳去重）：直接纳入本场心率统计。
        if (sample.ts > 0) {
          recordSessionBpm(capture, sample.value, sample.ts)
        } else if (!latest.hr?.count) {
          shared.hrFallback = {
            sid: capture.sid,
            segmentStartedAt: capture.segmentStartedAt,
            bpm: Math.round(sample.value),
            sampleTs: 0,
            fetchedAt: nowAt,
          }
        }
      },
      fail: () => { capture.recentInFlight = false },
    })
  } catch (e) {
    capture.recentInFlight = false
  }
}

function attachHrSubscription(capture) {
  const shared = runtime()
  if (shared.hrCapture !== capture || capture.subActive) return
  capture.subActive = true
  startHr((bpm, sampleTs) => {
    recordSessionBpm(capture, bpm, sampleTs)
  }, code => {
    if (shared.hrCapture !== capture) return
    capture.subActive = false
    try { recordDiagnostic('hr_sensor_error', { code: String(code ?? 'unknown') }) } catch {}
    const delay = HR_RETRY_DELAYS_MS[capture.retryAttempt]
    if (delay != null) {
      capture.retryAttempt += 1
      cancelAppTimeout(capture.retryTimer)
      capture.retryTimer = appTimeout(() => {
        capture.retryTimer = null
        if (shared.hrCapture !== capture || shared.closingSid === capture.sid) return
        const latest = loadState('hr')
        if (!captureActive(latest, capture)) { stopSessionHr(); return }
        attachHrSubscription(capture)
        probeRecentHr(capture)
      }, delay)
      probeRecentHr(capture)
      armSilencePoll(capture)
    } else if (typeof health?.getRecentSamples !== 'function') {
      stopSessionHr()
    } else {
      armSilencePoll(capture)
    }
  }, capture.hrType)
}

// The subscription belongs to the training session, across page bundles and navigation.
export function startSessionHr(options = {}) {
  const shared = runtime()
  if (shared.closingSid) return
  const state = loadState('hr')
  if (!state.active || state.pausedAt || state.closeIntent) { stopSessionHr(); return }
  const segmentStartedAt = state.segmentStartedAt || state.startedAt
  const existing = shared.hrCapture
  if (existing?.sid === state.sid && existing.segmentStartedAt === segmentStartedAt) {
    if (!existing.subActive) attachHrSubscription(existing)
    if (options.poke && Date.now() - (existing.lastReceivedAt || 0) >= HR_POKE_MIN_AGE_MS) {
      probeRecentHr(existing)
    }
    return
  }
  stopSessionHr()
  const hrType = resolveHrType()
  const capture = {
    sid: state.sid,
    segmentStartedAt,
    hrType,
    stop: stopSessionHr,
    persistedAt: null,
    persistedBpm: null,
    timer: null,
    pollTimer: null,
    retryTimer: null,
    subActive: false,
    recentInFlight: false,
    retryAttempt: 0,
    lastSampleTs: 0,
    lastReceivedAt: 0,
    sampleCount: 0,
    startedAt: Date.now(),
    lastFlushStartedAt: Date.now(),
  }
  shared.hrCapture = capture
  attachHrSubscription(capture)
  probeRecentHr(capture)
  armSilencePoll(capture)
}

export function stopSessionHr() {
  const shared = runtime()
  const capture = shared.hrCapture
  if (!capture) return
  // Detach first: flushing must never re-enter stop through session persistence.
  shared.hrCapture = null
  if (shared.hrFallback?.sid === capture.sid) delete shared.hrFallback
  cancelAppTimeout(capture.timer)
  cancelAppTimeout(capture.pollTimer)
  cancelAppTimeout(capture.retryTimer)
  stopHr(capture.hrType)
  return flushHr(capture)
}

export function startHr(onSample, onError = () => {}, hrType = resolveHrType()) {
  try {
    health.subscribeSample({
      dataType: hrType,
      callback: (raw) => {
        const sample = extractHeartSample(raw, hrType, 0, false)
        if (sample) onSample(sample.value, sample.ts)
      },
      fail: (msg, code) => { onError(code); console.log('hr subscribe failed', code) },
    })
  } catch (e) {
    onError('exception')
    console.log('hr subscribe threw', e)
  }
}

export function stopHr(hrType = resolveHrType()) {
  try {
    health.unsubscribeSample({ dataType: hrType })
  } catch (e) { /* 未订阅时忽略 */ }
}

// One crisp linear pulse per committed crown step; 12ms @ priority 3 matches detent feel.
let lastCrownVibrationAt = 0
export function crownTick() {
  const now = Date.now()
  if (now - lastCrownVibrationAt < 80) return
  lastCrownVibrationAt = now
  try {
    vibrator.start({ priority: 3, duration: 12, interval: 80, count: 1,
      fail: (msg, code) => console.log('crown vibration failed', msg, code) })
  } catch (e) { /* Haptics must not block workout input. */ }
}

// 计时坚持动作最后 3 秒倒计时轻震（3-2-1）
export function holdTick() {
  try {
    vibrator.start({ priority: 2, duration: 20, interval: 100, count: 1,
      fail: (msg, code) => console.log('hold vibration failed', msg, code) })
  } catch (e) { /* Haptics must not block workout timer. */ }
}

// 记一组的轻反馈
export function tick() {
  vibrator.vibrate({ mode: 'short' })
}

// 休息结束：连震三下（durations/interval/count 都是毫秒）
export function restOver() {
  vibrator.start({
    priority: 1,
    duration: 400,
    interval: 200,
    count: 3,
    fail: (msg, code) => console.log('vibrate failed', msg, code),
  })
}
