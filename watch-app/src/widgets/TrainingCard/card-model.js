const ACCENT = '#A3E635'
const INK = '#0C0E12'
const AMBER = '#FF9F0A'
const CYAN = '#38BDF8'
const MUTED = '#8E8E93'
const DAY_MS = 86400000
const EXPIRY_MS = 6 * 3600000
const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日']

const record = value => value && typeof value === 'object' && !Array.isArray(value)
const label = value => typeof value === 'string' ? value.trim() : ''
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const positive = value => nonnegative(value) && value > 0
const color = (value, fallback) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
const pad = value => String(value).padStart(2, '0')
const mmss = seconds => Math.floor(seconds / 60) + ':' + pad(seconds % 60)
const percent = fraction => Math.round(Math.max(0, Math.min(1, fraction)) * 100) + '%'
const unit = value => value === 'lb' ? 'lb' : 'kg'
const grouped = value => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

function dayIndexUtc(ts) {
  const d = new Date(ts)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
}

function relativeDay(savedAt, now) {
  if (!positive(savedAt)) return ''
  const saved = new Date(savedAt)
  if (!Number.isFinite(saved.getTime())) return ''
  const ago = dayIndexUtc(now) - dayIndexUtc(savedAt)
  if (ago === 0) return '今天'
  if (ago === DAY_MS) return '昨天'
  return pad(saved.getMonth() + 1) + '/' + pad(saved.getDate())
}

function isSameCalendarDay(ts, now) {
  if (!positive(ts)) return false
  const d = new Date(ts)
  return Number.isFinite(d.getTime()) && dayIndexUtc(ts) === dayIndexUtc(now)
}

function duration(minutes) {
  if (!nonnegative(minutes)) return '未记录'
  if (minutes < 1) return '少于1分钟'
  const rounded = Math.round(minutes)
  if (rounded < 60) return rounded + '分钟'
  return Math.floor(rounded / 60) + '小时' + pad(rounded % 60) + '分'
}

function durationCompact(minutes) {
  if (!nonnegative(minutes)) return ''
  const rounded = Math.max(1, Math.round(minutes))
  return rounded + '分'
}

function buildWeekDays(rawDays, now) {
  if (!Array.isArray(rawDays) || rawDays.length !== 7) return { weekDays: [], weekCount: 0 }
  const todayIdx = (new Date(now).getDay() + 6) % 7
  const weekDays = WEEK_LABELS.map((text, i) => ({ label: text, done: !!rawDays[i], today: i === todayIdx }))
  const weekCount = weekDays.reduce((n, d) => n + (d.done ? 1 : 0), 0)
  return { weekDays, weekCount }
}

function prescription(row, exercise, weightUnit, compact) {
  const value = input => typeof input === 'string' || nonnegative(input) ? String(input).trim() : ''
  const reps = value(row?.r ?? exercise?.reps)
  if (label(exercise?.reps).includes('秒') || reps.includes('秒')) {
    const seconds = reps.replace(/\s*秒$/, '')
    return seconds ? seconds + ' 秒' : ''
  }
  const weight = value(row?.w ?? exercise?.weight)
  if (!weight) return reps ? reps + ' 次' : ''
  const loaded = weight + (compact ? '' : ' ') + unit(exercise?.weightUnit || weightUnit)
  return reps ? loaded + (compact ? '\u00d7' : ' \u00d7 ') + reps : loaded
}

function isLive(session, now) {
  if (session?.active !== true || session.closeIntent || !record(session.workout)) return false
  const started = session.segmentStartedAt || session.startedAt
  return session.protocolVersion === 4 || (positive(started) && now - started < EXPIRY_MS)
}

