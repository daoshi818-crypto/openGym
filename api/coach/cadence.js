import { hasCoachConsent } from './core/consent.js';
/* Scheduled reviews (Epic E).
 *
 * A separate tick from the workout reminder's, because the two want different things: the
 * reminder has to land on the minute someone chose, this only has to happen on the right
 * evening. Sixty seconds is plenty, and it keeps a loop that reads every user's state file
 * off the ten-second path.
 *
 * Skips are silent and logged, never pushed (FR-36/E4). Somebody whose provider is down, or
 * who trained nothing this week, should hear nothing at all — a notification that exists to
 * report the absence of news is how people turn notifications off.
 */
import * as jobs from './jobs.js';
import * as cfgStore from './config.js';
import { isDue } from './core/due.js';

// Re-exported so nothing that reached it through this module has to move.
export { isDue };

/* What a failed review means for the next scheduled one (B9, idea from #983 by @radu781). A failure
 * another try cannot fix (a refused key, no runtime, the provider saying no, a payload too big for
 * it, a schema it cannot take) counts as this round's review: tried again every minute, it was
 * queued, failed and spent the day's cap before the real slot, and nothing ever reached the
 * provider. A passing one (no network, a timeout, a restart) is tried again, but not before
 * RETRY_AFTER_MS. Kept here rather than in core/due.js because this file may only depend on the
 * same public surface the phone shares (core/due.js is shared, cadence.js is the server tick). */
export const FINAL_FAILURES = new Set(['auth', 'quota', 'missing', 'provider', 'unprivileged', 'schema', 'toolarge', 'unusable']);
export const RETRY_AFTER_MS = 15 * 60000;

/** When the last review that settles this round ran: answered, or failed for good. */
export function reviewedAtOf(history) {
  let at = 0;
  for (const h of history || []) {
    if (h?.kind !== 'review') continue;
    const settled = h.outcome === 'ready' || h.outcome === 'nochange' || (h.outcome === 'failed' && FINAL_FAILURES.has(h.errorClass));
    if (settled) at = Math.max(at, Number(h.at) || 0);
  }
  return at;
}

/** Whether a scheduled review that just failed for a passing reason is still waiting its turn. */
export function retryWaiting(history, now = Date.now()) {
  const last = [...(history || [])].reverse().find(h => h?.kind === 'review' && h.trigger === 'scheduled');
  return !!last && last.outcome === 'failed' && !FINAL_FAILURES.has(last.errorClass) && now - (Number(last.at) || 0) < RETRY_AFTER_MS;
}


const TICK_MS = 60000;

/**
 * @param {object} deps  { users(): [{id}], userNow(tz): {date,hhmm,weekday} }
 */
export function startCadence(deps) {
  const timer = setInterval(() => {
    if (!cfgStore.isEnabled() || !cfgStore.isConnected()) return;
    for (const user of deps.users()) {
      try {
        const S = jobs.readState(user.id);
        const coach = S?.coach;
        if (S?.modules?.coach === false || !hasCoachConsent(S)) continue;         // consent revoked ⇒ cadence stops
        // A job still running, or a proposal nobody has answered, is not a reason for another:
        // a second review would only replace the first unread. status() also retires an
        // expired proposal, which a phone that stays closed never polls for.
        const st = jobs.status(user.id);
        if (st.job || st.pending) continue;
        // Reviewed means the model read those workouts and answered — with a proposal, with
        // "nothing to change", or with an answer that failed validation and was paid for all the
        // same. A call that never reached it (timeout, no runtime, consent, switched off) is retried.
        // A failure no retry fixes (a refused key, no runtime) counts too, or the tick queued it
        // again every minute and spent the day's cap on it (#983).
        const history = jobs.readUser(user.id).history;
        const reviewedAt = reviewedAtOf(history);
        if (retryWaiting(history)) continue;
        const tz = coach.cadence?.weekly ? (S.reminder?.tz || 'UTC') : null;
        const now = tz ? deps.userNow(tz) : null;
        if (!isDue(coach, S, now, reviewedAt, tz)) continue;
        jobs.enqueue(user.id, { kind: 'review', trigger: 'scheduled' });
        console.log('coach: scheduled review queued for', user.id);
      } catch (e) {
        // Caps, an in-flight job, a provider that just went down: all ordinary, all silent.
        if (!(e instanceof jobs.CoachError)) console.error('coach cadence', user.id, e);
      }
    }
  }, TICK_MS);
  timer.unref();
  return timer;
}
