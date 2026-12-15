import { spawn } from 'node:child_process';
import { ffmpeg, verifyVideo } from './pose-ffmpeg.mjs';
import { once } from 'node:events';
import { constants, existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build, runnerImport } from 'vite';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const usage = `node scripts/pose-preview.mjs --in file.pose --out sheet.png [--frames 0,10,20] [--views threeQuarter,side]
node scripts/pose-preview.mjs --in file.pose --out motion.mp4 [--from 0 --to 24] [--overlay] [--track] [--clip ID]
Use --focus feet, --focus press, --focus handle or --focus upper for a closer inspection. Body is the default.
For MP4, --slow 2|3|4 samples fractional poses at the original frame rate.
Use --around FRAME [--window SECONDS] to centre a replay on an exact event.
Use --repeat N for 1 to 12 continuous laps of a verified translated loop.
Uses the solved Manny body. The default fixed camera shows foot slip. --track follows net travel.\nOptional overlay marks contacts, COM and pressure. Use --views overhead,threeQuarter for turning routes.
Use --character male|female for a checked walk on an example outfit. Use --around boots, knee or hands for shoe clearance, knee acceleration or the closest hand to the lower outfit. With an outfit, the private overlay shows near-floor boot vertices.
The default mesh is the authoring mannequin. Visible generated doors, stairs, switches, beams and cases are included. External scenery, other props and audio are omitted.
Requires Playwright Chromium. Video requires a local FFmpeg or POSE_FFMPEG path.`;

