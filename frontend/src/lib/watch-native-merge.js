const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const record = value => value && typeof value === 'object' && !Array.isArray(value)

function applyDelta(base, local, native, key) {
  if (equal(base, native)) return local
  if (equal(base, local)) return native
  if (key === 'watchEvents' && Array.isArray(local) && Array.isArray(native)) return [...new Set([...local, ...native])].slice(-4000)
  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(native)) {
    const id = { entries: 'entryInstanceId', sets: 'setId', workouts: 'id' }[key]
    if (id && [...base, ...local, ...native].every(item => item?.[id] != null)) {
      const byId = rows => new Map(rows.map(row => [row[id], row]))
      const old = byId(base), phone = byId(local), watch = byId(native)
      return [...new Set([...phone.keys(), ...watch.keys()])]
        .map(row => applyDelta(old.get(row), phone.get(row), watch.get(row)))
        .filter(row => row != null)
    }
  }
  if ((base == null || record(base)) && record(local) && record(native)) {
    return Object.fromEntries([...new Set([...Object.keys(local), ...Object.keys(native)])]
      .map(field => [field, applyDelta(base?.[field], local[field], native[field], field)])
      .filter(([, value]) => value !== undefined))
  }
  return local
}

export function mergeNativeWatch(local, saved) {
  const base = saved._watchNativeBase || {}
  const next = { ...local, _ts: Math.max(local._ts || 0, saved._ts || 0) }
  const sid = active => String(active?.watchSid || active?.start || '')
  const affectedSid = sid(base.active?.value) || saved._watchNative?.sid
  const sessionChanged = affectedSid && sid(local.active) !== affectedSid
  for (const [key, prior] of Object.entries(base)) {
    if (sessionChanged && (key === 'active' || key === 'watchRest')) continue
    const value = applyDelta(prior.present ? prior.value : undefined, local[key], saved[key], key)
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  const finishedSid = sid(base.active?.value)
  if (finishedSid && saved.active === null) {
    if (finishedSid === sid(local.active)) next.active = null
    const savedWorkout = saved.workouts?.find(w => sid(w) === finishedSid || w.watchSids?.includes(finishedSid))
    if (savedWorkout) next.workouts = next.workouts.filter(w => w.id === savedWorkout.id || (sid(w) !== finishedSid && !w.watchSids?.includes(finishedSid)))
  }
  return next
}

export function stripNativeWatchMetadata(saved) {
  if (!saved) return saved
  const { _watchNative, _watchNativeBase, _nativeMirrorOwner, ...state } = saved
  return state
}
