// Records on the set itself (gm-live, 1.4.5): the trophy a set earns the moment it is ticked, the
// same mark on that set in History and on the day's workout, the "how close am I" line before a
// set, and the rep-record table of an exercise's history.
import { isWarmupRow, isSideSet } from './workout-model.js'
import { metricRowsForEntry, workoutAt, bestWeightFor } from './history.js'
import { isAssisted, beatsWeight } from './exercises.js'
import { estimate1RM, oneRmRepsOf, best1RM, weightedEstimate, FORMULAS, DEFAULT_FORMULA, REP_CAP } from './onerm.js'
import { historyAs } from './dumbbells.js'
import { t, tn } from './i18n.js'

export const RECORD_KINDS = ['weight', 'reps', 'e1rm', 'volume']

const EPS = 1e-9
const num = v => Number(v) || 0
const sidesOf = s => (isSideSet(s) ? [s.sides.L, s.sides.R] : [s])

/** Whether the trophies are on (Settings → Workout → Record trophies). On unless switched off. */
export const liveRecordsOn = S => S?.liveRecords !== false
/** Whether a record also sounds (when the app's sounds are on). On unless switched off. */
export const recordSoundOn = S => S?.recordSound !== false
/** Whether the line before a set says how close it is to a record. On unless switched off. */
export const recordHintsOn = S => S?.recordHints !== false

const recordReps = (set, r) => Math.round(oneRmRepsOf(set, r))

function doneSets(entry) {
  const out = []
  for (const row of metricRowsForEntry(entry, 'reps')) {
    for (const s of sidesOf(row)) {
      if (s?.done !== true || !(num(s.r) > 0)) continue
      const r = Math.round(num(s.r))
      out.push({ w: num(s.w), r, rr: recordReps(s, r), rir: s.rir ?? null })
    }
  }
  return out
}

const cache = new WeakMap()

export function recordBaseline(H, exId, { as = 'as', formula = DEFAULT_FORMULA } = {}) {
  const ws = H?.workouts
  if (!Array.isArray(ws) || exId == null) return emptyBaseline(exId)
  let byKey = cache.get(ws)
  if (!byKey) { byKey = new Map(); cache.set(ws, byKey) }
  const key = exId + '|' + as + '|' + formula
  if (byKey.has(key)) return byKey.get(key)
  const view = historyAs(H, exId, as)
  const points = []
  for (const w of view.workouts || []) {
    for (const en of w.entries || []) if (en?.id === exId) points.push(...doneSets(en))
  }
  const assisted = isAssisted(exId)
  const base = {
    exId, assisted,
    any: points.length > 0,
    weight: bestWeightFor(H, exId, as),
    e1rm: assisted ? 0 : (best1RM(H, exId, formula, as)?.est || 0),
    volume: assisted ? 0 : Math.max(0, ...points.map(p => p.w * p.r)),
    points,
  }
  byKey.set(key, base)
  return base
}

const emptyBaseline = exId => ({ exId, assisted: isAssisted(exId), any: false, weight: 0, e1rm: 0, volume: 0, points: [] })

const atOrHarder = (assisted, pw, w) => (assisted ? pw <= w + EPS : pw >= w - EPS)

export function repsRecordAt(base, w) {
  let best = null
  for (const p of base?.points || []) {
    if (!atOrHarder(base.assisted, p.w, num(w))) continue
    if ((p.w > 0) !== (num(w) > 0)) continue
    const r = p.rr ?? p.r
    if (best == null || r > best) best = r
  }
  return best
}

export function recordKindsOf(set, base, formula = DEFAULT_FORMULA) {
  if (!base?.any || !set) return []
  const w = num(set.w), r = Math.round(num(set.r))
  if (!(r > 0)) return []
  const kinds = []
  if (w > 0 && base.weight > 0 && beatsWeight(base.exId, w, base.weight)) kinds.push('weight')
  const rec = repsRecordAt(base, w)
  if (rec != null && recordReps(set, r) > rec) kinds.push('reps')
  if (!base.assisted && w > 0) {
    const est = estimate1RM(w, oneRmRepsOf(set, r), formula, set.rir ?? null)
    if (est != null && base.e1rm > 0 && est > base.e1rm + EPS) kinds.push('e1rm')
    if (base.volume > 0 && w * r > base.volume + EPS) kinds.push('volume')
  }
  return kinds
}

function fold(base, set, formula) {
  const w = num(set.w), r = Math.round(num(set.r))
  if (!(r > 0)) return base
  const est = !base.assisted && w > 0 ? estimate1RM(w, oneRmRepsOf(set, r), formula, set.rir ?? null) : null
  const better = w > 0 && (base.weight <= 0 || (base.assisted ? w < base.weight : w > base.weight))
  return {
    ...base,
    weight: better ? w : base.weight,
    e1rm: est != null && est > base.e1rm ? est : base.e1rm,
    volume: !base.assisted && w * r > base.volume ? w * r : base.volume,
    points: [...base.points, { w, r, rr: recordReps(set, r) }],
  }
}

