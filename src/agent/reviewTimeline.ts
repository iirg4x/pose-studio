/** The review clock samples a clip, without inserting keys or changing
 * either physical time or the project's display rate. Extended frame
 * numbers carry an integer number of translated loop periods. */
export interface ReviewTiming {
  frames?: number[];
  from?: number;
  to?: number;
  around?: number;
  window?: number;
  slow?: number;
  repeat?: number;
  sheet: boolean;
}

export function reviewTimeline(options: ReviewTiming, end: number, fps: number, loop: boolean) {
  const { sheet, from = 0, to = end, slow = 1, repeat = 1, around, window } = options;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > end)
    throw Error('Invalid frame range.');
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 12)
    throw Error('Choose 1 to 12 repeats.');
  if (!Number.isInteger(slow) || slow < 1 || slow > 4)
    throw Error('Choose a playback divider of 1, 2, 3 or 4.');
  if (
    sheet &&
    (options.slow !== undefined ||
      options.repeat !== undefined ||
      around !== undefined ||
      window !== undefined)
  )
    throw Error('Use playback options only with an MP4.');
  if (options.frames !== undefined) {
    const frames = options.frames;
    if (
      !sheet ||
      options.from !== undefined ||
      options.to !== undefined ||
      !frames.length ||
      frames.length > 10 ||
      frames.some((f) => !Number.isFinite(f) || f < 0 || f > end)
    )
      throw Error('Use up to ten in-range inspection frames for a sheet.');
    return { frames, extended: false };
  }
  if (sheet)
    return {
      frames: [
        ...new Set(Array.from({ length: 5 }, (_, i) => Math.round(from + ((to - from) * i) / 4))),
      ],
      extended: false,
    };
  if (repeat > 1 && (!loop || end < 2 || from !== 0 || to !== end || around !== undefined))
    throw Error('Use repeats with a complete checked loop. Select a detail interval separately.');
  if (window !== undefined && (around === undefined || !Number.isFinite(window) || window <= 0))
    throw Error('Use --window with --around and a positive duration in seconds.');
  if (around !== undefined) {
    if (
      !Number.isFinite(around) ||
      around < 0 ||
      around > end ||
      options.from !== undefined ||
      options.to !== undefined
    )
      throw Error('Select one in-range frame with --around or use --from and --to.');
    // Anchor at the actual event. A 13.25-frame touchdown should be in
    // the movie even if the playback divider is two.
    const maximum = 6 * end * slow;
    const half =
      window === undefined
        ? Math.max(1, Math.min(maximum, Math.round(0.45 * fps * slow)))
        : Math.round((window * fps * slow) / 2);
    if (!Number.isSafeInteger(half) || half < 1 || half > maximum)
      throw Error(
        'Choose a window with at least one neighbouring sample and at most twelve clip lengths.',
      );
    const left = loop ? half : Math.min(half, Math.floor(around * slow));
    const right = loop ? half : Math.min(half, Math.floor((end - around) * slow));
    const frames = Array.from({ length: left + right + 1 }, (_, i) => around + (i - left) / slow);
    return { frames, extended: frames[0] < 0 || frames.at(-1)! > end };
  }
  return {
    frames: Array.from({ length: (to - from) * slow * repeat + 1 }, (_, i) => from + i / slow),
    extended: repeat > 1,
  };
}

// Use the source endpoint exactly once at a join. The next sample is
// one substep into the following period, so a repeat never pauses.
export function reviewSample(time: number, end: number) {
  if (time >= 0 && time <= end) return { frame: time, lap: 0 };
  const lap = time > 0 ? Math.ceil(time / end) - 1 : Math.floor(time / end);
  return { frame: time - lap * end, lap };
}

export function trackValue(values: number[], time: number, travel?: number) {
  const end = values.length - 1;
  const { frame, lap } =
    travel !== undefined && end > 0
      ? reviewSample(time, end)
      : { frame: Math.min(end, Math.max(0, time)), lap: 0 };
  const a = Math.floor(frame),
    b = Math.ceil(frame);
  return values[a] + (values[b] - values[a]) * (frame - a) + lap * (travel ?? 0);
}
