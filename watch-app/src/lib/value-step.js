// Keep firmware multi-notch deltas responsive without allowing one callback to
// jump an unexpectedly large value.
export function rotationStep(ev) {
  ev = ev?.detail && typeof ev.detail === 'object' ? ev.detail : ev
  if (!ev || ev.state === 3) return 0
  const delta = Number(ev.delta)
  if (Number.isFinite(delta) && delta !== 0) {
    // BlueOS sensitivity 1 reports a low sensitivity stream. Treat each callback
    // as one detent so firmware burst deltas cannot jump a weight/reps value.
    return delta > 0 ? 1 : -1
  }
  return ev.direction === true ? 1 : ev.direction === false ? -1 : 0
}
// Gate high-frequency BlueOS optical crown callbacks into crisp 1:1 detents:
// - Never accept a new detent while the previous rendered step is still waiting
//   for BlueOS to commit its UI frame (filter.paintLocked), preventing vibration
//   and internal value drift from outrunning the screen.
// - The first nudge on a fresh filter (including a newly selected field) fires immediately.
// - Even choppy firmware state:3 -> state:1 micro-bursts obey the configured
//   step window. The default is 120ms, with reversals allowed after 95ms.
export function crownDetentStep(filter, ev, now = Date.now(), opts = {}) {
  ev = ev?.detail && typeof ev.detail === 'object' ? ev.detail : ev
  if (!filter || !ev) return 0
  const stepMs = Number(opts.stepMs) > 0 ? Number(opts.stepMs) : 120
  const reverseMs = Number(opts.reverseMs) > 0 ? Number(opts.reverseMs) : 95
  if (ev.state === 3) {
    filter.active = false
    filter.ticks = 0
    return 0
  }
  if (filter.paintLocked) return 0
  const dir = rotationStep(ev)
  if (!dir) return 0
  const dt = filter.lastStepAt != null ? now - filter.lastStepAt : Infinity
  const idleMs = Math.max(160, stepMs + 40)
  if (filter.lastStepAt == null || dt >= idleMs) {
    filter.active = true
    filter.dir = dir
    filter.ticks = 0
    filter.lastStepAt = now
    return dir
  }
  if (dir !== filter.dir) {
    filter.dir = dir
    filter.ticks = 0
    if (dt >= reverseMs) {
      filter.lastStepAt = now
      return dir
    }
    filter.ticks = 1
    return 0
  }
  filter.active = true
  filter.ticks = (filter.ticks || 0) + 1
  if (dt >= stepMs) {
    filter.ticks = 0
    filter.lastStepAt = now
    return dir
  }
  return 0
}
export function valueStep(value, field, direction, configuredStep) {
  const raw = Number(configuredStep)
  const step = field === 'w' && Number.isFinite(raw) && raw >= 0.001 ? Math.round(raw * 1000) / 1000 : field === 'w' ? 0.5 : 1
  const n = value === '' || value == null ? 0 : Number(value)
  const next = Math.max(0, Math.min(99999, (Number.isFinite(n) ? n : 0) + Math.sign(direction) * Math.abs(direction) * step))
  // Preserve up to the existing three decimal places used by unit conversion.
  return String(Math.round(next * 1000) / 1000)
}
