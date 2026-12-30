// Shared by the local and hosted Coach. Never forward a raw report or series.
const limits = {
  kcal: 100000, avgHr: 300, maxHr: 300, minHr: 300,
  aerobicEffect: 5, anaerobicEffect: 5, trainingLoad: 100000,
  recoveryMinutes: 100000, fatBurnPercent: 100,
};

export function watchFields(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const watchMetrics = {};
  for (const [key, max] of Object.entries(limits)) {
    const value = raw[key];
    if (Number.isFinite(value) && value >= (key.endsWith('Hr') ? 1 : 0) && value <= max) watchMetrics[key] = value;
  }
  return Object.keys(watchMetrics).length ? { watchMetrics } : {};
}
