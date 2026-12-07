import { watchSnapshotOf, watchWorkoutDTOOf } from './watch-workout.js'
import { splitWire, wireHash } from '../../../watch-app/src/lib/sync-wire.js'
import { applyWatchV4Lifecycle, isWatchV4LifecycleEvent } from './watch-v4-state.js'
import { stampWatchRevision } from './watch-revision.js'
import { finishWorkoutData } from './watch-finish-data.js'
import { stampChange } from './sync-merge.js'
import { registerCustom } from './exercises.js'

// Bundled for the Java-owned interpreter. This is the same business reducer used by
// the WebView; the SDK receive thread runs it before acknowledging the request.
export function commitWatchEvent(before, event, now, owner, id) {
  if (!isWatchV4LifecycleEvent(event) || event.t === 'STATE_SNAPSHOT' || typeof event.eventId !== 'string' ||
      !event.eventId || event.eventId.length > 256 || typeof event.sid !== 'string' || !event.sid) return null
  const S = JSON.parse(JSON.stringify(before))
  registerCustom(S.customEx || [])
  if (S.watchClosed?.[event.sid]?.eventId === event.eventId ||
      ((S.active?.watchSid || String(S.active?.start || '')) === event.sid && S.active.watchEvents?.includes(event.eventId))) {
    return { status: 'committed' }
  }
  const effects = applyWatchV4Lifecycle({
    getState: () => S,
    update: mutate => mutate(S),
    finish: at => finishWorkoutData(S, at, now),
  }, event, now)
  if (JSON.stringify(S) === JSON.stringify(before)) return { status: 'ignored' }
  stampWatchRevision(before, S, event.sourceInstallationId || event.installationId || 'watch', event.eventId)
  S._ts = stampChange(before, S, Math.max(now, (before._ts || 0) + 1))
  // Retain the delivery cursor on the same AtomicFile as the business result.
  S._watchNative = { id, owner, sid: event.sid }
  return { status: 'committed', state: S, effects }
}

// The engine invokes only this fixed entry point. Incoming JSON is data, never script.
export function reduce(state, event, now, owner, id) {
  return JSON.stringify(commitWatchEvent(JSON.parse(state), JSON.parse(event), now, owner, id))
}

// The Android receiver also answers a selected watch that starts a link while
// the WebView is suspended. Only the authoritative phone document is projected.
export function syncFrames(state, snapshot, now) {
  const S = JSON.parse(state)
  const { wireHash: hash, sourceInstallationId, ...remote } = JSON.parse(snapshot)
  if (remote.protocolVersion !== 4 || wireHash(remote) !== hash || typeof remote.active !== 'boolean') return '[]'
  if (S.active?.watchStarted || S.active?.editingWorkoutId) return '[]'
  const rest = S.watchRest
  const timer = rest && { ...rest, total: rest.totalSec, left: rest.leftSec }
  registerCustom(S.customEx || [])
  const phone = watchSnapshotOf(S, timer, now)
  if (!phone || (remote.active && remote.sid !== phone.sid)) return '[]'
  const start = !remote.active && remote.terminal?.sid !== phone.sid
  const dto = watchWorkoutDTOOf({ ...phone, name: phone.workout }, phone.sid, remote.requestId)
  if (!dto) return '[]'
  return JSON.stringify(splitWire({ ...dto, t: start ? 'START_SESSION' : 'SYNC_STATE', exIdx: phone.exIdx, setIdx: phone.setIdx,
    focusAt: phone.focusAt, startedAt: phone.startedAt, segmentStartedAt: phone.segmentStartedAt,
    pausedAt: phone.pausedAt, pausedMs: phone.pausedMs, pauseVersion: phone.pauseVersion, rest: phone.rest },
  (start ? 'start:' : 'syncv4:') + remote.requestId))
}
