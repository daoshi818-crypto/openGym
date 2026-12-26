// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { watchSource, stripImports } from './watch-test-harness.js'

function setup() {
  const shared = {}, router = { back: vi.fn(), push: vi.fn(), replace: vi.fn() }
  const state = { active: true, sid: 's', exIdx: 0, setIdx: 0,
    workout: { exercises: [{ name: 'Row' }], rows: [[{ done: false }]] } }
  function page(name) {
    const ctx = { Date, router, runtime: () => shared, loadState: () => state, setTimeout, clearTimeout, clearInterval, bindRuntime() {} }
    runInNewContext(stripImports(watchSource(name + '/index.ux').match(/<script>([\s\S]*?)<\/script>/)[1])
      .replace('export default', 'this.page ='), ctx)
    return { ...ctx.page, ...ctx.page.data, state }
  }
  const workout = page('Workout'), list = page('ExerciseList')
  for (const method of ['bindRpc', 'reconcileRestClock', 'flushPendingRowEdits', 'startHrCapture',
    'refresh', 'focusCrown', 'flushRestNudge', 'setRestScreenLock']) workout[method] = vi.fn()
  list.onInit()
  return { shared, router, workout, list, state }
}
afterEach(() => vi.useRealTimers())
describe('watch navigation lifetime', () => {
  it('pushes the exercise list once even when duplicate click events arrive', () => {
    const { workout, router } = setup()
    workout.openExercises(); workout.openExercises(); workout.openExercises(true)
    expect(router.push).toHaveBeenCalledTimes(1)
  })
  it('does not publish an active training badge while opening the in-app exercise list', () => {
    const { workout, router, shared } = setup()
    shared.showWatchfaceBadge = vi.fn()
    workout.openExercises()
    workout.onHide()
    expect(router.push).toHaveBeenCalledOnce()
    expect(shared.showWatchfaceBadge).not.toHaveBeenCalled()
    workout.navigatingToSubpage = false
    workout.visible = true
    workout.onHide()
    expect(shared.showWatchfaceBadge).toHaveBeenCalledOnce()
  })
  it('skips the ExerciseList load and rebuild immediately after its onInit projection', () => {
    const { list } = setup()
    const rebuild = vi.spyOn(list, 'rebuild')
    list.onShow()
    expect(rebuild).not.toHaveBeenCalled()
    list.onShow()
    expect(rebuild).toHaveBeenCalledOnce()
  })
  it('updates expanded set chunks in place and preserves the exercise row object', () => {
    const { list } = setup()
    const exercise = list.listRows[0]
    list.toggleEx(0)
    expect(list.listRows).toHaveLength(1)
    expect(list.listRows[0]).toBe(exercise)
    list.toggleEx(0)
    expect(list.listRows).toHaveLength(2)
    expect(list.listRows[0]).toBe(exercise)
    expect(list.listRows[1]).toMatchObject({ kind: 'set-chunk', c0: { label: '第 1 组' }, c1: null })
  })
  it('defers the initial ExerciseList scroll and clears it when the page hides', () => {
    vi.useFakeTimers()
    const { list } = setup(), scrollTo = vi.fn()
    list.$element = () => ({ scrollTo })
    list.onReady()
    expect(scrollTo).not.toHaveBeenCalled()
    vi.advanceTimersByTime(32)
    expect(scrollTo).toHaveBeenCalledOnce()
    list.onReady()
    list.onHide()
    vi.advanceTimersByTime(32)
    expect(scrollTo).toHaveBeenCalledOnce()
  })
  it('does not issue Index reconnect hello twice during init and immediate show', () => {
    const router = { back() {}, push() {}, replace() {} }, kick = vi.fn()
    const ctx = { Date, router, setInterval: () => 1, clearInterval, runtime: () => ({ api: { kickConnection: kick } }), isPhoneConnected: () => false,
      loadState: () => ({ active: false }), phoneConflict: () => null, storage: { getSync: () => null },
      bindRuntime() {}, startServer: () => () => {}, WATCH_VERSION: 'test' }
    runInNewContext(stripImports(watchSource('Index/index.ux').match(/<script>([\s\S]*?)<\/script>/)[1])
      .replace('export default', 'this.page ='), ctx)
    const page = Object.assign(ctx.page, ctx.page.data)
    page.onInit()
    expect(kick).not.toHaveBeenCalled()
    page.onShow()
    expect(kick).toHaveBeenCalledExactlyOnceWith({ resetBackoff: true, requestSync: true })
  })
  it('clears an interrupted gesture and navigation lock when returning to training', () => {
    const { workout, router } = setup()
    workout.touchAxis = 'y'; workout.trailingTapBlockedUntil = Date.now() + 5000
    workout.navPending = true
    workout.onHide(); workout.onShow()
    expect(workout.interactionBlocked()).toBe(false)
    workout.openExercises()
    expect(router.push).toHaveBeenCalledTimes(1)
  })
  it('returns only once when Return and system Back arrive together', () => {
    const { list, router } = setup()
    list.onExit(); list.onBackPress(); list.onExit()
    expect(router.back).toHaveBeenCalledTimes(1)
  })
  it('opens finish on the existing training page without stacking another Workout', () => {
    const { list, workout, router, shared } = setup()
    list.saveWorkout(); list.saveWorkout()
    expect(router.back).toHaveBeenCalledTimes(1)
    expect(router.replace).not.toHaveBeenCalled()
    workout.onShow()
    expect(workout.pageIndex).toBe(0); expect(workout.finishOn).toBe(false)
    expect(shared.finishRequest).toBeFalsy()
    workout.finishOn = false; workout.onShow()
    expect(workout.finishOn).toBe(false)
  })
  it('does not apply a finish request to a different session', () => {
    const { list, workout, state, shared } = setup()
    list.saveWorkout(); state.sid = 'different'; workout.onShow()
    expect(workout.finishOn).toBe(false)
    expect(shared.finishRequest).toBeFalsy()
  })
})
