import interconnect from '@blueos.bluexlink.connectionManager'
import { runtime } from './runtime.js'
const state = () => runtime().healthRpc ||= { connection: null, connected: false, timer: null, handler: null }
export function decodeHealthAck(raw) {
  let value = raw
  for (let i = 0; i < 8; i++) {
    if (typeof value === 'string') { if (value.length > 32768) return null; try { value = JSON.parse(value) } catch { return null }; continue }
    if (!value || typeof value !== 'object') return null
    if (value.t) return value.t === 'health_batch_ack' && value.targetPackage === 'com.zcode.gymhealth' && typeof value.batchId === 'string' ? value : null
    value = value.data ?? value.msg ?? value.responseData
  }
  return null
}
export const isConnected = () => state().connected
export function sendControl(message) {
  const s = state()
  if (!s.connection || !s.connected) return false
  try { s.connection.send({ data: { ...message, appPackage: 'com.zcode.gymhealth' },
    success: result => { const ack = decodeHealthAck(result); if (ack) s.handler?.(ack) },
    fail: () => { s.connected = false },
  }); return true } catch { s.connected = false; return false }
}
export function startServer(handler) {
  const s = state(); s.handler = handler
  if (s.connection) return
  try { s.connection = interconnect.instance({ package: 'ch.duartesantos.opengym', fingerprint: '8bf64970048540fe913005d05becee1ecad819e7171518dabcd15817301a0149' }) } catch { return }
  const open = () => { s.connected = true; sendControl({ t: 'health_hello', version: 1 }) }
  const closed = () => { s.connected = false }
  const message = raw => { const ack = decodeHealthAck(raw); if (ack) { s.connected = true; s.handler?.(ack) } }
  s.connection.onOpen = s.connection.onopen = open
  s.connection.onClose = s.connection.onclose = closed
  s.connection.onError = s.connection.onerror = closed
  s.connection.onMessage = s.connection.onmessage = message
  const probe = () => { try { s.connection?.getReadyState({ success: data => { if (data?.status === 1 && !s.connected) open(); else if (data?.status !== 1) closed() }, fail: closed }) } catch { closed() } }
  probe(); s.timer = setInterval(probe, 5000)
}
export function stopServer() {
  const s = state(); clearInterval(s.timer); s.timer = null
  try { s.connection?.close({ success() {}, fail() {} }) } catch {}
  s.connection = null; s.connected = false; s.handler = null
}
