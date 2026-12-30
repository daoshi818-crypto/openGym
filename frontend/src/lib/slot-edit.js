// A routine slot edited in the exercise sheet comes back as the fields that sheet manages.
// Keep every other property so older clients preserve fields added by newer versions.
export const EDITOR_KEYS = [
  'sets', 'reps', 'repsMin', 'repsMax', 'setsMax', 'sec', 'm', 'min', 'speed', 'incline', 'level',
  'weight', 'mode', 'bodyweight', 'side', 'dbLoad', 'bands', 'tempo',
  'pyramid', 'pyramidRest', 'pyramidWeight', 'pyramidDraft', 'intensifier', 'backoff', 'lastToFailure',
  'prog', 'inc', 'deloadFactor', 'restMin',
  'tm', 'tmU', 'tmInc', 'accPct', 'intSets', 'intReps', 'intPct', 'intWins', 'backoffPct', 'backoffReps', 'failureSets',
  'warmup', 'warmupRows', 'warmupSets', 'restSec', 'restOff', 'warmupRestSec', 'warmupRestOff',
  'nextRestSec', 'nextRestOff', 'sideRestSec', 'sideRestOff', 'autoHold',
  'note', 'subs', 'subCfg',
]

export function mergeSlotEdit(original, cfg, managed = EDITOR_KEYS) {
  const kept = { ...(original || {}) }
  for (const key of managed) delete kept[key]
  return { ...kept, ...cfg }
}