async function encode(page, meta, path, executable) {
  const proc = spawn(
    executable,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-n',
      '-f',
      'image2pipe',
      '-framerate',
      String(meta.fps),
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      path,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
  );
  const ended = once(proc, 'close');
  let failure = '';
  proc.stderr.on('data', (line) => {
    failure += line;
  });
  proc.stdin.on('error', (e) => {
    failure += e.message;
  });
  try {
    for (let i = 0; i < meta.frames.length; i++) {
      const bytes = await page.evaluate((frame) => window.review.step(frame), i);
      if (failure || proc.stdin.destroyed) throw Error(failure || 'The encoder exited.');
      await new Promise((done, reject) =>
        proc.stdin.write(Buffer.from(bytes, 'base64'), (err) => (err ? reject(err) : done())),
      );
    }
  } finally {
    proc.stdin.end();
    const [code] = await ended;
    if (code !== 0) throw Error(failure || 'Video encoding failed.');
  }
}
async function main() {
  const { values: v } = parseArgs({
    options: {
      in: { type: 'string' },
      out: { type: 'string' },
      clip: { type: 'string' },
      character: { type: 'string' },
      frames: { type: 'string' },
      views: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      overlay: { type: 'boolean' },
      track: { type: 'boolean' },
      focus: { type: 'string' },
      repeat: { type: 'string' },
      slow: { type: 'string' },
      around: { type: 'string' },
      window: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !process.argv.slice(2).length) return console.log(usage);
  if (!v.in || !v.out) throw Error('Choose an input .pose and a new output .png or .mp4.');
  const input = resolve(v.in),
    output = resolve(v.out),
    ext = extname(output).toLowerCase(),
    sheet = ext === '.png';
  if (existsSync(output)) throw Error('Will not overwrite ' + output);
  if (!(await stat(input)).isFile() || !(await stat(dirname(output))).isDirectory())
    throw Error('Check paths.');
  if (!sheet && ext !== '.mp4') throw Error('Use .png or .mp4.');
  if (
    v.frames !== undefined &&
    (!sheet || v.from !== undefined || v.to !== undefined || !v.frames.trim())
  )
    throw Error('Use --frames for PNG sheets without --from or --to.');
  const views = (v.views ?? 'threeQuarter,side').split(',');
  if (
    new Set(views).size !== views.length ||
    views.some(
      (x) =>
        !['front', 'side', 'profile', 'rear', 'threeQuarter', 'backQuarter', 'overhead'].includes(
          x,
        ),
    )
  )
    throw Error(
      'Choose distinct views from front, side, profile, rear, threeQuarter, backQuarter, overhead.',
    );
  const actorEvent =
    v.around === 'boots'
      ? 'bootClearance'
      : v.around === 'knee'
        ? 'kneeAcceleration'
        : v.around === 'hands'
          ? 'handClearance'
          : undefined;
  if (actorEvent && (!v.character || sheet))
    throw Error('Use --around boots, knee or hands with --character and an MP4.');
  if (v.character && ['press', 'handle'].includes(v.focus))
    throw Error('A button close-up needs the authoring body.');
  const focus = v.focus ?? (v.around === 'hands' ? 'upper' : actorEvent ? 'feet' : 'body');
  if (!['body', 'feet', 'upper', 'press', 'handle'].includes(focus))
    throw Error('Choose body, feet, press, handle or upper with --focus.');
  const number = (k) => {
    if (v[k] === undefined) return;
    if (!v[k].trim() || !Number.isFinite(Number(v[k])))
      throw Error('Use a number for --' + k + '.');
    return Number(v[k]);
  };
  let fitted, bytes, report, peak;
  if (v.character !== undefined) {
    const { module } = await runnerImport('./src/agent/exportMotion.ts', {
      root,
      configFile: false,
      envFile: false,
      logLevel: 'silent',
    });
    const asset = await module.characterInput(v.character, (name) =>
      readFile(join(root, 'public/assets', name)),
    );
    bytes = await readFile(input);
    const baked = await module.exportMotion(
      bytes,
      await readFile(join(root, 'public/assets/manny.glb')),
      'glb',
      v.clip,
      undefined,
      true,
      undefined,
      asset,
    );
    report = baked.report;
    if (!report.ok) {
      process.exitCode = 1;
      return console.log(JSON.stringify(report));
    }
    fitted = Buffer.from(baked.output);
    if (actorEvent) {
      peak = report.character.peaks[actorEvent];
      if (!peak) throw Error('No such character event. Choose a frame with --around.');
    }
  }
  const settings = {
    character: report?.character,
    focus,
    repeat: number('repeat'),
    slow: number('slow'),
    around: peak?.frame ?? number('around'),
    window: number('window'),
    clip: v.clip,
    views,
    sheet,
    overlay: !!v.overlay,
    track: !!v.track,
    frames: v.frames?.split(',').map((f) => (f.trim() ? Number(f) : NaN)),
    from: number('from'),
    to: number('to'),
    width: sheet
      ? focus === 'feet'
        ? 500
        : 400
      : views.length === 1
        ? 960
        : views.length * (focus === 'feet' ? 800 : 640),
    height: sheet ? (focus === 'feet' ? 320 : 440) : focus === 'feet' ? 480 : 720,
  };
  const executable = sheet ? undefined : ffmpeg();
  // Build an ephemeral browser entry. No development server, remote URL, editor
  // storage or external file paths from the project are made available to it.
  const built = await build({
    root,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: {
      write: false,
      lib: { entry: join(root, 'src/agent/review.ts'), formats: ['iife'], name: 'PoseReview' },
      rollupOptions: { output: { inlineDynamicImports: true } },
      minify: 'esbuild',
    },
  });
  const bundle = (Array.isArray(built) ? built[0] : built).output.find(
    (c) => c.type === 'chunk' && c.isEntry,
  ).code;
  let browser, context, temp, candidate;
  try {
    browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
    context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    const page = await context.newPage();
    const origin = 'http://127.0.0.1:48135';
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url === origin + '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8">',
        });
      if (url === origin + '/clip.pose')
        return route.fulfill({
          ...(bytes ? { body: bytes } : { path: input }),
          contentType: 'application/octet-stream',
        });
      if (fitted && url === origin + '/fitted.glb')
        return route.fulfill({ body: fitted, contentType: 'model/gltf-binary' });
      if (url === origin + '/manny.glb')
        return route.fulfill({
          path: join(root, 'public/assets/manny.glb'),
          contentType: 'model/gltf-binary',
        });
      return route.abort();
    });
    await page.goto(origin + '/');
    await page.addScriptTag({ content: bundle });
    const meta = await page.evaluate(async (options) => {
      window.review = await window.PoseReview.setup(options);
      return window.review.meta;
    }, settings);
    if (report) {
      if (report.clipId !== meta.clipId || report.fps !== meta.fps || meta.rig !== v.character)
        throw Error('The preview does not match the checked character.');
      meta.character = report.character;
      meta.verification = report.verification;
      meta.forces = report.forces;
      if (peak) meta.event = { kind: v.around, ...peak };
    }
    if (sheet) {
      const png = await page.evaluate(() => window.review.step(0));
      await writeFile(output, Buffer.from(png, 'base64'), { flag: 'wx' });
    } else {
      temp = await mkdtemp(join(tmpdir(), 'pose-review-'));
      candidate = join(temp, 'preview.mp4');
      await encode(page, meta, candidate, executable);
      meta.decodedFrames = verifyVideo(executable, candidate, meta.frames.length, !!fitted);
      if (fitted) meta.characterFramesChecked = meta.decodedFrames;
      await copyFile(candidate, output, constants.COPYFILE_EXCL);
    }
    console.log(JSON.stringify({ ok: true, ...meta, saved: output }));
  } finally {
    try {
      await context?.close();
    } finally {
      await browser?.close();
    }
    if (candidate) await rm(candidate, { force: true });
    if (temp) await rmdir(temp);
  }
}
main().catch((error) => {
  console.log(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 2;
});
