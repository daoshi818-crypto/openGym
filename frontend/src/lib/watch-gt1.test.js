// @vitest-environment node
import { describe, expect, it, vi, afterEach } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { watchSource, stripImports, watchInteractionDeps, watchPersistence, loadWatchModule } from './watch-test-harness.js'
import * as effort from '../../../watch-app/src/lib/effort-scale.js'
import * as protocol from '../../../watch-app/src/lib/protocol.js'
import { lastTimeView } from '../../../watch-app/src/lib/watch-last-time.js'
import { sourceTemplate } from '../../../watch-app/scripts/source-template.mjs'
import { setDotWindow } from '../../../watch-app/src/lib/workout-interaction.js'

function training(scale) {
  const { ctx } = watchPersistence()
  Object.assign(ctx, { ...protocol, console, Date })
  loadWatchModule('event-id', ctx, ['allocateEventIdentity', 'rememberEventAt'])
  loadWatchModule('session', ctx, ['loadState', 'save', 'startSession', 'toggleSet', 'addSet', 'removeSet', 'addRestTime', 'nextUndone', 'calories', 'setEffort'])
  const s = ctx.startSession({ sid: 'gt1', name: '推日', exercises: [{ entryInstanceId: 'e', name: '卧推', sets: 4, reps: '8', weight: '62.5' }] })
  s.effortScale = scale; ctx.save(s)
  Object.assign(ctx, watchInteractionDeps, effort, { lastTimeView,
    startServer() {}, sendEvent() {}, pendingCount: () => 0, isConnected: () => true,
    persistenceStatus: () => ({}), synchronizationStatus: () => ({}),
    startSessionHr() {}, stopSessionHr() {}, tick() {}, restOver() {},
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    router: { push() {}, replace() {} }, brightness: {} })
  runInNewContext(stripImports(watchSource('Workout/index.ux').match(/<script>([\s\S]*?)<\/script>/)[1]).replace('export default', 'this.page ='), ctx)
  const p = Object.assign(ctx.page, ctx.page.data)
  p.onInit({})
  return { p, s, ctx }
}

