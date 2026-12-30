import { EXIDX, isCustomEx, beatsWeight } from './exercises.js'
import { bestWeightForEntry, workoutVolume } from './history.js'
import { exerciseMuscleSnapshot } from './muscles.js'
import { sessionPrs, buildCompletedWorkout, sessionEnd } from './finish-workout.js'
import { deriveSessionName } from './session-merge.js'
import { backfillEnd, completeBackfill } from './backfill.js'
import { saveResumedWorkout } from './session-resume.js'
import { rebuildPrHistory } from './workout-date.js'
import { stampWorkout } from './sync-merge.js'
import { refillAfter } from './rotation.js'

// Data-only finish shared by the UI and the native V4 reducer. No navigation, sound,
// bridge invocation or backup side effects are allowed within a native transaction.
export function finishWorkoutData(s, endedAt, now = Date.now()) {
  const A = s.active
  if (!A) return null
  const past = !!A.backfill
  const clockEnd = Number.isFinite(endedAt)
    ? Math.max(A.segmentStartedAt || A.start, Math.min(now, endedAt)) : now
  const { prs, e1prs } = past ? { prs: [], e1prs: [] } : sessionPrs(s, A.entries)
  const w = buildCompletedWorkout(A, {
    end: past ? backfillEnd(A) : sessionEnd(A, clockEnd),
    prs,
    snapshotFor: e => isCustomEx(EXIDX[e.id]) ? exerciseMuscleSnapshot(EXIDX[e.id]) : null,
    nameFor: ids => deriveSessionName(ids.map(id => (s.routines || []).find(r => r && r.id === id)?.name).filter(Boolean)),
  })
  w.vol = workoutVolume(w)
  let shown = w
  if (past) {
    stampWorkout(w, now)
    const replaced = A.backfill.replaceId ? s.workouts.find(x => x.id === A.backfill.replaceId) : null
    const touched = [...new Set([...(replaced?.entries || []), ...w.entries].map(e => e?.id).filter(id => id != null))]
    s.workouts = rebuildPrHistory(completeBackfill(s.workouts, A, w, now), touched, w)
    shown = s.workouts.find(x => x === w || (w.id != null && x.id === w.id)) || w
    prs.push(...[...(shown.prs || [])])
  } else {
    s.exWeights ||= {}
    w.entries.forEach(e => {
      const mx = bestWeightForEntry(e)
      if (mx > 0 && beatsWeight(e.id, mx, s.exWeights[e.id]?.w || 0)) s.exWeights[e.id] = { w: mx, d: w.d }
    })
    if (A.resumeWorkoutId != null) {
      shown = saveResumedWorkout(s, A, w)
      s.workouts = rebuildPrHistory(s.workouts, [...new Set(shown.entries.map(e => e.id))], shown)
      shown = s.workouts.find(x => x.id === A.resumeWorkoutId)
      stampWorkout(shown, now)
    } else s.workouts.push(w)
  }
  s.active = null
  if (A.resumeWorkoutId == null) refillAfter(s, w, undefined, now)
  return { shown, prs, e1prs }
}
