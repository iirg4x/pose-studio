import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { constants, existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runnerImport } from 'vite';
import { ffmpeg, verifyVideo } from './pose-ffmpeg.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const views = ['front', 'threeQuarter', 'side', 'profile', 'rear', 'backQuarter', 'overview'];
const usage = `node scripts/pose-film.mjs --in source.pose --out movie.mp4 [--clip ID]
  [--view threeQuarter] [--compare second.pose [--compare-clip ID]] [--replay side | --second side] [--detail feet|upper|body|start|press]
  [--track] [--repeat 3] [--size 1600x900] [--labels Original,Refined]
  [--substeps 2] [--samples 24] [--require-forces] [--progress]
Renders a checked animation in a private background Blender process.
Use --character male|female for a rolling walk on a bundled example. Forces describe the authoring body.
A replay samples twice as many intervals on a second camera at half speed.
Use --detail start for the full take followed by the opening two steps.
A matched start comparison isolates the opening at both speeds.
Use --detail handle for a lever cutaway with the jamb omitted from the replay.
Use --detail press for a close-up around a single spring contact. Use --detail feet or upper for a tracked close-up. A pair shares the camera and scale. The default
solo replay follows the torso. Use --detail body for the full figure.
Use --second for a second full-body view in real time. --track follows a walk
horizontally. A tracked pair needs matching root paths and a common clock.
Use --repeat for a full-length loop with a checked seam and root travel.
Use --require-forces to withhold the video when any force sample remains unresolved.
Use --progress for JSON status lines on stderr. The final report stays on stdout.
A comparison places two equal-duration takes at the same scale and clock rate.
Views include front, threeQuarter, side, profile, rear, backQuarter and overview.
Use profile for an orthographic elevation of the foot path over a beam.
The high overview stays fixed on the full path, even with --track. Blender 5 and FFmpeg
are optional presentation tools. Set POSE_BLENDER and POSE_FFMPEG for custom paths.
Use scripts/pose-preview.mjs for fast previews of unfinished animation.`;