const nodes = n => [n, ...(n.children || []).flatMap(nodes)]
const tree = page => sourceTemplate(watchSource(page + '/index.ux'))
const css = page => watchSource(page + '/index.ux').match(/<style>([\s\S]*?)<\/style>/)[1]
afterEach(() => vi.useRealTimers())
describe('v1.4.5 official square Wear UI contracts', () => {
  it('pre-warms the native music widget on adjacent metrics screen and releases it after idle', () => {
    const { p, ctx } = training('none')
    let releaseFn = null
    ctx.setTimeout = (fn, ms) => { if (ms === 20000) releaseFn = fn; return 1 }
    expect(p.musicWidgetSrc).toBe('')
    p.setPageIndex(2)
    expect(p.musicWidgetSrc).toContain('com.vivo.atommusic')
    p.setPageIndex(3)
    expect(p.musicWidgetSrc).toContain('com.vivo.atommusic')
    p.setPageIndex(1)
    expect(p.musicWidgetSrc).toContain('com.vivo.atommusic')
    expect(typeof releaseFn).toBe('function')
    releaseFn()
    expect(p.musicWidgetSrc).toBe('')
    expect(watchSource('Workout/index.ux')).toMatch(/<widget class="music-widget" if="\{\{ musicWidgetSrc \}\}" src="\{\{ musicWidgetSrc \}\}"><\/widget>/)
  })
  it('keeps crown feedback manual and rotation sensitivity low', () => {
    expect(watchSource('Workout/index.ux')).toContain('vibration-effectEnabled="false" rotation-sensitivity="1"')
  })
  it.each(['Index','Workout','ExerciseList','Summary'])('%s keeps a full viewport', name => {
    expect(css(name)).toMatch(/\.page\s*\{[^}]*width: 100%;[^}]*height: 100%;/)
    expect(css(name)).toContain('background-color: #000000')
    expect(watchSource(name + '/index.ux')).not.toContain('#30D158')
  })
  it('uses the source accent, surfaces and transparent-tint composite', () => {
    const c = css('Workout')
    for (const token of ['#A3E635','#0C0E12','#1C1C1E','#2C2C2E','#161D0D','#FFD60A','#FF453A']) expect(c).toContain(token)
    expect(c).toContain('.primary-button { width: 216px; height: 64px') // Fit 390×450; retain official capsule.
    expect(c).toContain('.rest-arc')
    expect(c).toContain('.edit-bar')
  })
  it('binds both number cards and keeps keypad/cancel actions without a cascade switch', () => {
    const root = tree('Workout'), all = nodes(root)
    const fields = nodes(all.find(n => n.class === 'inputs'))
    expect(fields.flatMap(n => n.action ? [n.action] : [])).toEqual(['editWeight', 'editReps'])
    const pills = nodes(all.find(n => n.class === 'edit-bar'))
    expect(pills.flatMap(n => n.action ? [n.action] : [])).toEqual(['openSelectedKeypad', 'clearFieldSelection'])
    expect(fields.some(n => n.class === 'field-cue')).toBe(false)
    expect(root.events.touchcancel).toBe('touchCancel')
  })
  it('replaces the circular primary with arrow / capsule / arrow', () => {
    const nav = nodes(tree('Workout')).find(n => n.class === 'navrow')
    expect(nav.children.map(n => n.class)).toEqual(['arrow-button','primary-button','arrow-button'])
    expect(nav.children[1].children.map(n => n.type)).toEqual(['image','text'])
    expect(nav.children[1].action).toBe('onCurrentSetAction')
    expect(watchSource('Workout/index.ux')).not.toContain('class="set-dots"')
  })
  it('keeps training, rest and controls free of nested scrolling', () => {
    const all = nodes(tree('Workout'))
    const live = all.find(n => n.class === 'screen live-screen')
    expect(nodes(live).some(n => n.type === 'list')).toBe(false)
    const controls = nodes(all.find(n => n.class === 'screen overview-screen'))
    expect(controls.some(n => n.type === 'list')).toBe(false)
    expect(controls.filter(n => n.action).map(n => n.action)).toEqual(['askEnd','onPause','onControlAddSet','onControlRemoveSet','openExercises','toggleRestSound'])
  })
  it('has the official twelve-key layout, backspace, cancel arrow and save glyph', () => {
    const all = nodes(nodes(tree('Workout')).find(n => n.class === 'number-keypad'))
    expect(all.some(n => n.type === 'list')).toBe(false)
    const rows = all.filter(n => n.class === 'num-key-row')
    expect(rows).toHaveLength(4); expect(rows.every(n => n.children.length === 3)).toBe(true)
    expect(all.some(n => n.action === 'numberBackspace')).toBe(true)
    expect(all.some(n => n.action === 'closeNumberKeypad')).toBe(true)
    expect(all.some(n => n.action === 'saveNumberKeypad')).toBe(true)
    expect(css('Workout')).toContain('border-radius: 14px') // 9dp
  })
  it('uses TodayCard and the official barbell mark without an invented start circle', () => {
    const src = watchSource('Index/index.ux')
    expect(src).toContain('class="stats"'); expect(src).toContain('class="primary"')
    expect(src).not.toContain('start-circle')
    expect(src).toContain('/common/icons/wear-logo.svg')
    expect(watchSource('common/icons/wear-logo.svg')).toContain('viewBox="0 0 352 174"')
  })
  it('matches the official rest action order and rates the exact source shortcuts', () => {
    const row = nodes(tree('Workout')).find(n => n.class === 'rrow')
    expect(row.children.map(n => n.action)).toEqual(['onRestMinus','onSkipRest','onRestPlus'])
    const { p } = training('rpe')
    p.setPageIndex(2)
    expect(p.effortChips.map(c => c.label)).toEqual(['10','9','8','≤7'])
    const { p:rir } = training('rir')
    rir.setPageIndex(2)
    expect(rir.effortChips.map(c => c.label)).toEqual(['0','1','2','3+'])
  })
  it.each(['rpe','rir','none'])('preserves real %s selection and never opens the picker on entry', scale => {
    const { p } = training(scale)
    expect(p.effortScaleLabel).toBe(scale === 'none' ? '' : scale.toUpperCase())
    expect(p.effortEntryOn).toBe(scale !== 'none'); expect(p.effortOn).toBe(false)
  })
  it('preserves RIR zero and the completed-row identity during rest', () => {
    const { p,s,ctx } = training('rir')
    Object.assign(s.workout.rows[0][0], {done:true,at:Date.now(),effortKind:'rir',rir:0})
    s.setIdx=1; s.restUntil=Date.now()+90000; ctx.save(s); p.state=s; p.refresh()
    expect(p.effortNumber).toBe('0'); expect(p.effortTarget.setId).toBe(s.workout.rows[0][0].setId)
  })
  it('navigates Overview / Set / Metrics / Music without mutating the workout', () => {
    const {p,s}=training('none'), before=JSON.stringify(s.workout)
    const swipe = dx => { p.touchStart({touches:[{clientX:180,clientY:180}]}); p.touchEnd({changedTouches:[{clientX:180+dx,clientY:180}]}) }
    expect(p.pageIndex).toBe(1); swipe(100); expect(p.pageIndex).toBe(0)
    swipe(-100); expect(p.pageIndex).toBe(1)
    swipe(-100); expect(p.pageIndex).toBe(2)
    swipe(-100); expect(p.pageIndex).toBe(3); expect(p.musicWidgetSrc).toContain('com.vivo.atommusic')
    swipe(-100); expect(p.pageIndex).toBe(0); expect(JSON.stringify(s.workout)).toBe(before)
    p.showCurrent(); expect(p.pageIndex).toBe(1)
  })
  it('keeps exactly two metric pages even without HR and clamps both ends', () => {
    const {p}=training('none')
    expect(p.metricPages.map(x=>x.key)).toEqual(['numbers','zones','muscles'])
    p.stepMetrics(1); p.stepMetrics(1); expect(p.metricKind).toBe('muscles')
    p.stepMetrics(-1); p.stepMetrics(-1); expect(p.metricKind).toBe('numbers')
  })
  it('defers persisted downlinks behind another page instead of rebuilding hidden UI', () => {
    const {p}=training('none'); p.visible=false; p.refresh=vi.fn(); p.adoptSession=vi.fn()
    expect(p.onSyncUpdate({sid:p.state.sid,exercises:[]},{persisted:true}).deferred).toBe(true)
    expect(p.refresh).not.toHaveBeenCalled(); expect(p.adoptSession).not.toHaveBeenCalled()
  })
  it('ignores hidden and finished crown events before Metrics navigation', () => {
    const {p}=training('none'); p.pageIndex=2; p.visible=false
    p.onRotation({delta:1}); expect(p.metricIndex).toBe(0)
    p.visible=true; p.onRotation({delta:1,state:3}); expect(p.metricIndex).toBe(0)
    p.onRotation({delta:1}); expect(p.metricKind).toBe('zones')
  })
  it('resumes from the paused primary without completing or undoing a row', () => {
    const {p}=training('none'); p.paused=true; p.onPause=vi.fn(); p.onComplete=vi.fn(); p.onUndo=vi.fn()
    p.onCurrentSetAction(); expect(p.onPause).toHaveBeenCalledOnce()
    expect(p.onComplete).not.toHaveBeenCalled(); expect(p.onUndo).not.toHaveBeenCalled()
  })
  it('shows the true next set number across exercise boundaries without extra Overview actions', () => {
    const {p,s}=training('rpe'); s.workout.rows[0].forEach(r=>{r.done=true;r.at=Date.now()})
    s.setIdx=3; s.workout.exercises.push({entryInstanceId:'b',name:'划船'})
    s.workout.rows.push([{setId:'b1',done:false}]); p.state=s; p.updateOfficialViews()
    expect(p.nextOfficial).toBe('划船，第 1 组')
    expect(nodes(tree('Workout')).some(n=>n.action==='openLastEffort')).toBe(false)
  })
  it('opens end confirmation from Overview and ignores the opening tap on the new button', () => {
    vi.useFakeTimers()
    const { p } = training('none')
    p.saveEnd = vi.fn()
    p.openFinish()
    expect(p.pageIndex).toBe(0)
    p.askEnd()
    expect(p.closeMode).toBe('end')
    p.confirmEnd()
    expect(p.saveEnd).not.toHaveBeenCalled()
    vi.advanceTimersByTime(300)
    p.confirmEnd()
    expect(p.saveEnd).toHaveBeenCalledOnce()
  })
  it('opens the current exercise from controls without moving the cursor', () => {
    const { p, ctx } = training('none')
    ctx.router.push = vi.fn()
    p.setPageIndex(0)
    p.openExercises()
    expect(ctx.router.push).toHaveBeenCalledWith({ uri: '/ExerciseList', params: { detailEx: '0' } })
    expect(ctx.loadState()).toMatchObject({ exIdx: 0, setIdx: 0 })
  })
  it('bundles source-derived vectors without image scripts, fonts or external links', () => {
    const names=readdirSync(new URL('../../../watch-app/src/common/icons/',import.meta.url)).filter(n=>n.startsWith('wear-'))
    expect(names.length).toBeGreaterThan(10)
    for(const name of names) expect(watchSource('common/icons/'+name)).not.toMatch(/<(script|text|image|foreignObject)\b|href=|url\(/i)
    for(const page of ['Index','Workout','ExerciseList','Summary']) expect(watchSource(page+'/index.ux')).not.toMatch(/[\p{Extended_Pictographic}\uFE0F✓▶♥↶]/u)
  })
  it('retains discard confirmation and effort while removing non-upstream Overview actions', () => {
    const src=watchSource('Workout/index.ux')
    for(const action of ['askAbandon','abandonEnd','openExercises','openEffort','confirmEffort','clearEffort']) expect(src).toContain('onclick="'+action+'"')
    expect(src).toContain("closeMode === 'abandon'")
    for (const action of ['openLastEffort','openLast']) expect(src).not.toContain('onclick="'+action+'"')
    for (const action of ['openSetMenu','closeSetMenu','onMenuAddSet']) expect(src).toContain('onclick="'+action+'"')
    expect(src).toContain('onclick="onMenuRemoveSet(item)"')
    expect(src).not.toContain('class="flag"')
  })
  it('guards rest buttons for 1s after completion and switches to Overview after the last set', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T02:00:00Z'))
    const { p, ctx } = training('none')
    const s = ctx.loadState()
    s.workout.exercises[0].sets = 2
    s.workout.exercises[0].restSec = 60
    s.workout.rows[0] = s.workout.rows[0].slice(0, 2)
    ctx.save(s); p.stateOf(ctx.loadState()); p.refresh()
    await p.onComplete()
    expect(p.isRest).toBe(true)
    expect(p.pageIndex).toBe(1)
    const initialRest = ctx.loadState().restUntil
    // Within 1s after completing a set, accidental taps on -15s / Skip / +15s are ignored.
    p.onRestMinus()
    p.onRestPlus()
    expect(await p.onSkipRest()).toBeUndefined()
    expect(ctx.loadState().restUntil).toBe(initialRest)
    vi.advanceTimersByTime(1001)
    // Immediate rest +/-15 updates UI without waiting for async write, then coalesces on skip.
    expect(p.restTotalLabel).toBe('1:00')
    p.onRestPlus()
    expect(p.restTotalLabel).toBe('1:15')
    expect(await p.onSkipRest()).toBe(true)
    expect(p.isRest).toBe(false)
    vi.advanceTimersByTime(1001)
    // Completing the final set switches directly to Overview (page 0).
    await p.onComplete()
    expect(p.allFinished).toBe(true)
    expect(p.pageIndex).toBe(0)
  })
  it('shows warmup and per-side badges on Set and Up Next and supports timed-hold countdown cues', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T02:00:00Z'))
    const { p, ctx } = training('none')
    const cues = vi.fn()
    ctx.holdTick = cues
    const s = ctx.loadState()
    s.workout.exercises[0].reps = '8秒'
    s.workout.rows[0][0].r = '8'
    s.workout.rows[0][0].side = 'L'
    s.workout.rows[0][1].r = '8'
    s.workout.rows[0][1].warmup = true
    s.workout.rows[0][1].side = 'R'
    ctx.save(s)
    p.stateOf(ctx.loadState())
    p.refresh()
    expect(p.groupLabel).toContain('左侧')
    expect(p.holdTimed).toBe(true)

    // Tapping primary starts the timed hold instead of immediately marking done.
    p.onCurrentSetAction()
    expect(p.holdActive).toBe(true)
    expect(p.holdWarn).toBe(false)
    vi.advanceTimersByTime(4000)
    p.tickClock()
    expect(p.holdWarn).toBe(true)
    expect(cues).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    p.tickClock()
    expect(cues).toHaveBeenCalledTimes(1)
    // Finishing mid-hold logs the actual seconds held (5s) and advances to next set with Up Next badges.
    await p.onCurrentSetAction()
    expect(p.holdActive).toBe(false)
    expect(ctx.loadState().workout.rows[0][0]).toMatchObject({ done: true, r: '5' })
    expect(p.nextSetLabel).toContain('热身 · 右侧')
  })
  it('undoes the last completed set from the minimalist rest screen after the 1s guard', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T02:00:00Z'))
    const { p, ctx } = training('none')
    const s = ctx.loadState(); s.workout.exercises[0].restSec = 60; ctx.save(s)
    p.stateOf(ctx.loadState()); p.refresh()
    await p.onComplete()
    expect(p.isRest).toBe(true)
    const sent = []
    const emit = p.emitEvent.bind(p)
    p.emitEvent = e => { sent.push(e.t); return emit(e) }
    expect(p.onUndoLastSet()).toBeUndefined()
    expect(ctx.loadState().workout.rows[0][0].done).toBe(true)
    vi.advanceTimersByTime(1001)
    await p.onUndoLastSet()
    const after = ctx.loadState()
    expect(after.workout.rows[0][0].done).toBe(false)
    expect(after.restUntil || 0).toBe(0)
    expect(after.setIdx).toBe(0)
    expect(p.isRest).toBe(false)
    expect(sent).toEqual(['unset', 'rest', 'focus'])
    expect(watchSource('Workout/index.ux')).toContain('onclick="onUndoLastSet"')
  })
  it('names the superset partner, applies the custom accent and prompts after 20 idle minutes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T02:00:00Z'))
    const { p, ctx } = training('none')
    const s = ctx.loadState()
    s.workout.exercises[0].sg = 'A'
    s.workout.exercises.push({ entryInstanceId: 'b', name: '划船', sg: 'A', sets: 1, reps: '10' })
    s.workout.rows.push([{ setId: 'b1', w: '30', r: '10', done: false }])
    s.accent = '#38BDF8'; s.accentInk = '#0C0E12'
    ctx.save(s); p.stateOf(ctx.loadState()); p.refresh()
    expect(p.supersetPartner(ctx.loadState(), 0)).toBe('划船')
    expect(p.supersetPartner(ctx.loadState(), 1)).toBe('卧推')
    expect(p.accentColor).toBe('#38BDF8')
    p.markActivity()
    vi.advanceTimersByTime(19 * 60 * 1000); p.tickClock()
    expect(p.idlePromptOn).toBe(false)
    vi.advanceTimersByTime(60 * 1000 + 1); p.tickClock()
    expect(p.idlePromptOn).toBe(true)
    p.dismissIdlePrompt()
    expect(p.idlePromptOn).toBe(false)
    vi.advanceTimersByTime(20 * 60 * 1000 + 1); p.tickClock()
    expect(p.idlePromptOn).toBe(true)
    p.finishFromIdlePrompt()
    expect(p.idlePromptOn).toBe(false); expect(p.pageIndex).toBe(0)
  })
  it('rotates focus round-robin within superset groups in session nextUndone', () => {
    const { ctx } = watchPersistence()
    Object.assign(ctx, { ...protocol, console, Date })
    loadWatchModule('event-id', ctx, ['allocateEventIdentity', 'rememberEventAt'])
    loadWatchModule('session', ctx, ['loadState', 'save', 'startSession', 'toggleSet', 'nextUndone'])
    const s = ctx.startSession({
      sid: 'sg1',
      name: '超级组',
      exercises: [
        { entryInstanceId: 'e1', name: '卧推', sg: 'A', sets: 2, reps: '8', weight: '60' },
        { entryInstanceId: 'e2', name: '划船', sg: 'A', sets: 2, reps: '8', weight: '50' },
        { entryInstanceId: 'e3', name: '侧平举', sets: 1, reps: '12', weight: '10' },
      ],
    })
    ctx.toggleSet(s, true)
    expect(ctx.nextUndone(s)).toEqual({ exIdx: 1, setIdx: 0 })
    s.exIdx = 1; s.setIdx = 0; ctx.toggleSet(s, true)
    expect(ctx.nextUndone(s)).toEqual({ exIdx: 0, setIdx: 1 })
    s.exIdx = 0; s.setIdx = 1; ctx.toggleSet(s, true)
    expect(ctx.nextUndone(s)).toEqual({ exIdx: 1, setIdx: 1 })
    s.exIdx = 1; s.setIdx = 1; ctx.toggleSet(s, true)
    expect(ctx.nextUndone(s)).toEqual({ exIdx: 2, setIdx: 0 })
  })
  it('removes the last unfinished set, preserves completed sets and reports committed additions', async () => {
    const { p, ctx, s } = training('none')
    ctx.replayPendingEvents = () => {}
    ctx.crownTick = vi.fn()
    p.visible = true
    p.onMenuRemoveSet = vi.fn(async () => { p.setMenuNotice = '已删除第 3 组'; return true })
    p.onMenuAddSet = vi.fn(async () => { p.setMenuNotice = '已添加第 4 组'; return true })
    const rows = s.workout.rows[0]
    rows[3].done = true
    ctx.save(s)
    p.refresh()
    expect(p.canControlRemoveSet).toBe(true)
    await p.onControlRemoveSet()
    expect(p.controlNotice).toBe('已删第 3 组')
    await p.onControlAddSet()
    expect(p.ctrlAddSub).toMatch(/^当前 \d+ 组$/)
    expect(p.controlNotice).toBe('已添加第 4 组')
    expect(ctx.crownTick).toHaveBeenCalledTimes(2)
    p.state.workout.rows[0].forEach(r => { r.done = true })
    await p.onControlRemoveSet()
    expect(p.controlNotice).toBe('仅剩 1 组或已全完成')
    expect(ctx.crownTick).toHaveBeenCalledTimes(2)
  })
  it('persists RPE/RIR inside the atomic transaction and emits immediate V4 single-point effort events', async () => {
    const { p, ctx } = training('rpe')
    const sentLive = []
    const s = ctx.loadState()
    s.protocolVersion = 4
    s.sessionOrigin = 'phone'
    s.phoneSession = { sid: s.sid, generation: 'gen-1' }
    ctx.save(s)
    ctx.runtime().rpc = { connected: true, v4Ready: true, connectionGeneration: 1, linkEpoch: 'test-link', ackEpoch: 'test-link' }
    ctx.runtime().phoneSessionPresence = { active: true, sid: s.sid, generation: 'gen-1', lastSeenAt: Date.now() }
    ctx.runtime().sendLiveEvent = ev => sentLive.push(ev)
    ctx.sendEvent = obj => {
      if (ctx.runtime().sessionDraft) { ctx.stageSessionEvent(ctx.runtime().sessionDraft, obj); return true }
      return false
    }
    p.stateOf(ctx.loadState())
    p.refresh()
    // Open effort on current set, save RPE 8.5, verify durable watch storage + immediate single-point V4 event.
    p.openEffort()
    expect(p.effortOn).toBe(true)
    p.effortDraft = 8.5
    await p.confirmEffort()
    expect(ctx.loadState().workout.rows[0][0].rpe).toBe(8.5)
    expect(ctx.loadState().pendingEdits || []).toEqual([])
    expect(sentLive).toHaveLength(1)
    expect(sentLive[0]).toMatchObject({
      t: 'effort', protocolVersion: 4, phoneLed: true, sid: s.sid,
      entryInstanceId: 'e', setId: s.workout.rows[0][0].setId,
      scale: 'rpe', value: 8.5, clear: false,
    })
    // Re-edit RPE to 9.5 and then clear to null.
    p.openEffort(); p.effortDraft = 9.5; await p.confirmEffort()
    expect(ctx.loadState().workout.rows[0][0].rpe).toBe(9.5)
    expect(sentLive[1]).toMatchObject({ t: 'effort', value: 9.5, clear: false })
    p.openEffort(); await p.clearEffort()
    expect(ctx.loadState().workout.rows[0][0].rpe).toBeUndefined()
    expect(sentLive[2]).toMatchObject({ t: 'effort', value: null, clear: true })
    // Phone V4 live effort arrives even if phone clock is behind watch clock.
    p.onRemoteEffort({ t: 'effort', protocolVersion: 4, sid: s.sid, ex: 0, set: 1, scale: 'rpe', value: 7.5, clear: false, effortVersion: 1 })
    expect(ctx.loadState().workout.rows[0][0].rpe).toBe(7.5)
  })
})
