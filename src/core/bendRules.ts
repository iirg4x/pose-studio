/** Unsigned flexion of the two solved limb segments. Straight is 0°, folded is 180°. */
export const bendIds = ['elbow_l', 'elbow_r', 'knee_l', 'knee_r'] as const;
export type BendId = (typeof bendIds)[number];
export interface BendRule {
  enabled: boolean;
  minDeg: number;
  maxDeg: number;
}
export type BendRules = Partial<Record<BendId, Partial<BendRule>>>;

export function bendRule(id: BendId, rules?: BendRules): BendRule {
  return { enabled: true, minDeg: 0, maxDeg: id.startsWith('elbow') ? 150 : 145, ...rules?.[id] };
}

export function validateBendRules(rules: BendRules | undefined) {
  if (rules === undefined) return;
  if (!rules || typeof rules !== 'object' || Array.isArray(rules))
    throw Error('Expected bend rules keyed by elbow_l, elbow_r, knee_l or knee_r.');
  for (const [name, patch] of Object.entries(rules)) {
    if (
      !bendIds.includes(name as BendId) ||
      !patch ||
      typeof patch !== 'object' ||
      Array.isArray(patch) ||
      Object.keys(patch).some((key) => !['enabled', 'minDeg', 'maxDeg'].includes(key))
    )
      throw Error('Invalid bend rule: ' + name);
    const { enabled, minDeg, maxDeg } = bendRule(name as BendId, rules);
    if (
      typeof enabled !== 'boolean' ||
      !Number.isFinite(minDeg) ||
      !Number.isFinite(maxDeg) ||
      minDeg < 0 ||
      minDeg > maxDeg ||
      maxDeg > 180
    )
      throw Error(name + ' needs a boolean enabled and 0 ≤ minDeg ≤ maxDeg ≤ 180.');
  }
}
