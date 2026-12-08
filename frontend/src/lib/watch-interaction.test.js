import { commitPageAction } from '../../../watch-app/src/lib/local-action.js'
import { describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { rotationStep, valueStep } from '../../../watch-app/src/lib/value-step.js'
import { captureRow, rowTarget, setDotWindow, createSetDotPicker } from '../../../watch-app/src/lib/workout-interaction.js'
import { stripImports, watchSource, watchInteractionDeps } from './watch-test-harness.js'
const makeState = (count = 4) => ({ active: true, sid: 's', exIdx: 0, setIdx: 0, weightUnit: 'kg', workout: {
  exercises: [{ entryInstanceId: 'e', name: 'Row' }], rows: [Array.from({ length: count }, (_, i) => ({ setId: 'r' + i, w: '', r: 8, done: false }))] } })
function workout(s = makeState()) {
  const ctx = { ...watchInteractionDeps, Date, setTimeout, clearTimeout, commitPageAction, commitSessionAction: async (sid, action) => ({ ok: true, output: action(s) }), replayPendingEvents: vi.fn(), rotationStep, valueStep, captureRow, rowTarget, setDotWindow, createSetDotPicker,
    storage: { getSync: () => 0.5 }, loadState: () => s, save: vi.fn(),
    persistenceStatus: () => ({ failed: false }), storageStatus: () => ({ failed: false }), pendingCount: () => 0,
    setRowValue: vi.fn((state, ex, set, field, value) => { state.workout.rows[ex][set][field] = value; state.pendingEdits = [{ eventId: 'original', t: 'weight' }] }),
    router: { push: vi.fn() } }
  runInNewContext(stripImports(watchSource('Workout/index.ux').match(/<script>([\s\S]*?)<\/script>/)[1]).replace('export default', 'this.page ='), ctx)
  const page = { ...ctx.page, ...ctx.page.data, state: s }; page.refresh = vi.fn(); page.emitEvent = vi.fn()
  return { page, ctx, s }
}
describe('watch stable targets and step rules', () => {
  it('drawn completion target preserves complete, undo and paused no-op behavior', async () => {
    const { page } = workout()
    page.onComplete = vi.fn(); page.onUndo = vi.fn()
    page.onCurrentSetAction()
    expect(page.onComplete).toHaveBeenCalledTimes(1)
    page.rowDone = true; page.onCurrentSetAction()
    expect(page.onUndo).toHaveBeenCalledTimes(1)
    page.paused = true; page.onCurrentSetAction()
    expect(page.onComplete).toHaveBeenCalledTimes(1)
    expect(page.onUndo).toHaveBeenCalledTimes(1)
  })

  it('rejects deleted stable IDs, stale sid and out of range legacy indexes', async () => {
    const s = makeState(), target = captureRow(s)
    expect(rowTarget(s, target).setIdx).toBe(0)
    s.workout.rows[0].shift(); expect(rowTarget(s, target)).toBeNull()
    expect(rowTarget(s, { ...target, sid: 'other' })).toBeNull()
    expect(rowTarget(s, { exIdx: 0, setIdx: 99 })).toBeNull()
  })
  it.each([1, 7, 8, 12, 100])('bounds %s dot targets and never pages the cursor', count => {
    const s = makeState(count), cur = s.setIdx, a = setDotWindow(s), b = setDotWindow(s, 1)
    expect(a.dots.length).toBeLessThanOrEqual(count > 7 ? 5 : 7)
    expect(b.dots.length).toBeLessThanOrEqual(count > 7 ? 5 : 7)
    expect(s.setIdx).toBe(cur)
  })
  it.each([undefined, null, 0, -1, NaN, Infinity, 'bad', 0.00001])('uses a safe default for step %s', step => {
    expect(valueStep('', 'w', 1, step)).toBe('0.5')
  })
  it('quantizes decimals, supports zero and caps legal values', async () => {
    expect(valueStep('0.1', 'w', 1, 0.2)).toBe('0.3')
    expect(valueStep(0, 'r', -1)).toBe('0')
    expect(valueStep(99999, 'r', 1)).toBe('99999')
    expect(rotationStep({ delta: 50 })).toBe(1)
    expect(rotationStep({ delta: -3 })).toBe(-1)
    expect(rotationStep({ delta: 1, state: 3 })).toBe(0)
    expect(valueStep('10', 'r', 3)).toBe('13')
  })
})
describe('actual watch workout page wiring', () => {
  it('renders real set targets and pages without moving the cursor', async () => {
    const { page, s } = workout(makeState(12))
    page.refreshSetDots()
    expect(page.setDots.map(d => d.number)).toEqual([1, 2, 3])
    expect(page.dotHasNext).toBe(true)
    page.nextDotSegment()
    expect(page.setDots.map(d => d.number)).toEqual([4, 5, 6])
    expect(s.setIdx).toBe(0)
    await page.pickSetDot(page.setDots[1])
    expect(s.setIdx).toBe(4)
  })
  it('hands 40 pending edits to the app-owned replay once, without per-event session reloads', async () => {
    const { page, ctx, s } = workout()
    s.pendingEdits = Array.from({ length: 40 }, (_, i) => ({ eventId: 'queued-' + i }))
    ctx.loadState = vi.fn(() => s)
    page.flushPendingRowEdits()
    expect(ctx.replayPendingEvents).toHaveBeenCalledOnce()
    expect(ctx.loadState).toHaveBeenCalledOnce()
    expect(page.emitEvent).not.toHaveBeenCalled()
    expect(s.pendingEdits).toHaveLength(40)
  })
  it('does not switch sets when no field is selected', async () => {
    const { page } = workout(); page.stepSet = vi.fn(); await page.onRotation({ delta: 1 })
    expect(page.stepSet).not.toHaveBeenCalled()
  })
  it('limits large crown deltas to one low-sensitivity detent per callback', () => {
    const { page } = workout()
    page.editWeight(); page.onRotation({ delta: 3 })
    expect(page.weightNum).toBe('0.5')
    page.editReps(); page.onRotation({ delta: -2 })
    expect(page.repsNum).toBe('7')
  })
  it('keeps an expanded overview on screen during diagonal scrolling and allows a deliberate swipe', () => {
    const { page } = workout()
    page.pageIndex = 0
    page.overviewExpanded = 'e'
    const touch = (clientX, clientY) => [{ clientX, clientY }]
    page.touchStart({ touches: touch(200, 200) })
    page.touchMove({ touches: touch(172, 175) })
    page.touchEnd({ changedTouches: touch(108, 124) })
    expect(page.pageIndex).toBe(0)
    expect(page.interactionBlocked()).toBe(true)

    page.touchStart({ touches: touch(200, 200) })
    page.touchMove({ touches: touch(170, 195) })
    page.touchEnd({ changedTouches: touch(118, 94) })
    expect(page.pageIndex).toBe(0)

    page.touchStart({ touches: touch(200, 200) })
    page.touchEnd({ changedTouches: touch(100, 188) })
    expect(page.pageIndex).toBe(1)
  })
  it('cycles pages once per horizontal swipe', () => {
    const { page } = workout()
    page.pageIndex = 2
    page.touchStart({ touches: [{ clientX: 200, clientY: 200 }] })
    page.touchMove({ touches: [{ clientX: 150, clientY: 200 }] })
    page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 200 }] })
    expect(page.pageIndex).toBe(0)
  })
  it('gates high-frequency optical crown bursts so numbers stop immediately and never overshoot', () => {
    vi.useFakeTimers()
    try {
      const { page, ctx, s } = workout()
      const ticks = vi.fn()
      ctx.crownTick = ticks
      page.editWeight(); expect(page.selectedField).toBe('w')
      // 10 rapid optical callbacks arriving every 20ms (~180ms total) must not jump 10 steps.
      for (let i = 0; i < 10; i++) {
        page.onRotation({ delta: 1, state: i === 0 ? 1 : 2 })
        vi.advanceTimersByTime(20)
      }
      page.onRotation({ delta: 0, state: 3 })
      expect(page.weightNum).toBe('1')
      expect(ticks).toHaveBeenCalledTimes(2)
      expect(s.workout.rows[0][0].w).toBe('')
      expect(ctx.setRowValue).not.toHaveBeenCalled()
      expect(ctx.replayPendingEvents).not.toHaveBeenCalled()
      expect(ctx.save).not.toHaveBeenCalled()
      page.editWeight(); expect(page.selectedField).toBeNull()
      vi.advanceTimersByTime(301)
      page.editWeight(); expect(page.selectedField).toBe('w')
      page.openSelectedKeypad(); expect(page.keypadOn).toBe(true)
      expect(page.keypadValue).toBe('1')
      page.closeNumberKeypad()
      expect(page.selectedField).toBeNull()
      expect(ctx.router.push).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
  it('renders every rep 1:1 and stages one final V4 value per affected set after idle', async () => {
    vi.useFakeTimers()
    try {
      const { page, ctx, s } = workout()
      s.protocolVersion = 4
      s.sessionOrigin = 'phone'
      s.workout.rows[0][0].r = '1'
      const commit = vi.spyOn(ctx, 'commitSessionAction')
      ctx.stageSessionEvent = vi.fn(() => ({ protocolVersion: 4, rev: 1 }))
      page.editReps()
      const rendered = vi.fn()
      let shown = page.repsNum
      Object.defineProperty(page, 'repsNum', {
        get: () => shown,
        set: value => { shown = value; rendered(value) },
      })
      for (let i = 0; i < 9; i++) {
        page.onRotation({ delta: 4, state: i === 0 ? 1 : 2 })
        if (i < 8) await vi.advanceTimersByTimeAsync(160)
      }
      expect(rendered.mock.calls.flat()).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10'])
      expect(page.numberDraftOf().r).toBe('10')
      expect(commit).not.toHaveBeenCalled()
      expect(ctx.stageSessionEvent).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(349)
      expect(commit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(commit).toHaveBeenCalledOnce()
      expect(ctx.stageSessionEvent).toHaveBeenCalledTimes(4)
      for (let i = 0; i < 4; i++) expect(ctx.stageSessionEvent).toHaveBeenNthCalledWith(i + 1, s, expect.objectContaining({
        t: 'reps', reps: '10', sid: 's', entryInstanceId: 'e', set: i + 1, setId: 'r' + i,
      }))
      expect(s.workout.rows[0].map(row => row.r)).toEqual(['10', '10', '10', '10'])
    } finally { vi.useRealTimers() }
  })
  it('keeps reps crown haptics and display strictly 1:1 under choppy state:1/3 bursts and stalled paints', () => {
    vi.useFakeTimers()
    try {
      const { page, ctx, s } = workout()
      s.workout.rows[0][0].r = '8'
      const ticks = vi.fn()
      ctx.crownTick = ticks
      page.editReps()
      const rendered = []
      let shown = page.repsNum
      Object.defineProperty(page, 'repsNum', {
        get: () => shown,
        set: value => { shown = value; rendered.push(value) },
      })
      // Simulate choppy firmware state:1 -> state:3 bursts every 25ms across 350ms (t=0..350).
      for (let i = 0; i <= 14; i++) {
        page.onRotation({ delta: 1, state: 1 })
        page.onRotation({ delta: 0, state: 3 })
        if (i < 14) vi.advanceTimersByTime(25)
      }
      // Every vibration must correspond 1:1 with a rendered increment (zero drift/overshoot).
      expect(rendered).toEqual(['9', '10', '11'])
      expect(ticks).toHaveBeenCalledTimes(rendered.length)
      expect(page.numberDraftOf().r).toBe('11')
      // While paint gate is locked (timers stalled), extra bursts must neither vibrate nor mutate reps.
      page.armCrownPaintGate()
      for (let i = 0; i < 5; i++) page.onRotation({ delta: 1, state: 1 })
      expect(rendered).toEqual(['9', '10', '11'])
      expect(ticks).toHaveBeenCalledTimes(3)
      expect(page.numberDraftOf().r).toBe('11')
    } finally { vi.useRealTimers() }
  })
  it('saves a sustained crown adjustment after idle with exact 1:1 display and zero drift', async () => {
    vi.useFakeTimers()
    try {
      const { page, ctx, s } = workout()
      const commit = vi.spyOn(ctx, 'commitSessionAction')
      page.editWeight()
      const rendered = []
      let shown = page.weightNum
      Object.defineProperty(page, 'weightNum', {
        get: () => shown,
        set: value => { shown = value; rendered.push(value) },
      })
      for (let step = 0; step < 30; step++) {
        page.onRotation({ delta: step < 24 ? 1 : -1, state: step === 0 ? 1 : 2 })
        if (step < 29) await vi.advanceTimersByTimeAsync(160)
      }
      expect(page.numberDraftOf().w).toBe('9')
      expect(page.weightNum).toBe('9')
      expect(s.workout.rows[0][0].w).toBe('')
      await vi.advanceTimersByTimeAsync(349)
      expect(commit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(commit).toHaveBeenCalledOnce()
      expect(s.workout.rows[0][0].w).toBe('9')
      expect(rendered).toHaveLength(30)
    } finally { vi.useRealTimers() }
  })
  it('coalesces a reversal and ignores detents beyond either bound', async () => {
    vi.useFakeTimers()
    try {
      const { page, ctx, s } = workout()
      const commit = vi.spyOn(ctx, 'commitSessionAction')
      const row = s.workout.rows[0][0]
      row.r = '99998'
      page.editReps()
      for (const delta of [1, 1, -1, -1, 1]) {
        page.onRotation({ delta, state: 2 })
        await vi.advanceTimersByTimeAsync(160)
      }
      expect(page.repsNum).toBe('99998')
      await vi.advanceTimersByTimeAsync(250)
      expect(commit).toHaveBeenCalledOnce()
      row.r = '0'
      page.updateNumbers()
      page.onRotation({ delta: -1, state: 1 })
      await vi.advanceTimersByTimeAsync(400)
      expect(page.repsNum).toBe('0')
      expect(commit).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })
  it('cancels queued rendering and saves when the captured row is replaced remotely', async () => {
    vi.useFakeTimers()
    try {
      const { page, ctx, s } = workout()
      const commit = vi.spyOn(ctx, 'commitSessionAction')
      page.editReps()
      page.onRotation({ delta: 1 })
      page.onRotation({ delta: 1 })
      s.workout.rows[0][0] = { setId: 'replacement', w: '', r: '42', done: false }
      page.updateNumbers()
      await vi.advanceTimersByTimeAsync(500)
      expect(page.repsNum).toBe('42')
      expect(commit).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
  it('stops on stale units, deleted targets, completed rows and pause', async () => {
    for (const change of [s => { s.weightUnit = 'lb' }, s => { s.workout.rows[0][0].setId = 'new' }, s => { s.workout.rows[0][0].done = true }, s => { s.pausedAt = 1 }]) {
      const { page, ctx, s } = workout(); page.editWeight(); change(s); await page.onRotation({ delta: 1 })
      expect(ctx.setRowValue).not.toHaveBeenCalled()
    }
  })
  it.each(['persistence', 'storage', 'outbox', 'pending edits'])('backpressures %s without deleting accepted edits', async reason => {
    const { page, ctx, s } = workout(); page.editWeight()
    s.pendingEdits = Array.from({ length: 256 }, (_, i) => ({ eventId: 'saved-' + i }))
    if (reason !== 'pending edits') s.pendingEdits.length = 3
    ctx.persistenceStatus = () => ({ failed: reason === 'persistence' })
    ctx.storageStatus = () => ({ failed: reason === 'storage' })
    ctx.pendingCount = () => reason === 'outbox' ? 256 : 0
    const before = structuredClone(s.pendingEdits)
    await page.onRotation({ delta: 1 })
    expect(ctx.setRowValue).not.toHaveBeenCalled(); expect(s.pendingEdits).toEqual(before)
    expect(page.weightNum).toBe('0.5') // a local draft needs no storage/transport capacity
  })
  it.each([0, 1])('leaves vertical scrolling on page %s; preserves horizontal navigation', index => {
    const { page } = workout(); page.pageIndex = index
    page.touchStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.touchMove({ touches: [{ clientX: 100, clientY: 100 }] })
    page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 100 }] })
    expect(page.pageIndex).toBe(index)
    expect(page.interactionBlocked()).toBe(true)
    page.touchStart({ touches: [{ clientX: 200, clientY: 200 }] })
    page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 200 }] })
    expect(page.pageIndex).toBe(index + 1)
  })
  it.each([
    ['visible', false, 'hidden'], ['touchAxis', 'y', 'touch_axis'],
    ['trailingTapBlockedUntil', Number.MAX_SAFE_INTEGER, 'trailing_tap'],
    ['autoFocusIgnoreUntil', Number.MAX_SAFE_INTEGER, 'auto_focus'],
    ['isRest', true, 'rest'], ['paused', true, 'paused'], ['closeMode', 'end', 'close'],
    ['effortOn', true, 'effort'], ['lastOpen', true, 'last'], ['finishOn', true, 'finish'],
  ])('records why %s blocks a dot without changing the cursor', async (field, value, detail) => {
    const { page, s } = workout()
    page[field] = value; page.logInteraction = vi.fn()
    expect(await page.pickSetDot(setDotWindow(s).dots[1])).toBe(false)
    expect(page.logInteraction).toHaveBeenCalledWith('dot_blocked', expect.objectContaining({ detail, status: 'tap', setId: 'r1' }))
    expect(s.setIdx).toBe(0); expect(page.emitEvent).not.toHaveBeenCalled()
  })
  it.each(['persistence_failed', 'storage_failed', 'outbox_full', 'edit_backlog_full'])('records %s without accepting a focus event', async detail => {
    const { page, ctx, s } = workout()
    page.logInteraction = vi.fn()
    ctx.persistenceStatus = () => ({ failed: detail === 'persistence_failed' })
    ctx.storageStatus = () => ({ failed: detail === 'storage_failed' })
    ctx.pendingCount = () => detail === 'outbox_full' ? 256 : 0
    if (detail === 'edit_backlog_full') s.pendingEdits = Array.from({ length: 256 }, () => ({}))
    expect(await page.commitSetDot(setDotWindow(s).dots[1])).toBe(false)
    expect(page.logInteraction).toHaveBeenCalledWith('dot_blocked', expect.objectContaining({ detail, status: 'commit' }))
    expect(s.setIdx).toBe(0); expect(page.emitEvent).not.toHaveBeenCalled()
  })
  it('records local commit contention instead of silently losing the dot action', async () => {
    const { page, s } = workout()
    page.localCommitPending = true; page.logInteraction = vi.fn()
    expect(await page.commitSetDot(setDotWindow(s).dots[1])).toBe(false)
    expect(page.logInteraction).toHaveBeenCalledWith('local_commit_busy', {})
    expect(s.setIdx).toBe(0); expect(page.emitEvent).not.toHaveBeenCalled()
  })
  it('records one queue marker for a rapid batch so following taps can coalesce', async () => {
    vi.useFakeTimers()
    try {
      const { page, s } = workout(), target = setDotWindow(s).dots[1]
      page.logInteraction = vi.fn()
      let result
      for (let i = 0; i < 200; i++) result = page.pickSetDot(target)
      expect(page.logInteraction.mock.calls.filter(([stage]) => stage === 'dot_queued')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(120)
      await result
      expect(s.setIdx).toBe(1)
    } finally { vi.useRealTimers() }
  })
  it('records a target invalidated between the tap and durable commit', async () => {
    const { page, s } = workout(), target = setDotWindow(s).dots[1]
    page.logInteraction = vi.fn(); s.workout.rows[0].splice(1, 1)
    expect(await page.commitSetDot(target)).toBe(false)
    expect(page.logInteraction).toHaveBeenCalledWith('dot_blocked', expect.objectContaining({ detail: 'stale_target', status: 'commit' }))
    expect(page.emitEvent).not.toHaveBeenCalled()
  })
  it('picks unfinished or completed dots, retaining stable IDs', async () => {
    const { page, s } = workout(), dots = setDotWindow(s).dots
    await page.pickSetDot(dots[2]); expect(s.setIdx).toBe(2)
    s.workout.rows[0][1].done = true; await page.pickSetDot(dots[1]); expect(s.setIdx).toBe(1)
    s.workout.rows[0].splice(0, 1); await page.pickSetDot(dots[0]); expect(s.setIdx).toBe(1)
  })
})

