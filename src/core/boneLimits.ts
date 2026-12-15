/** Artist-tunable motion envelopes for the authoring rig. Angles use degrees.
 * Joint axes are relative to the rig's bind pose, never absolute world Euler angles. */
export interface BoneLimit {
  enabled: boolean;
  maxSwingDeg?: number;
  maxTwistDeg?: number;
  minFlexDeg?: number;
  maxFlexDeg?: number;
  maxSplayDeg?: number;
  maxLengthChangePct?: number;
  maxOffsetDeg?: number;
  maxDeviationDeg?: number;
  maxDriftMm?: number;
}
export type BoneLimits = Record<string, Partial<BoneLimit>>;

const joint = (
  maxSwingDeg: number,
  maxTwistDeg: number,
  maxLengthChangePct?: number,
): BoneLimit => ({
  enabled: true,
  maxSwingDeg,
  maxTwistDeg,
  ...(maxLengthChangePct === undefined ? {} : { maxLengthChangePct, maxOffsetDeg: 10 }),
});

export const isFollower = (bone: string) => /^ik_(hand|foot)_[lr]$/.test(bone);

function profile(name: string): BoneLimit {
  const stem = name.replace(/_[lr]$/, '');
  // Travel and heading are free. Only tilt is restricted on the master.
  if (name === 'root') return joint(135, 180);
  if (name === 'pelvis') return joint(90, 85);
  if (name.startsWith('spine_')) return joint(35, 35, 8);
  if (name.startsWith('neck_')) return joint(40, 50, 8);
  if (name === 'head') return joint(65, 85, 8);
  if (stem === 'clavicle') return { ...joint(65, 60, 30), maxOffsetDeg: 30 };
  if (stem === 'upperarm') return joint(165, 130, 8);
  if (stem === 'lowerarm') return { ...joint(175, 110, 5), minFlexDeg: -10, maxSplayDeg: 22 };
  if (stem === 'hand') return joint(95, 70, 5);
  if (stem === 'thigh') return joint(150, 75, 8);
  if (stem === 'calf') return { ...joint(175, 50, 5), minFlexDeg: -8, maxSplayDeg: 18 };
  if (stem === 'foot') return joint(80, 60, 5);
  if (stem === 'ball') return joint(85, 35, 6);
  if (stem.includes('_twist_')) return joint(18, 130, 8);
  if (stem.endsWith('_metacarpal')) return joint(35, 30, 8);
  if (stem.startsWith('thumb_'))
    return stem === 'thumb_01'
      ? joint(90, 65, 8)
      : { ...joint(95, 30, 6), minFlexDeg: -25, maxFlexDeg: 90, maxSplayDeg: 30 };
  if (/^(index|middle|ring|pinky)_0[123]$/.test(stem)) {
    if (stem.endsWith('1'))
      return { ...joint(110, 35, 6), minFlexDeg: -35, maxFlexDeg: 100, maxSplayDeg: 35 };
    if (stem.endsWith('2'))
      return { ...joint(115, 18, 6), minFlexDeg: -15, maxFlexDeg: 110, maxSplayDeg: 15 };
    return { ...joint(90, 18, 6), minFlexDeg: -20, maxFlexDeg: 85, maxSplayDeg: 15 };
  }
  // Anchors must remain at rest, IK markers must match the driven end bone.
  if (name.startsWith('ik_') || name === 'interaction' || name === 'center_of_mass')
    return { enabled: true, maxDeviationDeg: 0.1, maxDriftMm: 1 };
  return joint(100, 85, 8);
}

export function limitsForBone(name: string, overrides?: BoneLimits): BoneLimit {
  return { ...profile(name), ...overrides?.[name] };
}

export function validateBoneLimits(input?: BoneLimits) {
  if (input === undefined) return;
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length > 512
  )
    throw Error('Invalid bone limits.');
  for (const [name, settings] of Object.entries(input)) {
    if (
      !/^[a-z][a-z0-9_]{0,99}$/.test(name) ||
      !settings ||
      typeof settings !== 'object' ||
      Array.isArray(settings)
    )
      throw Error('Invalid bone limit: ' + name);
    const defaults = profile(name);
    for (const [key, value] of Object.entries(settings)) {
      if (
        !Object.hasOwn(defaults, key) ||
        (key === 'enabled'
          ? typeof value !== 'boolean'
          : typeof value !== 'number' ||
            !Number.isFinite(value) ||
            value < (key === 'minFlexDeg' ? -180 : 0) ||
            value > (key === 'maxLengthChangePct' ? 1000 : 180))
      )
        throw Error('Invalid limit: ' + name + '.' + key);
    }
    const limits = limitsForBone(name, input);
    if ((limits.minFlexDeg ?? 0) > (limits.maxFlexDeg ?? 180))
      throw Error('Inverted flexion bounds: ' + name);
  }
}
