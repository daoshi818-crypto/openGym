// @vitest-environment node
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { watchPersistence, loadWatchModule, watchInteractionDeps } from './watch-test-harness.js'
import { applyEdit, applyFocus, applyRest, restOf } from '../../../watch-app/src/lib/protocol.js'
import { effortScaleOf, effortValueOf, effortKindOf, stepEffortValue, effortMeaning, formatEffort } from '../../../watch-app/src/lib/effort-scale.js'
import { applyWatchV4Lifecycle } from './watch-v4-state.js'

const workoutSource = readFileSync(new URL('../../../watch-app/src/Workout/index.ux', import.meta.url), 'utf8')
const scriptSource = workoutSource.match(/<script>([\s\S]*?)<\/script>/)?.[1] || ''
const pageDefCode = scriptSource.replace(/^import[\s\S]*?from ['"][^'"]+['"]\r?$/gm, '').replace(/export default pageDefinition/, 'return pageDefinition')

function bootWatchPage(disk = new Map(), liveEvents = []) {
  const shared = {
    rpc: { connected: true, v4Ready: true, linkEpoch: 'test-link', ackEpoch: 'test-link', liveRevisionSid: 's1', liveRevision: 5, connectionGeneration: 1 },
    phoneSessionPresence: { active: true, sid: 's1', generation: 1, lastSeenAt: Date.now() },
    sendLiveEvent: ev => liveEvents.push(ev),
  }
  const h = watchPersistence(disk, shared)
  const ctx = h.ctx
  Object.assign(ctx, watchInteractionDeps, {
    console, Math, Date, Number, String, Array, Object, Boolean, Set, Map, JSON, Error, Promise,
    applyEdit, applyFocus, applyRest, restOf,
    effortScaleOf, effortValueOf, effortKindOf, stepEffortValue, effortMeaning, formatEffort,
    lastTimeView: () => null,
    bindRuntime: () => {},
    router: { push: () => {}, replace: () => {} },
    brightness: { setKeepScreenOn: () => {} },
    recordDiagnostic: () => {},
    flushDiagnosticLog: () => {},
    startSessionHr: () => {},
    stopSessionHr: () => {},
    tick: () => {},
    restOver: () => {},
    startServer: () => {},
    sendEvent: ev => ctx.runtime().sessionDraft ? ctx.stageSessionEvent(ctx.runtime().sessionDraft, ev) : null,
    sendControl: () => {},
    pendingCount: () => 0,
    persistenceStatus: () => ({ failed: false }),
    synchronizationStatus: () => ({ pending: 0, phonePending: 0 }),
    transportDiagnostics: () => ({ connected: true, readyState: 0, peerProtocol: 4, events: [] }),
    setTimeout, clearTimeout, setInterval, clearInterval,
  })
  loadWatchModule('event-id', ctx, ['allocateEventIdentity', 'rememberEventAt'])
  loadWatchModule('close-journal', ctx, ['journalEntry'])
  loadWatchModule('session', ctx, [
    'startSession', 'save', 'loadState', 'addSet', 'removeSet', 'toggleSet',
    'nextUndone', 'nextUndoneFrom', 'endSession', 'closeSession', 'addRestTime',
    'setRowValue', 'setEffort', 'calories', 'replacePlan', 'applySync',
  ])
  const pageDef = runInNewContext('(function(){\n' + pageDefCode + '\n})()', ctx)
  const page = { ...pageDef, ...pageDef.data, staticData: undefined }
  page.sessionModel = { ...pageDef.staticData.sessionModel, current: null, crownFilter: { active: false, dir: 0, ticks: 0, lastStepAt: null } }
  page.logInteraction = () => {}
  page.cancelSetDotPick = () => {}
  page.setRestScreenLock = () => {}
  page.syncClockTimer = () => {}
  page.tickClock = () => {}
  page.focusCrown = () => {}
  page.startHrCapture = () => {}
  page.stopHrCapture = () => {}
  page.cancelRestNudge = () => {}
  page.visible = true
  return { h, ctx, page, shared, liveEvents }
}

