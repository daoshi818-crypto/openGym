import { describe, expect, it, vi } from 'vitest'
import { createDurableWatchLifecycle } from './watch-commit.js'
import { ensureWatchIdentity } from './watch-identity.js'

function state() {
  const S = { unit: 'kg', workouts: [], active: { start: 1000, watchSid: 'a', watchPhoneSession: true,
    watchSessionGeneration: 3, cur: 0, entries: [
      { id: 'bench', entryInstanceId: 'bench-1', sets: [{ setId: 'a1', w: 60, r: '8', done: true }] },
      { id: 'bench', entryInstanceId: 'bench-2', sets: [{ setId: 'b1', w: 70, r: '6', done: false }] },
    ] } }
  ensureWatchIdentity(S.active)
  return S
}

function rig(S = state()) {
  let disk
  const deps = { getState: () => S, update: mut => mut(S), isForeground: () => true,
    checkpoint: vi.fn(async () => { disk = structuredClone(S) }), finish: vi.fn(() => {
      S.workouts.push(S.active); S.active = null
    }), rest: vi.fn(), stop: vi.fn(), send: vi.fn(), sendSync: vi.fn() }
  const receive = createDurableWatchLifecycle(deps)
  return { S, disk: () => disk, deps, receive, dispatch: async ev => { expect(receive(ev)).toBe(true); await receive.idle() } }
}

const snapshot = (fields = {}) => ({ t: 'STATE_SNAPSHOT', protocolVersion: 4, sid: 'a', requestId: 'query-1',
  wireHash: 'hash-1', active: true, rev: 10, exIdx: 0, setIdx: 0,
  exercises: [{ entryInstanceId: 'bench-2' }], rows: [[{ setId: 'b1', done: true, w: 100, r: '20' }]],
  pausedAt: 1234, pausedMs: 10, restUntil: 0, ...fields })
const live = (fields = {}) => ({ t: 'set', protocolVersion: 4, phoneLed: true, sid: 'a', eventId: 'e1', rev: 11,
  phoneSessionGeneration: 3, entryInstanceId: 'bench-2', setId: 'b1', ex: 0, set: 1, weight: 72, reps: '7', at: 1500, ...fields })

