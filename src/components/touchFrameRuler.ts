/** A short clip gets single-frame ticks. Longer clips use a bounded 1/2/5 scale. */
export function touchFrameRuler(lastFrame: number) {
  const end = Number.isFinite(lastFrame) ? Math.max(0, Math.floor(lastFrame)) : 0;
  const target = Math.max(1, end / 5);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const major = ([1, 2, 5, 10].find((step) => step * magnitude >= target) ?? 10) * magnitude;
  const minor = major / ([5, 4, 2, 1].find((divisor) => major % divisor === 0) ?? 1);
  const marks: { frame: number; at: number; major: boolean }[] = [];
  for (let frame = 0; frame < end; frame += minor) {
    marks.push({ frame, at: frame / end, major: frame % major === 0 });
  }
  marks.push({ frame: end, at: end > 0 ? 1 : 0, major: true });
  return marks;
}

export function touchRulerLabels(
  marks: ReturnType<typeof touchFrameRuler>,
  current: number,
  end: number,
) {
  const active = end > 0 ? Math.max(0, Math.min(1, current / end)) : 0;
  const minimumGap = 0.07;
  return {
    active,
    labels: marks.filter(
      (m) =>
        m.major &&
        Math.abs(m.at - active) >= minimumGap &&
        // Keep the clip end and avoid drawing another number right beside it.
        (m.at === 1 || m.at <= 1 - minimumGap),
    ),
  };
}
