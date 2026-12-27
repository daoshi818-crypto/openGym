import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { projectCard } from '../../../watch-app/src/widgets/TrainingCard/card-model.js'

const now = new Date(2026, 10, 2, 12).getTime()
const hour = 3600000
const summary = { workout: '推部训练', totalMinutes: 65, volume: 5230, sets: 13, savedAt: now }
const session = {
  active: true, protocolVersion: 3, startedAt: now - 1930000, exIdx: 0, setIdx: 2,
  workout: {
    name: '推部训练',
    exercises: [{ name: '杠铃卧推' }],
    rows: [[{ done: true }, { done: true }, { w: 62.5, r: 8 }, { w: 62.5, r: 8 }]],
  },
}
const rest = { ...session, restUntil: now + 84000, restTargetSec: 120, hr: { last: 118, sampleAt: now - 5000 } }
const completed = { ...session, workout: { ...session.workout, rows: [[{ done: true }, { done: true }]] } }

describe('TrainingCard projection', () => {
  it.each([
    ['conflict', { session: rest, summary, conflict: { watchSid: 'w', phoneSid: 'p' } }, { route: '/Index', tone: '#FF9F0A' }],
    ['rest', { session: rest }, { countdown: '1:24', progressWidth: '70%', badge: '118', badgeColor: '#FF453A', nextTitle: '杠铃卧推', nextPrescription: '62.5kg×8' }],
    ['paused', { session: { ...rest, pausedAt: now, pausedMs: 60000 } }, { metricTime: '已练 31:10', badge: '2/4 组', route: '/Workout' }],
    ['complete', { session: completed }, { metricTime: '已练 32:10 · 2 组', progressWidth: '100%', action: '前往结算' }],
    ['active', { session }, { title: '杠铃卧推', group: '第 3/4 组', prescription: '62.5 kg × 8', badge: '已练 32:10', progress: '2/4' }],
    ['summary', { summary }, { badge: '今天', metricTime: '1小时05分', metricLabel: '总量', metricValue: '5,230 kg', route: '/Summary' }],
    ['idle', { notice: '等待手机连接', conflict: {} }, { detail: '等待手机连接', route: '/Index' }],
  ])('projects %s', (mode, input, expected) => {
    expect(projectCard(input, now)).toMatchObject({ mode, ...expected })
  })

  it('warns for the final ten seconds and returns to training at the exact deadline', () => {
    const session = { ...rest, restUntil: now + 10000 }
    expect(projectCard({ session }, now - 1).restWarn).toBe(false)
    expect(projectCard({ session }, now)).toMatchObject({ mode: 'rest', status: '即将结束', restWarn: true, tone: '#FF9F0A' })
    expect(projectCard({ session }, now + 9999).countdown).toBe('0:01')
    expect(projectCard({ session }, now + 10000)).toMatchObject({ mode: 'active', restWarn: false })
  })

  it('ignores expired legacy sessions and pending closes while keeping resumed and v4 sessions', () => {
    const legacy = { ...session, startedAt: now - 7 * hour }
    expect(projectCard({ session: legacy, summary }, now).mode).toBe('summary')
    expect(projectCard({ session: { ...session, startedAt: now - 6 * hour } }, now).mode).toBe('idle')
    expect(projectCard({ session: { ...legacy, segmentStartedAt: now - hour } }, now).mode).toBe('active')
    expect(projectCard({ session: { ...legacy, protocolVersion: 4 } }, now).mode).toBe('active')
    expect(projectCard({ session: { ...completed, closeIntent: { disposition: 'saved' } }, summary }, now).mode).toBe('summary')
  })

  it('preserves long titles and large values and validates color without mutating input', () => {
    const name = '很长的动作名称'.repeat(40)
    const row = Object.freeze({ w: '99999.999', r: '99999', done: false })
    const state = Object.freeze({ ...session, pendingStart: true, accent: '#1133ff', accentInk: '#FFFFFF',
      weightUnit: 'lb', workout: { exercises: [{ name }], rows: [[row]] }, setIdx: 0 })
    expect(projectCard({ session: state }, now)).toMatchObject({ mode: 'active', title: name, prescription: '99999.999 lb × 99999',
      accent: '#1133ff', accentInk: '#FFFFFF', status: '离线训练' })
    expect(projectCard({ session: { ...state, accent: '#fff', accentInk: 'red' } }, now))
      .toMatchObject({ accent: '#A3E635', accentInk: '#0C0E12' })
    expect(projectCard({ session: { ...session, workout: { exercises: [{ name, reps: '60秒' }], rows: [[{ r: 60 }]] } } }, now))
      .toMatchObject({ mode: 'active', prescription: '60 秒' })
    expect(projectCard({ session: { active: true, protocolVersion: 4, workout: {} } }, now).mode).toBe('idle')
  })

  it('falls back from zero volume, preserves zero sets and handles missing dates and stats', () => {
    expect(projectCard({ summary: { ...summary, volume: 0, sets: 0, savedAt: now - 86400000 } }, now))
      .toMatchObject({ metricLabel: '完成组数', metricValue: '0 组', badge: '昨天' })
    expect(projectCard({ summary: { sets: [{}], accent: '#ABCDEF', accentInk: '#101010' } }, now))
      .toMatchObject({ metricTime: '未记录', metricValue: '1 组', badge: '', accent: '#ABCDEF', accentInk: '#101010' })
    expect(projectCard({ summary: { workout: '计划', savedAt: now - 3 * 86400000 } }, now).badge).toBe('10/30')
    expect(projectCard({ notice: '太长了'.repeat(20) }, now).detail).toBe('打开手机 OpenGym 开始训练')
  })

  it('dims recent heart rate and falls back to elapsed time for missing or expired samples', () => {
    expect(projectCard({ session: rest }, now + 60000)).toMatchObject({ hasHeart: true, badgeColor: '#8E8E93' })
    expect(projectCard({ session: rest }, now + 300000)).toMatchObject({ hasHeart: false, badge: '已练 37:10' })
    expect(projectCard({ session: { ...session, hr: { last: 0, sampleAt: now } } }, now).hasHeart).toBe(false)
  })

  it('uses the next superset partner if the focused group is already done', () => {
    const state = { ...session, setIdx: 0, workout: {
      exercises: [{ name: '卧推', sg: 'a' }, { name: '划船', sg: 'a' }],
      rows: [[{ done: true }, { w: 60, r: 8 }], [{ w: 55, r: 10 }]],
    } }
    expect(projectCard({ session: state }, now)).toMatchObject({ title: '划船', prescription: '55 kg × 10' })
  })
})

