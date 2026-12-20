import { runtime } from './runtime.js'

const LAUNCHER_PERM = ['com.vivo.launcher']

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

export function showWatchfaceBadge(pkg = 'com.zcode.gymtimer') {
  const r = runtime()
  if (r.watchfaceBadgeShown) return
  r.watchfaceBadgeShown = true
  publish('common.event.TEMPSTATUS_OPEN', {
    permissions: LAUNCHER_PERM,
    params: {
      appName: 'com.vivo.sport',
      src: 'local://' + pkg + '/assets/images/logo.png',
      sports: 202,
      type: 'APP',
      app: { package: pkg, param: { from: 'tempStatus' } },
    },
  })
}

export function hideWatchfaceBadge() {
  const r = runtime()
  if (!r.watchfaceBadgeShown) return
  r.watchfaceBadgeShown = false
  publish('common.event.TEMPSTATUS_CLOSE', {
    permissions: LAUNCHER_PERM,
    params: { appName: 'com.vivo.sport' },
  })
}

runtime().showWatchfaceBadge = showWatchfaceBadge
runtime().hideWatchfaceBadge = hideWatchfaceBadge
