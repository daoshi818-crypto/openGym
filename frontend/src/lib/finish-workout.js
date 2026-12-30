import { workoutCaloriesOf } from './workout-calories.js'
// The persisted boundary for a finished session. Keep this pure so compatibility tests can
// exercise the exact shape the UI writes without mounting React or mutating store state.
import { bestWeightForEntry, bestWeightFor, cleanupSg } from './history.js'
import { hasCompletedWork, isSideSet, isWarmupRow } from './workout-model.js'
import { beatsWeight, betterWeight } from './exercises.js'
import { is1RMRecord } from './onerm.js'
import { entryDbLoad } from './dumbbells.js'
import { elapsedMsOf } from './session-resume.js'

// planSec is live-session bookkeeping: a hold displaced before it finished puts its plan aside so
// the row still knows what it is asking for (Workout.startTimed). A finished session keeps only
// what was logged, so the key never reaches S.workouts — an unfinished row goes back to recording
// its plan, exactly as it did before any of this.
//
// weightOrigin is the same kind of bookkeeping (#209): it marks a load typed by hand so a later
// edit of an earlier set does not cascade over it. Once the session is over there is nothing left
// to cascade, and every load in history is simply the one logged. Kept, it would ride into the
// saved workout, the server copy and every backup as a field nothing reads — on the row and on
// each side of a per-side row, where the side keeps its own.
//
// Rows that carry neither are passed through by reference, so an ordinary session is the shape
// it always was.
function finishedRow(set) {
  if (!set) return set
  const cleaned = Number.isFinite(set.hr) && set.hr > 0 && set.hr <= 300 ? { ...set, hr: Math.round(set.hr) } : set
  const sideMarked = isSideSet(cleaned) && (cleaned.sides.L.weightOrigin != null || cleaned.sides.R.weightOrigin != null)
  if (cleaned.planSec == null && cleaned.weightOrigin == null && !sideMarked) return cleaned
  const { planSec, weightOrigin, ...rest } = cleaned
  if (sideMarked) {
    const side = ({ weightOrigin: _, ...kept }) => kept
    rest.sides = { ...rest.sides, L: side(rest.sides.L), R: side(rest.sides.R) }
  }
  return planSec == null || rest.done ? rest : { ...rest, sec: planSec }
}

// A session left open and finished hours later (the phone went back in the bag, Finish was
// tapped the next morning) used to be stored with that tap as its end: a 50-minute workout
// read as 30 hours in History and Stats. Sets are stamped with `at` when ticked, so the end is
// the last tick of the session's work, and Finish tapped more than FORGOTTEN_GAP_MS after it
// means the session was over. Finishing within the gap keeps the tap, cool-down included.
// Sessions from builds that did not stamp sets keep the old behaviour.
//
// A break longer than the gap in the middle is not the end, though (#1021): 25 minutes on an
// unlogged bike, a long chat, a queue for the rack, and then more sets. That used to cut the
// session at the first break, so a 107-minute workout was saved as 7 minutes. Work after a break
// still counts, unless it is the log being caught up later: a break longer than LONG_BREAK_MS
// (the leftover set ticked at home the next morning), or ticks that came in one burst, seconds
// apart (catching up a few sets in a row after the workout, not sets with rests between them).
// Those stay logged but do not stretch the clock. Time paused on purpose (#976) is never a break.
export const FORGOTTEN_GAP_MS = 20 * 60 * 1000
export const LONG_BREAK_MS = 2 * 60 * 60 * 1000
const BURST_MS = 20 * 1000

// How a paused live workout records its pauses (#976). Upstream these live in
// lib/workout-pause.js; this fork pauses inside views/Workout.jsx (pausedAt while it stands
// paused, pausedMs for the time already paused) and carries no `pauses` list of its own yet, so
// the finish boundary keeps its own copies that read the same data: `pauses` ({ from, to }
// spans) when a build records them, plus the pause still running at `pausedAt`.
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const isPaused = A => !!A && num(A.pausedAt) > 0

/** When a workout finished at `end` stopped: at its pause, if it was paused. */
export const stopAt = (A, end) => (isPaused(A) ? Math.min(end, num(A.pausedAt)) : end)

/** The spans this workout stood paused, up to `now` (a pause still running included). */
export function pauseSpans(A, now = Date.now()) {
  const spans = (Array.isArray(A?.pauses) ? A.pauses : [])
    .filter(p => num(p?.from) > 0 && num(p?.to) > num(p?.from))
    .map(p => ({ from: num(p.from), to: num(p.to) }))
  if (isPaused(A) && now > num(A.pausedAt)) spans.push({ from: num(A.pausedAt), to: now })
  return spans
}

