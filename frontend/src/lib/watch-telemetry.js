const finite = value => {
  if (value == null || value === '' || typeof value === 'boolean') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
const positive = value => { const n = finite(value); return n != null && n > 0 ? n : null }

export function normalizeWatchTelemetry(raw) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const out = {}
    for (const key of ['kcal', 'avgHr', 'maxHr', 'minHr', 'aerobicEffect', 'anaerobicEffect', 'trainingLoad', 'recoveryMinutes', 'fatBurnDuration', 'fatBurnPercent', 'fatBurnEffect', 'duration', 'updatedAt']) {
      const value = finite(raw[key])
      if (value != null) out[key] = value
    }
    if (Array.isArray(raw.hrCurve)) {
      const curve = raw.hrCurve.map(positive).filter(v => v != null).map(Math.round).slice(0, 120)
      if (curve.length) out.hrCurve = curve
    }
    if (raw.hrZones && typeof raw.hrZones === 'object') {
      const bounds = Array.isArray(raw.hrZones.bounds) ? raw.hrZones.bounds.map(finite).filter(v => v != null).slice(0, 5) : []
      const seconds = Array.isArray(raw.hrZones.seconds) ? raw.hrZones.seconds.map(v => { const n = finite(v); return n == null ? null : Math.max(0, n) }).slice(0, 5) : []
      if (bounds.length || seconds.some(v => v != null)) out.hrZones = { bounds, seconds }
    }
    return Object.keys(out).length ? out : null
  } catch { return null }
}

export function interpolateSetHeartRates(workout, telemetry) {
  try {
    const curve = telemetry?.hrCurve
    const start = finite(workout?.start ?? workout?.startedAt)
    const end = finite(workout?.end ?? workout?.endedAt)
    if (!Array.isArray(curve) || !curve.length || start == null || end == null || end <= start) return workout
    const rows = workout?.rows ?? (Array.isArray(workout?.entries) ? workout.entries.map(entry => entry?.sets || []) : workout?.exercises)
    if (Array.isArray(rows)) for (const exercise of rows) {
      const sets = Array.isArray(exercise) ? exercise : exercise?.sets
      if (!Array.isArray(sets)) continue
      for (const set of sets) {
        if (!set || set.done === false || positive(set.hr) != null) continue
        const at = finite(set.at)
        if (at == null) continue
        const ratio = Math.max(0, Math.min(1, (at - start) / (end - start)))
        set.hr = curve[Math.min(curve.length - 1, Math.round(ratio * (curve.length - 1)))]
      }
    }
  } catch {}
  return workout
}

export function applyWatchTelemetryToWorkout(workout, sid, rawReport) {
  try {
    if (!workout || typeof workout !== 'object') return workout
    const telemetry = normalizeWatchTelemetry(rawReport)
    if (!telemetry) return workout
    workout.watchTelemetry = { ...(workout.watchTelemetry || {}), ...telemetry }
    workout.watchSegments ||= {}
    const prior = workout.watchSegments[sid] || {}
    workout.watchSegments[sid] = { ...prior, sid, calories: telemetry.kcal ?? prior.calories,
      avgHr: telemetry.avgHr ?? prior.avgHr, maxHr: telemetry.maxHr ?? prior.maxHr,
      minHr: telemetry.minHr ?? prior.minHr, duration: telemetry.duration ?? prior.duration,
      at: telemetry.updatedAt ?? Date.now(), telemetry }
    interpolateSetHeartRates(workout, telemetry)
    return workout
  } catch { return workout }
}

export function applyWatchReportToState(S, sid, rawReport) {
  try {
    const candidates = [S?.active, ...(Array.isArray(S?.workouts) ? S.workouts : [])].filter(Boolean)
    const workout = candidates.find(w => String(w.watchSid || w.sid || w.start || '') === String(sid) ||
      (Array.isArray(w.watchSids) && w.watchSids.some(id => String(id) === String(sid))) ||
      !!w.watchSegments?.[sid])
    if (!workout) return { matched: false, workoutId: null }
    applyWatchTelemetryToWorkout(workout, sid, rawReport)
    return { matched: true, workoutId: workout.id ?? workout.workoutId ?? workout.watchSid ?? workout.sid ?? null }
  } catch { return { matched: false, workoutId: null } }
}
