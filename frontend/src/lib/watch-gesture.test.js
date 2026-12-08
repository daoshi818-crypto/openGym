// @vitest-environment node
// W07: one deliberate tap on a set in the watch's exercise list must open that set — including
// the tap right after a swipe, a scroll or a cancelled gesture. The swipe that opens the end
// panel must still not act on whatever sits under the finger when it lifts.
import { describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { readFileSync } from 'node:fs'

const source = path => readFileSync(new URL('../../../watch-app/src/' + path, import.meta.url), 'utf8')
const imports = /^import[\s\S]*?from ['"][^'"]+['"]\r?$/gm

function listPage({ onPick = () => {}, navigate = () => {} } = {}) {
  // A minimal session so the page can read and save a cursor.
  const state = {
    active: true, sid: 'today', weightUnit: 'kg', focusAt: 0, exIdx: 0, setIdx: 0,
    workout: {
      name: 'Leg day',
      exercises: [{ name: 'Squat', sets: 3, entryInstanceId: 'entry-A' }, { name: 'Bench', sets: 2, entryInstanceId: 'entry-B' }],
      rows: [
        [{ setId: 'a1', w: 60, r: '8', done: true }, { setId: 'a2', w: 60, r: '8', done: false }, { setId: 'a3', w: 60, r: '8', done: false }],
        [{ setId: 'b1', w: 40, r: '10', done: false }, { setId: 'b2', w: 40, r: '10', done: false }],
      ],
    },
  }
  const router = { back: vi.fn(navigate), replace: vi.fn(navigate), push: vi.fn(navigate) }
  const sendEvent = vi.fn(onPick)
  const script = source('ExerciseList/index.ux').match(/<script>([\s\S]*?)<\/script>/)[1]
  const context = {
    console, router, sendEvent, loadState: () => state, save: state => { context.saved = state }, endSession() {}, closeSession() {},
    Date, bindRuntime() {},
    commitSessionAction: async (sid, action) => { try { action(state); return {ok:true, value:state} } catch(e) {throw e} },
    stageSessionEvent: (s, event) => { s.pendingEdits = [event]; return event },
  }
  runInNewContext(script.replace(imports, '').replace('export default', 'this.page ='), context)
  const page = { ...context.page, ...context.page.data }
  page.onInit()
  return { page, router, sendEvent, state, context }
}

const tap = async (page, el) => { page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] }); page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 200 }] }); return page.pickRow(el) }
const swipe = (page, dx, dy = 0) => {
  page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
  page.touchMove({ touches: [{ clientX: 100 + dx / 2, clientY: 200 + dy / 2 }] })
  page.touchEnd({ changedTouches: [{ clientX: 100 + dx, clientY: 200 + dy }] })
}