function seedV4Session(ctx, page) {
  const s = ctx.startSession({
    sid: 's1',
    name: 'Push',
    protocolVersion: 4,
    exercises: [{
      id: 'bench',
      entryInstanceId: 'entry-1',
      name: 'Bench Press',
      sets: 3,
      reps: '10',
      weight: '80',
    }],
    rows: [[
      { setId: 'set-1', w: '80', r: '10', done: true, at: 1000 },
      { setId: 'set-2', w: '82.5', r: '8', done: false, at: 0 },
      { setId: 'set-3', w: '85', r: '6', done: false, at: 0 },
    ]],
  })
  s.sessionOrigin = 'phone'
  s.phoneSession = { sid: 's1', generation: 1 }
  s.exIdx = 0
  s.setIdx = 2
  ctx.save(s)
  page.stateOf(ctx.loadState())
  page.refresh()
  return s
}

function phoneStateFromWatch(watchState) {
  return {
    active: {
      start: 100,
      watchSid: 's1',
      watchSessionGeneration: 1,
      cur: 0,
      entries: [{
        id: 'bench',
        entryInstanceId: 'entry-1',
        name: 'Bench Press',
        sets: watchState.workout.rows[0].map(r => ({
          setId: r.setId,
          w: Number(r.w),
          r: String(r.r),
          done: !!r.done,
          at: r.at || 0,
        })),
      }],
    },
    workouts: [],
    watchClosed: {},
  }
}

it('targeted removeSet removes an undone middle set by setId and adjusts cursor without touching completed or last remaining set', () => {
  const { ctx, page } = bootWatchPage()
  seedV4Session(ctx, page)
  const s = ctx.loadState()

  expect(ctx.removeSet(s, 0, 'set-1')).toBeNull() // completed set protected
  const removed = ctx.removeSet(s, 0, 'set-2')
  expect(removed).toMatchObject({ index: 1, removed: { setId: 'set-2' } })
  expect(s.workout.rows[0].map(r => r.setId)).toEqual(['set-1', 'set-3'])
  expect(s.setIdx).toBe(1) // shifted down with set-3

  expect(ctx.removeSet(s, 0, 'set-3')).toMatchObject({ index: 1, removed: { setId: 'set-3' } })
  expect(s.workout.rows[0].map(r => r.setId)).toEqual(['set-1'])
  expect(ctx.removeSet(s, 0, 'set-1')).toBeNull() // cannot remove the only remaining set
})

it('watch onMenuAddSet and targeted onMenuRemoveSet keep menu open and sync exact V4 set identities to phone', async () => {
  const { ctx, page, liveEvents } = bootWatchPage()
  seedV4Session(ctx, page)
  let phoneS = phoneStateFromWatch(ctx.loadState())
  const deps = {
    getState: () => phoneS,
    update: fn => { phoneS = structuredClone(phoneS); fn(phoneS) },
    finish: () => {},
  }

  page.openSetMenu()
  expect(page.setMenuOn).toBe(true)
  expect(page.setMenuRows.map(r => [r.setId, r.removable])).toEqual([
    ['set-1', false],
    ['set-2', true],
    ['set-3', true],
  ])

  // Targeted deletion of middle set-2
  const middleItem = page.setMenuRows[1]
  expect(await page.onMenuRemoveSet(middleItem)).toBe(true)
  expect(page.setMenuOn).toBe(true)
  expect(ctx.loadState().workout.rows[0].map(r => r.setId)).toEqual(['set-1', 'set-3'])
  expect(liveEvents).toHaveLength(1)
  expect(liveEvents[0]).toMatchObject({
    t: 'remove_set',
    protocolVersion: 4,
    entryInstanceId: 'entry-1',
    removedSetIds: ['set-2'],
    sets: 2,
  })
  applyWatchV4Lifecycle(deps, liveEvents[0])
  expect(phoneS.active.entries[0].sets.map(r => r.setId)).toEqual(['set-1', 'set-3'])

  // Append a new set from the menu
  expect(await page.onMenuAddSet()).toBe(true)
  expect(page.setMenuOn).toBe(true)
  const watchRowsAfterAdd = ctx.loadState().workout.rows[0]
  expect(watchRowsAfterAdd).toHaveLength(3)
  const addedId = watchRowsAfterAdd[2].setId
  expect(addedId).toMatch(/^watch-set:s1:/)
  expect(liveEvents).toHaveLength(2)
  expect(liveEvents[1]).toMatchObject({
    t: 'add_set',
    protocolVersion: 4,
    entryInstanceId: 'entry-1',
    newSetIds: [addedId],
    sets: 3,
  })
  applyWatchV4Lifecycle(deps, liveEvents[1])
  expect(phoneS.active.entries[0].sets.map(r => r.setId)).toEqual(['set-1', 'set-3', addedId])
})
