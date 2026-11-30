// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { loadWatchModule } from './watch-test-harness.js'

afterEach(() => vi.useRealTimers())

it('requests a crisp linear crown pulse with 80ms pacing and provides holdTick cue', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1000000)
  const vibrator = { start: vi.fn(), vibrate: vi.fn() }
  const ctx = { Date, vibrator, console }
  loadWatchModule('sensors', ctx, ['crownTick', 'holdTick'])

  ctx.crownTick()
  expect(vibrator.start).toHaveBeenCalledExactlyOnceWith({
    priority: 3, duration: 12, interval: 80, count: 1,
    fail: expect.any(Function),
  })
  expect(vibrator.vibrate).not.toHaveBeenCalled()

  vi.advanceTimersByTime(79)
  ctx.crownTick()
  expect(vibrator.start).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(1)
  ctx.crownTick()
  expect(vibrator.start).toHaveBeenCalledTimes(2)

  ctx.holdTick()
  expect(vibrator.start).toHaveBeenLastCalledWith({
    priority: 2, duration: 20, interval: 100, count: 1,
    fail: expect.any(Function),
  })
})
