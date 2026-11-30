// Shared wire vocabulary. Daily totals are never workout calories or workout distance.
export const HEALTH_METRICS = [
  { type: 'HEART_RATE', label: '心率', unit: 'bpm' },
  { type: 'HEART_RATE_STEP', label: '步行心率', unit: 'bpm' },
  { type: 'HEART_RATE_RESTING', label: '静息心率', unit: 'bpm' },
  { type: 'SPO2', label: '血氧', unit: '%' },
  { type: 'STRESS', label: '压力', unit: '' },
  { type: 'WALKING_SPEED', label: '步频', unit: '步/min' },
  { type: 'SLEEP_STATUS', label: '睡眠状态', unit: '' },
  { type: 'WALKING_STATUS', label: '步行状态', unit: '' },
  { type: 'STANDING', label: '今日站立', unit: '小时', total: true },
  { type: 'INTENSITY_SPORT', label: '今日中高强度', unit: '分钟', total: true },
  { type: 'STEP_COUNT', label: '今日步数', unit: '步', total: true },
  { type: 'DISTANCE', label: '今日距离', unit: '米', total: true },
  { type: 'CALORIES', label: '今日总热量', unit: '千卡', total: true },
]
export const HEALTH_PENDING_LIMIT = 7 * 19 // daily latest: 8 samples + 5 totals + 6 min/max
export const HEALTH_BATCH_LIMIT = 8
export const healthRecordKey = row => row.type + ':' + row.kind
export const healthRecordId = row => [row.type, row.kind, row.startTime || 0, row.at, row.value].join(':')
export function healthDay(at) {
  const date = new Date(at)
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
}
export const healthPendingKey = row => healthDay(row.at) + ':' + healthRecordKey(row)
export function retainHealthSnapshots(rows, days, at = Date.now()) {
  const start = new Date(at); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - days + 1)
  const kept = new Map()
  for (const row of rows) {
    if (!validHealthRecord(row) || row.at < start.getTime() || row.at > at + 300000) continue
    const key = healthPendingKey(row), old = kept.get(key)
    if (!old || row.at >= old.at) kept.set(key, row)
  }
  return [...kept.values()].sort((a, b) => a.at - b.at).slice(-days * 19)
}

// Strict numeric input: null/empty/NaN must never turn into a real zero measurement.
export function validHealthRecord(row) {
  const metric = HEALTH_METRICS.find(m => m.type === row?.type)
  if (!metric || typeof row.value !== 'number' || !Number.isFinite(row.value) || row.value < 0 ||
      typeof row.at !== 'number' || !Number.isFinite(row.at) || row.at <= 0) return false
  if (row.kind === 'sample') {
    if (metric.total) return false
    if (['SLEEP_STATUS', 'WALKING_STATUS'].includes(row.type) && row.value !== 0 && row.value !== 1) return false
  } else {
    if (row.kind === 'sum' ? !metric.total : !(['min', 'max'].includes(row.kind) && ['HEART_RATE', 'SPO2', 'STRESS'].includes(row.type))) return false
    if (!Number.isFinite(row.startTime) || row.startTime <= 0 || row.startTime > row.at) return false
  }
  if (row.previous != null) {
    const prev = row.previous
    if (row.kind !== 'sample' || !['HEART_RATE', 'WALKING_SPEED'].includes(row.type) ||
        !prev || !Number.isFinite(prev.at) || prev.at <= 0 || prev.at >= row.at ||
        Math.floor(prev.at / 300000) !== Math.floor(row.at / 300000) ||
        !Number.isFinite(prev.value) || prev.value < 0 ||
        (row.type === 'HEART_RATE' && (prev.value < 30 || prev.value > 240))) return false
  }
  if (row.type === 'SPO2' && row.value > 100) return false
  if (row.type.startsWith('HEART_RATE') && (row.value < 30 || row.value > 240)) return false
  return true
}

export function healthValueLabel(row) {
  if (!row) return '暂无数据'
  if (row.type === 'SLEEP_STATUS') return row.value === 1 ? '睡眠' : '清醒'
  if (row.type === 'WALKING_STATUS') return row.value === 1 ? '步行中' : '非步行'
  const metric = HEALTH_METRICS.find(m => m.type === row.type)
  return String(Math.round(row.value * 10) / 10) + (metric?.unit ? ' ' + metric.unit : '')
}