/** How much of the time between `a` and `b` the workout stood paused. */
export function pausedBetween(spans, a, b) {
  let ms = 0
  for (const p of spans || []) ms += Math.max(0, Math.min(b, p.to) - Math.max(a, p.from))
  return ms
}

// How long a ticked row itself took: a cardio row its minutes, a hold its seconds (both sides of
// a per-side hold). A 30-minute treadmill finisher ticked at its end follows the last lift by
// more than the gap without the session being over, so that time is not counted as a break.
function rowLengthMs(set) {
  const n = v => (Number(v) > 0 ? Number(v) : 0)
  if (isSideSet(set)) return (n(set.sides.L?.sec) + n(set.sides.R?.sec)) * 1000
  return n(set.min) * 60000 + n(set.sec) * 1000
}

// A run after a break that is only the log catching up: two or more ticks, each within seconds
// of the one before.
const isBurst = run => run.ticks.length > 1 && run.ticks.every((t, i) => i === 0 || t.at - run.ticks[i - 1].at < BURST_MS)

export function sessionEnd(active, now = Date.now(), gap = FORGOTTEN_GAP_MS) {
  if (active?.segmentStartedAt != null) return now
  const ticks = (active?.entries || [])
    .flatMap(e => e.sets || [])
    .filter(s => hasCompletedWork(s) && Number.isFinite(s.at))
    .map(s => ({ at: s.at, len: rowLengthMs(s) }))
    .sort((a, b) => a.at - b.at)
  if (!ticks.length) return now
  const spans = pauseSpans(active, now)
  const breakMs = (from, to) => to - from - pausedBetween(spans, from, to)
  // A row may have been ticked when it was done or when it was started (a treadmill row ticked,
  // then run for 30 minutes before Finish, QA 10-06), so the session reaches to the later of the
  // two: its tick plus its own length. That reach, not the bare tick, is what the next tick and
  // the Finish tap are measured against, and where a forgotten session ends.
  const runs = []
  for (const t of ticks) {
    const last = runs[runs.length - 1]
    const pause = last ? breakMs(last.reach, t.at - t.len) : 0
    if (!last || pause > gap) runs.push({ ticks: [t], reach: t.at + t.len, breakBefore: pause })
    else { last.ticks.push(t); last.reach = Math.max(last.reach, t.at + t.len) }
  }
  let reach = runs[0].reach
  for (const run of runs.slice(1)) {
    if (run.breakBefore > LONG_BREAK_MS || isBurst(run)) break
    reach = run.reach
  }
  if (breakMs(reach, now) <= gap) return now
  // A resumed pause may have shifted active.start forward by the time paused, so rolling back to
  // wall-clock `reach` must add completed pauses after `reach` (not an active pausedAt, which
  // stopAt handles).
  const completed = pauseSpans({ pauses: active?.pauses }, now)
  const rolled = reach + pausedBetween(completed, reach, now)
  return Math.min(now, Number.isFinite(active?.start) ? Math.max(active.start, rolled) : rolled)
}

// The records a finished session set, one decision for the finish summary, the saved workout's
// `prs` and the live trophy on a set (lib/set-records.js): a load PR is a load that beats every
// load in the history before it (on an assistance machine, less help), read the way this session
// logs a dumbbell weight (lib/dumbbells.js).
export const isWeightPr = (H, exId, w, as = 'as') => beatsWeight(exId, Number(w) || 0, bestWeightFor(H, exId, as))

// `prs`: the exercises whose top load is a PR. `e1prs`: a heavier estimate without a heavier top
// set (same weight, more reps), reported apart so it can't be read as a load PR.
export function sessionPrs(H, entries, { formula } = {}) {
  const prs = []
  const e1prs = []
  ;(entries || []).forEach(e => {
    const loads = (e.sets || []).filter(s => s.done && !isWarmupRow(s)).map(s => s.w).filter(w => w > 0)
    const mx = loads.length ? loads.reduce((a, b) => betterWeight(e.id, a, b)) : 0
    if (isWeightPr(H, e.id, mx, entryDbLoad(e))) prs.push(e.id)
    const rec = formula ? is1RMRecord(H, e.id, e, formula) : is1RMRecord(H, e.id, e)
    if (rec && !prs.includes(e.id)) e1prs.push({ id: e.id, ...rec })
  })
  return { prs, e1prs }
}

