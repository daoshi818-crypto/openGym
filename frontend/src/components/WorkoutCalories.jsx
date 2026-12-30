import { t } from '../lib/i18n.js'
import { normalizeWatchTelemetry } from '../lib/watch-telemetry.js'
import Icon from './Icon.jsx'
import { kcalText, workoutCaloriesOf } from '../lib/workout-calories.js'

export default function WorkoutCalories({ workout, variant = 'card', sync }) {
  const view = workoutCaloriesOf(workout, sync)
  const compact = variant === 'inline'
  if (compact && view.kcal == null) return null
  if (!compact && (workout?.watchTelemetry || workout?.watchSegments)) {
    const data = {}
    for (const segment of Object.values(workout.watchSegments || {})) {
      Object.assign(data, normalizeWatchTelemetry(segment?.telemetry || segment))
    }
    Object.assign(data, normalizeWatchTelemetry(workout.watchTelemetry))
    const details = telemetryCard(data, view.kcal)
    if (details) return details
  }
  const label = view.status === 'pending' ? t('Waiting for watch data')
    : view.status === 'partial' ? t('Partial watch data')
      : t('Training calories')
  return <div className={'workout-calories workout-calories-' + variant} aria-label={label}>
    <span className="workout-calories-icon"><Icon name="flame" /></span>
    <span className="workout-calories-copy">
      <span className="workout-calories-label">{label}</span>
      <span className="workout-calories-value">{view.kcal != null ? kcalText(view.kcal) : '–'} <small>{t('kcal')}</small></span>
      {!compact && <span className="workout-calories-source">{view.kcal != null ? t('Watch estimate') : view.status === 'pending' ? t('Waiting for watch data') : t('Not recorded')}</span>}
    </span>
  </div>
}


function recoveryTime(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return ''
  const total = Math.round(minutes)
  const hours = Math.floor(total / 60)
  return [hours && t('{0} h', hours), (!hours || total % 60) && t('{0} min', total % 60)].filter(Boolean).join(' ')
}

function telemetryCard(data, calories) {
  const kcal = calories ?? data.kcal
  const stats = [
    [t('Watch calories'), kcal >= 0 && kcal != null ? kcalText(kcal) : null, t('kcal')],
    [t('Avg HR'), data.avgHr, 'bpm'], [t('Max HR'), data.maxHr, 'bpm'], [t('Min HR'), data.minHr, 'bpm'],
  ].filter(([, value, unit]) => unit === 'bpm' ? value > 0 && value <= 300 : value != null)
  const curve = (data.hrCurve || []).filter(n => n > 0 && n <= 300)
  const seconds = Array.from({ length: 5 }, (_, i) => data.hrZones?.seconds?.[i] ?? 0)
  const total = seconds.reduce((sum, n) => sum + n, 0)
  const zones = total > 0 && Number.isFinite(total)
  const chips = [
    [t('Aerobic effect'), data.aerobicEffect, 5, n => n.toFixed(1)],
    [t('Anaerobic effect'), data.anaerobicEffect, 5, n => n.toFixed(1)],
    [t('Training load'), data.trainingLoad, Number.MAX_SAFE_INTEGER, Math.round],
    [t('Recovery time'), data.recoveryMinutes, Number.MAX_SAFE_INTEGER, recoveryTime],
    [t('Fat burn'), data.fatBurnPercent, 100, n => Math.round(n) + '%'],
  ].filter(([, n, max]) => Number.isFinite(n) && n >= 0 && n <= max)
  if (!stats.length && curve.length < 2 && !zones && !chips.length) return null
  return <div className="workout-calories workout-calories-card watch-details">
    {stats.length > 0 && <div className="watch-stats">{stats.map(([label, value, unit]) =>
      <div key={label}><small>{label}</small><strong>{value}</strong> <small>{unit}</small></div>)}</div>}
    {curve.length >= 2 && <HeartCurve curve={curve} />}
    {zones && <div>
      <div className="watch-zones" aria-hidden="true">{seconds.map((n, i) =>
        <span key={i} style={{ width: n / total * 100 + '%' }} />)}</div>
      <div className="watch-legend">{seconds.map((n, i) =>
        <span key={i}>Z{i + 1} {Math.round(n / total * 100)}%</span>)}</div>
    </div>}
    {chips.length > 0 && <div className="watch-chips">{chips.map(([label, value, , format]) =>
      <span key={label}>{label} <b>{format(value)}</b></span>)}</div>}
  </div>
}

function HeartCurve({ curve }) {
  const low = Math.min(...curve), range = Math.max(...curve) - low
  const points = curve.map((n, i) =>
    [i * 300 / (curve.length - 1), range ? 57 - (n - low) / range * 54 : 30].join(',')
  ).join(' ')
  return <svg className="watch-curve" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label={t('Heart rate')}>
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
  </svg>
}