export function entryRecords(entry, base, formula = DEFAULT_FORMULA) {
  const rows = entry?.sets || []
  const out = rows.map(() => [])
  if (!base?.any) return out
  let running = base
  rows.forEach((row, i) => {
    if (!row || isWarmupRow(row)) return
    const kinds = new Set()
    for (const side of sidesOf(row)) {
      if (side?.done !== true || !(num(side.r) > 0)) continue
      if (row.sec != null && row.r == null) continue
      for (const k of recordKindsOf(side, running, formula)) kinds.add(k)
      running = fold(running, side, formula)
    }
    out[i] = RECORD_KINDS.filter(k => kinds.has(k))
  })
  return out
}

export function savedEntryRecords(S, w, entry, { as = 'as', formula = DEFAULT_FORMULA } = {}) {
  const at = workoutAt(w)
  const before = (S?.workouts || []).filter(x => x && x !== w && (w?.id == null || x.id !== w.id) && workoutAt(x) < at)
  return entryRecords(entry, recordBaseline(beforeView(S, before), entry.id, { as, formula }), formula)
}

const beforeCache = new WeakMap()
function beforeView(S, before) {
  let byLen = beforeCache.get(S.workouts)
  if (!byLen) { byLen = new Map(); beforeCache.set(S.workouts, byLen) }
  const key = before.length + ':' + (before.at(-1)?.id ?? '') + ':' + (before[0]?.id ?? '')
  const hit = byLen.get(key)
  if (hit && hit.S === S) return hit.view
  const view = { ...S, workouts: before }
  byLen.set(key, { S, view })
  return view
}

export function recordHint(set, base, formula = DEFAULT_FORMULA) {
  if (!base?.any || !set) return null
  const w = num(set.w), r = Math.round(num(set.r))
  if (!(r > 0)) return null
  const record = recordKindsOf(set, base, formula)
  const est = !base.assisted && w > 0 ? estimate1RM(w, oneRmRepsOf(set, r), formula, set.rir ?? null) : null
  const pct = est != null && base.e1rm > 0 ? Math.round(est / base.e1rm * 100) : null
  const rec = repsRecordAt(base, w)
  const rr = recordReps(set, r)
  const moreReps = rec != null && rr <= rec ? rec + 1 - rr : null
  if (pct == null && moreReps == null && !record.length) return null
  return { pct, moreReps, record }
}

export function repFactor(r, formula = DEFAULT_FORMULA) {
  const reps = Math.round(num(r))
  if (reps < 1) return null
  if (reps === 1) return 1
  if (formula === 'weighted') return weightedEstimate(1, reps)
  const fn = FORMULAS[formula] || FORMULAS[DEFAULT_FORMULA]
  const f = fn(1, reps)
  return Number.isFinite(f) && f > 0 ? f : null
}

export function repRecordTable(S, exId, { as = 'as', formula = DEFAULT_FORMULA, max = REP_CAP } = {}) {
  const view = historyAs(S, exId, as)
  const assisted = isAssisted(exId)
  const sets = []
  for (const w of view?.workouts || []) {
    for (const en of w.entries || []) {
      if (en?.id !== exId) continue
      for (const s of doneSets(en)) if (s.w > 0) sets.push({ ...s, d: w.d, t: workoutAt(w) })
    }
  }
  if (!sets.length) return []
  const e1rm = assisted ? 0 : (best1RM(S, exId, formula, as)?.est || 0)
  const rows = []
  for (let r = 1; r <= max; r++) {
    let best = null
    for (const s of sets) {
      if (s.rr < r) continue
      const better = !best || (assisted ? s.w < best.w : s.w > best.w) || (s.w === best.w && s.t < best.t)
      if (better) best = s
    }
    const f = e1rm > 0 ? repFactor(r, formula) : null
    const possible = f ? Math.round(e1rm / f * 2) / 2 : null
    rows.push({ r, best: best && { w: best.w, r: best.rr, d: best.d }, possible })
  }
  return rows
}

export function recordHintText(hint) {
  if (!hint) return null
  const parts = []
  if (hint.record.includes('weight')) parts.push(t('Heavier than ever. No pressure.'))
  else if (hint.record.includes('reps')) parts.push(t('These reps would be a record'))
  else if (hint.moreReps != null) parts.push(tn('{0} more rep for a record at this weight', '{0} more reps for a record at this weight', hint.moreReps))
  if (hint.pct != null) parts.push(hint.pct > 100 ? t('Beats your best e1RM') : t('{0}% of your best e1RM', hint.pct))
  return parts.length ? parts.join(' · ') : null
}