function blender() {
  const folder = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Blender Foundation');
  const installed =
    process.platform === 'win32' && existsSync(folder)
      ? readdirSync(folder)
          .filter((d) => /^Blender 5\.\d+$/.test(d))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
          .map((d) => join(folder, d, 'blender.exe'))
      : [];
  for (const path of [process.env.POSE_BLENDER, ...installed, 'blender'].filter(Boolean)) {
    const v = spawnSync(path, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (v.status === 0 && /Blender 5\./.test(v.stdout)) return path;
  }
  throw Error('Set POSE_BLENDER to Blender 5, or use pose-preview.mjs.');
}
function run(exe, args, options = {}) {
  const p = spawnSync(exe, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (p.error) throw p.error;
  if (p.status !== 0)
    throw Error(
      ([p.stderr, p.stdout].filter(Boolean).join('\n') || 'Presentation process failed.').slice(
        -1800,
      ),
    );
  return p.stdout;
}

// Read the renderer incrementally. Long clips should neither buffer the
// entire Blender log in memory nor lose the final count to a buffer limit.
function render(exe, args, progress) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '',
      rendered = 0;
    const append = (line) => {
      tail = (tail + line + '\n').slice(-2800);
    };
    child.once('error', reject);
    child.stderr.setEncoding('utf8').on('data', append);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      const match = /^POSE_(PROGRESS|RENDERED) (\d+)$/.exec(line);
      if (!match) return append(line);
      if (match[1] === 'RENDERED') rendered = Number(match[2]);
      else progress(Number(match[2]));
    });
    child.once('close', (code) => {
      lines.close();
      if (code === 0) resolve(rendered);
      else reject(Error(tail.trim().slice(-1800) || 'Blender did not finish this take.'));
    });
  });
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      in: { type: 'string' },
      out: { type: 'string' },
      clip: { type: 'string' },
      character: { type: 'string' },
      compare: { type: 'string' },
      'compare-clip': { type: 'string' },
      labels: { type: 'string' },
      view: { type: 'string', default: 'threeQuarter' },
      replay: { type: 'string' },
      second: { type: 'string' },
      detail: { type: 'string' },
      track: { type: 'boolean' },
      repeat: { type: 'string' },
      progress: { type: 'boolean' },
      'require-forces': { type: 'boolean' },
      size: { type: 'string', default: '1600x900' },
      substeps: { type: 'string' },
      samples: { type: 'string', default: '24' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || process.argv.length === 2) return console.log(usage);
  if (!v.in || !v.out || extname(v.out).toLowerCase() !== '.mp4')
    throw Error('Supply a .pose input and a new .mp4 output.');
  const repeat = Number(v.repeat ?? 1);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 12)
    throw Error('Choose 1 to 12 repeats.');
  if (v.second !== undefined && v.replay !== undefined) throw Error('Choose --second or --replay.');
  const next = v.second ?? v.replay;
  if (
    v.detail !== undefined &&
    (!v.replay || !['feet', 'upper', 'body', 'start', 'press', 'handle'].includes(v.detail))
  )
    throw Error('Use --detail feet, upper, body, start, press or handle with --replay.');
  if (v.detail === 'start' && repeat > 1) throw Error('A standing start cannot repeat.');
  if (v.detail === 'handle' && (v.compare || repeat > 1))
    throw Error('Use one push-through take for a lever replay.');
  if (v.detail === 'press' && (v.compare || v.repeat > 1))
    throw Error('Use one non-repeating take for a button replay.');
  const detail = v.detail ?? (v.replay && !v.compare && next !== 'overview' ? 'upper' : 'body');
  if (detail !== 'body' && next === 'overview')
    throw Error('A close-up needs a replay angle other than overview.');
  if (!views.includes(v.view) || (next !== undefined && !views.includes(next)))
    throw Error('Choose a view from ' + views.join(', ') + '.');
  const output = resolve(v.out);
  if (existsSync(output)) throw Error('Will not overwrite ' + output);
  if (!(await stat(dirname(output))).isDirectory())
    throw Error('Choose an existing output directory.');
  const size = /^(\d+)x(\d+)$/.exec(v.size);
  const width = Number(size?.[1]),
    height = Number(size?.[2]),
    samples = Number(v.samples);
  if (
    !size ||
    [width, height].some((n) => n % 2 || n < 256 || n > 4096) ||
    width / height < 0.5 ||
    width / height > 3
  )
    throw Error('Use even dimensions from 256 to 4096 with aspect ratio between 0.5 and 3.');
  if (v.compare && width < 1.25 * height)
    throw Error('A paired presentation needs a landscape canvas.');
  if (v.compare !== undefined && !v.compare.trim())
    throw Error('Choose a second project for --compare.');
  if (v['compare-clip'] !== undefined && (!v.compare || !v['compare-clip'].trim()))
    throw Error('Use --compare-clip ID with --compare.');
  const labels = v.labels?.split(',').map((label) => label.trim());
  if (
    labels &&
    (!v.compare ||
      labels.length !== 2 ||
      labels.some((label) => !/^[a-z0-9][a-z0-9 -]{0,17}$/i.test(label)))
  )
    throw Error(
      'Use --labels with --compare and two comma-separated short names. Use letters, digits, spaces or hyphens.',
    );
  if (!Number.isInteger(samples) || samples < 1 || samples > 512)
    throw Error('Use 1 to 512 Cycles samples.');
  const n = v.substeps === undefined ? 2 : Number(v.substeps);
  if (![1, 2, 3, 4].includes(n)) throw Error('Choose one through four substeps.');
  const inputs = [v.in, ...(v.compare ? [v.compare] : [])];
  const status = (stage, extra = {}) => {
    if (v.progress || process.stderr.isTTY)
      process.stderr.write(JSON.stringify({ stage, ...extra }) + '\n');
  };
  status('validate', { takes: inputs.length });
  const { module } = await runnerImport('./src/agent/exportMotion.ts', {
    root,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
  });
  const actor = await module.characterInput(v.character, (name) =>
    readFile(join(root, 'public/assets', name)),
  );
  const model = new Uint8Array(await readFile(join(root, 'public/assets/manny.glb')));
  const takes = [];
  for (const [i, input] of inputs.entries()) {
    const { report, output: glb } = await module.exportMotion(
      await readFile(input),
      model,
      'glb',
      i ? v['compare-clip'] : v.clip,
      n,
      !!v['require-forces'],
      v.replay ? 'replay' : actor ? 'film' : undefined,
      actor,
    );
    if (!report.ok) {
      process.exitCode = 1;
      return console.log(JSON.stringify({ ...report, source: i + 1 }));
    }
    if (
      takes.length &&
      (takes[0].report.samples !== report.samples || takes[0].report.rateHz !== report.rateHz)
    )
      throw Error('Use matching frame rates and inclusive end frames for the two clips.');
    takes.push({ report, glb });
  }
  if (repeat > 1 && takes.some((t) => !t.report.loopTravel))
    throw Error('Use --repeat with a checked full-length loop.');
  const { rateHz, samples: sampleCount } = takes[0].report;
  const stride = v.replay ? 2 : (takes[0].report.displayStride ?? 1);
  const fps = rateHz / stride;
  const sourceCount = (sampleCount - 1) * repeat + 1;
  let count = (sourceCount - 1) / stride + 1;
  let event;
  if (detail === 'start') {
    const { start, fps: original } = takes[0].report;
    if (!start || takes.some((t) => !t.report.start))
      throw Error('Use a finite take with two successive steps from double support.');
    const mult = rateHz / original;
    const fromSample = start.from * mult;
    const toSample = start.to * mult;
    for (const { report: other } of takes.slice(1)) {
      if (other.start.lift * mult < fromSample || other.start.otherLand * mult > toSample)
        throw Error('The two starts do not fit the same replay interval.');
    }
    // A later switch on a shared stage can obscure the other lane. Only
    // omit it if the whole replay precedes the approach in that take.
    const hidePanel = takes.map(
      ({ report: t }) =>
        !!t.presses?.length && t.presses.every((p) => p.from * (rateHz / t.fps) > toSample),
    );
    event = { kind: 'start', ...start, fromSample, toSample, hidePanel };
    if (v.compare) count = (toSample - fromSample) / stride + 1;
  }
  if (detail === 'handle') {
    const { door, fps: original } = takes[0].report;
    if (!door || !door.contactSamples) throw Error('No checked door contact in this clip.');
    const { side, touch, unlock, release } = door;
    const margin = Math.round(0.23 * rateHz);
    event = {
      kind: 'handle',
      side,
      touch,
      unlock,
      release,
      cutaway: 'DoorFrame',
      ...(v.view === 'backQuarter'
        ? {
            exitView: 'threeQuarter',
            exitFrame: Math.round(
              ((release + (0.125 * (sampleCount - 1) * original) / rateHz) * rateHz) /
                original /
                stride,
            ),
          }
        : {}),
      fromSample: Math.max(0, touch * (rateHz / original) - margin),
      toSample: Math.min(sourceCount - 1, release * (rateHz / original) + margin),
    };
  }
  if (detail === 'press') {
    const { presses, fps: original } = takes[0].report;
    if (presses?.length !== 1 || !(presses[0].peakForceN > 0))
      throw Error('No single spring contact for this replay.');
    const { from, to, side, peakFrame, axis } = presses[0];
    const lead = Math.round(0.23 * rateHz);
    event = {
      kind: 'press',
      side,
      axis,
      peakFrame,
      fromSample: Math.max(0, from * (rateHz / original) - lead),
      toSample: Math.min(sourceCount - 1, to * (rateHz / original) + lead),
    };
  }
  const shotFrames = next
    ? [count, event ? event.toSample - event.fromSample + 1 : v.replay ? sourceCount : count]
    : [count];
  const encoder = ffmpeg(),
    renderer = blender();
  const temp = await mkdtemp(join(tmpdir(), 'pose-film-'));
  try {
    for (const [i, { glb }] of takes.entries())
      await writeFile(join(temp, i + '.glb'), glb, { flag: 'wx' });
    const angles = [v.view, ...(next ? [next] : [])];
    const settings = {
      width,
      height,
      samples,
      fps: rateHz,
      count: sourceCount,
      stride,
      detail: detail === 'start' ? 'body' : detail,
      event,
      period: sampleCount - 1,
      angles,
      track: !!v.track,
      replay: !!v.replay,
      floors: takes.map((t) => t.report.floorY ?? 0),
      doorSide: takes.length === 1 ? takes[0].report.door?.side : undefined,
      stairs: takes.every((t) => !!t.report.staircase),
      characters: takes.map((t) => t.report.character),
    };
    await writeFile(join(temp, 'stage.json'), JSON.stringify(settings), { flag: 'wx' });
    const total = shotFrames.reduce((a, b) => a + b, 0);
    status('render', { done: 0, total });
    const rendered = await render(
      renderer,
      [
        '--background',
        '--factory-startup',
        '--disable-autoexec',
        '--python-exit-code',
        '1',
        '--threads',
        '6',
        '--python',
        join(root, 'scripts/pose-stage.py'),
        '--',
        temp,
      ],
      (done) => status('render', { view: angles[done <= count ? 0 : 1], done, total }),
    );
    if (rendered !== total) throw Error('Incomplete Blender render.');
    status('encode');
    const args = ['-hide_banner', '-loglevel', 'error', '-n'];
    const filters = [];
    for (const i of angles.keys()) {
      args.push('-framerate', String(fps), '-start_number', '0', '-i', join(temp, i + '-%06d.png'));
    }
    let src = '[0:v]';
    if (next) {
      filters.push(
        '[0:v]setpts=PTS-STARTPTS[a]',
        '[1:v]setpts=PTS-STARTPTS[b]',
        '[a][b]concat=n=2:v=1:a=0[all]',
      );
      src = '[all]';
    }
    const caption = [];
    const fontDir =
      process.platform === 'win32' ? join(process.env.WINDIR ?? 'C:/Windows', 'Fonts') : temp;
    const font = existsSync(join(fontDir, 'seguisb.ttf')) ? "fontfile='seguisb.ttf':" : '';
    const label = (s, x, size, enable = '1', color = 'E7EEF6') => {
      caption.push(
        'drawtext=' +
          font +
          "text='" +
          s +
          "':fontsize=" +
          Math.round(height * size) +
          ':fontcolor=0x' +
          color +
          (detail === 'handle'
            ? ':shadowcolor=black@0.8:shadowx=1:shadowy=1:box=1:boxcolor=0x102333@0.76:boxborderw=' +
              Math.round(height * 0.011)
            : '') +
          ':x=(w*' +
          x +
          "-text_w/2):y=(h*0.054-text_h/2):enable='" +
          enable +
          "'",
      );
    };
    if (v.compare) {
      const mass = takes.map((t) => (t.report.character ? undefined : t.report.massKg));
      for (let i = 0; i < 2; i++)
        label(
          labels?.[i] ??
            (mass.every(Number.isFinite) && mass[0] !== mass[1] ? mass[i] + ' kg' : ['A', 'B'][i]),
          i ? 0.74 : 0.26,
          0.037,
        );
    }
    if (v.replay) {
      const x = v.compare ? 0.5 : 0.14;
      const size = detail === 'handle' ? 0.025 : 0.021;
      label('Real time', x, size, 'lt(n,' + count + ')');
      label(
        detail === 'handle' ? 'Half speed  /  Cutaway' : 'Half speed',
        x,
        size,
        'gte(n,' + count + ')',
        'FFD39B',
      );
    }
    filters.push(
      src +
        [
          ...caption,
          'scale=in_range=full:out_range=tv:out_color_matrix=bt709',
          'format=yuv420p',
        ].join(',') +
        '[video]',
    );
    const candidate = join(temp, 'review.mp4');
    const expected = total;
    run(
      encoder,
      [
        ...args,
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[video]',
        '-frames:v',
        String(expected),
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '15',
        '-threads',
        '6',
        '-r',
        String(fps),
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-colorspace',
        'bt709',
        '-movflags',
        '+faststart',
        candidate,
      ],
      { cwd: fontDir },
    );
    status('verify', { expected });
    const frames = verifyVideo(encoder, candidate, expected, !!actor);
    await copyFile(candidate, output, constants.COPYFILE_EXCL);
    console.log(
      JSON.stringify({
        ok: true,
        checked: 'clip',
        views: angles,
        track: !!v.track,
        ...(v.compare && labels ? { labels } : {}),
        repeat,
        frameRate: fps,
        frames,
        ...(actor ? { characterFramesChecked: frames } : {}),
        shotFrames,
        ...(v.replay ? { replay: { detail, speed: 0.5, sourceHz: rateHz, event } } : {}),
        width,
        height,
        clips: takes.map((t) => ({
          id: t.report.clipId,
          verification: t.report.verification,
          character: t.report.character,
          forces: t.report.forces,
          props: t.report.props,
          warnings: t.report.warnings,
        })),
        saved: output,
      }),
    );
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch((e) => {
  console.log(JSON.stringify({ ok: false, error: e.message }));
  process.exitCode = 2;
});
