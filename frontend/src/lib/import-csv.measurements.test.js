import { describe, expect, it } from 'vitest'
import { parseBodyweight, parseImport, mergeImport, measurementImportPlan } from './import-csv.js'
import { normalizeMeasurementsState } from './measurements.js'

const fresh = () => ({ unit: 'kg', workouts: [], customEx: [], exWeights: {}, bodyweight: [], measurements: [], customMeasurements: [] })

const custom = [
  { id: 'ratio', name: 'Muscle ratio', unit: '%', enabled: true },
  { id: 'lean', name: 'Lean mass', unit: 'lb', enabled: true },
  { id: 'knee', name: 'Knee', enabled: true },
  { id: 'visc', name: 'Visceral fat', unit: 'none', enabled: true },
]
const measuredState = () => normalizeMeasurementsState({
  unit: 'kg', bodyweight: [{ d: '2026-10-01', w: 80, t: 1 }], customMeasurements: structuredClone(custom),
  measurements: [{ d: '2026-10-01', waist: 84.5, other: [
    { id: 'ratio', value: 40.5, unit: '%' }, { id: 'lean', value: 60, unit: 'lb' },
    { id: 'knee', value: 38.1 }, { id: 'visc', value: 0, unit: 'none' },
  ] }],
})

describe('the Hevy measurement CSV', () => {
  const sites = ['neck', 'shoulder', 'chest', 'left_bicep', 'right_bicep', 'left_forearm', 'right_forearm',
    'abdomen', 'waist', 'hips', 'left_thigh', 'right_thigh', 'left_calf', 'right_calf']
  const csv = (weightUnit, lengthUnit, ...rows) => [
    ['date', `weight_${weightUnit}`, 'fat_percent', ...sites.map(site => `${site}_${lengthUnit}`)].map(h => `"${h}"`).join(','),
    ...rows,
  ].join('\n')

  it('puts all centimetre measurements and body fat in the built-in fields', () => {
    const parsed = parseImport(csv('kg', 'cm', '2025-03-01,77,21.5,40,110,101,35,36,28,29,82,80,99,51,52,36,37'))
    expect(parsed).toMatchObject({ source: 'Hevy', bodyweight: [{ w: 77 }] })
    expect(parsed.measurements).toEqual([{ d: '2025-03-01', other: [], values: {
      bodyFat: 21.5, neck: 40, shoulders: 110, chest: 101, upperArmLeft: 35, upperArmRight: 36,
      forearmLeft: 28, forearmRight: 29, abdomen: 82, waist: 80, hips: 99, thighLeft: 51,
      thighRight: 52, calfLeft: 36, calfRight: 37,
    } }])
  })

  it.each([
    ['kg', 77, 77, 'kg', false],
    ['lbs', 176, 79.83, 'lb', true],
  ])('converts Hevy inch measurements when the CSV weight unit is %s', (weightUnit, weight, kg, fileUnit, converted) => {
    const parsed = parseImport(csv(weightUnit, 'in', `2025-03-01,${weight},20,15,,,,,,,,32,,,,,`), { unit: 'kg' })
    expect(parsed).toMatchObject({ source: 'Hevy', bodyweight: [{ w: kg }], fileUnit, converted })
    const S = fresh()
    expect(mergeImport(S, parsed)).toMatchObject({ added: 1, measurements: 1 })
    expect(S.measurements[0]).toMatchObject({ d: '2025-03-01', bodyFat: 20, neck: 38.1, waist: 81.3 })
    expect(S.customMeasurements).toEqual([])
  })

  it('accepts a measurements-only file from Hevy even when every weigh-in is blank', () => {
    const parsed = parseImport(csv('lbs', 'in', '2025-03-01,,20,15,,,,,,,,,,,,,'))
    expect(parsed).toMatchObject({ kind: 'bodyweight', source: 'Hevy', bodyweight: [] })
    const S = fresh()
    expect(mergeImport(S, parsed)).toMatchObject({ added: 0, measurements: 1 })
    expect(S.measurements[0]).toMatchObject({ d: '2025-03-01', bodyFat: 20, neck: 38.1 })
  })

  it('keeps a native custom measurement named fat_percent', () => {
    const text = 'date,weight_kg,fat_percent\n2025-03-01,77,7\n'
    const parsed = parseImport(text, { unit: 'kg' })
    expect(parsed.source).not.toBe('Hevy')
    expect(parsed.measurements).toEqual([
      { d: '2025-03-01', values: {}, other: [{ name: 'fat_percent', unit: 'none', value: 7 }] },
    ])
  })
})

// #1206: a day that has some measurements no longer swallows the rest of its row — the check-in
// keeps what it has, the file fills what it has not.
describe('a check-in the file only completes (#1206)', () => {
  it('fills the fields the day has not, and keeps the ones it has', () => {
    const S = measuredState()
    const res = mergeImport(S, parseBodyweight('date,weight_kg,waist_cm,chest_cm\n2026-10-01,,90,100\n', { unit: 'kg' }))
    expect(res.measurements).toBe(1)
    const day = S.measurements.find(e => e.d === '2026-10-01')
    expect(day.waist).toBe(84.5) // the day's own value wins
    expect(day.chest).toBe(100)
    expect(day.other.find(o => o.id === 'ratio').value).toBe(40.5)
    expect(S.measurements).toHaveLength(1)
    // The same file again brings nothing.
    expect(mergeImport(S, parseBodyweight('date,weight_kg,waist_cm,chest_cm\n2026-10-01,,90,100\n', { unit: 'kg' })).measurements).toBe(0)
    expect(S.measurements.find(e => e.d === '2026-10-01').chest).toBe(100)
  })

  it('makes a custom field a filled day needs, and files the value under it', () => {
    const S = measuredState()
    const res = mergeImport(S, parseBodyweight('date,weight_kg,Shoulder (cm)\n2026-10-01,,55\n', { unit: 'kg' }))
    expect(res.measurements).toBe(1)
    const field = S.customMeasurements.find(c => c.name === 'Shoulder')
    expect(field).toMatchObject({ unit: 'cm', enabled: true })
    const day = S.measurements.find(e => e.d === '2026-10-01')
    expect(day.other.find(o => o.id === field.id)).toMatchObject({ value: 55 })
    expect(day.waist).toBe(84.5)
  })

  it('folds several rows of one date into one check-in, the first value of a field winning', () => {
    const S = measuredState()
    const res = mergeImport(S, parseBodyweight('date,weight_kg,waist_cm,chest_cm\n2026-11-01,,90,\n2026-11-01,,91,100\n', { unit: 'kg' }))
    expect(res.measurements).toBe(1)
    const days = S.measurements.filter(e => e.d === '2026-11-01')
    expect(days).toHaveLength(1)
    expect([days[0].waist, days[0].chest]).toEqual([90, 100])
  })

  it('the import plan says which days the file adds to, fills or leaves alone', () => {
    const S = measuredState()
    const before = JSON.stringify(S)
    const days = parseBodyweight(
      'date,weight_kg,waist_cm,chest_cm\n2026-10-01,,90,100\n2026-10-03,,83,\n', { unit: 'kg' }).measurements
    const plan = measurementImportPlan(S, days)
    expect(plan.get('2026-10-01')).toBe('fill')
    expect(plan.get('2026-10-03')).toBe('add')
    // A day the file can only repeat is kept.
    expect(measurementImportPlan(S, parseBodyweight('date,weight_kg,waist_cm\n2026-10-01,,90\n', { unit: 'kg' }).measurements).get('2026-10-01')).toBe('keep')
    expect(JSON.stringify(S)).toBe(before) // planning touches nothing
  })
})