function keypad(s = makeState(), params = {}) {
  const h = workout(s)
  h.page.selectField(params.field || 'w'); h.page.openSelectedKeypad()
  return h
}
describe('number-card tap routing', () => {
  it('selects immediately, lets the first crown detent through, and cancels on an isolated tap', async () => {
    vi.useFakeTimers()
    try {
      const { page } = workout()
      page.editWeight()
      expect(page.selectedField).toBe('w')
      page.onRotation({ delta: 1, state: 1 })
      expect(page.weightNum).toBe('0.5')
      page.editWeight() // A crown edit ended the tap pair even inside the double-tap window.
      expect(page.selectedField).toBeNull()
      expect(page.keypadOn).toBe(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(page.selectedField).toBeNull()
      expect(page.keypadOn).toBe(false)
    } finally { vi.useRealTimers() }
  })
  it('opens the same-card keypad on the second tap, but not after the window or across cards', () => {
    vi.useFakeTimers()
    try {
      const { page } = workout()
      const tap = field => {
        page.touchStart({ touches: [{ clientX: 120, clientY: 210 }] })
        page.touchEnd({ changedTouches: [{ clientX: 120, clientY: 210 }] })
        page.selectField(field)
      }
      tap('w'); vi.advanceTimersByTime(301); tap('w')
      expect(page.selectedField).toBeNull()
      expect(page.keypadOn).toBe(false)
      tap('r'); tap('w'); tap('r')
      expect(page.selectedField).toBe('r')
      expect(page.keypadOn).toBe(false)
      vi.advanceTimersByTime(300); tap('r')
      expect(page.keypadOn).toBe(true)
      expect(page.keypadField).toBe('r')
      expect(page.keypadValue).toBe('8')
      tap('w') // A delayed native click behind the modal is ignored.
      expect(page.keypadField).toBe('r')
    } finally { vi.useRealTimers() }
  })
  it('never pairs a tap across a page transition, a canceled gesture, or a remote set change', () => {
    vi.useFakeTimers()
    try {
      const { page, s } = workout()
      page.editWeight()
      page.touchStart({ touches: [{ clientX: 260, clientY: 200 }] })
      page.touchEnd({ changedTouches: [{ clientX: 100, clientY: 200 }] })
      expect(page.pageIndex).toBe(2)
      expect(page.selectedField).toBeNull()
      page.editWeight(); expect(page.keypadOn).toBe(false)
      page.showCurrent()
      page.touchStart({ touches: [{ clientX: 180, clientY: 200 }] })
      page.touchEnd({ changedTouches: [{ clientX: 180, clientY: 200 }] })
      page.editWeight(); expect(page.selectedField).toBe('w')
      page.touchCancel(); page.editWeight()
      expect(page.keypadOn).toBe(false)
      expect(page.selectedField).toBeNull()
      s.setIdx = 1
      page.editWeight(); expect(page.selectedField).toBe('w')
      expect(page.keypadOn).toBe(false)
      page.editWeight(); expect(page.keypadOn).toBe(true)
      expect(page.keypadDraftOf().target.setId).toBe('r1')
    } finally { vi.useRealTimers() }
  })
})

describe('inline official keyboard', () => {
  it('backspaces repetitions, permits weight decimals, and never persists keystrokes', () => {
    const s = makeState(); s.workout.rows[0][0].r = '125'
    const a = keypad(s, { field: 'r' })
    a.page.numberBackspace(); expect(a.page.keypadValue).toBe('12')
    a.page.numberBackspace(); expect(a.page.keypadValue).toBe('1')
    a.page.numberBackspace(); expect(a.page.keypadValue).toBe('—')
    const b = keypad(); b.page.numberKey1(); b.page.numberKeyDot(); b.page.numberKey2()
    expect(b.page.keypadValue).toBe('1.2')
    expect(b.ctx.setRowValue).not.toHaveBeenCalled()
    b.page.saveNumberKeypad(); expect(b.page.weightNum).toBe('1.2')
    expect(b.s.workout.rows[0][0].w).toBe('')
  })
  it('cancel discards the keyboard buffer but preserves an earlier crown draft', () => {
    const { page, s } = workout()
    page.editWeight(); page.onRotation({ delta: 1 }); page.openSelectedKeypad()
    page.numberKey9(); page.closeNumberKeypad()
    page.updateNumbers(); expect(page.weightNum).toBe('0.5')
    expect(s.workout.rows[0][0].w).toBe('')
  })
  it('blocks swiping through the keyboard and back closes only the keyboard', () => {
    const { page } = keypad()
    page.touchStart({ touches: [{ clientX: 250, clientY: 200 }] })
    page.touchEnd({ changedTouches: [{ clientX: 50, clientY: 200 }] })
    expect(page.pageIndex).toBe(1)
    expect(page.onBackPress()).toBe(true)
    expect(page.keypadOn).toBe(false); expect(page.pageIndex).toBe(1)
  })
  it.each(['sid','unit','deleted','done','paused','rest'])('invalidates an open keyboard on %s changes', reason => {
    const { page, s, ctx } = keypad()
    page.numberKey9()
    if (reason === 'sid') s.sid = 'new'
    if (reason === 'unit') s.weightUnit = 'lb'
    if (reason === 'deleted') s.workout.rows[0].shift()
    if (reason === 'done') s.workout.rows[0][0].done = true
    if (reason === 'paused') s.pausedAt = 1
    if (reason === 'rest') s.restUntil = Date.now() + 30000
    page.saveNumberKeypad()
    expect(page.keypadOn).toBe(false)
    expect(ctx.setRowValue).not.toHaveBeenCalled()
    expect(s.workout.rows[0].some(r => r.w === '9')).toBe(false)
  })
})

it('discards an old crown or keypad draft before a fast reconnect can send it', async () => {
  const { page, ctx, s } = workout()
  s.protocolVersion = 4
  s.sessionOrigin = 'phone'
  s.workout.rows[0][0].w = '40'
  let epoch = 'first'
  ctx.liveEpochOf = () => epoch
  page.pageIndex = 1
  page.editWeight()
  page.adjustSelectedField(1)
  expect(page.numberDraftOf()).toMatchObject({ dirtyW: true, epoch: 'first' })
  epoch = 'second'
  expect(await page.flushNumberDraft()).toBe(true)
  expect(s.workout.rows[0][0].w).toBe('40')
  page.updateNumbers()
  page.openNumberKeypad('w')
  page.numberKey('8')
  epoch = 'third'
  page.saveNumberKeypad()
  expect(s.workout.rows[0][0].w).toBe('40')
  expect(page.keypadOn).toBe(false)
})
