import test from 'node:test';
import assert from 'node:assert/strict';
import { debriefEvidence } from '../coach/core/debrief-report.js';
import { watchFields } from '../coach/core/watch-metrics.js';

test('debrief evidence omits absent metrics and only retains bounded measurements', () => {
  const metrics = { kcal: 230, avgHr: 123, maxHr: 150, minHr: 98, aerobicEffect: 0,
    anaerobicEffect: 1.5, trainingLoad: 80, recoveryMinutes: 140, fatBurnPercent: 21 };
  const raw = { ...metrics, hrCurve: [123], sid: 'private' };
  assert.deepEqual(watchFields(raw), { watchMetrics: metrics });
  const { sessions } = debriefEvidence({ meta: {}, sessions: [{}, { watchMetrics: raw },
    { watchMetrics: { kcal: null, avgHr: Infinity, aerobicEffect: 6 } }] });
  assert.equal('watchMetrics' in sessions[0], false);
  assert.deepEqual(sessions[1].watchMetrics, metrics);
  assert.equal('watchMetrics' in sessions[2], false);
});
