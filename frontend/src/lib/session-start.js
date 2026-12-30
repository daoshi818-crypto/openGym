// How a session's exercise entries are built from a routine. Shared by the live start and by
// "log a past workout", which is the same screen pointed at another day — both must walk up
// to identical entries, or the two paths drift apart the first time a prescription rule changes.
// Imports both history.js and progression.js (which itself imports history.js); nothing in
// either imports this file, so there is no cycle.
import { buildSets, applyIntensifierPlan, modeOf, barFloor, lastEntryFor, insertWarmupRow } from './history.js'
import { isWarmupRow, isSideSet, syncSideAggregate } from './workout-model.js'
import { nextPrescription, applyPrescription, defaultIncrement, weightIncrement, plannedOf } from './progression.js'
import { dropGrid } from './plates.js'
import { backoffStepOf, applyBackoff, backoffPctOf, backoffRepsOf, applyBackoffReps } from './backoff.js'
import { isTmPolicy } from './training-max.js'
import { dbLoadFor, historyAs, ownedWeightsFor, withMeaning } from './dumbbells.js'
import { isAssisted } from './exercises.js'
import { sessionHistory } from './backfill.js'
import { warmupSource, warmupModeOf, withWarmupBlock } from './warmup-ramp.js'
import { exConverted, exView, viewTarget, storedTarget, storedRow } from './ex-unit.js'

/**
 * Where a planned session's reps come from (Settings → During a workout). 'plan', the default:
 * the routine's own sets × reps, with history and the progression policy deciding the weight —
 * and a policy that moves reps (double progression, bodyweight, a timed hold) still moving them
 * from there. 'last': the reps you logged last time, the way every planned session opened before
 * this setting existed. A profile saved before it, or one that never chose, reads as 'plan'.
 */
export const startsFromLast = st => st?.startFrom === 'last'

/**
 * One carried warm-up row: the load and reps (or duration) the last session logged, reset for
 * the new one. Nothing else survives — not done, not effort, not the tick time, not drops or
 * bursts. A per-side row keeps each side's own numbers and resyncs its aggregate. `edited`
 * stays, so a warm-up you set by hand is carried again next time.
 */
const carriedWarmupRow = (row, mode) => {
  if (isSideSet(row)) {
    const side = s => ({ w: Number(s?.w) || 0, r: Number(s?.r) || 0, done: false })
    return syncSideAggregate({ phase: 'warmup', warmup: true, edited: true, sides: { L: side(row.sides.L), R: side(row.sides.R) } })
  }
  if (mode === 'time') return { sec: row.sec, w: Number(row.w) || 0, done: false, phase: 'warmup', warmup: true, edited: true }
  return { w: Number(row.w) || 0, r: Number(row.r) || 0, done: false, phase: 'warmup', warmup: true, edited: true }
}

/**
 * Puts a carried warm-up block in front of the finished work rows. Only the rows you set by hand
 * (`edited`, lib/workout-model.js markWarmupEdited) keep last time's numbers; an automatic rung in
 * the block is built again with insertWarmupRow, so it still ramps toward today's work weight
 * instead of freezing at the one it was made for. The block's length is last time's.
 */
function withCarriedWarmups(rows, carry, mode, cfg, step, floor) {
  let out = rows
  for (const row of carry) {
    if (!row.edited) { out = insertWarmupRow(out, mode, cfg, step, floor); continue }
    const at = out.findIndex(x => !isWarmupRow(x))
    out = at === -1 ? [...out, carriedWarmupRow(row, mode)] : [...out.slice(0, at), carriedWarmupRow(row, mode), ...out.slice(at)]
  }
  return out
}

/**
 * The warm-up block "Your last session" carries into a planned build (#525), or null when
 * there is nothing to carry — no last entry, no warm-up rows in it, or rows that no longer fit
 * the exercise's mode (a rep count for an exercise that is timed now, or none for one that is
 * reps now). Null means the ramp is built from the routine's `warmupSets` exactly as before.
 * A block with no row set by hand is an automatic ramp, so that is null too: carrying it would
 * freeze the first session's 50/75% rungs while the work weight climbs, and the routine's own
 * warm-up count would stop mattering. Rows from before the `edited` mark read as automatic.
 */