const ux = readFileSync(new URL('../../../watch-app/src/widgets/TrainingCard/index.ux', import.meta.url), 'utf8')
const script = ux.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '').replace('export default', 'this.definition =')

function mount(values = {}) {
  let at = now
  let serial = 0
  const timers = new Map()
  const storage = {
    getSync: vi.fn(({ key }) => values[key]),
    set: vi.fn(), setSync: vi.fn(), delete: vi.fn(), clear: vi.fn(),
  }
  const router = { push: vi.fn() }
  const setInterval = vi.fn((callback, delay) => {
    expect(Function.prototype.toString.call(callback)).toMatch(/^function\s*\(/)
    timers.set(serial, callback)
    return serial++
  })
  const clearInterval = vi.fn(id => timers.delete(id))
  const context = { projectCard: input => projectCard(input, at), storage, router, setInterval, clearInterval }
  runInNewContext(script, context)
  const page = Object.assign(context.definition, context.definition.data)
  return { page, storage, router, timers, setInterval, clearInterval,
    tick(time) { at = time; for (const callback of [...timers.values()]) callback() } }
}

describe('TrainingCard BlueOS page lifecycle', () => {
  it('samples the four keys on init and show, then changes rest to active without duplicate timers', () => {
    const values = { session_state: rest }
    const { page, storage, timers, setInterval, clearInterval, tick } = mount(values)
    page.onInit()
    expect(page.card.mode).toBe('rest')
    expect(timers.size).toBe(0)
    page.onShow()
    page.onShow()
    expect(storage.getSync.mock.calls.slice(0, 5).map(([arg]) => arg.key))
      .toEqual(['session_state', 'summary_last', 'phone_session_conflict_v1', 'last_notice', 'watch_home_card_v1'])
    expect(storage.getSync).toHaveBeenCalledTimes(15)
    expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000])
    tick(now + 74000)
    expect(page.card.restWarn).toBe(true)
    tick(now + 84000)
    expect(page.card.mode).toBe('active')
    expect(setInterval.mock.calls.map(([, ms]) => ms)).toEqual([1000, 15000])
    expect(clearInterval).toHaveBeenCalledWith(0)
    expect(timers.size).toBe(1)
    values.phone_session_conflict_v1 = { watchSid: 'w', phoneSid: 'p' }
    tick(now + 99000)
    expect(page.card.mode).toBe('conflict')
    expect(timers.size).toBe(0)
  })

  it.each([
    ['idle', {}], ['summary', { summary_last: summary }], ['paused', { session_state: { ...session, pausedAt: now } }],
    ['complete', { session_state: completed }], ['conflict', { phone_session_conflict_v1: { watchSid: 'w' } }],
  ])('uses no timer for %s', (mode, values) => {
    const { page, setInterval } = mount(values)
    page.onInit()
    page.onShow()
    expect(page.card.mode).toBe(mode)
    expect(setInterval).not.toHaveBeenCalled()
  })

  it('cleans up on hide and destroy and ignores a queued callback after hiding', () => {
    const { page, timers, clearInterval, storage } = mount({ session_state: session })
    page.onShow()
    const callback = timers.get(0)
    page.onHide()
    expect(clearInterval).toHaveBeenCalledWith(0)
    callback()
    expect(storage.getSync).toHaveBeenCalledTimes(5)
    page.onShow()
    page.onDestroy()
    expect(clearInterval).toHaveBeenCalledWith(1)
    expect(timers.size).toBe(0)
  })

  it('ignores legacy expiry without modifying shared storage and tolerates per-key read failures', () => {
    const state = Object.freeze({ ...session, startedAt: now - 7 * hour })
    const { page, storage, setInterval } = mount({ session_state: state, summary_last: summary })
    storage.getSync.mockImplementationOnce(() => { throw new Error('unavailable') })
    page.onInit()
    page.onShow()
    expect(page.card.mode).toBe('summary')
    expect(setInterval).not.toHaveBeenCalled()
    for (const method of ['set', 'setSync', 'delete', 'clear']) expect(storage[method]).not.toHaveBeenCalled()
  })

  it.each([
    ['/Workout', { session_state: session }], ['/Summary', { summary_last: summary }], ['/Index', {}],
  ])('opens %s by deeplink and uses the local path on a thrown error', (route, values) => {
    const { page, router } = mount(values)
    page.onInit()
    const uri = 'hap://app/com.zcode.gymtimer' + route
    page.openApp()
    expect(router.push.mock.calls).toEqual([[{ uri }]])
    router.push.mockClear()
    router.push.mockImplementationOnce(() => { throw new Error('unsupported URI') })
    page.openApp()
    expect(router.push.mock.calls).toEqual([[{ uri }], [{ uri: route }]])
  })

  it('projects daily rhythm card from watch_home_card_v1 in kg and switches to today summary when trained today', () => {
    const homeCard = {
      todayRoutine: { rid: 'r-pull', name: '拉部训练', exCount: 5, setCount: 16 },
      homeCard: { weekDays: [1, 0, 1, 0, 1, 0, 0], lastWorkout: { name: '推部训练', savedAt: now - 2 * 86400000, volumeKg: 5230, sets: 13, minutes: 64 } },
    }
    const oldSummary = { ...summary, savedAt: now - 2 * 86400000 }
    const daily = projectCard({ summary: oldSummary, homeCard }, now)
    expect(daily).toMatchObject({ mode: 'daily', status: '本周 3 练', title: '下次 · 拉部训练', weekCount: 3, route: '/Index' })
    expect(daily.detail).toContain('5,230 kg')
    expect(daily.detail).not.toContain('t')
    expect(daily.weekDays).toHaveLength(7)

    const todaySum = projectCard({ summary: { ...summary, prCount: 2, avgHr: 118, calories: 382 }, homeCard }, now)
    expect(todaySum).toMatchObject({ mode: 'summary', isToday: true, prCount: 2, metricValue: '5,230 kg', route: '/Summary' })
    expect(todaySum.subline).toContain('13 组')
  })
})
