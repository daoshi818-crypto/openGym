import { expect, it } from 'vitest'
import { mergeNativeWatch } from './watch-native-merge.js'
import { commitWatchEvent } from './watch-native-reducer.js'

const base = {
  _ts: 1, unit: 'kg', workouts: [], accent: '#a3e635',
  active: { id: 'w1', start: 1000, d: '2026-12-01', name: 'Push', watchSid: 's1', watchSessionGeneration: 1,
    entries: [{ id: 'bench', entryInstanceId: 'entry1', sets: [{ setId: 'r1', w: 40, r: '8', done: false }] }] },
}
const event = {
  t: 'set', protocolVersion: 4, phoneLed: true, phoneSessionGeneration: 1, linkEpoch: 'first',
  installationId: 'watch1', sid: 's1', eventId: 'watch-event', entryInstanceId: 'entry1', setId: 'r1',
  weight: 42, reps: '9', rev: 1, at: 1500,
}
const merge = (local, saved) => mergeNativeWatch(local, {
  ...saved,
  _watchNativeBase: Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(saved)])]
    .filter(key => key !== '_watchNative' && key !== '_ts' && JSON.stringify(base[key]) !== JSON.stringify(saved[key]))
    .map(key => [key, { present: key in base, value: base[key] }])),
})

it('preserves a concurrent phone edit while taking committed watch rows and event IDs', () => {
  const saved = commitWatchEvent(base, event, 2000, 'local', 'write1').state
  const local = structuredClone(base)
  local.accent = '#9b111e'
  local.active.entries[0].sets.push({ setId: 'phone-add', w: 45, r: '7', done: false })
  expect(merge(local, saved)).toMatchObject({
    accent: '#9b111e',
    active: { watchEvents: [event.eventId], entries: [{ sets: [
      expect.objectContaining({ setId: 'r1', w: 42, r: '9', done: true }),
      expect.objectContaining({ setId: 'phone-add', w: 45, done: false }),
    ] }] },
  })
})

it('keeps the finish effects alongside independent local changes and does not duplicate the workout', () => {
  const first = commitWatchEvent(base, event, 2000, 'local', 'write1').state
  const closed = { ...event, t: 'session_close', eventId: 'close1', rev: 2, disposition: 'saved', closedAt: 3000, calories: 83,
    completedSets: [{ setId: 'r1', w: 200, r: '20' }] }
  const saved = commitWatchEvent(first, closed, 3000, 'local', 'write2').state
  const local = { ...base, active: null, workouts: [{ id: 'other', start: 200 }, { id: 'conflict', start: 1000, watchSid: 's1' }] }
  const taken = merge(local, saved)
  expect(taken.active).toBeNull()
  expect(taken.workouts.map(w => w.id)).toEqual(['other', 'w1'])
  expect(taken.workouts[1]).toMatchObject({
    calories: 83, calorieSource: 'watch_estimate', watchSegments: { s1: { calories: 83, at: 3000 } },
    entries: [{ sets: [expect.objectContaining({ w: 42, r: '9' })] }],
  })
  expect(taken.exWeights).toEqual(saved.exWeights)
  expect(taken.watchClosed).toEqual(saved.watchClosed)
  expect(commitWatchEvent(saved, closed, 4000, 'local', 'write3')).toEqual({ status: 'committed' })
})

it('confines a committed event to workout A when the phone has already begun workout B', () => {
  const local = structuredClone(base)
  local.active.watchSid = 's2'
  local.active.id = 'w2'
  local.active.watchSessionGeneration = 2
  local.active.pausedAt = 0
  local.watchRest = { sid: 's2', seq: 1, leftSec: 8 }
  const done = commitWatchEvent(base, event, 2000, 'local', 'write1').state
  const rested = commitWatchEvent(done, { ...event, t: 'rest', eventId: 'rest1', rev: 2, leftSec: 45 }, 2500, 'local', 'write2').state
  expect(merge(local, rested)).toMatchObject({ active: local.active, watchRest: local.watchRest })
  expect(merge(local, rested).active).not.toHaveProperty('watchEvents')
  const closed = { ...event, t: 'session_close', eventId: 'close1', rev: 3, disposition: 'saved', closedAt: 3000 }
  const saved = commitWatchEvent(rested, closed, 3000, 'local', 'write3').state
  expect(merge(local, saved)).toMatchObject({ active: local.active, watchRest: local.watchRest, workouts: [{ id: 'w1' }] })
})
