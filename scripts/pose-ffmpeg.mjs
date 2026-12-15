import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export function ffmpeg() {
  for (const f of [process.env.POSE_FFMPEG, 'ffmpeg'].filter(Boolean)) {
    if (spawnSync(f, ['-version'], { windowsHide: true, stdio: 'ignore' }).status === 0) return f;
  }
  const fromPython = spawnSync(
    'python',
    ['-P', '-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],
    { windowsHide: true, encoding: 'utf8' },
  );
  if (fromPython.status === 0 && existsSync(fromPython.stdout.trim()))
    return fromPython.stdout.trim();
  throw Error('Set POSE_FFMPEG to an installed FFmpeg executable or export a PNG.');
}

// Decode the staged output before releasing a movie. A successful
// encoder process by itself cannot catch truncated or missing frames.
export function verifyVideo(executable, path, expected, character = false) {
  // On the lit studio stage both bundled outfits have a clear separation
  // from absolute black. A lost texture can leave a perfect silhouette
  // and a perfectly decodable movie. Inspect each frame before release.
  // The threshold is restricted to these two outfits and this lighting.
  const mask =
    "scale=240:-2:flags=area,format=yuv420p,lut=y='if(lt(val,20),255,0)',signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-";
  const result = spawnSync(
    executable,
    [
      '-loglevel',
      'error',
      '-xerror',
      '-progress',
      character ? 'pipe:2' : 'pipe:1',
      '-threads',
      '2',
      '-i',
      path,
      '-map',
      '0:v:0',
      ...(character ? ['-vf', mask] : []),
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim() || 'Unable to decode the video.');
  if (character) {
    const area = [...result.stdout.matchAll(/^lavfi\.signalstats\.YAVG=([\d.eE+-]+)$/gm)].map(
      (q) => Number(q[1]) / 255,
    );
    if (area.length !== expected || !area.every(Number.isFinite))
      throw Error('Incomplete character image verification.');
    const missing = area.findIndex((v) => v > 0.005);
    if (missing !== -1)
      throw Error(
        'Possible lost character material at video frame ' +
          missing +
          '. Check the render before delivery.',
      );
  }
  const counts = character ? result.stderr : result.stdout;
  const frames = Number([...counts.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]);
  if (frames !== expected) throw Error('Decoded ' + frames + ' frames, expected ' + expected + '.');
  return frames;
}