function inspectSets(session) {
  const exercises = Array.isArray(session.workout.exercises) ? session.workout.exercises : []
  const rows = Array.isArray(session.workout.rows) ? session.workout.rows : []
  const ex = Number.isInteger(session.exIdx) && session.exIdx >= 0 ? session.exIdx : 0
  const set = Number.isInteger(session.setIdx) && session.setIdx >= 0 ? session.setIdx : 0
  const group = exercises[ex]?.sg
  let low = ex
  let high = ex
  if (group) {
    while (low > 0 && exercises[low - 1]?.sg === group) low--
    while (high + 1 < exercises.length && exercises[high + 1]?.sg === group) high++
  }

  let total = 0
  let done = 0
  let next = null
  let priority = Infinity
  rows.forEach((sets, i) => {
    if (!Array.isArray(sets)) return
    sets.forEach((row, j) => {
      if (!record(row)) return
      if (row.warmup !== true) {
        total++
        if (row.done === true) done++
      }
      if (row.done === true) return
      let order = 4
      if (i === ex && j === set) order = 0
      else if (i !== ex && i >= low && i <= high) order = i > ex ? 1 : 2
      else if (i > ex || (i === ex && j > set)) order = 3
      else if (i === ex) order = 5
      if (order >= priority) return
      priority = order
      next = { row, exercise: exercises[i], number: j + 1, count: sets.length }
    })
  })
  return { total, done, next, focused: exercises[ex] }
}

function activityBadge(hr, elapsed, now) {
  const age = now - hr?.sampleAt
  const hasHeart = positive(hr?.last) && positive(hr.sampleAt) && age >= 0 && age < 300000
  return {
    hasHeart,
    badge: hasHeart ? String(Math.round(hr.last)) : elapsed,
    badgeColor: hasHeart && age < 60000 ? '#FF453A' : hasHeart ? MUTED : '#FFD60A',
  }
}

