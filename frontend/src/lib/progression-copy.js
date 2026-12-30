import { POLICY_NAME } from './progression.js'

/**
 * Presentation-only view of a progression result. The engine remains the source of truth for
 * both the outcome and its explanation; this helper only makes the policy behind that result
 * explicit in the workout guidance.
 */
const NAMES_RULE = { wendler: /5\/3\/1/, accumulation: /Accumulation|Intensification/ }

export function progressionGuidance(plan) {
  if (!plan?.why || plan.kind === 'off' || plan.policy === 'off') return null
  const policyLabel = POLICY_NAME[plan.policy]
  if (!policyLabel) return null
  return { policyLabel, why: plan.why, ...(NAMES_RULE[plan.policy]?.test(String(plan.why[0])) ? { named: true } : {}) }
}