function carriedWarmups(st, cfg, routine, noProg) {
  if (!startsFromLast(st) || noProg || cfg.intensifier?.type === 'restpause') return null
  // A slot that chose its warm-ups (auto, its own saved rows, none) keeps that choice: today's
  // tweaks are today's, and the saved block is not overwritten by them (#525).
  if (warmupModeOf(cfg)) return null
  const mode = modeOf(cfg)
  // Cardio has no carried warm-up block. A rep exercise with progression off still carries
  // marked warm-ups when it starts its work rows from the last session.
  if (mode === 'cardio') return null
  const rows = lastEntryFor(st, cfg.id, routine?.id)?.warmups || []
  if (!rows.some(row => row.edited)) return null
  const fits = row => (mode === 'time' ? row.sec > 0 : isSideSet(row) || row.r > 0)
  return rows.every(fits) ? rows : null
}

/**
 * One planned exercise, built the way a session builds it: the prescription, the rows it opens
 * with and the target it is judged against. The session start, a mid-session edit of the
 * exercise, and an exercise added to or swapped into a planned session all build through here,
 * so an entry cannot come out differently depending on where it was made. `routine` is the one
 * the exercise is planned in: its own history comes first (#216) and its policy applies.
 * `noProg` builds the routine's own numbers with no prescription, as an excluded routine does.
 */
export function buildPlannedEntry(stored, cfg, routine, opts) {
  return inExUnit(stored, cfg, (st, c) => planEntry(st, c, routine, opts))
}

