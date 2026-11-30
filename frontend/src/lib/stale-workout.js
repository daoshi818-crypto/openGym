import { elapsedMsOf, watchSidOf } from './session-resume.js'
import { isSideSet, isWarmupRow } from './workout-model.js'

export const STALE_IDLE_MS = 4 * 60 * 60 * 1000
export const STALE_OVERNIGHT_MS = 2 * 60 * 60 * 1000
export const INFERRED_FINISH_BUFFER_MS = 2 * 60 * 1000

function localDateKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function rowCompletedAt(row) {
  if (!row || typeof row !== 'object') return 0
  if (isSideSet(row)) {
    const l = row.sides?.L?.done ? Number(row.sides.L.at) || 0 : 0
    const r = row.sides?.R?.done ? Number(row.sides.R.at) || 0 : 0
    return Math.max(l, r)
  }
  return row.done ? Number(row.at) || 0 : 0
}

function rowDone(row) {
  if (!row || typeof row !== 'object') return false
  if (isSideSet(row)) return !!(row.sides?.L?.done || row.sides?.R?.done)
  return !!row.done
}

/**
 * Inspect an active phone workout on app start / foreground resume.
 * Returns null if fresh, or a recovery descriptor:
 * - action: 'auto_discard' when stale with 0 completed sets
 * - action: 'prompt_save' when stale with >= 1 completed sets (with inferred real end time)
 */
export function analyzeStaleWorkout(active, now = Date.now()) {
  if (!active || active.editingWorkoutId || active.backfill) return null
  const startedAt = Number(active.segmentStartedAt || active.start) || 0
  if (!startedAt || now <= startedAt) return null

  let doneSets = 0
  let totalSets = 0
  let lastSetAt = 0
  for (const entry of active.entries || []) {
    for (const row of entry?.sets || []) {
      if (isWarmupRow(row)) continue
      totalSets++
      if (rowDone(row)) {
        doneSets++
        const at = rowCompletedAt(row)
        if (at > lastSetAt) lastSetAt = at
      }
    }
  }

  const lastActivityAt = Math.max(startedAt, lastSetAt)
  const idleMs = Math.max(0, now - lastActivityAt)
  const crossedDay = localDateKey(lastActivityAt) !== localDateKey(now)
  const isStale = idleMs >= STALE_IDLE_MS || (crossedDay && idleMs >= STALE_OVERNIGHT_MS)
  if (!isStale) return null

  const rawEnd = lastSetAt > 0
    ? Math.max(startedAt + 60_000, lastSetAt + INFERRED_FINISH_BUFFER_MS)
    : startedAt + 60_000
  const inferredEnd = Math.min(now, rawEnd)
  const inferredDurationMin = Math.max(1, Math.round(elapsedMsOf({ ...active, pausedAt: 0 }, inferredEnd) / 60_000))
  const elapsedHours = Math.max(1, Math.round(elapsedMsOf({ ...active, pausedAt: 0 }, now) / 3_600_000))

  return {
    sid: watchSidOf(active),
    name: active.name || '',
    doneSets,
    totalSets,
    startedAt,
    lastActivityAt,
    idleMs,
    crossedDay,
    inferredEnd,
    inferredDurationMin,
    elapsedHours,
    action: doneSets === 0 ? 'auto_discard' : 'prompt_save',
  }
}
