import type { Contact, Side } from './physicalModel';

type Span = { from: number; to: number };

/** Several declarations can describe one planted shoe (heel, sole, toes).
 * Merge only consecutive or overlapping intervals on the same foot. */
export function footContacts(contacts: readonly Contact[] | undefined) {
  const spans: Record<Side, Span[]> = { l: [], r: [] };
  for (const c of [...(contacts ?? [])].sort((a, b) => a.from - b.from)) {
    if (c.effector !== 'foot_l' && c.effector !== 'foot_r') continue;
    const intervals = spans[c.effector === 'foot_l' ? 'l' : 'r'];
    const prev = intervals.at(-1);
    if (prev && c.from <= prev.to + 1) prev.to = Math.max(c.to, prev.to);
    else intervals.push({ from: c.from, to: c.to });
  }
  return spans;
}

/** First two alternating swings after double support. A cycle can open
 * with both feet down. Exclude it even if the seam looks like a start.
 * Do not infer rest from geometry alone or conflate prop and ground contacts. */
export function startOfWalk(
  contacts: readonly Contact[] | undefined,
  cycle: boolean,
  fps: number,
  end: number,
) {
  if (!contacts || cycle || contacts.some((c) => c.relativeTo && c.effector.startsWith('foot_')))
    return;
  const { l, r } = footContacts(contacts);
  if (l.length < 2 || r.length < 2 || l[0].from !== 0 || r[0].from !== 0) return;
  const left = l[0].to < r[0].to;
  const [first, second] = left ? [l, r] : [r, l];
  const lift = first[0].to,
    land = first[1].from;
  const otherLift = second[0].to,
    otherLand = second[1].from;
  if (
    !(
      lift > 0 &&
      lift < land &&
      land < otherLift &&
      otherLift < otherLand &&
      first[1].to >= otherLand
    )
  )
    return;
  return {
    side: left ? ('l' as const) : ('r' as const),
    lift,
    land,
    otherLift,
    otherLand,
    from: Math.max(0, lift - Math.ceil(0.66 * fps)),
    to: Math.min(end, otherLand + Math.ceil(0.22 * fps)),
  };
}

export type WalkStart = NonNullable<ReturnType<typeof startOfWalk>>;
