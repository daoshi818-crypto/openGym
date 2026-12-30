export function summarizeWorkoutRows(workout, targetUnit) {
  const exercises = workout?.exercises || []
  const rowsByExercise = workout?.rows || []
  const baseUnit = targetUnit || workout?.weightUnit || ''
  let totalSets = 0, doneSets = 0, completedVolume = 0, completed = null, prCount = 0
  for (let exIdx = 0; exIdx < rowsByExercise.length; exIdx++) {
    const ex = exercises[exIdx]
    const rows = rowsByExercise[exIdx] || []
    const timed = String(ex?.reps || '').includes('秒')
    const exUnit = ex?.weightUnit || baseUnit
    const factor = baseUnit && exUnit && exUnit !== baseUnit ? (exUnit === 'lb' ? 0.45359237 : 1 / 0.45359237) : 1
    totalSets += rows.filter(row => row.warmup !== true).length
    for (let setIdx = 0; setIdx < rows.length; setIdx++) {
      const row = rows[setIdx]
      if (row.warmup === true) continue
      if (!row.done) continue
      doneSets++
      if (Array.isArray(row.pr)) prCount += row.pr.length
      if (!completed || row.at > completed.at) completed = { exIdx, setIdx, at: row.at || 0 }
      if (timed) continue
      const weight = parseFloat(row.w), reps = parseFloat(row.r)
      if (Number.isFinite(weight) && Number.isFinite(reps)) completedVolume += weight * factor * reps
    }
  }
  return { totalSets, doneSets, completedVolume: Math.round(completedVolume * 1000) / 1000, completed, prCount }
}
