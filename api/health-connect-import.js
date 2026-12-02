import { createHash } from 'node:crypto';
import { highestStamp, stampEntry } from './sync-stamps.js';

export const MAX_HEALTH_CONNECT_SESSIONS = 100;
const PACKAGE = /^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/;
const OPEN_GYM = 'ch.duartesantos.opengym';
const MAX_LONG = 9223372036854775807n;
const ownExport = (source, clientId) => source === OPEN_GYM || source.startsWith(OPEN_GYM + '.')
  || clientId?.startsWith('opengym-w-');
const isId = value => typeof value === 'string' && value.length <= 1000 && value.trim().length > 0;
const isTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(value).toJSON()?.slice(0, 10) === value;
const version = value => typeof value === 'string' && /^\d{1,19}$/.test(value) && BigInt(value) <= MAX_LONG;
const optionalText = value => value == null || typeof value === 'string';

function toWorkout(session) {
  if (!session || typeof session !== 'object') return null;
  const { source, nativeId, clientId, clientVersion, modified, day, start, end, type, title, notes } = session;
  if (typeof source !== 'string' || source.length > 255 || !PACKAGE.test(source)
      || !isId(nativeId) || (clientId != null && !isId(clientId)) || !version(clientVersion)
      || !isTime(modified) || !isDay(day) || !isTime(start) || !isTime(end) || end <= start
      || !Number.isInteger(type) || type < 0 || type > 2147483647
      || !optionalText(title) || !optionalText(notes) || ownExport(source, clientId)) return null;

  // Health Connect's client ID is scoped to the writing app and survives changes to the record's
  // platform ID. Apps that omit it can still update their record in place using the platform ID.
  const key = JSON.stringify([source, clientId == null ? 'native' : 'client', clientId ?? nativeId]);
  const id = 'health-connect-' + createHash('sha256').update(key).digest('hex');
  return {
    id, d: day, start, end,
    name: title?.trim().slice(0, 1000) || 'Health Connect workout',
    note: notes?.slice(0, 1000) || '',
    healthConnectImport: { source, nativeId, clientId: clientId ?? null, clientVersion, modified, type },
  };
}

function isNewer(next, previous) {
  // The source version is a Java long, which can exceed JavaScript's safe integer range.
  if (next.clientId != null && version(previous.clientVersion)) {
    const a = BigInt(next.clientVersion), b = BigInt(previous.clientVersion);
    if (a !== b) return a > b;
  }
  return next.modified > previous.modified;
}

export function importHealthConnect(state, sessions, now = Date.now()) {
  const workouts = new Map();
  let skipped = 0;
  for (const session of sessions) {
    const row = toWorkout(session);
    if (!row) { skipped++; continue; }
    const previous = workouts.get(row.id);
    if (!previous || isNewer(row.healthConnectImport, previous.healthConnectImport)) workouts.set(row.id, row);
    if (previous) skipped++;
  }

  const history = Array.isArray(state?.workouts) ? state.workouts.slice() : [];
  const positions = new Map(history.map((row, i) => [row?.id, i]));
  const at = Math.max(now, highestStamp(state) + 1);
  let added = 0, updated = 0;
  for (const row of workouts.values()) {
    const i = positions.get(row.id);
    const previous = history[i];
    if (Number(state?.deleted?.workouts?.[row.id]) > 0
        || (previous && (!previous.healthConnectImport || !isNewer(row.healthConnectImport, previous.healthConnectImport)))) {
      skipped++;
      continue;
    }
    if (previous) {
      history[i] = stampEntry(previous, { ...previous, ...row }, at);
      updated++;
    } else {
      history.push(stampEntry(null, { ...row, entries: [], vol: 0, prs: [] }, at));
      added++;
    }
  }
  if (!added && !updated) return { state, added, updated, skipped };
  history.sort((a, b) => String(a?.d || '').localeCompare(String(b?.d || ''))
    || (Number(a?.start) || 0) - (Number(b?.start) || 0));
  return { state: { ...state, workouts: history, _ts: at }, added, updated, skipped };
}
