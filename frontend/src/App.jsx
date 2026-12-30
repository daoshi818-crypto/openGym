import { broadcastPhoneRest } from './lib/watch-rest-broadcast.js'
import { isOn } from './lib/modules.js'
import ModulesPage from './views/Modules.jsx'
import IntegrationsPage from './views/Integrations.jsx'
import ExerciseMergePage from './views/ExerciseMerge.jsx'
import ReportsPage from './views/Reports.jsx'
import { useEffect, useLayoutEffect, useRef, useMemo, useState } from 'react'
import { HashRouter, Routes, Route, Navigate, useNavigate, useLocation, useNavigationType } from 'react-router-dom'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { bindUI } from './components/ui.jsx'
import { setWeightDecimals, todayISO } from './lib/format.js'
import { applyProfileSteps, profileStep } from './lib/weight-step.js'
import { stepPlaces } from './lib/progression.js'
import { accentValue, applyAccent } from './lib/accent.js'
import { seasonAccent } from './lib/seasonal.js'
import { setLang, useLang, baseLang } from './lib/i18n.js'
import { effectiveLang } from './lib/default-lang.js'
import { setPlayOnSilent, setVibrate, setAlarmBuzzer } from './lib/sound.js'
import { buzzAsAlarm, getRestState, setOverlayStyle } from './lib/rest-alert.js'
import { setNav, navToWorkout } from './lib/nav.js'
import { setSystemBarsLight } from './lib/system-bars.js'
import { initBackButton } from './lib/back.js'
import { useWakeLock } from './lib/wakelock.js'
import { installViewportGuard } from './lib/viewport-guard.js'
import { installChipDrag } from './lib/hchips.js'
import { syncPushSubscription } from './lib/push.js'
import { MOBILE, onAppActive, onAppForegroundChange } from './lib/mobile.js'
import { onRemoteStartRequest, bindWatchLifecycle, pushEndedToWatch, pushSyncToWatch, reconcileWatchEdits, pushAckToWatch, watchAvailable, connectWatch, onWatchConnection, watchConnection, discoverWatchDevices, probeWatchConnection, watchSessionPresenceReady, pushPhoneSessionPresence, preparePhoneWatchPresence } from './lib/watch-link.js'
import { bindCurrentWorkoutWatchHandoff, startRemoteWatchHandoff } from './lib/watch-current-workout.js'
import { createPhoneWatchPresence } from './lib/watch-phone-presence.js'
import { sendToWatch, pushRestToWatch } from './lib/watch-link.js'
import { restContextOf, restContextWire } from './lib/rest-context.js'
import { watchSnapshotOf } from './lib/watch-workout.js'
import { watchSidOf } from './lib/session-resume.js'
import { effortOf, effectiveRoutines } from './lib/history.js'
import { isWarmupRow } from './lib/workout-model.js'
import { rememberClose } from './lib/watch-events.js'
import { createDurableWatchLifecycle } from './lib/watch-commit.js'
import { configureLiveWatch, holdWatchOutbound, completeWatchInbox, drainWatchInbox, setWatchCommitStatus, prepareWatchCommandState, coverWatchCommandPlan } from './lib/watch-link.js'
import { exitWorkoutEdit, startFlow, finishWorkoutFromWatch, staleWorkoutRecoverySheet } from './sheets.jsx'
import { analyzeStaleWorkout } from './lib/stale-workout.js'
import Icon from './components/Icon.jsx'
import WatchSaveReview from './components/WatchSaveReview.jsx'
import TabBar from './components/TabBar.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import Modals from './components/Modals.jsx'
import Toast from './components/Toast.jsx'
import SyncBanner from './components/SyncBanner.jsx'
import RestTimer from './components/RestTimer.jsx'
import TimerFlash from './components/TimerFlash.jsx'
import { SeasonalLayer } from './components/Seasonal.jsx'
import { openDeviceLinkRedeem } from './components/Passkeys.jsx'
import Login from './views/Login.jsx'
import MobileOnboarding from './views/MobileOnboarding.jsx'
import Home from './views/Home.jsx'
import CheckIn from './views/CheckIn.jsx'
import Plan from './views/Plan.jsx'
import RoutineEdit from './views/RoutineEdit.jsx'
import Workout from './views/Workout.jsx'
import Stats from './views/Stats.jsx'
import History from './views/History.jsx'
import Library from './views/Library.jsx'
import Muscles from './views/Muscles.jsx'
import StructuralBalance from './views/StructuralBalance.jsx'
import Tools from './views/Tools.jsx'
import ProgressPhotos from './views/ProgressPhotos.jsx'
import { SettingsRoute } from './views/Settings.jsx'
import Admin from './views/Admin.jsx'
import CoachChat from './views/CoachChat.jsx'
import Measurements from './views/Measurements.jsx'
import CoachIntake from './views/CoachIntake.jsx'
import CoachSetup from './views/CoachSetup.jsx'