describe('v4 phone session reconciliation', () => {
  it('uses the snapshot only as link metadata even when it contains focus, rest, pause or an offline completion', async () => {
    const a = rig()
    const before = structuredClone(a.S)
    await a.dispatch(snapshot({ restLeftSec: 20, restTargetSec: 60 }))
    expect(a.S).toEqual(before)
    expect(a.deps.rest).not.toHaveBeenCalled()
  })

  it('applies a live group once, routes by stable ID, and does not import stale or duplicate changes', async () => {
    const a = rig()
    await a.dispatch(snapshot())
    await a.dispatch(live({ eventId: 'wrong-session', sid: 'b' }))
    await a.dispatch(live({ eventId: 'old-generation', phoneSessionGeneration: 2 }))
    expect(a.S.active.entries[1].sets[0].done).toBe(false)
    const rest = { restId: 'rest-1', endsAt: Date.now() + 60_000, totalSec: 60 }
    await a.dispatch(live({ rest }))
    await a.dispatch(live({ eventId: 'duplicate-set', rev: 12, weight: 200, rest }))
    expect(a.S.active.entries[1].sets[0]).toMatchObject({ done: true, w: 72, r: '7' })
    expect(a.deps.rest.mock.calls.map(([value]) => value.restId)).toEqual(['rest-1'])
    const reboot = rig(a.disk())
    await reboot.dispatch(live({ rest }))
    await reboot.dispatch(live({ t: 'SET_UNDONE', eventId: 'undo', rev: 13, entryInstanceId: undefined, setId: undefined, groupId: 'b1', weight: 100, reps: '10' }))
    expect(reboot.S.active.entries[1].sets[0]).toMatchObject({ done: false, w: 72, r: '7' })
    expect(reboot.S.active.entries[0].sets[0]).toMatchObject({ done: true, w: 60, r: '8' })
    expect(reboot.S.watchCommits).toBeUndefined()
    expect(reboot.deps.rest).not.toHaveBeenCalled()
    expect(reboot.deps.send).not.toHaveBeenCalled()
  })

  it('applies independent live fields and groups even when newer frames arrive first', async () => {
    const S = state()
    S.active.entries[0].sets[0].done = false
    const a = rig(S)
    await a.dispatch(snapshot())
    await a.dispatch(live({ t: 'focus', eventId: 'focus', rev: 16 }))
    await a.dispatch(live({ t: 'rest', eventId: 'rest', rev: 15, leftSec: 45 }))
    await a.dispatch(live({ eventId: 'second', rev: 14 }))
    await a.dispatch(live({ eventId: 'first', rev: 12, entryInstanceId: 'bench-1', setId: 'a1', weight: 62, reps: undefined }))
    await a.dispatch(live({ t: 'reps', eventId: 'reps', rev: 11, entryInstanceId: 'bench-1', setId: 'a1', weight: undefined, reps: '9' }))
    expect(a.disk().active.entries.map(e => e.sets[0])).toMatchObject([
      { done: true, w: 62, r: '9' }, { done: true, w: 72, r: '7' },
    ])
    expect(a.disk().active.watchFocus).toMatchObject({ ex: 1, set: 1 })
    expect(a.disk().watchRest.leftSec).toBe(45)
  })

  it('preserves newer values, completion state and rest against stale frames after reload', async () => {
    const a = rig()
    await a.dispatch(live({ t: 'weight', eventId: 'new-weight', rev: 17, weight: 78, reps: undefined }))
    await a.dispatch(live({ t: 'unset', eventId: 'undo', rev: 16 }))
    await a.dispatch(live({ t: 'rest', eventId: 'skip', rev: 15, leftSec: 0 }))
    const b = rig(a.disk())
    await b.dispatch(live({ t: 'weight', eventId: 'old-weight', rev: 14, weight: 50, reps: undefined }))
    await b.dispatch(live({ t: 'rest', eventId: 'old-rest', rev: 13, leftSec: 45 }))
    await b.dispatch(live({ eventId: 'old-completion', rev: 12 }))
    expect(b.disk().active.entries[1].sets[0]).toMatchObject({ done: false, w: 78, r: '6' })
    expect(b.disk().watchRest).toBeNull()
    expect(b.deps.rest).not.toHaveBeenCalled()
  })

  it('merges a delayed completion edge without overwriting a newer bundled field or accepting an old snapshot', async () => {
    const a = rig()
    await a.dispatch(live({ t: 'weight', eventId: 'weight', rev: 15, weight: 78, reps: undefined }))
    await a.dispatch(snapshot({ rev: 14, pausedAt: 100 }))
    await a.dispatch(live({ eventId: 'completed', rev: 13, weight: 72, reps: '7' }))
    expect(a.disk().active.entries[1].sets[0]).toMatchObject({ done: true, w: 78, r: '7' })
    expect(a.disk().active.pausedAt).toBeUndefined()
    expect(a.disk().active.watchV4Rev).toBe(15)
  })

  it('keeps a remove for an unseen set across reload and still accepts an older add for a different set', async () => {
    const a = rig()
    const removedId = 'watch-set:a:removed', retainedId = 'watch-set:a:retained'
    await a.dispatch(live({ t: 'remove_set', eventId: 'remove', rev: 13, sets: 2, removedSetIds: [removedId] }))
    const b = rig(a.disk())
    await b.dispatch(live({ t: 'add_set', eventId: 'late-add', rev: 12, sets: 3, newSetIds: [removedId] }))
    await b.dispatch(live({ t: 'add_set', eventId: 'other-add', rev: 11, sets: 2, newSetIds: [retainedId] }))
    expect(b.disk().active.entries[1].sets.map(row => row.setId)).toEqual(['b1', retainedId])
    expect(b.disk().active.watchV4Rev).toBe(13)
  })

  it('ignores invalid structural IDs and preserves tombstones across an accepted snapshot', async () => {
    const a = rig()
    const removedId = 'watch-set:a:removed'
    await a.dispatch(live({ t: 'remove_set', eventId: 'remove', rev: 11, removedSetIds: [null, '', 'a1', 'unknown', removedId] }))
    expect(a.disk().active.watchRemovedSets).toEqual([removedId])
    await a.dispatch(snapshot({ rev: 12 }))
    await a.dispatch(live({ t: 'add_set', eventId: 'repeat-add', rev: 13, newSetIds: [removedId, 'invalid'] }))
    expect(a.disk().active.entries.map(entry => entry.sets.map(row => row.setId))).toEqual([['a1'], ['b1']])
    expect(a.disk().active.watchV4Rev).toBe(11)
  })
  it('applies current route structure events without importing a snapshot watermark', async () => {
    const a = rig()
    const oldId = 'watch-set:a:old', freshId = 'watch-set:a:fresh'
    await a.dispatch(snapshot({ rev: 30 }))
    await a.dispatch(live({ t: 'add_set', eventId: 'old-add', rev: 12, sets: 2, newSetIds: [oldId] }))
    await a.dispatch(live({ t: 'add_set', eventId: 'fresh-add', rev: 14, sets: 3, newSetIds: [freshId] }))
    await a.dispatch(snapshot({ rev: 31, requestId: 'stale-query' }))
    await a.dispatch(live({ t: 'remove_set', eventId: 'old-remove', rev: 12, sets: 2, removedSetIds: [freshId] }))
    expect(a.disk().active.entries[1].sets.map(row => row.setId)).toEqual(['b1', oldId, freshId])
    expect(a.disk().active.watchV4SnapshotRev).toBeUndefined()
    expect(a.disk().active.watchV4Rev).toBe(14)
  })
  it('saves only a live close and ignores the same terminal echoed by a snapshot', async () => {
    const a = rig()
    await a.dispatch(snapshot())
    const terminal = snapshot({ active: false, rev: 0, terminal: { sid: 'a', disposition: 'saved', closedAt: 1800 } })
    await a.dispatch(terminal)
    expect(a.S.active.watchSid).toBe('a')
    await a.dispatch(live({ t: 'session_close', disposition: 'saved', closedAt: 1800 }))
    expect(a.S.active).toBeNull()
    expect(a.S.watchClosed.a).toMatchObject({ disposition: 'saved', closedAt: 1800 })
    expect(a.S.workouts[0].entries[1].sets[0]).toMatchObject({ done: false, w: 70, r: '6' })
    expect(a.deps.finish).toHaveBeenCalledOnce()
    const reboot = rig(a.disk())
    await reboot.dispatch({ ...terminal, requestId: 'query-2', terminal: { ...terminal.terminal, disposition: 'discarded' } })
    expect(reboot.S.workouts).toHaveLength(1)
    expect(reboot.S.watchClosed.a.disposition).toBe('saved')
    expect(reboot.deps.finish).not.toHaveBeenCalled()
  })

  it('applies a live abandoned close without saving phone history', async () => {
    const a = rig()
    await a.dispatch(live({ t: 'session_close', disposition: 'abandoned', closedAt: 1800 }))
    expect(a.S.active).toBeNull(); expect(a.deps.finish).not.toHaveBeenCalled()
    expect(a.S.watchClosed.a.disposition).toBe('abandoned')
  })

  it('does not close another session or import unknown watch workouts', async () => {
    const a = rig()
    await a.dispatch(snapshot({ sid: 'other', active: false, terminal: { sid: 'other', disposition: 'discarded', closedAt: 1800 } }))
    await a.dispatch(snapshot({ sid: 'other', requestId: 'query-2' }))
    expect(a.S.active.watchSid).toBe('a')
    expect(a.S.active.watchV4Rev).toBeUndefined()
    expect(a.deps.finish).not.toHaveBeenCalled()
  })

  it('accepts V4 live edits even while the phone app is in background or locked', async () => {
    const S = state()
    const a = rig(S)
    a.deps.isForeground = () => false
    await a.dispatch(snapshot())
    await a.dispatch(live({ eventId: 'bg-set', rev: 11, weight: 75, reps: '8' }))
    expect(a.S.active.entries[1].sets[0]).toMatchObject({ done: true, w: 75, r: '8' })
  })

  it('applies single-point V4 effort set, re-edit, clear, weight, reps, focus, rest and pause', async () => {
    const a = rig()
    await a.dispatch(snapshot({ pausedAt: 0, pausedMs: 0 }))
    await a.dispatch(live({ t: 'effort', eventId: 'eff-1', rev: 11, scale: 'rpe', value: 8, clear: false, effortVersion: 1100 }))
    expect(a.S.active.entries[1].sets[0].rpe).toBe(8)
    await a.dispatch(live({ t: 'effort', eventId: 'eff-2', rev: 12, scale: 'rpe', value: 9.5, clear: false, effortVersion: 1200 }))
    expect(a.S.active.entries[1].sets[0].rpe).toBe(9.5)
    await a.dispatch(live({ t: 'effort', eventId: 'eff-3', rev: 13, scale: 'rpe', value: null, clear: true, effortVersion: 1300 }))
    expect(a.S.active.entries[1].sets[0].rpe).toBeUndefined()
    await a.dispatch(live({ t: 'weight', eventId: 'w-1', rev: 14, weight: 82.5, reps: undefined, weightUnit: 'kg' }))
    await a.dispatch(live({ t: 'reps', eventId: 'r-1', rev: 15, weight: undefined, reps: '12' }))
    expect(a.S.active.entries[1].sets[0]).toMatchObject({ w: 82.5, r: '12' })
    await a.dispatch(live({ t: 'focus', eventId: 'f-1', rev: 16, ex: 0, set: 1, entryInstanceId: 'bench-1', setId: 'a1' }))
    expect(a.S.active.cur).toBe(0)
    await a.dispatch(live({ t: 'rest', eventId: 'rs-1', rev: 17, leftSec: 45, totalSec: 60, endsAt: Date.now() + 45000 }))
    expect(a.deps.rest).toHaveBeenCalled()
    await a.dispatch(live({ t: 'pause', eventId: 'p-1', rev: 18, paused: true, at: 2000 }))
    expect(a.S.active.pausedAt).toBe(2000)
    await a.dispatch(live({ t: 'pause', eventId: 'p-2', rev: 19, paused: false, at: 5000 }))
    expect(a.S.active.pausedAt).toBe(0)
    expect(a.S.active.pausedMs).toBe(3000)
  })

  it('retries a failed phone checkpoint without replaying the finish or acknowledging it early', async () => {
    const a = rig()
    a.deps.checkpoint.mockRejectedValueOnce(new Error('storage failed'))
    await a.dispatch(live({ t: 'session_close', disposition: 'saved', closedAt: 1800 }))
    expect(a.deps.send).not.toHaveBeenCalled()
    expect(a.deps.stop).not.toHaveBeenCalled()
    await a.receive.retry()
    a.receive.dispose()
    expect(a.disk().workouts).toHaveLength(1)
    expect(a.deps.finish).toHaveBeenCalledOnce()
    expect(a.deps.stop).toHaveBeenCalledOnce()
    expect(a.deps.send).not.toHaveBeenCalled()
  })
})