export function projectCard({ session, summary, conflict, notice, homeCard } = {}, now = Date.now()) {
  const home = record(homeCard) ? homeCard : null
  const storedHome = record(home?.homeCard) ? home.homeCard : home
  const todayRoutine = record(home?.todayRoutine) ? home.todayRoutine : (record(storedHome?.todayRoutine) ? storedHome.todayRoutine : null)
  const lastWorkout = record(storedHome?.lastWorkout) ? storedHome.lastWorkout : null
  const { weekDays, weekCount } = buildWeekDays(storedHome?.weekDays, now)

  const view = {
    mode: 'idle', status: 'OPENGYM', title: '准备开练', detail: '打开手机 OpenGym 开始训练',
    badge: '', badgeColor: MUTED, hasHeart: false, group: '', prescription: '', progress: '',
    progressWidth: '0%', nextTitle: '', nextPrescription: '', countdown: '', restWarn: false,
    metricTime: '', metricCompactTime: '', metricLabel: '', metricValue: '', setsLabel: '',
    subline: '', isToday: false, prCount: 0, weekDays, weekCount,
    action: '打开应用', route: '/Index',
    tone: ACCENT, accent: ACCENT, accentInk: INK, actionStyle: 'outline',
  }
  if (conflict === true || (record(conflict) && Object.keys(conflict).length > 0)) {
    return { ...view, mode: 'conflict', status: '冲突待处理', title: '存在冲突训练',
      detail: '请打开应用保存或放弃手表训练', action: '去处理', tone: AMBER, actionStyle: 'warning' }
  }

  if (isLive(session, now)) {
    const { total, done, next, focused } = inspectSets(session)
    const start = positive(session.startedAt) ? session.startedAt : session.segmentStartedAt
    const elapsed = positive(start)
      ? '已练 ' + mmss(Math.max(0, Math.floor(((session.pausedAt || now) - start - (session.pausedMs || 0)) / 1000)))
      : ''
    const exerciseName = label(next?.exercise?.name) || label(focused?.name) || '训练动作'
    const accent = color(session.accent, ACCENT)
    const base = { ...view, title: label(session.workout.name) || '自由训练', detail: '',
      route: '/Workout', action: '继续训练', actionStyle: 'solid',
      accent, accentInk: color(session.accentInk, INK), tone: accent,
      progress: total ? done + '/' + total : '', progressWidth: percent(total ? done / total : 0),
    }
    const remaining = positive(session.restUntil) ? session.restUntil - now : 0
    if (!session.pausedAt && remaining > 0) {
      const left = Math.ceil(remaining / 1000)
      const target = session.restUntil - session.restStartedAt
      const totalMs = positive(session.restStartedAt) && target > 0
        ? target : (positive(session.restTargetSec) ? session.restTargetSec : 90) * 1000
      const restWarn = left <= 10
      return { ...base, ...activityBadge(session.hr, elapsed, now), mode: 'rest', restWarn,
        status: restWarn ? '即将结束' : '组间休息', tone: restWarn ? AMBER : CYAN,
        countdown: mmss(left), progressWidth: percent(remaining / totalMs), action: '返回训练',
        nextTitle: next ? exerciseName : (total ? '全部已完成' : ''),
        nextPrescription: next ? prescription(next.row, next.exercise, session.weightUnit, true) : '' }
    }
    const setsBadge = total ? base.progress + ' 组' : ''
    if (session.pausedAt) {
      return { ...base, mode: 'paused', status: '已暂停', badge: setsBadge, tone: AMBER,
        detail: label(focused?.name) || exerciseName, metricTime: elapsed, actionStyle: 'neutral' }
    }
    if (total && done === total) {
      return { ...base, mode: 'complete', status: '全部已完成', badge: setsBadge,
        metricTime: [elapsed, done + ' 组'].filter(Boolean).join(' \u00b7 '), action: '前往结算' }
    }
    if (next) {
      return { ...base, ...activityBadge(session.hr, elapsed, now), mode: 'active',
        status: session.pendingStart ? '离线训练' : '训练中', title: exerciseName,
        group: '第 ' + next.number + '/' + next.count + ' 组',
        prescription: prescription(next.row, next.exercise, session.weightUnit, false) }
    }
  }

  const hasSummary = record(summary) && Object.keys(summary).length > 0
  const summaryIsToday = hasSummary && isSameCalendarDay(summary.savedAt, now)
  const routineName = label(todayRoutine?.name)

  // Daily rhythm card when not trained today and a next routine is cached from phone.
  if (!summaryIsToday && routineName) {
    const last = lastWorkout || (hasSummary ? {
      name: label(summary.workout),
      savedAt: summary.savedAt,
      volumeKg: positive(summary.volume) ? summary.volume : 0,
      sets: Array.isArray(summary.sets) ? summary.sets.length : summary.sets,
      weightUnit: summary.weightUnit,
    } : null)
    const parts = []
    if (label(last?.name)) parts.push('上次 ' + label(last.name))
    const ago = relativeDay(last?.savedAt, now)
    if (ago) parts.push(ago)
    if (positive(last?.volumeKg)) parts.push(grouped(last.volumeKg) + ' ' + unit(last?.weightUnit))
    else if (positive(todayRoutine.exCount)) parts.push(Math.round(todayRoutine.exCount) + ' 动作')
    return {
      ...view,
      mode: 'daily',
      status: weekCount > 0 ? '本周 ' + weekCount + ' 练' : '下次训练',
      title: '下次 · ' + routineName,
      detail: parts.join(' · ') || '打开手表一键开始训练',
      route: '/Index',
      action: '去开练',
      actionStyle: 'solid',
    }
  }

  if (hasSummary) {
    const accent = color(summary.accent, ACCENT)
    const volume = nonnegative(summary.volume) && summary.volume > 0
    const sets = Array.isArray(summary.sets) ? summary.sets.length : summary.sets
    const mins = nonnegative(summary.totalMinutes) ? summary.totalMinutes : summary.minutes
    const prCount = positive(summary.prCount) ? Math.round(summary.prCount) : 0
    const setsLabel = nonnegative(sets) ? Math.round(sets) + ' 组' : ''
    const subParts = [setsLabel]
    if (positive(summary.avgHr)) subParts.push('均心率 ' + Math.round(summary.avgHr))
    const kcal = positive(summary.totalCalories) ? summary.totalCalories : summary.calories
    if (positive(kcal)) subParts.push(Math.round(kcal) + ' 千卡')
    return { ...view, mode: 'summary',
      status: summaryIsToday ? (prCount > 0 ? '今日完成 · ' + prCount + ' PR' : '最近训练') : '最近训练',
      title: label(summary.workout) || '自由训练',
      detail: '', badge: relativeDay(summary.savedAt, now), accent, tone: accent,
      accentInk: color(summary.accentInk, INK), action: '查看训练总结', route: '/Summary', actionStyle: 'link',
      isToday: summaryIsToday, prCount, setsLabel,
      metricTime: duration(mins),
      metricCompactTime: durationCompact(mins),
      metricLabel: volume ? '总量' : '完成组数',
      metricValue: volume ? grouped(summary.volume) + ' ' + unit(summary.weightUnit)
        : nonnegative(sets) ? Math.round(sets) + ' 组' : '未记录',
      subline: subParts.filter(Boolean).join(' · ') }
  }

  const note = label(notice)
  if (note && note.length <= 24) view.detail = note
  return view
}
