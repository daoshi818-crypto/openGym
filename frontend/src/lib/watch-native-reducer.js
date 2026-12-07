import { applyWatchV4Lifecycle } from './watch-v4-state.js'
import { stampWatchRevision } from './watch-revision.js'
import { finishWorkoutData } from './watch-finish-data.js'
import { stampChange } from './sync-merge.js'
import { registerCustom } from './exercises.js'

// Bundled for the Java-owned interpreter. This is the same business reducer used by
// the WebView; the SDK receive thread runs it before acknowledging the request.
export function commitWatchEvent(before, event, now, owner, id) {
  const S = JSON.parse(JSON.stringify(before))
  registerCustom(S.customEx || [])
  const effects = applyWatchV4Lifecycle({
    getState: () => S,
    update: mutate => mutate(S),
    finish: at => finishWorkoutData(S, at, now),
  }, event, now)
  if (JSON.stringify(S) === JSON.stringify(before)) return null
  stampWatchRevision(before, S, event.sourceInstallationId || event.installationId || 'watch', event.eventId)
  S._ts = stampChange(before, S, Math.max(now, (before._ts || 0) + 1))
  // Retain the delivery cursor on the same AtomicFile as the business result.
  S._watchNative = { id, owner, sid: event.sid }
  return { state: S, effects }
}

// The engine invokes only this fixed entry point. Incoming JSON is data, never script.
export function reduce(state, event, now, owner, id) {
  return JSON.stringify(commitWatchEvent(JSON.parse(state), JSON.parse(event), now, owner, id))
}