function planEntry(stored, cfg, routine, { noProg = false } = {}) {
  // What a dumbbell weight means for this exercise today (lib/dumbbells.js): the history it
  // progresses from is read in that meaning, so a switch from "40 total" to per bell opens at
  // 20, not at 40 a hand. Only a switch between the two explicit meanings converts anything.
  const meaning = dbLoadFor(stored, cfg)
  const st = historyAs(stored, cfg.id, meaning)
  const plan = noProg ? { policy: 'off', kind: 'off' } : nextPrescription(st, cfg, routine)
  const tmRule = isTmPolicy(plan.policy) && plan.tm > 0
  const rowCfg = tmRule && plan.sets > 0 ? { ...cfg, sets: plan.sets } : cfg
  const step = modeOf(cfg) === 'reps' ? weightIncrement(cfg, st.unit) : defaultIncrement(cfg.id, st.unit)
  const planReps = !startsFromLast(st)
  const fromLast = plan.kind === 'off' && !noProg && startsFromLast(st)
  const ramp = (modeOf(cfg) === 'reps' && ownedWeightsFor(st, cfg)) || step
  const backoffStep = !tmRule && modeOf(cfg) === 'reps' && backoffStepOf(cfg, st.unit) ? step : 0
  const backoffPct = backoffStep ? backoffPctOf(cfg) : 0
  const backoffReps = backoffPct && !Array.isArray(plan.rowReps) ? backoffRepsOf(cfg) : 0
  const warmCarry = carriedWarmups(st, cfg, routine, noProg)
  const block = !warmCarry && ['auto', 'own'].includes(warmupSource(st, cfg).kind)
  const built = applyPrescription(buildSets(st, warmCarry || block ? { ...rowCfg, warmupSets: 0 } : rowCfg, { step: ramp, rid: routine?.id, useTarget: plan.kind === 'off' && !fromLast, planReps }), plan, ramp, barFloor(st, cfg.id), isAssisted(cfg))
  const stepped = withAmrap(backoffStep ? applyBackoff(built, backoffStep, backoffPct, backoffPct ? dropGrid(st, cfg) : null) : built, plan.rowAmrap)
  const rows = backoffReps ? applyBackoffReps(stepped, backoffReps) : stepped
  const shaped = applyIntensifierPlan(rows, cfg, dropGrid(st, cfg))
  const sets = warmCarry ? withCarriedWarmups(shaped, warmCarry, modeOf(cfg), cfg, ramp, barFloor(st, cfg.id))
    : block ? withWarmupBlock(st, cfg, shaped, { grid: dropGrid(st, cfg), floor: barFloor(st, cfg.id), unit: st.unit })
      : shaped
  const target = { ...cfg }
  if (meaning !== 'as') target.dbLoad = meaning
  if (plan.weight != null) target.weight = plan.weight
  if (plan.reps != null) target.reps = plan.reps
  if (plan.sec != null) target.sec = plan.sec
  if (plan.sets != null) target.sets = plan.sets
  if (Array.isArray(plan.rowReps)) target.rowReps = plan.rowReps
  else if (backoffReps) target.rowReps = rows.filter(s => !isWarmupRow(s)).map(s => Number(s.r) || 0)
  else delete target.rowReps
  if (backoffStep && !backoffPct) target.backoffStep = backoffStep
  else delete target.backoffStep
  if (backoffPct) target.backoffPct = backoffPct
  if (tmRule) { target.tm = plan.tm; target.tmU = st.unit === 'lb' ? 'lb' : 'kg' } else { delete target.tm; delete target.tmU }
  if (tmRule && Number.isInteger(plan.wk)) target.wk = plan.wk
  else delete target.wk
  if (tmRule && (plan.ph === 'acc' || plan.ph === 'int')) target.ph = plan.ph
  else delete target.ph
  if ((tmRule && Array.isArray(plan.rowWeights)) || backoffPct) target.rowWeights = rows.filter(s => !isWarmupRow(s)).map(s => Number(s.w) || 0)
  else delete target.rowWeights
  if (Number.isInteger(plan.dup)) target.dup = plan.dup
  else delete target.dup
  if (plan.rest > 0 && !target.restOff) target.restSec = plan.rest
  const carried = !planReps && (plan.kind !== 'off' || fromLast) && plan.reps == null && modeOf(cfg) === 'reps'
    && stepped.some(s => !isWarmupRow(s) && s.r !== cfg.reps)
  return { target, plan, sets, planned: plannedOf(cfg), ...(carried ? { carried: true } : {}) }
}

// An exercise with a weight unit of its own (#657, lib/ex-unit.js) is built in that unit: on the
// state as it sees it, so the progression's step, the warm-up ramp, and the plates land on that
// unit's grid. What comes out is stored back in the profile's unit, the numbers of the config it
// was built from kept as they were.
function inExUnit(stored, cfg, build) {
  const id = cfg?.id
  if (!exConverted(stored, id)) return build(stored, cfg)
  const out = build(exView(stored, id), viewTarget(stored, id, cfg))
  return {
    ...out,
    target: storedTarget(stored, id, out.target, cfg),
    ...(out.planned ? { planned: storedTarget(stored, id, out.planned, plannedOf(cfg)) } : {}),
    sets: (out.sets || []).map(s => storedRow(stored, id, s)),
  }
}

function withAmrap(rows, amrap) {
  if (!Array.isArray(amrap) || !amrap.some(Boolean)) return rows
  let k = -1
  return rows.map(s => {
    if (isWarmupRow(s)) return s
    k++
    return amrap[k] && !s.done ? { ...s, failure: true } : s
  })
}

/**
 * What an exercise's settings sheet opens with in a running session: the entry's target with the
 * sets and reps (the range, the seconds) its routine planned put back in place of today's.
 *
 * The sheet edits the plan. Today's target is the prescription, and a double-progression aim, a
 * bodyweight climb or a set the rep ceiling added has moved it off the plan. Opened at those
 * numbers, a save that changed nothing stamped them as the plan, and the next build read that as
 * an edit: "Plan changed", the raise undone within the session, the climb started again the next
 * time (#275). The weight stays today's, the one on the bar. An entry built before plans were
 * stamped has only its target.
 */