// last known scrollY per route, so back-navigation can put the page where it was
const scrollPositions = new Map()

bindUI(useUI)   // lets the shared controls open sheets without importing the store at module scope

// theme === 'system' follows the OS/browser preference instead of a fixed choice.
const resolveTheme = theme => theme === 'light' || theme === 'dark'
  ? theme
  : (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')

function applyPrefs(theme, accent) {
  const de = document.documentElement
  de.dataset.theme = resolveTheme(theme)
  applyAccent(de, accent, de.dataset.theme)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = de.dataset.theme === 'light' ? '#f2f2f7' : '#000000'
  if (MOBILE) setSystemBarsLight(de.dataset.theme === 'light')
}

function Shell() {
  const navigate = useNavigate()
  const loc = useLocation()
  const navType = useNavigationType()
  const { S, user, ready } = useStore()
  const langV = useLang()
  const watchOn = isOn(S, 'watch')
  const watchForeground = useRef(false)
  const watchActiveSid = S.active && !S.active.editingWorkoutId ? watchSidOf(S.active) : ''
  const config = useStore(s => s.config)
  const lang = effectiveLang(S, config)
  // Start the asynchronous locale load before binding watch recovery and replay.
  useEffect(() => { setLang(lang, S.enParens?.[baseLang(lang)] ?? true, S.enOnly?.[baseLang(lang)] === true) }, [lang, S.enParens, S.enOnly])
  // Presence stays active across screen lock / background while the workout is running,
  // so the watch can keep syncing sets while the phone is locked in a pocket.
  useEffect(() => {
    if (!ready) return
    const handled = new Set()
    const check = () => {
      const st = useStore.getState().S
      const info = analyzeStaleWorkout(st.active)
      if (!info) return
      if (info.action === 'auto_discard') {
        if (handled.has('discard:' + info.sid)) return
        handled.add('discard:' + info.sid)
        useStore.getState().update(s => { if (s.active && watchSidOf(s.active) === info.sid) s.active = null })
        useUI.getState().stopRest()
        useUI.getState().stopWork()
        useUI.getState().toast('已自动清理上次未开始的空训练')
        return
      }
      if (handled.has('prompt:' + info.sid)) return
      handled.add('prompt:' + info.sid)
      staleWorkoutRecoverySheet(info, { onContinue: () => handled.add('prompt:' + info.sid) })
    }
    check()
    const off = onAppActive(check)
    return () => { off?.() }
  }, [ready])
  useEffect(() => {
    if (!MOBILE || !ready || !watchOn) return
    let nativeActive = true
    let foreground = watchForeground.current = document.visibilityState !== 'hidden'
    const presence = createPhoneWatchPresence({
      getState: () => useStore.getState().S,
      update: fn => useStore.getState().update(fn, true, { skipWatchStamp: true }),
      checkpoint: () => useStore.getState().checkpointWatchState(),
      isForeground: () => true,
      canSend: watchSessionPresenceReady,
      sendPresence: pushPhoneSessionPresence,
      sendSnapshot: state => preparePhoneWatchPresence(watchSidOf(state.active)),
    })
    const setForeground = active => {
      if (foreground === active) return
      foreground = watchForeground.current = active
      if (active) { presence.reassert(); reconcileWatchEdits() }
    }
    const visibility = () => setForeground(nativeActive && document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', visibility)
    const offAppState = onAppForegroundChange(active => { nativeActive = active; visibility() })
    presence.activate()
    let connected = watchSessionPresenceReady()
    const offConnection = onWatchConnection(() => {
      const next = watchSessionPresenceReady()
      if (next && !connected) {
        presence.reassert()
        if (foreground) reconcileWatchEdits()
      }
      connected = next
    })
    let beats = 0
    const timer = setInterval(() => {
      if (!foreground) return
      presence.heartbeat()
      if (++beats % 2 === 0) reconcileWatchEdits()
    }, 5000)
    return () => {
      clearInterval(timer); document.removeEventListener('visibilitychange', visibility)
      watchForeground.current = false
      offAppState?.(); offConnection?.(); presence.dispose()
    }
  }, [ready, watchOn, watchActiveSid])
  useEffect(() => {
    if (!MOBILE || !ready || !watchOn) return
    const receive = createDurableWatchLifecycle({
      getState: () => useStore.getState().S, commandState: prepareWatchCommandState, commandStateCommitted: coverWatchCommandPlan,
      update: (fn, ev) => useStore.getState().update(fn, true, { watchActor: ev?.installationId || 'watch', watchEventId: ev?.eventId }), getTimer: () => useUI.getState().timer,
      sendEnded: pushEndedToWatch, sendSync: pushSyncToWatch, sendAck: pushAckToWatch,
      finish: finishWorkoutFromWatch,
      onStarted: () => navToWorkout(),
      send: sendToWatch, rest: ev => useUI.getState().followWatchRest(ev),
      pause: paused => useUI.getState()[paused ? 'pauseRest' : 'resumeRest'](),
      stop: () => { useUI.getState().stopRest(); useUI.getState().stopWork() },
      checkpoint: () => useStore.getState().checkpointWatchState(),
      transaction: run => useStore.getState().withWatchTransaction(run),
      holdOutbound: holdWatchOutbound, completeInbox: completeWatchInbox, status: setWatchCommitStatus,
      presenceSupported: watchSessionPresenceReady, isForeground: () => watchForeground.current && document.visibilityState !== 'hidden',
    })
    const liveConfig = () => {
      const { S, user } = useStore.getState()
      const active = S.active
      const sid = active && !active.editingWorkoutId && active.watchStarted !== true ? watchSidOf(active) : ''
      return { active: !!sid, sid, owner: user?.id || '' }
    }
    const refreshNative = () => useStore.getState().checkpointWatchState().catch(() => {})
    let lastConfig
    const updateRoute = () => {
      const config = liveConfig()
      const key = JSON.stringify(config)
      if (key === lastConfig) return
      lastConfig = key
      void configureLiveWatch(config).catch(() => {})
      if (config.active) void refreshNative()
    }
    const todayRoutine = () => {
      const routine = effectiveRoutines(useStore.getState().S, todayISO())[0]
      if (!routine?.id || !Array.isArray(routine.ex)) return null
      const rid = String(routine.id)
      if (rid.length > 100) return null
      const summary = { rid, name: String(routine.name || '').slice(0, 48), exCount: routine.ex.length,
        setCount: routine.ex.reduce((n, ex) => n + Math.max(0, parseInt(ex?.sets, 10) || 0), 0) }
      const encoder = new TextEncoder()
      while (encoder.encode(JSON.stringify(summary)).length >= 300) {
        if (!summary.name) return null
        summary.name = summary.name.slice(0, -1)
      }
      return summary
    }
    const seen = new Set()
    const offRemote = onRemoteStartRequest((rid, requestId) => {
      if (!requestId || seen.has(requestId) || !watchConnection().canStartWorkout) return
      seen.add(requestId)
      if (seen.size > 64) seen.delete(seen.values().next().value)
      if (useStore.getState().S.active || !rid || rid !== todayRoutine()?.rid) return
      // The current-workout handoff observes the new phone session and owns START_SESSION.
      startFlow([rid])
      startRemoteWatchHandoff()
    })
    const unbind = bindWatchLifecycle(receive, { todayRoutine, getState: () => useStore.getState().S,
      update: fn => useStore.getState().update(fn), getTimer: () => useUI.getState().timer,
      checkpoint: () => useStore.getState().checkpointWatchState(), liveConfig, refreshNative, currentWorkoutOnly: true })
    const offStore = useStore.subscribe(updateRoute)
    updateRoute()
    const offActive = onAppActive(() => {
      void refreshNative()
      receive.retry()
      const conn = watchConnection()
      if (!conn.sdkConnected) {
        void connectWatch().then(() => drainWatchInbox())
        return
      }
      void drainWatchInbox().then(() => {
        if (!watchConnection().appConnected) {
          void probeWatchConnection().then(ok => { if (!ok) void discoverWatchDevices() })
        }
      })
    })
    watchAvailable().then(result => { if (result.available) connectWatch() })
    return () => { offRemote(); offStore(); offActive?.(); unbind(); receive.dispose(); void configureLiveWatch({ owner: liveConfig().owner, enabled: false }).catch(() => {}) }
  }, [ready, watchOn])
  useEffect(() => {
    if (!MOBILE || !ready || !watchOn) return
    return bindCurrentWorkoutWatchHandoff({ getState: () => useStore.getState().S, getTimer: () => useUI.getState().timer,
      subscribe: useStore.subscribe, subscribeForeground: update => {
        let nativeActive = true
        const visibility = () => update(nativeActive && document.visibilityState !== 'hidden')
        document.addEventListener('visibilitychange', visibility)
        const offNative = onAppForegroundChange(active => { nativeActive = active; visibility() })
        visibility()
        return () => { offNative?.(); document.removeEventListener('visibilitychange', visibility) }
      } })
  }, [ready, watchOn])
  const restTimer = useUI(s => s.timer)
  const restStop = useUI(s => s.restStop)
  useEffect(() => {
    broadcastPhoneRest({ enabled: MOBILE && ready && watchOn, active: S.active, timer: restTimer, stopIntent: restStop,
      update: fn => useStore.getState().update(fn), send: pushRestToWatch })
  }, [ready, watchOn, S.active?.start, restTimer?.endsAt, restTimer?.paused, restTimer?.ready, restTimer?.total, restStop])
  // 手机中途增/删/换/重排动作或切换单位/强度量表/主题色/删改中间组时，单次推送 V4 结构状态给手表（300ms 防抖）。
  const watchEffortScale = effortOf(S)
  const watchExerciseStructure = useMemo(() => {
    const A = S.active
    if (!watchActiveSid || !A?.entries?.length) return ''
    return A.entries.map(e => {
      const workIds = (e.sets || []).filter(r => !isWarmupRow(r)).map(r => r.setId || '').join(',')
      return `${e.entryInstanceId || ''}:${e.id || ''}:${e.name || ''}:${e.target?.restSec || ''}:${e.sg || ''}:${workIds}`
    }).join('|') +
      `|${S.unit || 'kg'}|${watchEffortScale}|${S.accent || ''}|${S.accentCustom || ''}`
  }, [watchActiveSid, S.active?.entries, S.unit, watchEffortScale, S.accent, S.accentCustom])
  const lastWatchStructure = useRef({ sid: '', key: '' })
  useEffect(() => {
    if (!MOBILE || !ready || !watchOn || !watchActiveSid || !watchExerciseStructure) {
      lastWatchStructure.current = { sid: watchActiveSid, key: watchExerciseStructure, langV }
      return
    }
    const prev = lastWatchStructure.current
    const next = { sid: watchActiveSid, key: watchExerciseStructure, langV }
    if (prev.sid !== watchActiveSid) {
      lastWatchStructure.current = next
      return
    }
    if (prev.key === watchExerciseStructure && prev.langV === langV) return
    const namesChanged = prev.langV !== langV
    const timer = setTimeout(async () => {
      lastWatchStructure.current = next
      if (await pushV4SyncState(watchActiveSid) || !namesChanged) return
      const snapshot = watchSnapshotOf(useStore.getState().S, useUI.getState().timer)
      if (snapshot?.sid === watchActiveSid) void pushSyncToWatch(snapshot)
    }, 300)
    return () => clearTimeout(timer)
  }, [ready, watchOn, watchActiveSid, watchExerciseStructure, langV])
  // 原生悬浮窗：启动/回前台恢复持久样式，并用原生休息状态裁决旧 WebView 计时。
  const overlayStyle = S.overlayStyle === 'ring' ? 'ring' : 'card'
  useEffect(() => {
    if (!MOBILE) return
    setOverlayStyle(overlayStyle)
    onAppActive(() => { getRestState().then(st => useUI.getState().reconcileNativeRest(st)).catch(() => {}) })
  }, [overlayStyle])
  // 休息中训练状态变化（手表同步、加减组、切动作）→ 只更新悬浮窗摘要，不重排闹钟。
  const restContextJson = useMemo(() => {
    if (!MOBILE || !restTimer || restTimer.ready) return ''
    return restContextWire(restContextOf(S, restTimer))
  }, [S.active, S.workouts, restTimer?.restId, restTimer?.forIdx, restTimer?.forSet, restTimer?.paused])
  useEffect(() => {
    if (MOBILE && restContextJson) useUI.getState().syncRestContext()
  }, [restContextJson])
  const priorWatchSession = useRef(null)
  useEffect(() => {
    if (!MOBILE) return
    const old = priorWatchSession.current
    const sid = watchSidOf(S.active)
    priorWatchSession.current = S.active
    if (old && watchSidOf(old) !== sid && !old.editingWorkoutId) {
      const oldSid = watchSidOf(old)
      const saved = S.workouts?.find(w => w.watchSid === oldSid || w.watchSids?.includes(oldSid) || String(w.start) === oldSid)
      const close = S.watchClosed?.[oldSid] || { sid: oldSid, disposition: saved ? 'saved' : 'discarded', closedAt: saved?.finishedAt || Date.now() }
      if (!S.watchClosed?.[oldSid]) {
        useStore.getState().update(s => rememberClose(s, close))
      }
      sendToWatch({ t: 'session_close', sid: close.sid, disposition: close.disposition, closedAt: close.closedAt, eventId: close.eventId })
    }
  }, [S.active, S.workouts])
  // iOS: whether timer sounds get past the ring/silent switch (Settings → Sounds). Page-level,
  // so it is applied here on load and on change rather than at each beep.
  useEffect(() => { setPlayOnSilent(!!S.soundOnSilent) }, [S.soundOnSilent])
  // Settings → Vibrate, the same way: one page-level switch rather than a check at each buzz.
  useEffect(() => { setVibrate(S.vibrate !== false) }, [S.vibrate])
  // Android app: "Vibrate when the phone is on silent" sends the end-of-rest buzz through the
  // native side as an alarm (#375). buzzAsAlarm answers false off Android, so iOS buzzes as before.
  useEffect(() => { setAlarmBuzzer(MOBILE && S.vibrate !== false && S.vibrateOnSilent ? buzzAsAlarm : null) }, [S.vibrate, S.vibrateOnSilent])
  const isGuest = useStore(s => s.isGuest())
  const needsMobileOnboarding = useStore(s => s.needsMobileOnboarding)
  useEffect(() => { setNav(navigate) }, [navigate])
  const lastEditPath = useRef(loc.pathname)
  // Any in-app route exit, browser back included, returns to the persisted draft and asks for a
  // save decision. Reload needs no prompt because the draft itself is already in local storage.
  useEffect(() => {
    const previous = lastEditPath.current
    lastEditPath.current = loc.pathname
    // The live store, not this render's S: a save that just closed the editor may not have
    // reached this render yet, and asking again would offer to delete the workout it saved.
    if (previous !== '/workout' || !useStore.getState().S.active?.editingWorkoutId || loc.pathname === '/workout') return
    const destination = loc.pathname + loc.search
    navigate('/workout', { replace: true })
    exitWorkoutEdit(() => navigate(destination, { replace: true }))
  }, [loc.pathname, loc.search, S.active?.editingWorkoutId, navigate])
  // A preset key, or the user's own colour as '#rrggbb' (lib/accent.js), already checked. A
  // seasonal theme's colours stand in for it while that theme shows, and only when chosen
  // (Settings → Look & Home → Seasonal themes); the saved accent itself is never touched.
  const accent = seasonAccent(S) || accentValue(S)
  useEffect(() => { applyPrefs(S.theme, accent) }, [S.theme, accent])
  // 'system' needs to react live if the OS theme flips while the app is open, not just on
  // the next mount — a fixed 'dark'/'light' choice never re-fires this since matchMedia
  // isn't consulted for those.
  useEffect(() => {
    if (S.theme !== 'system' || !window.matchMedia) return
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyPrefs(S.theme, accent)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [S.theme, accent])
  // A profile that never picked a language follows the instance default or the browser (#303) —
  // worked out here, on this device, and never written into the synced state (lib/default-lang.js).
  // Same shape as the language: a module-level display setting, pushed when it changes (#139).
  // The profile's weight step (Settings → Weight step, lib/weight-step.js) stands in for each lift's
  // default step. Set while the shell renders, before the screens under it work out a step, and
  // cheap enough to repeat. A step that needs two places (0.25) shows weights with two as well, or
  // 52.25 would read 52.3.
  applyProfileSteps(S)
  const ownStep = profileStep(S)
  useEffect(() => { setWeightDecimals(ownStep && stepPlaces(ownStep) >= 2 ? 2 : S.wdec) }, [S.wdec, ownStep])
  useEffect(() => { document.documentElement.lang = lang }, [langV, lang])
  // Forward navigation starts at the top; going back lands where you left off.
  // The position is recorded from scroll events rather than read at route
  // change, because by then a shorter page may already have clamped it.
  const pathRef = useRef(null)
  // iOS leaves the page displaced after the keyboard goes away (see lib/viewport-guard.js).
  useEffect(() => installViewportGuard(), [])
  // Click-drag a horizontal chip strip to scroll it sideways (lib/hchips.js) — on a desktop
  // browser there's otherwise no way to reach the filters past the edge.
  useEffect(() => installChipDrag(), [])
  // Once per signed-in boot, hand the server this browser's push subscription again (see
  // lib/push.js): a subscription the instance lost is back before the next reminder is due,
  // with nobody having to visit Settings. Web only — the APK has no service worker.
  useEffect(() => {
    if (MOBILE || !user || !ready) return
    syncPushSubscription().catch(() => {})
  }, [user?.id, ready])
  // Opened from a device-link QR code (#95): once boot knows who is here, the sheet that redeems
  // it opens by itself — over the sign-in screen, or over the app for a guest or a signed-in
  // browser. Once per visit; closed, the code stays for the sign-in screen's own button.
  const linkCode = useStore(s => s.linkCode)
  const linkOffered = useRef(false)
  useEffect(() => {
    if (!ready || !linkCode || linkOffered.current) return
    linkOffered.current = true
    openDeviceLinkRedeem()
  }, [ready, linkCode])
  useEffect(() => {
    const onScroll = () => {
      // Modals pins the body while a sheet is open; scrollY is 0 then, not a position.
      if (document.body.style.position === 'fixed') return
      scrollPositions.set(pathRef.current, window.scrollY)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useLayoutEffect(() => {
    const first = pathRef.current === null
    const samePath = pathRef.current === loc.pathname
    pathRef.current = loc.pathname
    // A fresh load arrives as a POP with nothing remembered. It goes to the top like any new
    // route — now, not a frame later: that frame landed on top of a scroll a view made on mount
    // (the superset card centring its row, views/Workout.jsx), and a smooth scroll cut off by a
    // scrollTo is simply gone.
    if (navType !== 'POP' || first) { window.scrollTo(0, 0); return }
    // A POP that stays on the route we are on is not a back-navigation: it is the history
    // entry a sheet pushed (Modals.jsx, #63) being unwound as the sheet closes. Nothing new
    // mounted, Modals puts the page back where it was itself, and a view that scrolled on
    // purpose because the sheet closed — the workout list going to the current exercise after
    // ⋯ → Layout → List (#224) — must not be dragged back to a position recorded before that
    // scroll's event had even been dispatched.
    if (samePath) return
    const y = scrollPositions.get(loc.pathname) || 0
    // the restored view needs a layout pass before it is tall enough to scroll to y
    const frame = window.requestAnimationFrame(() => window.scrollTo(0, y))
    return () => window.cancelAnimationFrame(frame)
  }, [loc.pathname, navType])
  // bound to the workout, not to the route — checking Stats mid-session keeps the screen on
  useWakeLock(!!S.active && !S.active.editingWorkoutId && S.keepAwake !== false)
  // A running workout has the whole screen (v1.3.11): no tab bar, and the rest bar docks to the
  // bottom edge in its place. Its header's collapse control goes back to the app, where the tab bar's Resume
  // brings it back.
  const inWorkout = loc.pathname === '/workout' && !!S.active
  useEffect(() => {
    document.body.classList.toggle('no-tabbar', inWorkout)
    return () => document.body.classList.remove('no-tabbar')
  }, [inWorkout])
  // The chat owns the bottom of the screen as well: its composer sits where the tabs would be.
  // The first-launch card has no tabs either: they changed the route behind it.
  const noTabs = inWorkout || loc.pathname === '/coach' || needsMobileOnboarding

  const authed = user || isGuest
  if (!ready && !authed) return (
    <div id="app">
      <div style={{ paddingTop: '44vh', display: 'flex', justifyContent: 'center', fontSize: 34, color: 'var(--label-3)' }}>
        <Icon name="dumbbell" />
      </div>
    </div>
  )

  return (
    <>
      {/* keyed on the route: a view that throws is contained, and switching tabs
          re-mounts the boundary, so the tab bar is always a way out */}
      <div id="app" className="vfade" key={loc.pathname}>
        <WatchSaveReview />
        <ErrorBoundary>
          {!authed ? <Login /> : needsMobileOnboarding ? <MobileOnboarding /> : (
            <Routes>
              <Route path="/home" element={<Home />} />
              {/* Gym check-in — switched off in Settings, the route falls through to the
                  catch-all redirect below. */}
              {isOn(S, 'checkin') && <Route path="/checkin" element={<CheckIn />} />}
              <Route path="/plan" element={<Plan />} />
              <Route path="/plan/r/:id" element={<RoutineEdit />} />
              <Route path="/workout" element={<Workout />} />
              <Route path="/stats" element={<Stats />} />
              <Route path="/history" element={<History />} />
              <Route path="/library" element={<Library />} />
              <Route path="/muscles" element={<Muscles />} />
              <Route path="/structural-balance" element={<StructuralBalance />} />
              <Route path="/tools" element={<Tools />} />
              <Route path="/progress-photos" element={isOn(S, 'body') ? <ProgressPhotos /> : <Navigate to="/settings/modules" replace />} />
              <Route path="/measurements" element={isOn(S, 'body') ? <Measurements /> : <Navigate to="/settings/modules" replace />} />
              <Route path="/settings/modules" element={<ModulesPage />} />
              <Route path="/settings/integrations" element={<IntegrationsPage />} />
              <Route path="/exercise-merge" element={<ExerciseMergePage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/settings" element={<SettingsRoute />} />
              <Route path="/settings/:page" element={<SettingsRoute />} />
              {/* The Coach screens gate themselves on the instance config; the routes exist
                  unconditionally so a deep link from a notification lands somewhere sane
                  rather than on the catch-all. */}
              <Route path="/coach" element={isOn(S, 'coach') ? <CoachChat /> : <Navigate to="/settings/modules" replace />} />
              <Route path="/coach/intake" element={isOn(S, 'coach') ? <CoachIntake /> : <Navigate to="/settings/modules" replace />} />
              <Route path="/coach/proposal" element={<Navigate to="/coach" replace />} />
              <Route path="/coach/setup" element={isOn(S, 'coach') ? <CoachSetup /> : <Navigate to="/settings/modules" replace />} />
              <Route path="/admin" element={user?.admin ? <Admin /> : <Navigate to="/home" replace />} />
              <Route path="*" element={<Navigate to="/home" replace />} />
            </Routes>
          )}
        </ErrorBoundary>
      </div>
      {/* Outside #app: the view's fade-in animates a transform, and a fixed element inside it
          would ride along with the page for the length of it. Decides for itself when to show —
          including on the sign-in screen, when the server has just ended the session. */}
      <SyncBanner />
      {!noTabs && <TabBar onStart={startFlow} />}
      <RestTimer />
      <Modals />
      <Toast />
      <TimerFlash />
      {/* Seasonal decoration (lib/seasonal.js): nothing, and nothing loaded, out of season. Never
          over a running workout or the first-launch screens. */}
      {authed && !needsMobileOnboarding && <SeasonalLayer hidden={inWorkout || loc.pathname === '/workout'} />}
    </>
  )
}

export default function App() {
  const boot = useStore(s => s.boot)
  useEffect(() => { boot() }, [boot])
  // Android system back — sheet, then page, then press-again-to-exit (see lib/back.js)
  useEffect(() => {
    let stop = null, gone = false
    initBackButton().then(fn => { if (gone) fn(); else stop = fn })
    return () => { gone = true; stop?.() }
  }, [])
  return <HashRouter><Shell /></HashRouter>
}