describe('choosing a set in the watch action list (W07)', () => {
  it('projects only expanded sets as native list rows and locks a vertical drag to scrolling', () => {
    const { page } = listPage()
    expect(page.list.map(item => item.rows.length)).toEqual([0, 0])
    page.toggleEx(0)
    expect(page.list.map(item => item.rows.length)).toEqual([3, 0])
    const firstRows = page.list[0].rows
    page.toggleEx(1)
    expect(page.list.map(item => item.rows.length)).toEqual([3, 2])
    page.toggleEx(0)
    expect(page.list[0].rows).toBe(firstRows)
    expect(page.listRows.map(item => item.kind)).toEqual(['exercise', 'name', 'set', 'set', 'set', 'exercise'])
    expect(page.listRows.filter(item => item.kind === 'set').map(item => item.setId)).toEqual(['a1', 'a2', 'a3'])
    const swipeCheck = vi.spyOn(page, 'handleSwipe')
    page.touchStart({ touches: [{ clientX: 100, clientY: 100 }] })
    const gesture = page.gestureOf(), rows = page.listRows
    for (let frame = 1; frame <= 60; frame++) {
      page.touchMove({ touches: [{ clientX: 100, clientY: 100 + frame * 3 }] })
    }
    expect(page.gestureOf()).toBe(gesture)
    expect(swipeCheck).toHaveBeenCalledTimes(8)
    page.touchMove({ touches: [{ clientX: 300, clientY: 130 }] })
    page.touchEnd({ changedTouches: [{ clientX: 300, clientY: 130 }] })
    expect(swipeCheck).toHaveBeenCalledTimes(8)
    expect(page.listRows).toBe(rows)
    expect(page.endOn).toBe(false)
  })

  it('enters the tapped set on the first tap, thirty times in a row', async () => {
    const { page, router, sendEvent, state } = listPage()
    page.toggleEx(0)
    let entered = 0
    for (let i = 0; i < 30; i++) {
      const target = { exIdx: 1, setIdx: i % 2, setId: 'b' + ((i % 2) + 1) }
      await tap(page, target)
      if (state.setIdx === target.setIdx && state.exIdx === 1) entered++
      // The page leaves; coming back re-enters it cleanly.
      page.onShow()
    }
    expect(entered).toBe(30)
    expect(router.back).toHaveBeenCalledTimes(30)
    expect(sendEvent).toHaveBeenCalledTimes(30)
  })

  it('does not need the previous swipe’s trailing tap window to expire', async () => {
    const { page, router, state } = listPage()
    page.toggleEx(0)
    swipe(page, 120)                       // right swipe: opens the end panel
    expect(page.endOn).toBe(true)
    page.onBackPress()                     // trailing system back is consumed
    expect(page.endOn).toBe(true)
    page.backToExercises()                 // still inside the protection window
    expect(page.endOn).toBe(true)

    // A new, deliberate touch closes the panel at once — no waiting out the old window.
    page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 200 }] })
    page.backToExercises()
    expect(page.endOn).toBe(false)

    // And the tap right after that enters the set on the first try.
    await tap(page, { exIdx: 0, setIdx: 2, setId: 'a3' })
    expect(state.setIdx).toBe(2)
    expect(router.back).toHaveBeenCalledOnce()
  })

  it('keeps expanded sets visible during a diagonal drag', () => {
    const { page } = listPage()
    page.toggleEx(0)
    page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.touchMove({ touches: [{ clientX: 160, clientY: 151 }] })
    page.touchEnd({ changedTouches: [{ clientX: 202, clientY: 130 }] })
    expect(page.expanded).toBe(0)
    expect(page.endOn).toBe(false)
    swipe(page, 120, 12)
    expect(page.endOn).toBe(true)
  })

  it('protects the end-panel buttons from the swipe that opened them', async () => {
    const { page, router } = listPage()
    swipe(page, 130)
    expect(page.endOn).toBe(true)
    page.saveWorkout()                     // the click the swipe drags onto "保存结束"
    expect(router.replace).not.toHaveBeenCalled()
    expect(page.interactionBlocked()).toBe(true)
    // ...and a clean touch the user makes on purpose arms the buttons again.
    page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 200 }] })
    expect(page.interactionBlocked()).toBe(false)
  })

  it('leaves vertical scrolling to the list: no pick, no end panel', async () => {
    const { page, router, sendEvent } = listPage()
    page.toggleEx(0)
    page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.touchMove({ touches: [{ clientX: 108, clientY: 260 }] })
    page.touchEnd({ changedTouches: [{ clientX: 110, clientY: 320 }] })
    expect(page.endOn).toBe(false)
    expect(page.interactionBlocked()).toBe(true)
    await page.pickRow(page.list[0].rows[1])
    page.tapExercise(page.list[0])
    expect(page.expanded).toBe(0)
    expect(router.back).not.toHaveBeenCalled()
    expect(sendEvent).not.toHaveBeenCalled()
    await tap(page, page.list[0].rows[1])
    expect(router.back).toHaveBeenCalledOnce()
  })

  it('treats a cancelled scroll as finished, without disarming the next tap', async () => {
    const { page, router, state } = listPage()
    page.toggleEx(0)
    page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.touchMove({ touches: [{ clientX: 102, clientY: 320 }] })
    page.touchCancel()
    expect(page.endOn).toBe(false)
    await tap(page, { exIdx: 0, setIdx: 1, setId: 'a2' })
    expect(state.setIdx).toBe(1)
    expect(router.back).toHaveBeenCalledOnce()
  })

  it('falls back to the training page when back did not leave the list', async () => {
    const { page, router } = listPage({ navigate: () => {} })
    page.toggleEx(0)
    await tap(page, { exIdx: 1, setIdx: 1, setId: 'b2' })
    expect(router.back).toHaveBeenCalledOnce()
    page.onShow()                            // still here: the stack had nothing to pop
    expect(router.replace).toHaveBeenCalledWith({ uri: '/Workout' })
  })

  it('follows the stable set id and reports a target that no longer exists', async () => {
    const { page, router, state } = listPage()
    // The list row was built before the phone removed that set: setId wins over the index.
    await page.pickRow({ exIdx: 0, setIdx: 0, setId: 'a3' })
    expect(state.setIdx).toBe(2)
    page.onShow()
    await page.pickRow({ exIdx: 5, setIdx: 0 })
    expect(page.hint).toBe('该动作已被删除')
    expect(router.back).toHaveBeenCalledOnce()
  })

  it('toggles on single taps and jumps to even a completed first set on a double tap', async () => {
    vi.useFakeTimers()
    try {
      const { page, router, state, sendEvent } = listPage()
      state.setIdx = 2
      await page.tapExercise(page.list[0])
      expect(page.expanded).toBe(0)
      expect(router.back).not.toHaveBeenCalled()
      vi.advanceTimersByTime(301)
      await page.tapExercise(page.list[0])
      expect(page.expanded).toBe(-1)
      expect(router.back).not.toHaveBeenCalled()
      vi.advanceTimersByTime(120)
      await page.tapExercise(page.list[0])
      expect(state.setIdx).toBe(0)
      expect(router.back).toHaveBeenCalledOnce()
      expect(sendEvent).toHaveBeenCalledWith(expect.objectContaining({ t: 'focus', setId: 'a1' }))
    } finally { vi.useRealTimers() }
  })
})
