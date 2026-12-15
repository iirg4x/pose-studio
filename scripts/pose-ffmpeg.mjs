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
export function verifyVideo(executable, path, expected) {
  const result = spawnSync(
    executable,
    [
      '-loglevel',
      'error',
      '-xerror',
      '-progress',
      'pipe:1',
      '-threads',
      '2',
      '-i',
      path,
      '-map',
      '0:v:0',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim() || 'Unable to decode the video.');
  const frames = Number([...result.stdout.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]);
  if (frames !== expected) throw Error('Decoded ' + frames + ' frames, expected ' + expected + '.');
  return frames;
}
