import { runtime } from './runtime.js'

const LAUNCHER_PERM = ['com.vivo.launcher']
const BADGE_APP_NAME = 'com.vivo.sportcoach'
const MIN_PUBLISH_INTERVAL = 1100

function eventFeature() {
  const shared = runtime()
  if (shared.systemEvent || shared['system.event'] || globalThis?.systemEvent || globalThis?.['system.event']) {
    return shared.systemEvent || shared['system.event'] || globalThis.systemEvent || globalThis['system.event']
  }
  try { if (typeof $app_require$ === 'function') return $app_require$('@app-module/system.event') } catch {}
  try { return typeof requireModule === 'function' ? requireModule('system.event') : null } catch { return null }
}

function publish(eventName, options) {
  try { eventFeature()?.publish?.({ eventName, options }) } catch {}
}

function clearTimer(r, key) {
  if (r[key] != null) clearTimeout(r[key])
  r[key] = null
}

function ensureBadgeGuard() {
  const r = runtime()
  if (r.watchfaceBadgeGuardId) return
  const evt = eventFeature()
  if (!evt || typeof evt.subscribe !== 'function') return
  const ids = []
  try {
    ids.push(evt.subscribe({ eventName: 'usual.event.SCREEN_PRE_ON_C', callback: () => {
      if (!r.badgeDesired || r.destroyed) return
      clearTimer(r, 'watchfaceBadgeGuardTimer')
      r.watchfaceBadgeGuardTimer = setTimeout(() => {
        r.watchfaceBadgeGuardTimer = null
        if (r.badgeDesired && !r.destroyed) showWatchfaceBadge(r.badgePkg, { force: true })
      }, 150)
    } }))
    ids.push(evt.subscribe({ eventName: 'common.event.TEMPSTATUS_CLOSE', callback: ev => {
      if (ev?.params?.appName !== BADGE_APP_NAME || !r.badgeDesired || r.destroyed) return
      clearTimer(r, 'watchfaceBadgeGuardTimer')
      r.watchfaceBadgeGuardTimer = setTimeout(() => {
        r.watchfaceBadgeGuardTimer = null
        if (r.badgeDesired && !r.destroyed) showWatchfaceBadge(r.badgePkg, { force: true })
      }, 150)
    } }))
  } catch {}
  r.watchfaceBadgeGuardIds = ids.filter(Boolean)
  r.watchfaceBadgeGuardId = r.watchfaceBadgeGuardIds[0] || null
}

function removeBadgeGuard() {
  const r = runtime()
  const evt = eventFeature()
  if (evt && typeof evt.unsubscribe === 'function') {
    for (const id of r.watchfaceBadgeGuardIds || []) { try { evt.unsubscribe({ id }) } catch {} }
  }
  r.watchfaceBadgeGuardIds = []
  r.watchfaceBadgeGuardId = null
}

function scheduleBadgePublish(r, delay) {
  if (r.watchfaceBadgeRetryTimer != null || !r.badgeDesired || r.destroyed) return
  r.watchfaceBadgeRetryTimer = setTimeout(() => {
    r.watchfaceBadgeRetryTimer = null
    if (r.badgeDesired && !r.destroyed) showWatchfaceBadge(r.badgePkg, { force: true })
  }, Math.max(1, delay))
}

export function showWatchfaceBadge(pkg = 'com.zcode.gymtimer', options = {}) {
  const r = runtime()
  const now = Date.now()
  r.badgeDesired = true
  r.badgePkg = pkg
  ensureBadgeGuard()
  const remaining = MIN_PUBLISH_INTERVAL - (now - (r.watchfaceBadgeAt || 0))
  if (r.watchfaceBadgeShown && remaining > 0) {
    if (options.force || Number(options.retryMs) > 0) scheduleBadgePublish(r, Math.max(remaining, Number(options.retryMs) || 0))
    return
  }
  r.watchfaceBadgeShown = true
  r.watchfaceBadgeAt = now
  publish('common.event.TEMPSTATUS_OPEN', {
    permissions: LAUNCHER_PERM,
    params: {
      appName: BADGE_APP_NAME,
      src: 'local://' + pkg + '/assets/images/logo.png',
      sports: 202,
      type: 'APP',
      app: { package: pkg, param: { from: 'tempStatus' } },
    },
  })
  if (Number(options.retryMs) > 0) scheduleBadgePublish(r, Math.max(MIN_PUBLISH_INTERVAL, Number(options.retryMs)))
}

export function hideWatchfaceBadge(options = {}) {
  const r = runtime()
  r.badgeDesired = false
  clearTimer(r, 'watchfaceBadgeRetryTimer')
  clearTimer(r, 'watchfaceBadgeGuardTimer')
  removeBadgeGuard()
  if (!options.force && !r.watchfaceBadgeShown) return
  r.watchfaceBadgeShown = false
  r.watchfaceBadgeAt = 0
  publish('common.event.TEMPSTATUS_CLOSE', {
    permissions: LAUNCHER_PERM,
    params: { appName: BADGE_APP_NAME },
  })
}

export function registerWatchfaceBadge() {
  runtime().showWatchfaceBadge = showWatchfaceBadge
  runtime().hideWatchfaceBadge = hideWatchfaceBadge
}
registerWatchfaceBadge()