export function buildCompletedWorkout(active, { end = Date.now(), prs = [], snapshotFor, nameFor } = {}) {
  const entries = (active?.entries || []).map(entry => {
    const completed = {
      id: entry.id,
      // Only what was logged — the live-session bookkeeping on a row stays behind (finishedRow).
      sets: (entry.sets || []).map(finishedRow),
      topW: bestWeightForEntry(entry) || null,
      target: entry.target || null,
      // Which routine this entry came from, and whether it counts for progression. Written
      // only when set/true, so a single-routine non-excluded session is byte-for-byte the
      // shape it always was. Without this the whitelist drops both at finish.
      ...(entry.rid ? { rid: entry.rid } : {}),
      ...(entry.noProg === true ? { noProg: true } : {}),
      // What the routine asked for when the session was built (session-start.js), next to the
      // target the prescription moved — how the next session tells an edited plan (#275).
      ...(entry.planned ? { planned: entry.planned } : {}),
      // The superset the exercise was done in, so the history can show the pairing. Without it
      // the workout forgot at finish what it had been all session.
      ...(entry.sg ? { sg: entry.sg } : {}),
      // The exercise(s) this one replaced in its slot (lib/active-exercise-swap.js): a swapped-out
      // exercise was replaced, not skipped, so "didn't get to" (lib/leftovers.js) leaves it out.
      ...(Array.isArray(entry.swapFrom) && entry.swapFrom.length ? { swapFrom: entry.swapFrom.map(String) } : {}),
    }
    const snapshot = typeof snapshotFor === 'function' ? snapshotFor(entry) : null
    if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && Object.keys(snapshot).length) {
      completed.muscleSnapshot = { ...snapshot }
    }
    // What you typed about this exercise today, and whether you asked to see it again next
    // time. Written only when there is something to keep, so an untouched entry is byte-for-byte
    // the shape it always was.
    const note = (entry.note || '').trim()
    if (note) {
      completed.note = note
      if (entry.notePin) completed.notePin = true
    }
    return completed
  }).filter(entry => entry.sets.some(hasCompletedWork))
  // An exercise left without a single set drops out above, and its partner is then a superset
  // of one. cleanupSg clears the tag it no longer shares with a neighbour; the entries are this
  // function's own copies, so the running session is left alone.
  cleanupSg(entries)

  const sessionNote = (active?.note || '').trim()
  const planned = [].concat(active?.routineIds ?? (active?.routineId ? [active.routineId] : []))
  // Leftovers from the last session (#985, lib/leftovers.js) ride in with their own routine's
  // `rid` while the session is today's. Their routine leads, and today's routines stay only when
  // something of theirs was logged, so finishing just the leftovers neither credits today's
  // routine nor moves the rotation past it (#1648). Without leftovers nothing changes.
  const logged = new Set(entries.map(e => e.rid).filter(Boolean))
  const carried = [...logged].filter(rid => !planned.includes(rid))
  const routineIds = carried.length ? [...carried, ...planned.filter(rid => logged.has(rid))] : planned
  // The name follows, unless the lifter renamed the session (`customName`, the same flag adding
  // a routine mid-session checks).
  let name = active.name
  if (carried.length && typeof nameFor === 'function' && !active.customName) name = nameFor(routineIds) || name
  // Legacy `w.excludeFromProgression` mirror: kept for older builds and external readers, but
  // it only makes sense when the *whole* session is excluded. Derived from the completed
  // entries, not read from `active` (which no longer carries the flag). A mixed session omits
  // it — that case is new territory only the per-entry `noProg` readers handle.
  const allNoProg = entries.length > 0 && entries.every(e => e.noProg === true)

  const stopped = active.segmentStartedAt != null || active.pausedAt || active.pausedMs
    ? active.start + elapsedMsOf(active, end)
    : stopAt(active, end)
  return {
    id: active.id,
    d: active.d,
    start: active.start,
    // Existing readers use end-start as duration; retain wall-clock completion separately.
    // Finished while paused (#976): it ended at the pause, not while it sat waiting, and never
    // before start.
    end: Number.isFinite(active.start) ? Math.max(active.start, stopped) : stopped,
    ...(active.segmentStartedAt != null || active.pausedAt || active.pausedMs ? {
      durationMs: elapsedMsOf(active, end), finishedAt: end,
    } : {}),
    ...(active.watchSid ? { watchSid: active.watchSid,
      watchSids: [...new Set([...(active.watchSids || []), String(active.start), active.watchSid])] } : {}),
    ...(active.watchTelemetry ? { watchTelemetry: active.watchTelemetry } : {}),
    ...(active.watchSegments ? { watchSegments: active.watchSegments,
      ...(workoutCaloriesOf(active).kcal != null ? { calories: workoutCaloriesOf(active).kcal, calorieSource: 'watch_estimate' } : {}) } : {}),
    routineIds,
    routineId: routineIds[0] ?? null,
    name,
    bw: active.bw,
    entries,
    prs,
    ...(allNoProg ? { excludeFromProgression: true } : {}),
    ...(sessionNote ? { note: sessionNote } : {}),
  }
}