export function plannedConfigOf(entry) {
  const out = { ...(entry?.target || {}) }
  const planned = entry?.planned
  if (!planned) return out
  for (const key of ['sets', 'reps', 'repsMin', 'sec']) {
    if (planned[key] != null) out[key] = planned[key]
    // A plan with no range has no bottom to keep.
    else if (key === 'repsMin') delete out.repsMin
  }
  const stamped = out.wk != null || out.ph != null
  if (planned.tm != null) {
    out.tm = planned.tm
    if (planned.tmU) out.tmU = planned.tmU
    else delete out.tmU
  } else if (stamped) { delete out.tm; delete out.tmU }
  delete out.wk
  delete out.ph
  delete out.rowWeights
  return out
}

/**
 * Whether an entry is rebuilt the way an excluded routine builds its exercises: at the routine's
 * own numbers, with no prescription (buildPlannedEntry's `noProg`).
 *
 * `entry.noProg` comes from two places. A deload or rehab routine freezes it onto every exercise
 * it starts, and those are built without a prescription. An exercise's ⋯ menu sets it by hand for
 * one session, and that only stops the session from counting: its rows stay at the prescription.
 * Read as the first kind, a hand-set flag made a rebuild (Progression settings saved, a swap) drop
 * today's 102.5 to the routine's own 60, and its Undo then let those 60 count as progress. So only
 * an entry whose routine is itself kept out is built that way.
 */
export const builtOutOfProgression = (entry, routine) => entry?.noProg === true && routine?.excludeFromProgression === true

/**
 * An exercise added to or swapped into a running session, beside `slot`: a planned slot builds
 * it the way its routine would; freestyle reproduces what you did last time (the config sheet
 * can set sets/reps first). Read from before the session's day when it is logged into the past.
 */
export function buildSessionEntry(st, id, cfg, routine, slot) {
  const full = { ...cfg, id }
  const past = sessionHistory(st)
  if (routine) return buildPlannedEntry(past, full, routine, { noProg: builtOutOfProgression(slot, routine) })
  return inExUnit(st, full, v => freestyleEntry(v, id, viewTarget(st, id, cfg)))
}

function freestyleEntry(st, id, cfg) {
  const full = { ...cfg, id }
  const past = sessionHistory(st)
  // Freestyle stamps the meaning of a dumbbell weight and reads last time in it, the way
  // buildPlannedEntry does for a planned exercise (lib/dumbbells.js).
  const step = modeOf(full) === 'reps' ? (ownedWeightsFor(past, full) || weightIncrement(full, past.unit)) : defaultIncrement(id, past.unit)
  const block = ['auto', 'own'].includes(warmupSource(past, full).kind)
  const rows = applyIntensifierPlan(buildSets(historyAs(past, id, dbLoadFor(past, full)), block ? { ...full, warmupSets: 0 } : full, { step, preferLast: true }), full, dropGrid(past, full))
  const sets = block ? withWarmupBlock(past, full, rows, { grid: dropGrid(past, full), floor: barFloor(past, id), unit: past.unit }) : rows
  return { target: withMeaning(st, cfg, id), plan: null, sets }
}

// Returns a bare array of session entries. "Excluded from progression" is per-entry now
// (`entry.noProg`, written only when true) rather than a wrapper flag — a rehab routine merged
// into real work must exclude only its own exercises. The merge helper (lib/session-merge.js)
// stamps `entry.rid`, so the single-routine and combined paths share this builder unchanged; it
// only reads the routine's id, to start each exercise from that routine's own history (#216).
export function buildSessionEntries(st, r) {
  // The prescription is applied as the session is built, so you walk up to the bar with the
  // right weight already on the screen instead of being told about it afterwards.
  const noProg = r?.excludeFromProgression === true
  return (r ? r.ex : []).map(cfg => {
    const built = buildPlannedEntry(st, cfg, r, { noProg })
    return { id: cfg.id, sg: cfg.sg, ...built, ...(noProg ? { noProg: true } : {}) }
  })
}
