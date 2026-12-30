import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindRuntime, runtime } from '../../../watch-app/src/lib/runtime.js'

const handlers = {}
const native = {
  jni_PrepareSport: vi.fn(), jni_PreSubHr: vi.fn(), jni_BeginSport: vi.fn(), jni_IsValid: vi.fn(() => true),
  jni_EndSport: vi.fn(), jni_AbortSport: vi.fn(), jni_PauseSport: vi.fn(), jni_ResumeSport: vi.fn(),
  jni_sportPowerfulAction: vi.fn(), onHeartRate: vi.fn(fn => { handlers.hr = fn }),
  jni_GetSportReportSummary: vi.fn(() => ({ kcal: 91, avgHr: 121, maxHr: 166, duration: 900 }))
}
const resident = { start: vi.fn(), stop: vi.fn() }
const exchange = { getSync: vi.fn(() => ({ state: 'idle' })) }
afterEach(() => {
  delete globalThis.requireModule
  delete globalThis.$app_require$
  delete globalThis.systemEvent
  runtime().sportModule = null
  runtime().sportModulePending = null
  runtime().sportModuleFinal = null
  bindRuntime({})
})

describe('BlueOS strength sport module', () => {
  it('runs lifecycle, records sets and reads authoritative summary', async () => {
    globalThis.requireModule = name => ({ SPORT_MODULE: native, SPORT_RECORD_MODULE: {}, 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js')
    expect(sport.startSportModule({ active: true, sid: 'sid' })).toBe(true)
    expect(native.jni_PrepareSport).toHaveBeenCalledWith({ key: 202 })
    expect(native.jni_PreSubHr).toHaveBeenCalledWith({ key: 202 })
    expect(native.jni_BeginSport).toHaveBeenCalledWith({ key: 202 })
    handlers.hr({ bpm: 123, kcal: 42 })
    expect(sport.sportHeartRate()).toBe(123)
    expect(sport.sportCalories()).toBe(42)
    sport.recordSportSet({ name: '深蹲' }, { w: 60, r: 8 }, 30, 2, 'kg')
    expect(native.jni_sportPowerfulAction).toHaveBeenCalledWith(expect.objectContaining({ action_name: '深蹲', weightValue: 6000, weightType: 0, repeat: 8, duts: 30, groups: 2 }))
    sport.pauseSportModule(true); sport.pauseSportModule(false)
    expect(native.jni_PauseSport).toHaveBeenCalledWith(1)
    expect(native.jni_ResumeSport).toHaveBeenCalledWith(1)
    expect(sport.finishSportModule()).toMatchObject({ kcal: 91, avgHr: 121, maxHr: 166, duration: 900 })
    expect(native.jni_EndSport).toHaveBeenCalledOnce()
    expect(resident.stop).toHaveBeenCalledOnce()
  })
  it('scales native weights, controls AOD and reads a delayed tagged report', async () => {
    const callbacks = {}
    const device = { ...native, on: (key, cb) => { callbacks[key] = cb },
      jni_setSportAODState: vi.fn(), jni_wdg_keeplive: vi.fn(), jni_sendSkippingRemind: vi.fn(),
      jni_sportPowerfulAction: vi.fn(() => true), jni_EndSport: () => setTimeout(() => callbacks.onReport({ id: 21, startTime: 42 }), 20) }
    const report = { jni_GetSportReportByTag: vi.fn(() => ({ data: JSON.stringify({ data: JSON.stringify({
      average_rate: 130, max_rate: 170, aerobic_training: 32, anaerobic_training: 2.4, recovery_time_hh: 2, recovery_time_mm: 15,
    }) }) })) }
    globalThis.requireModule = key => ({ SPORT_MODULE: device, SPORT_REPORT_MODULE: report })[key]
    const sport = await import('../../../watch-app/src/lib/sport-module.js')
    sport.startSportModule({ active: true, sid: 'effects' })
    expect(device.jni_setSportAODState).toHaveBeenCalledWith(1)
    runtime().keepSportAlive()
    runtime().playSportRemind()
    expect(device.jni_wdg_keeplive).toHaveBeenCalledTimes(2)
    expect(device.jni_sendSkippingRemind).toHaveBeenCalledWith(3)
    for (const [w, weightValue] of [[27, 2700], [27.5, 2750], [0, -1], ['', -1]]) {
      sport.recordSportSet({}, { w, r: 0 }, 5, 1, 'kg')
      expect(device.jni_sportPowerfulAction).toHaveBeenLastCalledWith(expect.objectContaining({ weightValue, repeat: -1 }))
    }
    expect(await sport.finishSportModule()).toMatchObject({ avgHr: 130, maxHr: 170, aerobicEffect: 3.2, anaerobicEffect: 2.4, recoveryMinutes: 135 })
    expect(report.jni_GetSportReportByTag).toHaveBeenCalledWith(21, 42)
    expect(device.jni_setSportAODState).toHaveBeenLastCalledWith(0)
    runtime().playSportRemind()
    expect(device.jni_sendSkippingRemind).toHaveBeenCalledOnce()
  })
  it('falls back without native module and aborts invalid sport', async () => {
    globalThis.requireModule = () => { throw new Error('unavailable') }
    const sport = await import('../../../watch-app/src/lib/sport-module.js')
    expect(sport.startSportModule({ active: true, sid: 'fallback' })).toBe(false)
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
    expect(sport.startSportModule({ active: true, sid: 'firmware' })).toBe(true)
    callbacks.onReceive({ eventType: 'realTimeData', data: { clr: 0, hr: 137 } })
    expect(sport.sportHeartRate()).toBe(137)
    expect(sport.sportCalories()).toBeNull()
    callbacks.onReport({ id: 7, startTime: 9 })
    expect(sport.finishSportModule()).toMatchObject({ kcal: 88, avgHr: 120, maxHr: 170, duration: 600 })
    expect(records.jni_GetSportReportByTag).toHaveBeenCalledWith(7, 9)
    expect(sportNative.removeListener).toHaveBeenCalledWith('onReceive', callbacks.onReceive)
  })
  it('extracts bounded GT1 chart and full native report metrics', async () => {
    const callbacks = {}
    const nativeSport = { ...native, on: (name, cb) => { callbacks[name] = cb }, jni_GetSportReportSummary: vi.fn(() => null),
      jni_EndSport: () => setTimeout(() => callbacks.onReport({ id: 88, startTime: 22 }), 1) }
    const report = { jni_GetSportReportByTag: vi.fn(() => ({ normal_chart: [{ type: 'sport_ui_hr_chart', array: Array.from({ length: 240 }, (_, i) => 80 + i % 80) }],
      data: JSON.stringify({ min_hr_str: '61', aerobic_training: 4, training_indicator: 77, recovery_time_hh: 1, recovery_time_mm: 5,
        hr_section_set: [90, 110, 130, 150, 170], easy_run: 10, marathon_run: 20, lactate_threshold_intensity: 30,
        anaerobic_endurance: 40, vo2_max_intensity: 50, fat_burn_duration: 12, fat_burn_percentage: 34, fat_burn_effect: 2 }) })) }
    globalThis.requireModule = key => ({ SPORT_MODULE: nativeSport, SPORT_REPORT_MODULE: report })[key]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?full-gt1')
    sport.startSportModule({ active: true, sid: 'full' })
    const result = await sport.finishSportModule()
    expect(result).toMatchObject({ minHr: 61, aerobicEffect: 0.4, trainingLoad: 77, recoveryMinutes: 65,
      hrSampleCount: 240, hrZones: { bounds: [90, 110, 130, 150, 170], seconds: [10, 20, 30, 40, 50] },
      fatBurnDuration: 12, fatBurnPercent: 34, fatBurnEffect: 2 })
    expect(result.hrCurve).toHaveLength(120)
  })
  it('aborts discarded sessions and makes badge open and close idempotent', async () => {
    vi.clearAllMocks()
    const nativeSport = { ...native, jni_GetSportReportSummary: vi.fn(() => ({ kcal: 0 })) }
    globalThis.requireModule = name => name === 'SPORT_MODULE' ? nativeSport : ({ 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?discard')
    expect(sport.startSportModule({ active: true, sid: 'discard' })).toBe(true)
    sport.finishSportModule({ disposition: 'discarded' })
    expect(nativeSport.jni_AbortSport).toHaveBeenCalledOnce()
    expect(nativeSport.jni_EndSport).not.toHaveBeenCalled()
    const publish = vi.fn()
    bindRuntime({})
    globalThis.systemEvent = { publish }
    const badge = await import('../../../watch-app/src/lib/watchface-badge.js')
    badge.showWatchfaceBadge(); badge.showWatchfaceBadge()
    expect(publish).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ eventName: 'common.event.TEMPSTATUS_OPEN', options: expect.objectContaining({ permissions: ['com.vivo.launcher'], params: expect.objectContaining({ appName: 'com.vivo.sportcoach', type: 'APP' }) }) }))
    badge.hideWatchfaceBadge(); badge.hideWatchfaceBadge()
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenLastCalledWith({ eventName: 'common.event.TEMPSTATUS_CLOSE', options: { permissions: ['com.vivo.launcher'], params: { appName: 'com.vivo.sportcoach' } } })
  })
  it('keeps positive native calories when a report later says zero', async () => {
    const receive = vi.fn()
    const sportNative = { ...native, onReceive: receive, jni_GetSportReportSummary: vi.fn(() => ({ kcal: 0 })) }
    globalThis.requireModule = name => name === 'SPORT_MODULE' ? sportNative : ({ 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?zero-kcal')
    expect(sport.startSportModule({ active: true, sid: 'zero-kcal' })).toBe(true)
    const callback = receive.mock.calls[0][0]
    callback({ data: { clr: 35 } })
    expect(sport.finishSportModule()).toMatchObject({ kcal: 35 })
  })
  it('pre-subscribes heart rate and deduplicates a setId', async () => {
    const sportNative = { ...native, jni_GetSportReportSummary: vi.fn(() => ({ kcal: 0 })) }
    globalThis.requireModule = name => name === 'SPORT_MODULE' ? sportNative : ({ 'system.resident': resident, 'service.exchange': exchange })[name]
    const sport = await import('../../../watch-app/src/lib/sport-module.js?set-id-dedupe')
    expect(sport.startSportModule({ active: true, sid: 'set-id-dedupe' })).toBe(true)
    expect(sportNative.jni_PreSubHr).toHaveBeenCalledWith({ key: 202 })
    runtime().sportModule.active = false
    runtime().sportModulePending = { sid: 'pending', recordedSetKeys: new Set(), pendingSets: [] }
    const row = { setId: 'stable-set-1', w: 40, r: 10 }
    expect(sport.recordSportSet({ name: '划船' }, row, 20, 1, 'kg')).toBe(true)
    expect(sport.recordSportSet({ name: '划船' }, row, 20, 1, 'kg')).toBe(false)
    expect(runtime().sportModulePending.pendingSets).toHaveLength(1)
    runtime().sportModule.active = true
    runtime().sportModulePending = null
    expect(sport.recordSportSet({ name: '划船' }, row, 20, 1, 'kg')).toBe(false)
    expect(sportNative.jni_sportPowerfulAction).toHaveBeenCalledOnce()
  })
  it('preserves registered system hooks across bindRuntime switch', async () => {
    const sport = await import('../../../watch-app/src/lib/sport-module.js?bind-switch')
    const badge = await import('../../../watch-app/src/lib/watchface-badge.js?bind-switch')
    sport.registerSportModule()
    badge.registerWatchfaceBadge()
    const appDef = {}
    bindRuntime(appDef)
    expect(runtime()).toBe(appDef.openGymRuntime)
    expect(runtime().startSportModule).toBe(sport.startSportModule)
    expect(runtime().recordSportSet).toBe(sport.recordSportSet)
    expect(runtime().finishSportModule).toBe(sport.finishSportModule)
    expect(runtime().showWatchfaceBadge).toBe(badge.showWatchfaceBadge)
    expect(runtime().hideWatchfaceBadge).toBe(badge.hideWatchfaceBadge)
  })
  it('kills idle official sport, retries asynchronously, and flushes queued sets', async () => {
    vi.useFakeTimers()
    try {
      let locked = true
      const appF = { stopService: vi.fn(), finishApp: vi.fn(), startService: vi.fn() }
      const stopHr = vi.fn()
      const sportNative = {
        ...native,
        jni_PrepareSport: vi.fn(), jni_BeginSport: vi.fn(), jni_setMeta: vi.fn(),
        jni_sportPowerfulAction: vi.fn(), jni_EndSport: vi.fn(),
        jni_GetSportReportSummary: vi.fn(() => ({ kcal: 60 })),
      }
      globalThis.requireModule = name => name === 'SPORT_MODULE' ? (locked ? null : sportNative) : undefined
      globalThis.$app_require$ = name => ({ 'system.app': appF, 'system.resident': resident, 'service.exchange': exchange })[name.replace('@app-module/', '')]
      runtime().hrCapture = { stop: stopHr }
      const sport = await import('../../../watch-app/src/lib/sport-module.js?async-kill')
      expect(sport.startSportModule({ active: true, sid: 'kill-1', startedAt: Date.now() })).toBe(false)
      expect(appF.stopService).toHaveBeenCalledWith('com.vivo.sport')
      expect(appF.finishApp).toHaveBeenCalledWith('com.vivo.sport')
      expect(appF.finishApp).toHaveBeenCalledWith({ package: 'com.vivo.sport' })
      // Calling startSportModule again while pending must not duplicate kill calls or drop queued sets.
      expect(sport.recordSportSet({ name: '卧推' }, { w: 80, r: 6 }, 25, 1, 'kg')).toBe(true)
      expect(sport.startSportModule({ active: true, sid: 'kill-1', startedAt: Date.now() })).toBe(false)
      expect(appF.stopService).toHaveBeenCalledTimes(1)
      locked = false
      vi.advanceTimersByTime(350)
      expect(sport.sportModuleActive()).toBe(true)
      expect(stopHr).toHaveBeenCalledOnce()
      expect(sportNative.jni_sportPowerfulAction).toHaveBeenCalledWith(expect.objectContaining({ action_name: '卧推', weightValue: 8000, repeat: 6, duts: 25, groups: 1 }))
      await sport.finishSportModule({ save: true })
    } finally { vi.useRealTimers() }
  })
  it('waits for onReport before unrequiring SPORT_MODULE and ignores stale history records', async () => {
    vi.useFakeTimers()
    try {
      const order = []
      const callbacks = {}
      const sportNative = {
        ...native,
        on: vi.fn((name, cb) => { callbacks[name] = cb }),
        removeListener: vi.fn(),
        jni_EndSport: vi.fn(() => order.push('end')),
        jni_GetSportReportSummary: vi.fn(() => null),
      }
      const records = {
        jni_GetSportRecordList: vi.fn(() => ({ list: [{ id: 9, type: 202, rtc_start_time: Math.floor((Date.now() - 3600_000) / 1000) }] })),
        jni_GetSportReportByTag: vi.fn(() => JSON.stringify({ calorie_str: '999' })),
      }
      globalThis.unRequireModule = vi.fn(name => order.push('unreq:' + name))
      globalThis.requireModule = name => name === 'SPORT_MODULE' ? sportNative : name === 'SPORT_RECORD_MODULE' ? records : ({ 'system.resident': resident, 'service.exchange': exchange })[name]
      const sport = await import('../../../watch-app/src/lib/sport-module.js?wait-report')
      const startedAt = Date.now()
      expect(sport.startSportModule({ active: true, sid: 'wait-1', startedAt })).toBe(true)
      const promise = sport.finishSportModule({ save: true, reportWaitMs: 850 })
      expect(order).toEqual(['end'])
      vi.advanceTimersByTime(850)
      const result = await promise
      expect(records.jni_GetSportReportByTag).not.toHaveBeenCalled()
      expect(result.kcal).toBeNull()
      expect(order).toEqual(['end', 'unreq:SPORT_RECORD_MODULE', 'unreq:SPORT_MODULE'])
    } finally { delete globalThis.unRequireModule; vi.useRealTimers() }
  })
  it('re-publishes watchface badge after throttle window for background recovery', async () => {
    vi.useFakeTimers()
    try {
      const publish = vi.fn()
      bindRuntime({})
      globalThis.systemEvent = { publish }
      const badge = await import('../../../watch-app/src/lib/watchface-badge.js?throttle')
      badge.showWatchfaceBadge()
      badge.showWatchfaceBadge()
      expect(publish).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1100)
      badge.showWatchfaceBadge()
      expect(publish).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })
  it('self-heals the badge after close or screen wake and stops after hide', async () => {
    vi.useFakeTimers()
    try {
      const publish = vi.fn(), callbacks = {}, subscriptions = []
      const systemEvent = {
        publish,
        subscribe: vi.fn(({ eventName, callback }) => { callbacks[eventName] = callback; const id = eventName + subscriptions.length; subscriptions.push(id); return id }),
        unsubscribe: vi.fn(),
      }
      bindRuntime({ systemEvent })
      globalThis.systemEvent = systemEvent
      runtime().systemEvent = systemEvent
      runtime().watchfaceBadgeShown = false
      runtime().watchfaceBadgeAt = 0
      runtime().watchfaceBadgeRetryTimer = null
      runtime().watchfaceBadgeGuardTimer = null
      runtime().watchfaceBadgeGuardId = null
      runtime().watchfaceBadgeGuardIds = []
      const badge = await import('../../../watch-app/src/lib/watchface-badge.js?self-heal')
      badge.showWatchfaceBadge('com.zcode.gymtimer', { force: true })
      expect(systemEvent.subscribe).toHaveBeenCalledTimes(2)
      callbacks['common.event.TEMPSTATUS_CLOSE']({ params: { appName: 'com.vivo.sportcoach' } })
      vi.advanceTimersByTime(1100)
      expect(publish.mock.calls.filter(([event]) => event?.eventName === 'common.event.TEMPSTATUS_OPEN')).toHaveLength(2)
      callbacks['usual.event.SCREEN_PRE_ON_C']()
      vi.advanceTimersByTime(1100)
      expect(publish.mock.calls.filter(([event]) => event?.eventName === 'common.event.TEMPSTATUS_OPEN')).toHaveLength(3)
      badge.hideWatchfaceBadge({ force: true })
      callbacks['common.event.TEMPSTATUS_CLOSE']({ params: { appName: 'com.vivo.sportcoach' } })
      vi.advanceTimersByTime(1100)
      expect(publish.mock.calls.filter(([event]) => event?.eventName === 'common.event.TEMPSTATUS_OPEN')).toHaveLength(3)
      expect(systemEvent.unsubscribe).toHaveBeenCalled()
    } finally { delete globalThis.systemEvent; vi.useRealTimers() }
  })
  it('does not release the official sport app without an active openGym session', async () => {
    const appF = { stopService: vi.fn(), finishApp: vi.fn() }
    globalThis.$app_require$ = name => name === '@app-module/system.app' ? appF : undefined
    globalThis.requireModule = () => null
    const sport = await import('../../../watch-app/src/lib/sport-module.js?idle-gate')
    expect(sport.startSportModule({ sid: 'idle', active: false })).toBe(false)
    expect(appF.stopService).not.toHaveBeenCalled()
    expect(appF.finishApp).not.toHaveBeenCalled()
  })
})
