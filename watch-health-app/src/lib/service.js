import health from '@blueos.health.health'
import schedule from '@blueos.app.appmanager.schedule'
import { runtime } from './runtime.js'
import { readStored, writeStoredConfirmed } from './persistence.js'
import { createHealthCapture } from './health-capture.js'
import { startServer, stopServer, isConnected, sendControl } from './rpc.js'
import { createSnapshotSchedule } from './snapshot-schedule.js'
export function scheduler(changed) {
  const r = runtime()
  if (!r.scheduler) r.scheduler = createSnapshotSchedule({ schedule,
    read: () => readStored('health_schedule_v1'), write: value => writeStoredConfirmed('health_schedule_v1', value),
    changed: status => r.scheduleChanged?.(status),
  })
  if (changed) r.scheduleChanged = changed
  return r.scheduler
}
export function stopCapture() {
  const r = runtime(); clearTimeout(r.snapshotTimer); r.snapshotTimer = null
  r.capture?.stop(); r.capture = null; stopServer()
}
export function startCapture(onChange, background = false) {
  const r = runtime()
  if (r.capture) { if (background) return; stopCapture() }
  const capture = createHealthCapture({ health, isConnected: background ? () => false : isConnected, canSend: () => true, send: sendControl,
    readPending: () => r.pendingMirror || (r.pendingMirror = readStored('health_pending_v1') || []),
    savePending: rows => { r.pendingMirror = JSON.parse(JSON.stringify(rows)); return writeStoredConfirmed('health_pending_v1', rows) },
    subscribe: !background, background, onChange,
  })
  r.capture = capture; if (!background) startServer(msg => capture.acknowledge(msg)); capture.start()
  // Background work is bounded and only queries snapshots; it never owns subscriptions.
  if (background) r.snapshotTimer = setTimeout(() => { if (r.capture === capture) stopCapture() }, 60000)
}
export function scheduledSnapshot(params) {
  const status = scheduler().status()
  if (status.enabled && !status.registering && params?.token === status.token) startCapture(() => {}, true)
}
