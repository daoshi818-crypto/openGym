import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindRuntime, runtime } from '../../../watch-app/src/lib/runtime.js'

const handlers = {}
const native = {
  jni_PrepareSport: vi.fn(), jni_BeginSport: vi.fn(), jni_IsValid: vi.fn(() => true),
  jni_EndSport: vi.fn(), jni_AbortSport: vi.fn(), jni_PauseSport: vi.fn(), jni_ResumeSport: vi.fn(),
  jni_sportPowerfulAction: vi.fn(), onHeartRate: vi.fn(fn => { handlers.hr = fn }),
  jni_GetSportReportSummary: vi.fn(() => ({ kcal: 91, avgHr: 121, maxHr: 166, duration: 900 }))
}
const resident = { start: vi.fn(), stop: vi.fn() }
const exchange = { getSync: vi.fn(() => ({ state: 'idle' })) }
afterEach(() => { delete globalThis.requireModule; delete globalThis.$app_require$; delete globalThis.systemEvent; bindRuntime({}) })

describe('BlueOS strength sport module', () => {
  it('runs lifecycle, records sets and reads authoritative summary', async () => {
    globalThis.requireModule = name => ({ SPORT_MODULE: native, SPORT_RECORD_MODULE: {}, 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js')
    expect(sport.startSportModule({ sid: 'sid' })).toBe(true)
    expect(native.jni_PrepareSport).toHaveBeenCalledWith({ key: 202 })
    expect(native.jni_BeginSport).toHaveBeenCalledWith({ key: 202 })
    handlers.hr({ bpm: 123, kcal: 42 })
    expect(sport.sportHeartRate()).toBe(123)
    expect(sport.sportCalories()).toBe(42)
    sport.recordSportSet({ name: '深蹲' }, { w: 60, r: 8 }, 30, 2, 'kg')
    expect(native.jni_sportPowerfulAction).toHaveBeenCalledWith(expect.objectContaining({ action_name: '深蹲', weightValue: 60, weightType: 0, repeat: 8, duts: 30, groups: 2 }))
    sport.pauseSportModule(true); sport.pauseSportModule(false)
    expect(native.jni_PauseSport).toHaveBeenCalledWith(1)
    expect(native.jni_ResumeSport).toHaveBeenCalledWith(1)
    expect(sport.finishSportModule()).toMatchObject({ kcal: 91, avgHr: 121, maxHr: 166, duration: 900 })
    expect(native.jni_EndSport).toHaveBeenCalledOnce()
    expect(resident.stop).toHaveBeenCalledOnce()
  })
  it('falls back without native module and aborts invalid sport', async () => {
    globalThis.requireModule = () => { throw new Error('unavailable') }
    const sport = await import('../../../watch-app/src/lib/sport-module.js')
    expect(sport.startSportModule({ sid: 'fallback' })).toBe(false)
    expect(sport.sportCalories()).toBeNull()
  })
  it('loads BlueOS features and consumes firmware event and report formats', async () => {
    const callbacks = {}
    const events = { on: vi.fn((name, cb) => { callbacks[name] = cb }), removeListener: vi.fn() }
    const sportNative = { ...native, on: events.on, removeListener: events.removeListener, jni_GetSportReportSummary: vi.fn(() => null) }
    const records = { jni_GetSportRecordList: vi.fn(() => ({ list: [{ id: 77, type: 202, rtc_start_time: 1234 }] })),
      jni_GetSportReportByTag: vi.fn(() => JSON.stringify({ calorie_str: '88', avg_hr: 120, max_hr_str: '170', sport_time: 600 })) }
    const features = { 'system.resident': resident, 'service.exchange': exchange, 'system.event': { publish: vi.fn() } }
    globalThis.requireModule = name => name === 'SPORT_MODULE' ? sportNative : name === 'SPORT_RECORD_MODULE' ? records : undefined
    globalThis.$app_require$ = name => features[name.replace('@app-module/', '')]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?firmware')
    expect(sport.startSportModule({ sid: 'firmware' })).toBe(true)
    callbacks.onReceive({ eventType: 'realTimeData', data: { clr: 0, hr: 137 } })
    expect(sport.sportHeartRate()).toBe(137)
    expect(sport.sportCalories()).toBeNull()
    callbacks.onReport({ id: 7, startTime: 9 })
    expect(sport.finishSportModule()).toMatchObject({ kcal: 88, avgHr: 120, maxHr: 170, duration: 600 })
    expect(records.jni_GetSportReportByTag).toHaveBeenCalledWith(77, 1234)
    expect(sportNative.removeListener).toHaveBeenCalledWith('onReceive', callbacks.onReceive)
  })
  it('aborts discarded sessions and makes badge open and close idempotent', async () => {
    vi.clearAllMocks()
    const nativeSport = { ...native, jni_GetSportReportSummary: vi.fn(() => ({ kcal: 0 })) }
    globalThis.requireModule = name => name === 'SPORT_MODULE' ? nativeSport : ({ 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?discard')
    expect(sport.startSportModule({ sid: 'discard' })).toBe(true)
    sport.finishSportModule({ disposition: 'discarded' })
    expect(nativeSport.jni_AbortSport).toHaveBeenCalledOnce()
    expect(nativeSport.jni_EndSport).not.toHaveBeenCalled()
    const publish = vi.fn()
    bindRuntime({})
    globalThis.systemEvent = { publish }
    const badge = await import('../../../watch-app/src/lib/watchface-badge.js')
    badge.showWatchfaceBadge(); badge.showWatchfaceBadge()
    expect(publish).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ eventName: 'common.event.TEMPSTATUS_OPEN', options: expect.objectContaining({ permissions: ['com.vivo.launcher'], params: expect.objectContaining({ appName: 'com.vivo.sport', type: 'APP' }) }) }))
    badge.hideWatchfaceBadge(); badge.hideWatchfaceBadge()
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenLastCalledWith({ eventName: 'common.event.TEMPSTATUS_CLOSE', options: { permissions: ['com.vivo.launcher'], params: { appName: 'com.vivo.sport' } } })
  })
  it('keeps positive native calories when a report later says zero', async () => {
    const receive = vi.fn()
    const sportNative = { ...native, onReceive: receive, jni_GetSportReportSummary: vi.fn(() => ({ kcal: 0 })) }
    globalThis.requireModule = name => name === 'SPORT_MODULE' ? sportNative : ({ 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?zero-kcal')
    expect(sport.startSportModule({ sid: 'zero-kcal' })).toBe(true)
    const callback = receive.mock.calls[0][0]
    callback({ data: { clr: 35 } })
    expect(sport.finishSportModule()).toMatchObject({ kcal: 35 })
  })
})
