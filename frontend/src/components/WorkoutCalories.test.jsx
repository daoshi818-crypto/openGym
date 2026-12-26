import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect, vi } from 'vitest'
import WorkoutCalories from './WorkoutCalories.jsx'

vi.mock('../lib/i18n.js', () => ({ t: (key, n) => key.replace('{0}', String(n)) }))
vi.mock('./Icon.jsx', () => ({ default: () => null }))

function render(workout, variant = 'card') {
  const html = renderToStaticMarkup(<WorkoutCalories workout={workout} variant={variant} />)
  expect(html).not.toMatch(/NaN|Infinity/)
  return html
}

describe('WorkoutCalories', () => {
  it.each([null, undefined, {}, { watchTelemetry: null }, { watchSegments: { a: null } }])('keeps the fallback for %j', workout => {
    const html = render(workout)
    expect(html).toContain('Not recorded')
    expect(html).not.toMatch(/<svg|watch-zones|Waiting/)
  })
  it('shows only usable sections', () => {
    expect(render({ watchTelemetry: { avgHr: 131 } })).toContain('131')
    expect(render({ watchTelemetry: { hrCurve: [120], hrZones: { seconds: [0, null] } } })).not.toMatch(/<svg|watch-zones/)
    expect(render({ watchTelemetry: { hrCurve: [120, 120, 120] } })).toContain('0,30 150,30 300,30')
    expect(render({ watchSegments: { a: { telemetry: { avgHr: 142 } } } })).toContain('142')
    expect(render({ watchTelemetry: { kcal: NaN, avgHr: Infinity, hrCurve: [null, -3] } })).toContain('Not recorded')
  })
  it('shows the full report only on cards', () => {
    const watchTelemetry = { kcal: 321, avgHr: 137, maxHr: 167, minHr: 92, hrCurve: [92, 167, 137],
      hrZones: { seconds: [10, 20, 30, 20, 10] }, aerobicEffect: 3.2, anaerobicEffect: 0,
      trainingLoad: 81, recoveryMinutes: 135, fatBurnPercent: 36 }
    const workout = { watchTelemetry, watchSegments: { a: { calories: 321 } } }
    const html = render(workout)
    for (const value of ['321', 'kcal', '137', '167', '92', '<polyline', 'Z1', 'Z2', 'Z3', 'Z4', 'Z5',
      'Aerobic effect', '3.2', 'Anaerobic effect', '0.0', 'Training load', '81', '2 h 15 min', '36%']) expect(html).toContain(value)
    expect(render(workout, 'inline')).not.toMatch(/watch-details|watch-zones|<svg|bpm/)
  })
})
