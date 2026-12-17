#!/usr/bin/env node
// Use the project's own codecs and solvers. Keep paths relative to the caller,
// even when the job is launched from an unrelated workspace.
import { spawnSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const usage = `node pose.mjs [job.json | - | --fix] [--in source.pose] [--clip ID] [--out take.pose] [--report log.json]
node pose.mjs --where [--studio PATH]
node pose.mjs --walk --cycle --video walk.mp4 --track
node pose.mjs --press r --video press.mp4 --around press --slow 3
node pose.mjs --door r --door-kg 17 --open-deg 84 --film open.mp4 --replay handle
Use --door l|r to depress a lever, push, release and walk through. Use --around handle to inspect contact in a video.
node pose.mjs --stairs 5 --rise-mm 175 --run-mm 315 --lead l --video climb.mp4 --track
Use --around tread for the closest edge crossing. Use --seconds or --fps to change the clock.
node pose.mjs --plan-walk [--distance M] [--seconds S] [--fps N] [--cycle] [--steps N] [--seed N] [--pace 1,0.9,1,1.1]
Omit distance and duration for eight steps, or set --steps 2 --cycle for one stride.
The planner fills missing distance or time. It includes the start, stop and any standing time.
Add --turn-deg=-90 [--turn-from M --turn-to M] for a right turn. Positive angles turn left.
Optional --lead l|r, --favor l|r and --variation N shape the performance.
Use --wrist-travel 0.37 for a measured wrist arc in metres or --arm-swing N for a scale factor.
Use --wait S and --settle S for standing time within --seconds. No --cycle.
Add --stagger M and --finish-on l|r for an offset stance on arrival.
Use --step-over HEIGHT_M [--obstacle-at Z_M] [--obstacle-depth M] [--obstacle-margin M] for a low beam on a straight crossing.
Add --carry-kg N --hand l|r to walk with a visible travel case and solve its load.
Straight unloaded walks use a 0.37 m wrist arc and fitted stance timing by default.
Use --foot-roll 0..1 to pin heel contact, toe release and swing recovery. Straight unloaded walks default to 1.
Use --trunk-follow 0..1 for independent hip, rib and head motion. Defaults to 1 on level, straight, unloaded walks with foot roll.
Use --foot-placement 0..1 to coordinate heel spacing, banking and knee travel on level ground.
Use --start-from-rest 0..1 for a straight unloaded approach. Use --around start for a two-step preview.
Use --around head for the most abrupt head rotation or --around torque for peak single-foot twisting demand.
Use --stance-fit 0..1 to pin the stance blend. Only implicit blends can be retried.
Use --transfer 0..1 to blend in measured loading timing. Straight unloaded walks default to 1.
Use --walk with the same options to author, inspect and audit the planned walk.
Add --glance-at X,Y,Z --glance-frames FROM,TO [--attention N] to --walk or --in.
Use FROM,ARRIVE,LEAVE,TO to control all four frames. Supply a new --out or video to keep it.
Use --wave l|r or --point l|r with --gesture-frames FROM,ARRIVE,LEAVE,TO and --toward X,Y,Z.
Omit --toward to share a glance target. Waves accept --beats N and --amplitude N.
Use --press l|r for a standing reach, press and release with a gaze lead. Use --force-n 12 --travel-mm 16 to set the spring.
On --walk or --in supply --gesture-frames and --toward as for a point. --press-axis X,Y,Z points into the panel.
Use --travel-mm 0 for a world mark without a panel. --force-n 0 --travel-mm 0 makes an unloaded touch.
Add --substeps 2, 3 or 4 to --walk for more samples during contact. Default near 120 samples/s with foot roll, otherwise 2.
Use --video review.mp4 [--track] [--repeat N] to render two views. Turns get a fixed overhead camera.
Use --focus feet|upper|press|handle, --slow 2|3|4 or --around FRAME|start|landing|release|pass|crossing|tread|head|torque|press|handle [--window SECONDS] on a video.
Example: --in walk.pose --video feet.mp4 --track --focus feet --around landing --slow 4
Use --compare other.pose [--compare-clip ID] [--labels Earlier,Updated] with --film for a matched second take on the right.
Use --character male|female with a rolling, unloaded walk. Check it in memory, make a quick --video or render a --film.
With --character and --video, use --around boots, knee or hands to check shoe clearance, knee acceleration or fingers near clothing.
Use --film review.mp4 [--track] [--repeat N] [--size 1560x1080] [--samples 24] [--progress] for two polished views in Blender.
Add --replay feet|upper|body|start|press|handle to a film for a tracked real-time view and a newly sampled half-speed replay.
Use --replay start for the full take followed by the opening two steps at half speed.
With --compare it isolates both starts at both speeds.
Use --require-forces to reject a take missing dynamic load samples. Walks and physical videos do this automatically.
Use --in alone to check a clip. Use --fix with --in and --out to repair a copy.
Use --audit --in clip.pose to check body dynamics, with --report for the full trace.
Use --gait --in walk.pose to inspect steps and audit a clip with foot contacts.
Use --refine-walk --in walk.pose --out refined.pose for a separate walking pass.
Use --stabilize --in clip.pose --out take.pose for contact, balance and flight repair.
Use --report for full inspection data and diagnostics. Output paths must be new.
The same commands handle .poserig files without --clip. Use - for a job on stdin.
Exit codes are 0 for success, 1 for unresolved motion, 2 for a job or file error.`;

function studioPaths(explicit) {
  // Resolve the checkout from this skill, independently of the caller's job directory.
  const bundled = resolve(import.meta.dirname, '../../../..');
  const root = resolve(explicit || process.env.POSE_STUDIO_ROOT || bundled);
  const cli = join(root, 'scripts/pose-agent.mjs');
  const guide = join(root, 'docs/AGENT.md');
  const example = join(root, 'docs/agent/high-step.json');
  if (![cli, guide, join(root, 'package.json')].every((p) => existsSync(p)))
    throw Error(
      'Pose Studio tools not found at ' +
        root +
        '. Use --studio PATH or POSE_STUDIO_ROOT for the agent-enabled checkout.',
    );
  if (!existsSync(join(root, 'node_modules/vite/package.json')))
    throw Error('Pose Studio needs its locked dependencies. Run npm ci in ' + root + '.');
  return {
    root,
    cli,
    guide,
    example,
    supportedStep: resolve(import.meta.dirname, '../references/supported-step.json'),
    mechanics: join(root, 'docs/MECHANICS.md'),
    walk: join(root, 'docs/agent/walk.json'),
    jump: join(root, 'docs/agent/jump.json'),
    launch: join(root, 'docs/agent/launch.json'),
    stride: join(root, 'docs/agent/stride.json'),
    overground: join(root, 'docs/agent/overground.json'),
    walkCycle: join(root, 'docs/agent/walk-cycle.json'),
    rhythm: join(root, 'docs/agent/rhythm.json'),
    footLoading: join(root, 'docs/agent/foot-loading.json'),
    wristPath: join(root, 'docs/agent/wrist-path.json'),
    stance: join(root, 'docs/agent/stance.json'),
    footRoll: join(root, 'docs/agent/foot-roll.json'),
    trunk: join(root, 'docs/agent/trunk.json'),
    start: join(root, 'docs/agent/start.json'),
    characterWalk: join(root, 'docs/agent/character-walk.json'),
    stepOver: join(root, 'docs/agent/step-over.json'),
    arrival: join(root, 'docs/agent/arrival.json'),
    sceneActions: join(root, 'docs/agent/scene-actions.md'),
    stairs: join(root, 'docs/agent/stairs.json'),
    door: join(root, 'docs/agent/door.json'),
    greeting: join(root, 'docs/agent/greeting.json'),
    press: join(root, 'docs/agent/press.json'),
    glance: join(root, 'docs/agent/glance.json'),
    corner: join(root, 'docs/agent/corner.json'),
    carry: join(root, 'docs/agent/carry.json'),
    refineWalk: join(root, 'docs/agent/refine-walk.json'),
    spine: join(root, 'docs/agent/spine.json'),
    gust: join(root, 'docs/agent/gust.json'),
    turn: join(root, 'docs/agent/turn.json'),
    repair: join(root, 'docs/agent/repair.json'),
    preview: join(root, 'scripts/pose-preview.mjs'),
    film: join(root, 'scripts/pose-film.mjs'),
    exporter: join(root, 'scripts/pose-export.mjs'),
  };
}

function run(studio, args, stdin) {
  const child = spawnSync(process.execPath, [studio.cli, ...args], {
    cwd: studio.root,
    input: stdin,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (child.error) throw child.error;
  if (!child.stdout) throw Error(child.stderr.trim() || 'Pose Studio stopped without a report.');
  const data = JSON.parse(child.stdout);
  if (child.status !== (data.ok ? 0 : 1))
    throw Error(data.error || 'Unexpected Pose Studio exit status.');
  return data;
}

function stanceSummary(stance) {
  const rows = stance?.observations;
  if (!rows?.length) return;
  const mid = (key) => {
    const vals = rows.map((q) => q[key].pct).sort((a, b) => a - b);
    return (vals[(vals.length - 1) >> 1] + vals[vals.length >> 1]) / 2;
  };
  const cues = rows.flatMap(({ side, from, cues }) => cues.map((cue) => ({ side, from, ...cue })));
  return {
    count: rows.length,
    medianPct: {
      loadPeak: mid('loadPeak'),
      extension: mid('extension'),
      crest: mid('crest'),
    },
    cues: cues.length,
    inspect: cues.slice(0, 3),
  };
}

function peakTorque(physics) {
  const peaks = physics?.floorTwist?.peaks;
  if (!peaks) return;
  const single = [peaks.l, peaks.r].filter(Boolean);
  const best = single.length
    ? single.reduce((a, b) => (Math.abs(a.freeMomentNm) >= Math.abs(b.freeMomentNm) ? a : b))
    : peaks.both;
  if (!best) return;
  const { segments, ...peak } = best;
  return { ...peak, contributors: segments.slice(0, 3) };
}

function peakLanding(steps) {
  const loading = steps.filter((q) => q.landing);
  if (!loading.length) return;
  const { side, land, landing } = loading.reduce((a, b) =>
    a.landing.knee.mps2 > b.landing.knee.mps2 ? a : b,
  );
  return { side, land, ...landing };
}

function peakRelease(steps) {
  const swings = steps.filter((q) => q.release);
  if (!swings.length) return;
  const { side, lift, release, releaseKneeDeg } = swings.reduce((a, b) =>
    a.release.knee.mps2 > b.release.knee.mps2 ? a : b,
  );
  return { side, lift, releaseKneeDeg, ...release };
}

function closestPass(steps) {
  const seen = steps.filter((q) => q.clearance);
  if (!seen.length) return null;
  const step = seen.reduce((a, b) => (a.clearance.mm <= b.clearance.mm ? a : b));
  return { side: step.side, ...step.clearance };
}

function footworkSummary(footwork) {
  const obs = footwork?.observations;
  if (!obs?.length) return;
  const cues = obs.flatMap(({ side, from, cues }) => cues.map((cue) => ({ side, from, ...cue })));
  const peak = obs.reduce((a, b) => (a.peakYield.changeDeg > b.peakYield.changeDeg ? a : b));
  return {
    count: obs.length,
    closestPass: closestPass(obs),
    steepestLanding: { side: peak.side, ...peak.peakYield },
    cues: cues.length,
    inspect: cues.slice(0, 3),
  };
}

function wristTravel(wrists) {
  if (!wrists?.length) return;
  const values = wrists
    .filter((w) => !w.loaded)
    .map((w) => w.travelMm)
    .sort((a, b) => a - b);
  if (!values.length) return;
  const n = values.length;
  return {
    count: n,
    min: values[0],
    median: Math.round(500 * (values[(n - 1) >> 1] + values[n >> 1])) / 1000,
    max: values[n - 1],
  };
}

// A successful read or key operation alone carries no validation guarantee.
function lastCheck(data) {
  if (!data.checked) return;
  const op = data.results.findLast((r) =>
    [
      'validate',
      'audit',
      'fix',
      'stabilize',
      'refineWalk',
      'balance',
      'walk',
      'stairs',
      'door',
      'jump',
      'react',
      'spine',
      'look',
      'glance',
      'gesture',
      'press',
    ].includes(r.op),
  );
  return op?.after ?? op;
}

function summarize(data) {
  const check = lastCheck(data);
  const gait =
    data.verification?.results.findLast((r) => r.op === 'gait') ??
    data.results.findLast((r) => r.op === 'gait');
  const plan = data.results.findLast((r) => r.op === 'planWalk');
  const drive = data.results.findLast((r) => r.op === 'walk')?.drive;
  const carry = drive?.carry;
  const turn = data.results.findLast((r) => r.op === 'glance');
  const action = data.results.findLast((r) => r.op === 'gesture');
  const press = data.results.findLast((r) => r.op === 'press');
  const pass = data.results.findLast((r) => r.op === 'refineWalk');
  return {
    ok: data.ok,
    checked: data.checked,
    edited: data.edited,
    format: data.format ?? 'pose',
    clipId: data.clipId,
    name: data.name,
    clips: data.clips,
    fps: data.fps,
    end: data.end,
    framesChecked: check?.framesChecked,
    bonesChecked: check?.bonesChecked,
    ...(plan ? { plan } : {}),
    ...(drive?.rhythm ? { rhythm: drive.rhythm } : {}),
    ...(data.walkAttempts ? { walkAttempts: data.walkAttempts } : {}),
    ...(carry ? { carry } : {}),
    ...(drive?.crossing ? { crossing: drive.crossing } : {}),
    ...(press
      ? {
          press: {
            side: press.side,
            from: press.from,
            arrive: press.arrive,
            leave: press.leave,
            to: press.to,
            target: press.target,
            direction: press.direction,
            forceN: press.forceN,
            iterations: press.iterations,
            worst: press.worst,
          },
        }
      : {}),
    ...(action
      ? {
          gesture: {
            kind: action.kind,
            side: action.side,
            from: action.from,
            arrive: action.arrive,
            leave: action.leave,
            to: action.to,
            direction: action.direction,
            beats: action.beats,
            peak: action.peak,
            worst: action.worst,
            fastest: action.fastest,
            sweep: action.sweep,
            support: action.support,
          },
        }
      : {}),
    ...(turn
      ? {
          glance: {
            from: turn.from,
            arrive: turn.arrive,
            leave: turn.leave,
            to: turn.to,
            peak: turn.peak,
          },
        }
      : {}),
    ...(gait
      ? {
          gait: {
            steps: gait.steps.length,
            peakLanding: peakLanding(gait.steps),
            peakRelease: peakRelease(gait.steps),
            start: gait.start,
            footPlacement: gait.footPlacement && {
              projected: gait.footPlacement.projected,
              measured: gait.footPlacement.measured,
              closest: gait.footPlacement.closest,
              overlapCount: gait.footPlacement.overlaps.length,
            },
            trunk: gait.trunk,
            closestPass: closestPass(gait.steps),
            route: gait.route,
            turning: gait.review.turning?.length,
            ...(gait.review.crossing
              ? {
                  overObstacles: gait.steps.filter((s) => s.obstacles?.length).length,
                  excludedCrossingStrides: gait.review.crossing.length,
                }
              : {}),
            referenceExcluded: gait.review.referenceExcluded,
            findings: gait.findings,
            strides: gait.review.strides.length,
            rhythm: gait.review.rhythm
              ? {
                  intervalMs: gait.review.rhythm.intervalMs,
                  lengthM: gait.review.rhythm.lengthM,
                  comparisons: gait.review.rhythm.pairs.length,
                  wristTravelMm: wristTravel(gait.review.rhythm.wrists),
                  stance: stanceSummary(gait.review.rhythm.stance),
                  footwork: footworkSummary(gait.review.rhythm.footwork),
                }
              : undefined,
            cues: gait.review.cues.length,
            inspect: gait.review.cues.slice(0, 6),
          },
        }
      : {}),
    ...(pass
      ? {
          refinement: {
            changed: pass.controls.length > 0,
            reason: pass.reason,
            attempts: pass.attempts,
            before: pass.reviewBefore.cues.length,
            after: pass.reviewAfter.cues.length,
          },
        }
      : {}),
    repairs: data.results.reduce(
      (n, r) =>
        n +
        (r.op === 'fix'
          ? r.changes.length
          : r.op === 'stabilize' || r.op === 'refineWalk'
            ? r.controls.length
            : 0),
      0,
    ),
    ...(check?.physics
      ? {
          physics: {
            ok: check.physics.ok,
            samples: check.physics.samplesChecked,
            sampleHz: check.physics.sampleHz,
            ...(check.physics.standing ? { standing: check.physics.standing } : {}),
            ...(check.physics.crossings
              ? {
                  crossings: check.physics.crossings,
                  additionalSoleSamples: check.physics.additionalSoleSamples,
                }
              : {}),
            ...(check.physics.transfers?.length
              ? {
                  transfers: {
                    count: check.physics.transfers.length,
                    incomplete: check.physics.transfers
                      .filter((t) => !t.complete)
                      .map((t) => ({ side: t.side, from: t.from, to: t.to })),
                    first: check.physics.transfers[0],
                  },
                }
              : {}),
            peakTorque: peakTorque(check.physics),
            contacts: check.physics.contacts,
            supportSamples: check.physics.supportSamples,
            flightSamples: check.physics.flightSamples,
            distributions: check.physics.distributionCounts,
            effortSamples: check.physics.effortSamples,
            dynamicSamples: check.physics.dynamicSamples,
            complete: check.physics.coverage?.complete,
            boxes: check.physics.boxes,
            presses: check.physics.presses,
            staircase: check.physics.staircase,
            door: check.physics.door,
            gaps: check.physics.coverage?.gaps.slice(0, 6),
            warnings: check.physics.warnings,
          },
        }
      : {}),
    failures: check?.failures.length,
    problems: check?.failures
      .slice(0, 8)
      .map(({ frame, bone, joint, side, control, rule, from, to, other, remedy }) => ({
        frame,
        bone,
        joint,
        side,
        control,
        rule,
        from,
        to,
        other,
        remedy,
      })),
  };
}

function actions(v) {
  const list = (name, sizes) => {
    const parts = v[name]?.split(',');
    if (
      !parts ||
      !sizes.includes(parts.length) ||
      parts.some((q) => !q.trim() || !Number.isFinite(Number(q)))
    )
      throw Error('Supply ' + sizes.join(' or ') + ' comma-separated numbers for --' + name + '.');
    return parts.map(Number);
  };
  const tasks = [];
  const hint = Object.hasOwn(v, 'glance-at');
  if (hint || v['glance-frames'] !== undefined || v.attention !== undefined) {
    const target = list('glance-at', [3]);
    const frames = list('glance-frames', [2, 4]);
    if (!frames.every((q) => Number.isInteger(q) && q >= 0))
      throw Error('Use non-negative integer frames with --glance-frames.');
    const from = frames[0],
      to = frames.at(-1);
    const hold = frames.length === 4 ? { arrive: frames[1], leave: frames[2] } : {};
    const attention = v.attention === undefined ? undefined : list('attention', [1])[0];
    tasks.push({ op: 'glance', target, from, to, ...hold, attention });
  }
  if (v.press !== undefined) {
    const side = v.press;
    if (!['l', 'r'].includes(side)) throw Error('Use l or r for the pressing hand.');
    if (['wave', 'point', 'beats', 'amplitude'].some((k) => v[k] !== undefined))
      throw Error('Use one hand action at a time.');
    const standing = !v.in && !v.walk && !v['plan-walk'];
    const [from, arrive, leave, to] =
      standing && v['gesture-frames'] === undefined ? [9, 34, 48, 73] : list('gesture-frames', [4]);
    const target =
      v.toward !== undefined
        ? list('toward', [3])
        : hint
          ? tasks[0].target
          : standing
            ? [side === 'r' ? -0.27 : 0.27, 1.32, 0.69]
            : list('toward', [3]);
    if (standing && !hint) {
      const start = Math.max(0, from - 7),
        end = Math.max(leave + 2, to - 1);
      tasks.push({
        op: 'glance',
        from: start,
        arrive: start + Math.max(2, Math.round(0.56 * (arrive - start))),
        leave: Math.min(leave + 2, end - 2),
        to: end,
        target,
        attention: 0.82,
      });
    }
    tasks.push({
      op: 'press',
      side,
      from,
      arrive,
      leave,
      to,
      target,
      direction: v['press-axis'] === undefined ? undefined : list('press-axis', [3]),
      forceN: v['force-n'] === undefined ? 12 : list('force-n', [1])[0],
      travelM: (v['travel-mm'] === undefined ? 16 : list('travel-mm', [1])[0]) / 1000,
    });
    return tasks;
  }
  if (['press-axis', 'force-n', 'travel-mm'].some((k) => v[k] !== undefined))
    throw Error('Use the spring options with --press.');
  if (
    ['wave', 'point', 'gesture-frames', 'beats', 'amplitude', 'toward'].some(
      (k) => v[k] !== undefined,
    )
  ) {
    if ((v.wave !== undefined) === (v.point !== undefined))
      throw Error('Choose either --wave or --point.');
    const [from, arrive, leave, to] = list('gesture-frames', [4]);
    const side = v.wave ?? v.point;
    if (!['l', 'r'].includes(side)) throw Error('Use l or r for the gesturing hand.');
    const target = hint && v.toward === undefined ? tasks[0].target : list('toward', [3]);
    const beats = v.beats === undefined ? undefined : list('beats', [1])[0];
    const amplitude = v.amplitude === undefined ? undefined : list('amplitude', [1])[0];
    if (v.point && (beats !== undefined || amplitude !== undefined))
      throw Error('Use --beats and --amplitude only for a wave.');
    tasks.push({
      op: 'gesture',
      kind: v.wave ? 'wave' : 'point',
      side,
      target,
      from,
      arrive,
      leave,
      to,
      beats,
      amplitude,
    });
  }
  return tasks;
}

// For a walk without both marks, start near the median step and timing
// from the level walking panel in docs/MECHANICS.md. The finite planner
// shortens the two end steps and allows for starting and stopping.
// Pose Studio still plans the actual landings and checks every result.
function actionRequest(v) {
  const fps = Number(v.fps ?? 30),
    substeps = Number(v.substeps ?? Math.max(2, Math.min(4, Math.ceil(84 / fps))));
  if (!Number.isInteger(fps) || fps < 24 || fps > 120 || ![2, 3, 4].includes(substeps))
    throw Error('Choose 24 to 120 fps and 2 to 4 substeps.');
  const isDoor = v.door !== undefined;
  const optional = (name, scale = 1) => {
    if (v[name] === undefined) return;
    const x = Number(v[name]);
    if (!Number.isFinite(x) || x <= 0) throw Error('Choose a positive value for --' + name + '.');
    return x * scale;
  };
  const operation = isDoor
    ? {
        op: 'door',
        side: v.door,
        massKg: optional('door-kg'),
        handleHeightM: optional('handle-mm', 0.001),
        widthM: optional('door-width-mm', 0.001),
        openDeg: optional('open-deg'),
      }
    : {
        op: 'stairs',
        steps: Number(v.stairs),
        lead: v.lead,
        riseM: v['rise-mm'] === undefined ? undefined : Number(v['rise-mm']) / 1000,
        runM: v['run-mm'] === undefined ? undefined : Number(v['run-mm']) / 1000,
      };
  const seconds = Number(v.seconds ?? (isDoor ? 4.4 : (operation.steps + 3) * 0.62));
  if (!Number.isFinite(seconds) || seconds <= 0) throw Error('Use a positive duration in seconds.');
  return {
    create: {
      name: isDoor ? 'Open and pass through' : 'Stair ascent',
      fps,
      end: Math.round(seconds * fps),
    },
    operations: [
      { op: 'rules', physics: { substeps } },
      operation,
      { op: 'audit', trace: !!v.report },
    ],
  };
}
function walkSpan(plan, fps, seconds) {
  const hasTime = seconds !== undefined,
    hasLength = plan.distance !== undefined;
  const end = hasTime ? Math.round(seconds * fps) : undefined;
  if (hasTime && hasLength) return end;
  const cycle = plan.cycle,
    short = cycle ? 0 : 1.4,
    extra = cycle ? 0 : 1.72;
  const standing =
    Math.round((plan.rest?.beforeSeconds ?? 0) * fps) +
    Math.round((plan.rest?.afterSeconds ?? 0) * fps);
  if (hasTime && end <= standing)
    throw Error('Allow time to walk between the stationary intervals.');
  const ordinary = !plan.carry && !plan.turn && !plan.stepOver;
  const length = ordinary ? 0.757 : 0.66,
    period = ordinary ? 0.528 : plan.stepOver ? 0.6 : 0.57;
  let count = plan.steps ?? plan.rhythm.pace?.length;
  const inferred = count === undefined;
  if (inferred) {
    const estimate = hasLength
      ? plan.distance / length + short
      : hasTime
        ? (end - standing) / fps / period - extra
        : 8;
    const step = cycle ? 2 : 1;
    count = Math.max(cycle ? 2 : plan.stepOver ? 5 : 3, Math.round(estimate / step) * step);
    // Reserve room for the variation between landings. Leave the final
    // choice to the native plan if just one mark was supplied.
    if (hasLength && plan.distance / (count - short) > 0.78) count += step;
    if (hasTime && count > (cycle ? 2 : 3) && (end - standing) / (fps * (count + extra)) < 0.385)
      count -= step;
  }
  if (!Number.isInteger(count) || count < (cycle ? 2 : 3) || count > 80 || (cycle && count % 2))
    throw Error('Choose a supported step count. Use an even count for a cycle.');
  if (!inferred || (!hasTime && !hasLength)) plan.steps = count;
  if (!hasLength) plan.distance = Number((length * (count - short)).toFixed(6));
  return end ?? Math.round(period * fps * (count + extra)) + standing;
}

function walkRequest(v, gestures) {
  const numeric = (key, fallback) => {
    if (v[key] === undefined && fallback !== undefined) return fallback;
    if (!v[key]?.trim() || !Number.isFinite(Number(v[key])))
      throw Error('Supply a number for --' + key + '.');
    return Number(v[key]);
  };
  const fps = numeric('fps', 30),
    seconds = v.seconds === undefined ? undefined : numeric('seconds'),
    distance = v.distance === undefined ? undefined : numeric('distance');
  if ((seconds !== undefined && seconds <= 0) || fps <= 0 || !Number.isInteger(fps))
    throw Error('Use positive seconds and an integer frame rate.');
  const rhythm = { seed: numeric('seed', 41) };
  if (v.pace !== undefined)
    rhythm.pace = v.pace.split(',').map((part) => {
      if (!part.trim() || !Number.isFinite(Number(part)))
        throw Error('Use comma-separated speed weights.');
      return Number(part);
    });
  const plan = { op: 'planWalk', distance, cycle: !!v.cycle, rhythm };
  if (v.steps !== undefined) plan.steps = numeric('steps');
  if (v.lead !== undefined) plan.lead = v.lead;
  if (v.favor !== undefined) rhythm.favor = v.favor;
  if (v.variation !== undefined) rhythm.variation = numeric('variation');
  if (v['arm-swing'] !== undefined) rhythm.armSwing = numeric('arm-swing');
  if (v['wrist-travel'] !== undefined) {
    if (v['arm-swing'] !== undefined) throw Error('Choose --wrist-travel or --arm-swing.');
    rhythm.wristTravelM = numeric('wrist-travel');
  }
  if (v['turn-deg'] !== undefined) {
    plan.turn = { yawDeg: numeric('turn-deg') };
    if (v['turn-from'] !== undefined) plan.turn.fromM = numeric('turn-from');
    if (v['turn-to'] !== undefined) plan.turn.toM = numeric('turn-to');
  } else if (v['turn-from'] !== undefined || v['turn-to'] !== undefined) {
    throw Error('Supply --turn-deg for a turn interval.');
  }
  if (v['carry-kg'] !== undefined || v.hand !== undefined) {
    if (!['l', 'r'].includes(v.hand) || v['carry-kg'] === undefined)
      throw Error('Use --carry-kg N with --hand l or --hand r.');
    plan.carry = { side: v.hand, massKg: numeric('carry-kg') };
  }
  if (['wait', 'settle', 'stagger', 'finish-on'].some((k) => v[k] !== undefined)) {
    if (v.cycle) throw Error('Use a finite walk for a standing rest.');
    plan.rest = {};
    if (v.wait !== undefined) plan.rest.beforeSeconds = numeric('wait');
    if (v.settle !== undefined) plan.rest.afterSeconds = numeric('settle');
    if (v.stagger !== undefined) plan.rest.staggerM = numeric('stagger');
    if (v['finish-on'] !== undefined) plan.rest.finishOn = v['finish-on'];
  }
  if (v['step-over'] !== undefined) {
    if (v.cycle || plan.turn) throw Error('Use a straight, finite walk with --step-over.');
    plan.stepOver = { heightM: numeric('step-over') };
    for (const [key, id] of [
      ['obstacle-at', 'atM'],
      ['obstacle-depth', 'depthM'],
      ['obstacle-margin', 'marginM'],
    ]) {
      if (v[key] !== undefined) plan.stepOver[id] = numeric(key);
    }
  } else if (['obstacle-at', 'obstacle-depth', 'obstacle-margin'].some((k) => v[k] !== undefined)) {
    throw Error('Use --step-over HEIGHT_M when positioning the obstacle.');
  }
  if (v.transfer !== undefined) rhythm.transfer = numeric('transfer');
  else if (!plan.turn && !plan.carry) rhythm.transfer = 1;
  if (v['stance-fit'] !== undefined) rhythm.stanceFit = numeric('stance-fit');
  if (v['foot-roll'] !== undefined) rhythm.footRoll = numeric('foot-roll');
  if (v['trunk-follow'] !== undefined) rhythm.trunkFollow = numeric('trunk-follow');
  if (v['foot-placement'] !== undefined) rhythm.footPlacement = numeric('foot-placement');
  if (v['start-from-rest'] !== undefined) rhythm.startFromRest = numeric('start-from-rest');
  if (!plan.turn && !plan.carry) {
    rhythm.stanceFit ??= 1;
    if (rhythm.stanceFit > 0) rhythm.footRoll ??= 1;
    if (rhythm.footRoll && !plan.stepOver) {
      rhythm.trunkFollow ??= 1;
      rhythm.footPlacement ??= 1;
      if (!v.cycle && rhythm.footPlacement) rhythm.startFromRest ??= 1;
    }
    if (rhythm.armSwing === undefined) rhythm.wristTravelM ??= 0.37;
  }
  const end = walkSpan(plan, fps, seconds);
  const operations = [plan];
  if (
    v.substeps !== undefined ||
    (v.walk && (rhythm.footRoll || rhythm.footPlacement || rhythm.startFromRest || plan.stepOver))
  ) {
    const substeps = numeric('substeps', Math.max(2, Math.min(4, Math.ceil(120 / fps))));
    if (!v.walk || ![2, 3, 4].includes(substeps))
      throw Error('Choose --substeps 2, 3 or 4 with --walk.');
    operations.push({ op: 'rules', physics: { substeps } });
  }
  if (v.walk)
    operations.push(
      { ...plan, op: 'walk', steps: plan.steps ?? 'auto', drive: 'overground' },
      ...gestures,
      { op: 'gait' },
      { op: 'audit', trace: !!v.report },
    );
  return {
    create: { name: v.cycle ? 'Walking loop' : 'Walking take', fps, end },
    operations,
  };
}

// An agent may disable an individual rule. The whole imported skeleton
// and every interpolated half-sample must still have been visited.
function checkedCharacter(character, id, keys) {
  const checks = character?.boneChecks;
  return (
    character?.ok &&
    character.id === id &&
    Number.isInteger(keys) &&
    keys > 0 &&
    character.samples === 2 * keys - 1 &&
    checks?.samples === character.samples &&
    checks.bones === character.bones &&
    checks.bones > 0 &&
    Number.isInteger(checks.enabled) &&
    checks.enabled >= checks.helpers &&
    checks.enabled <= checks.bones &&
    !character.failures?.length
  );
}

function characterPeak(around) {
  if (around === 'boots') return 'bootClearance';
  if (around === 'knee') return 'kneeAcceleration';
  if (around === 'hands') return 'handClearance';
}

function preview(studio, path, data, video, v, turning) {
  const { clipId } = data;
  const slow = Number(v.slow ?? 1),
    repeat = Number(v.repeat ?? 1);
  const actorEvent = characterPeak(v.around);
  const focus =
    v.focus ??
    (v.around === 'hands' || v.around === 'head'
      ? 'upper'
      : actorEvent || v.around === 'tread'
        ? 'feet'
        : v.around === 'handle'
          ? 'handle'
          : v.around === 'press'
            ? 'press'
            : 'body');
  let around = v.around === undefined ? undefined : Number(v.around);
  let event;
  let window = v.window;
  if (v.around === 'start') {
    const first = data.verification.results.findLast((r) => r.op === 'gait')?.start;
    if (!first) throw Error('No two alternating steps from double support in this finite clip.');
    around = v.window === undefined ? Math.floor((first.from + first.to) / 2) : first.land;
    // Centre on an exact source frame at any playback speed. Include a
    // spare sample before the action when the source span is odd.
    window ??= String((2 * (first.to - around)) / data.fps);
    event = {
      kind: 'start',
      side: first.side,
      frame: around,
      lift: first.lift,
      land: first.land,
      otherLift: first.otherLift,
      otherLand: first.otherLand,
    };
  } else if (v.around === 'head') {
    const peak = data.verification.results.findLast((r) => r.op === 'gait')?.trunk?.head
      .peakAcceleration;
    if (!peak) throw Error('No measured head rotation. Select a frame with --around.');
    around = peak.frame;
    event = { kind: 'head', frame: around, degPerSec2: peak.degPerSec2 };
  } else if (v.around === 'handle') {
    const q = lastCheck(data.verification)?.physics?.door;
    if (!q) throw Error('No moving lever in the selected take.');
    around = (q.touch + q.release) / 2;
    window ??= String((q.release - q.touch) / data.fps + 0.46);
    event = {
      kind: 'handle',
      frame: around,
      side: q.side,
      touch: q.touch,
      unlock: q.unlock,
      release: q.release,
      peakPushN: q.peakPushN,
    };
  } else if (v.around === 'press') {
    const presses = lastCheck(data.verification)?.physics?.presses ?? [];
    const q = presses.reduce((a, b) => (!a || b.peakForceN > a.peakForceN ? b : a), undefined);
    if (!q || q.peakForceN <= 0)
      throw Error('No measured spring press. Select a frame with --around.');
    around = q.peakFrame;
    event = {
      kind: 'press',
      frame: around,
      side: q.side,
      forceN: q.peakForceN,
      depthMm: q.peakDepthMm,
    };
  } else if (v.around === 'torque') {
    const peak = peakTorque(lastCheck(data.verification)?.physics);
    if (!peak) throw Error('No grounded twisting moment. Select a frame with --around.');
    around = peak.frame;
    event = {
      kind: 'torque',
      support: peak.support,
      frame: around,
      freeMomentNm: peak.freeMomentNm,
    };
  } else if (v.around === 'tread') {
    const steps = lastCheck(data.verification)?.physics?.staircase?.steps ?? [];
    const edges = steps.flatMap((s) => s.edges.map((q) => ({ ...q, side: s.side })));
    const edge = edges.sort((a, b) => a.clearanceMm - b.clearanceMm)[0];
    if (!edge) throw Error('No stair edge crossing in this take.');
    around = edge.frame;
    event = { kind: 'tread', ...edge };
  } else if (v.around === 'crossing') {
    const spans = lastCheck(data.verification)?.physics?.crossings ?? [];
    const target = spans.reduce((a, b) => (!a || b.clearanceMm < a.clearanceMm ? b : a), undefined);
    if (!target) throw Error('No shoe passed over a ground box. Select a frame with --around.');
    around = target.frame;
    event = {
      kind: 'crossing',
      obstacle: target.obstacle,
      side: target.side,
      frame: around,
    };
  } else if (['landing', 'release', 'pass'].includes(v.around)) {
    const steps = data.verification.results.findLast((r) => r.op === 'gait')?.steps ?? [];
    const target =
      v.around === 'landing'
        ? peakLanding(steps)
        : v.around === 'release'
          ? peakRelease(steps)
          : closestPass(steps);
    if (!target) throw Error('No matching swing found. Choose an in-range frame for --around.');
    around = target.knee?.frame ?? target.frame;
    event = { kind: v.around, side: target.side, frame: around };
  }
  const args = [
    studio.preview,
    '--in',
    path,
    '--clip',
    clipId,
    '--views',
    lastCheck(data.verification)?.physics?.door
      ? focus === 'handle'
        ? 'side,backQuarter'
        : 'backQuarter,threeQuarter'
      : lastCheck(data.verification)?.physics?.staircase
        ? 'profile,backQuarter'
        : v.around === 'hands'
          ? 'front,threeQuarter'
          : v.around === 'boots'
            ? 'front,side'
            : v.around === 'crossing'
              ? 'profile,threeQuarter'
              : turning && focus === 'body'
                ? 'overhead,threeQuarter'
                : 'side,threeQuarter',
    '--out',
    video,
  ];
  if (v.character) args.push('--character', v.character);
  if (v.track || v.around === 'start' || v.around === 'tread' || actorEvent) args.push('--track');
  args.push('--slow', String(slow), '--repeat', String(repeat), '--focus', focus);
  if (around !== undefined) args.push('--around', actorEvent ? v.around : String(around));
  if (window !== undefined) args.push('--window', window);
  const res = spawnSync(process.execPath, args, {
    cwd: studio.root,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (!res.stdout) throw Error(res.stderr?.trim() || 'Pose Studio did not finish the preview.');
  const meta = JSON.parse(res.stdout);
  if (res.status === 1 && !meta.ok) return { rejected: meta };
  if (res.status !== 0 || !meta.ok || meta.clipId !== clipId || meta.saved !== video)
    throw Error(meta.error || 'The requested video was not produced.');
  if (
    v.character &&
    (!checkedCharacter(meta.character, v.character, meta.verification?.samples) ||
      meta.characterFramesChecked !== meta.frames.length ||
      !meta.forces?.complete)
  )
    throw Error('The preview did not match the verified character.');
  if (actorEvent) {
    const peak = meta.character.peaks[actorEvent];
    if (
      !peak ||
      meta.event?.kind !== v.around ||
      meta.event.frame !== peak.frame ||
      meta.event.joint !== peak.joint
    )
      throw Error('The character replay did not select the measured event.');
    around = peak.frame;
    event = meta.event;
  }
  const from = meta.frames[0],
    to = meta.frames.at(-1);
  const focusIndex =
    around === undefined ? undefined : meta.frames.findIndex((f) => Math.abs(f - around) < 1e-6);
  const valid =
    meta.decodedFrames === meta.frames.length &&
    meta.fps === data.fps &&
    meta.slow === slow &&
    meta.repeat === repeat &&
    meta.focus === focus &&
    (v.around !== 'start' ||
      v.window !== undefined ||
      (from <= event.lift && to >= event.otherLand)) &&
    meta.frames.every((f, i) => Math.abs(f - from - i / slow) < 1e-6) &&
    (around === undefined
      ? from === 0 && to === data.end * repeat
      : meta.around === around && focusIndex >= 0) &&
    (repeat === 1 || meta.loopTravel);
  if (!valid) throw Error('The preview timing did not match the requested clip.');
  return {
    saved: video,
    frames: meta.frames.length,
    decodedFrames: meta.decodedFrames,
    focus,
    ...(meta.cutaway ? { cutaway: meta.cutaway } : {}),
    slow,
    repeat,
    from,
    to,
    around,
    focusIndex,
    event,
    loopTravel: meta.loopTravel,
    fps: meta.fps,
    views: meta.views,
    camera: meta.camera,
    viewCameras: meta.viewCameras,
    props: meta.props,
    ...(v.character
      ? {
          character: meta.character,
          characterFramesChecked: meta.characterFramesChecked,
          verification: meta.verification,
          forces: meta.forces,
        }
      : {}),
  };
}

function film(studio, path, data, video, v, turning, needsLoads) {
  const repeat = Number(v.repeat ?? 1);
  const n = data.fps < 48 ? 2 : 1;
  const views = lastCheck(data.verification)?.physics?.door
    ? ['backQuarter', v.replay === 'handle' ? 'side' : 'threeQuarter']
    : lastCheck(data.verification)?.physics?.staircase
      ? v.replay === 'feet'
        ? ['backQuarter', 'profile']
        : ['profile', 'backQuarter']
      : v.replay === 'press'
        ? ['side', 'backQuarter']
        : v.replay
          ? v.replay === 'upper' || (v.replay === 'start' && !v.compare)
            ? ['side', 'threeQuarter']
            : [
                'threeQuarter',
                v.replay === 'feet' && lastCheck(data.verification)?.physics?.crossings?.length
                  ? 'profile'
                  : 'side',
              ]
          : turning
            ? ['threeQuarter', 'overview']
            : ['side', 'threeQuarter'];
  const args = [
    studio.film,
    '--in',
    path,
    '--clip',
    data.clipId,
    '--out',
    video,
    '--view',
    views[0],
    v.replay ? '--replay' : '--second',
    views[1],
    '--repeat',
    String(repeat),
    '--size',
    v.size ?? (v.compare ? '1920x1080' : '1560x1080'),
    '--samples',
    v.samples ?? '24',
    '--substeps',
    String(n),
  ];
  if (v.character) args.push('--character', v.character);
  if (v.compare) {
    args.push('--compare', resolve(v.compare));
    if (v.labels !== undefined) args.push('--labels', v.labels);
    if (v['compare-clip'] !== undefined) args.push('--compare-clip', v['compare-clip']);
  }
  if (v.progress) args.push('--progress');
  if (v.track || v.replay) args.push('--track');
  if (v.replay) args.push('--detail', v.replay);
  if (needsLoads) args.push('--require-forces');
  const res = spawnSync(process.execPath, args, {
    cwd: studio.root,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', v.progress ? 'inherit' : 'pipe'],
  });
  if (res.error) throw res.error;
  if (!res.stdout) throw Error(res.stderr?.trim() || 'The film renderer stopped without a report.');
  const meta = JSON.parse(res.stdout);
  if (res.status === 1 && !meta.ok) return { rejected: meta };
  if (res.status !== 0 || !meta.ok)
    throw Error(meta.error || 'The requested film was not produced.');
  const take = meta.clips?.[0];
  let frames = data.end * n * repeat + 1;
  const multiplier = v.replay ? 2 : 1;
  const samples = data.end * n * (v.character ? 2 : multiplier) + 1;
  let second = (frames - 1) * multiplier + 1;
  if (v.replay === 'start') {
    const e = meta.replay?.event;
    const scale = n * multiplier;
    const start = data.verification.results.findLast((q) => q.op === 'gait')?.start;
    if (
      e?.kind !== 'start' ||
      !start ||
      ['side', 'lift', 'land', 'otherLift', 'otherLand', 'from', 'to'].some(
        (k) => e[k] !== start[k],
      ) ||
      !(
        0 < e.lift &&
        e.lift < e.land &&
        e.land < e.otherLift &&
        e.otherLift < e.otherLand &&
        e.otherLand <= data.end
      ) ||
      e.fromSample !== Math.max(0, e.lift - Math.ceil(0.66 * data.fps)) * scale ||
      e.toSample !== Math.min(samples - 1, (e.otherLand + Math.ceil(0.22 * data.fps)) * scale)
    )
      throw Error('The replay does not cover the first two steps.');
    second = e.toSample - e.fromSample + 1;
    if (v.compare) frames = (second - 1) / multiplier + 1;
  }
  if (v.replay === 'handle') {
    const q = lastCheck(data.verification)?.physics?.door;
    const e = meta.replay?.event;
    const scale = n * 2;
    if (
      !q ||
      e?.kind !== 'handle' ||
      e?.side !== q.side ||
      e.touch !== q.touch ||
      e.release !== q.release ||
      e.fromSample >= q.touch * scale ||
      e.toSample <= q.release * scale
    )
      throw Error('The replay missed part of the lever contact.');
    second = e.toSample - e.fromSample + 1;
  }
  if (v.replay === 'press') {
    const q = lastCheck(data.verification)?.physics?.presses?.[0];
    const e = meta.replay?.event;
    const padding = Math.round(0.23 * data.fps * n * multiplier);
    if (
      !q ||
      e?.kind !== 'press' ||
      e.side !== q.side ||
      e.peakFrame !== q.peakFrame ||
      e.fromSample !== Math.max(0, q.from * n * multiplier - padding) ||
      e.toSample !== Math.min(samples - 1, q.to * n * multiplier + padding)
    )
      throw Error('The replay does not bracket the measured button contact.');
    second = e.toSample - e.fromSample + 1;
  }
  if (
    meta.saved !== video ||
    take?.id !== data.clipId ||
    meta.clips.length !== (v.compare ? 2 : 1) ||
    !meta.clips.every(
      (q) =>
        q.verification?.samples === samples &&
        (!needsLoads || q.forces?.complete) &&
        (!v.character || checkedCharacter(q.character, v.character, samples)),
    ) ||
    (v['compare-clip'] !== undefined && meta.clips[1]?.id !== v['compare-clip']) ||
    meta.frameRate !== data.fps * n ||
    meta.frames !== frames + second ||
    (v.character && meta.characterFramesChecked !== meta.frames) ||
    meta.shotFrames?.[0] !== frames ||
    meta.shotFrames?.[1] !== second ||
    (v.replay &&
      (meta.replay?.detail !== v.replay ||
        meta.replay.speed !== 0.5 ||
        meta.replay.sourceHz !== data.fps * n * 2 ||
        !meta.track)) ||
    meta.repeat !== repeat ||
    !views.every((view, i) => meta.views?.[i] === view)
  )
    throw Error('The film did not match the checked clip, requested views or timing.');
  return {
    saved: video,
    frames: meta.frames,
    decodedFrames: meta.frames,
    shotFrames: meta.shotFrames,
    replay: meta.replay,
    fps: meta.frameRate,
    views,
    repeat,
    width: meta.width,
    height: meta.height,
    track: meta.track,
    props: take.props,
    verification: take.verification,
    character: take.character,
    characterFramesChecked: meta.characterFramesChecked,
    forces: take.forces,
    ...(v.compare ? { comparison: meta.clips[1], labels: meta.labels } : {}),
  };
}

function main() {
  const argsIn = process.argv.slice(2);
  // Node interprets a negative value after an option as another flag.
  // Accept both --turn-deg=-90 and --turn-deg -90 from launchers.
  for (let i = 0; i < argsIn.length - 1; i++) {
    if (argsIn[i] === '--') break;
    if (
      ['--turn-deg', '--glance-at', '--toward', '--press-axis'].includes(argsIn[i]) &&
      /^-(?:\d|\.\d)/.test(argsIn[i + 1])
    )
      argsIn.splice(i, 2, argsIn[i] + '=' + argsIn[i + 1]);
  }
  const { values: v, positionals } = parseArgs({
    args: argsIn,
    allowPositionals: true,
    options: {
      studio: { type: 'string' },
      in: { type: 'string' },
      out: { type: 'string' },
      clip: { type: 'string' },
      report: { type: 'string' },
      character: { type: 'string' },
      where: { type: 'boolean' },
      'plan-walk': { type: 'boolean' },
      walk: { type: 'boolean' },
      stairs: { type: 'string' },
      door: { type: 'string' },
      'door-kg': { type: 'string' },
      'handle-mm': { type: 'string' },
      'door-width-mm': { type: 'string' },
      'open-deg': { type: 'string' },
      'rise-mm': { type: 'string' },
      'run-mm': { type: 'string' },
      cycle: { type: 'boolean' },
      distance: { type: 'string' },
      seconds: { type: 'string' },
      fps: { type: 'string' },
      steps: { type: 'string' },
      seed: { type: 'string' },
      pace: { type: 'string' },
      lead: { type: 'string' },
      favor: { type: 'string' },
      variation: { type: 'string' },
      'arm-swing': { type: 'string' },
      'wrist-travel': { type: 'string' },
      'stance-fit': { type: 'string' },
      'foot-roll': { type: 'string' },
      'trunk-follow': { type: 'string' },
      'foot-placement': { type: 'string' },
      'start-from-rest': { type: 'string' },
      transfer: { type: 'string' },
      substeps: { type: 'string' },
      'turn-deg': { type: 'string' },
      'turn-from': { type: 'string' },
      'turn-to': { type: 'string' },
      'carry-kg': { type: 'string' },
      'step-over': { type: 'string' },
      'obstacle-at': { type: 'string' },
      'obstacle-depth': { type: 'string' },
      'obstacle-margin': { type: 'string' },
      hand: { type: 'string' },
      wait: { type: 'string' },
      settle: { type: 'string' },
      stagger: { type: 'string' },
      'finish-on': { type: 'string' },
      'glance-at': { type: 'string' },
      'glance-frames': { type: 'string' },
      wave: { type: 'string' },
      point: { type: 'string' },
      press: { type: 'string' },
      'press-axis': { type: 'string' },
      'force-n': { type: 'string' },
      'travel-mm': { type: 'string' },
      toward: { type: 'string' },
      'gesture-frames': { type: 'string' },
      beats: { type: 'string' },
      amplitude: { type: 'string' },
      attention: { type: 'string' },
      video: { type: 'string' },
      film: { type: 'string' },
      compare: { type: 'string' },
      'compare-clip': { type: 'string' },
      labels: { type: 'string' },
      replay: { type: 'string' },
      repeat: { type: 'string' },
      slow: { type: 'string' },
      focus: { type: 'string' },
      around: { type: 'string' },
      window: { type: 'string' },
      samples: { type: 'string' },
      size: { type: 'string' },
      progress: { type: 'boolean' },
      track: { type: 'boolean' },
      'require-forces': { type: 'boolean' },
      fix: { type: 'boolean' },
      audit: { type: 'boolean' },
      gait: { type: 'boolean' },
      'refine-walk': { type: 'boolean' },
      stabilize: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !process.argv.slice(2).length) return console.log(usage);
  const studio = studioPaths(v.studio);
  if (v.where) return console.log(JSON.stringify(studio));
  const refine = v['refine-walk'];
  const walking = v.walk || v['plan-walk'];
  const sceneAction = v.stairs !== undefined || v.door !== undefined;
  const doorFlags = ['door-kg', 'handle-mm', 'door-width-mm', 'open-deg'];
  if (v.door === undefined && doorFlags.some((k) => v[k] !== undefined))
    throw Error('Use the door settings with --door l or --door r.');
  if (v.stairs === undefined && (v['rise-mm'] !== undefined || v['run-mm'] !== undefined))
    throw Error('Use stair dimensions with --stairs.');
  if (sceneAction) {
    const choice =
      v.door === undefined ? ['stairs', 'lead', 'rise-mm', 'run-mm'] : ['door', ...doorFlags];
    const supported = new Set([
      'studio',
      ...choice,
      'fps',
      'seconds',
      'substeps',
      'out',
      'report',
      'video',
      'film',
      'compare',
      'compare-clip',
      'labels',
      'replay',
      'slow',
      'focus',
      'around',
      'window',
      'samples',
      'size',
      'progress',
      'track',
      'require-forces',
    ]);
    const bad = Object.keys(v).find((k) => !supported.has(k));
    if (bad || positionals.length)
      throw Error('Use one fresh scene action without ' + (bad ? '--' + bad : 'another job') + '.');
  }
  const gestures = actions(v);
  const standingPress = !!v.press && !v.in && !walking && !positionals.length;
  if (
    gestures.length &&
    !(
      v.walk ||
      standingPress ||
      (v.in && !walking && !positionals.length && !v.audit && !v.fix && !refine && !v.stabilize)
    )
  )
    throw Error('Use a timed glance or gesture with --walk or --in. Plan the feet separately.');
  if (v.character !== undefined && !['male', 'female'].includes(v.character))
    throw Error('Choose --character male or female.');
  if (v.character && v['plan-walk'])
    throw Error('Use --character with a walk or an existing clip.');
  const actorEvent = characterPeak(v.around);
  if (actorEvent && !v.character)
    throw Error('Use --around boots, knee or hands with --character and --video.');
  if (
    v.character &&
    (v.focus === 'press' ||
      v.focus === 'handle' ||
      v.replay === 'handle' ||
      v.around === 'handle' ||
      v.replay === 'press' ||
      v.around === 'press' ||
      v.around === 'crossing')
  )
    throw Error('Use the authoring body for hand and obstacle contacts.');
  if (v.video !== undefined && v.film !== undefined)
    throw Error('Choose --video for a preview or --film for a presentation.');
  if (v.track && !v.video && !v.film) throw Error('Use --track with --video or --film.');
  if (v.repeat !== undefined && !v.film && !v.video)
    throw Error('Use --repeat with --video or --film.');
  if (!v.video && ['slow', 'focus', 'around', 'window'].some((k) => v[k] !== undefined))
    throw Error('Use detailed playback options with --video.');
  if (v.slow !== undefined && ![1, 2, 3, 4].includes(+v.slow))
    throw Error('Use a playback divider from 1 to 4.');
  if (v.focus !== undefined && !['feet', 'upper', 'body', 'press', 'handle'].includes(v.focus))
    throw Error('Choose feet, upper, press, handle or body.');
  const autoEvent = ['landing', 'release', 'pass', 'head', 'start'].includes(v.around);
  const physicsEvent = ['crossing', 'tread', 'torque', 'press', 'handle'].includes(v.around);
  if (
    v.around !== undefined &&
    ((!autoEvent &&
      !physicsEvent &&
      !actorEvent &&
      (!v.around.trim() || !Number.isFinite(+v.around) || +v.around < 0)) ||
      +v.repeat > 1)
  )
    throw Error(
      'Choose one frame, start, landing, release, pass, crossing, tread, head, press, handle or torque for --around without repeating. Use boots, knee or hands for a character.',
    );
  if (
    v.window !== undefined &&
    (v.around === undefined || !Number.isFinite(+v.window) || +v.window <= 0)
  )
    throw Error('Use --window with --around and a positive duration in seconds.');
  if (
    v.replay !== undefined &&
    !['feet', 'body', 'upper', 'start', 'press', 'handle'].includes(v.replay)
  )
    throw Error('Choose --replay feet, upper, body, start, press or handle with --film.');
  if (
    !v.film &&
    ['size', 'samples', 'progress', 'replay', 'compare', 'compare-clip', 'labels'].some(
      (k) => v[k] !== undefined,
    )
  )
    throw Error('Use rendering options with --film.');
  if (
    v.compare !== undefined &&
    (!v.compare.trim() || !statSync(resolve(v.compare), { throwIfNoEntry: false })?.isFile())
  )
    throw Error('Choose an existing project for --compare.');
  if ((v.labels !== undefined || v['compare-clip'] !== undefined) && !v.compare)
    throw Error('Use --labels or --compare-clip with --compare.');
  if (v.repeat !== undefined && (!Number.isInteger(+v.repeat) || +v.repeat < 1 || +v.repeat > 12))
    throw Error('Use one to twelve repeats of a checked loop.');
  if (
    !walking &&
    !sceneAction &&
    [
      'distance',
      'seconds',
      'fps',
      'steps',
      'seed',
      'pace',
      'cycle',
      'lead',
      'favor',
      'variation',
      'arm-swing',
      'wrist-travel',
      'stance-fit',
      'foot-roll',
      'trunk-follow',
      'foot-placement',
      'start-from-rest',
      'transfer',
      'substeps',
      'turn-deg',
      'turn-from',
      'turn-to',
      'carry-kg',
      'step-over',
      'obstacle-at',
      'obstacle-depth',
      'obstacle-margin',
      'hand',
      'wait',
      'settle',
      'stagger',
      'finish-on',
    ].some((k) => v[k] !== undefined)
  )
    throw Error('Use walk options with --walk or --plan-walk.');
  if (v['plan-walk'] && (v.out || v.video || v.film || v.walk || v['require-forces']))
    throw Error('A plan is read-only. Use --walk to create a take.');
  const modes = [v.audit, v.gait, refine, v.stabilize, v.fix].filter(Boolean).length;
  if (
    positionals.length > 1 ||
    (walking && (modes || positionals.length || v.in)) ||
    modes > 1 ||
    (modes && (positionals.length || !v.in)) ||
    ((v.fix || v.stabilize || refine) && !v.out)
  )
    throw Error('Use one job or one action. Supply an input and a new output for repairs.');
  if (!walking && !sceneAction && !standingPress && !positionals.length && !v.in)
    throw Error('Supply a job or an input project.');
  if (v.clip !== undefined && (!v.in || !v.clip))
    throw Error('--clip requires an input library and a clip ID.');

  const output = v.out && resolve(v.out);
  const report = v.report && resolve(v.report);
  const request = v.video ?? v.film;
  const video = request && resolve(request);
  if (request !== undefined && (!video || extname(video).toLowerCase() !== '.mp4'))
    throw Error('Choose a new .mp4 path for --video or --film.');
  if (video && [v.in, v.out].some((s) => s && extname(s).toLowerCase() === '.poserig'))
    throw Error('Use a full-body .pose clip for video.');
  if (report && extname(report).toLowerCase() !== '.json')
    throw Error('Use a new .json file for --report.');
  if (output && !['.pose', '.poserig'].includes(extname(output).toLowerCase()))
    throw Error('Use .pose or .poserig for --out.');
  for (const path of [output, report, video]) {
    if (!path) continue;
    if (existsSync(path)) throw Error('Will not overwrite ' + path);
    if (!statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory())
      throw Error('Missing output directory ' + dirname(path));
  }
  const [job] = positionals;
  const args = [];
  let input;
  if (sceneAction) {
    input = JSON.stringify(actionRequest(v));
    args.push('-');
  } else if (walking) {
    input = JSON.stringify(walkRequest(v, gestures));
    args.push('-');
  } else if (gestures.length) {
    const end = Math.max(...gestures.map((x) => x.to)) + 11;
    input = JSON.stringify({
      ...(standingPress ? { create: { name: 'Press and release', fps: 30, end } } : {}),
      operations: [
        ...(standingPress
          ? [
              { op: 'rules', physics: { substeps: 4 } },
              {
                op: 'react',
                posture: 'upright',
                stagger: gestures.at(-1).side === 'r' ? -0.07 : 0.07,
              },
            ]
          : []),
        ...gestures,
        ...(v.gait ? [{ op: 'gait' }] : []),
        { op: 'audit', trace: !!report },
      ],
    });
    args.push('-');
  } else if (modes || job === '-') {
    const audit = { op: 'audit', trace: !!report };
    input = modes
      ? JSON.stringify({
          operations: v.fix
            ? [{ op: 'fix' }, { op: 'validate' }]
            : v.stabilize
              ? [{ op: 'stabilize' }, audit]
              : refine
                ? [{ op: 'refineWalk' }, { op: 'gait' }, audit]
                : v.gait
                  ? [{ op: 'gait' }, audit]
                  : [audit],
        })
      : readFileSync(0, 'utf8');
    args.push('-');
  } else if (job) args.push(resolve(job));
  if (v.in) args.push('--in', resolve(v.in));
  if (v.clip) args.push('--clip', v.clip);

  // The native CLI can write a diagnostic project even when checks fail.
  // Keep it private until both the final job and a fresh open pass.
  const temp = (output || video || v.character) && mkdtempSync(join(tmpdir(), 'pose-studio-'));
  const staged = temp && join(temp, 'candidate' + (output ? extname(output) : '.pose'));
  const movie = video && join(temp, 'candidate.mp4');
  try {
    if (staged) args.push('--out', staged);
    let data = run(studio, args, input);
    delete data.saved;
    if (
      output &&
      extname(output).toLowerCase() !== (data.format === 'poserig' ? '.poserig' : '.pose')
    )
      throw Error('Keep the project format when choosing the output extension.');
    const needsLoads =
      sceneAction ||
      v.walk ||
      !!v.character ||
      v['require-forces'] ||
      !!((gestures.length || video) && lastCheck(data)?.physics);
    function verifyCoverage(result) {
      if (needsLoads && result.ok && !lastCheck(result)?.physics?.coverage?.complete) {
        result.ok = false;
        result.reason =
          'Incomplete force coverage. Inspect the reported gaps or run an audit with a physical model.';
      }
    }
    verifyCoverage(data);
    // Only a new take with an implicit blend may be tried again.
    // Keep every explicit choice, footfall, sampling rate and rule.
    // The native CLI can stage even an invalid diagnostic project.
    const original = data.results.find((q) => q.op === 'walk')?.drive?.rhythm;
    const implicitTrunk = original?.trunkFollow > 0 && v['trunk-follow'] === undefined;
    if (
      v.walk &&
      !data.ok &&
      (implicitTrunk || (original?.effectiveStanceFit > 0 && v['foot-roll'] === undefined))
    ) {
      const job = JSON.parse(input),
        attempts = [];
      const record = () => {
        const result = lastCheck(data);
        const drive = data.results.find((q) => q.op === 'walk')?.drive?.rhythm;
        attempts.push({
          stanceFit: drive?.stanceFit ?? 0,
          effectiveStanceFit: drive?.effectiveStanceFit ?? 0,
          footRoll: drive?.footRoll ?? 0,
          effectiveFootRoll: drive?.effectiveFootRoll ?? 0,
          trunkFollow: drive?.trunkFollow ?? 0,
          footPlacement: drive?.footPlacement ?? 0,
          startFromRest: drive?.startFromRest ?? 0,
          ok: data.ok,
          firstFailure: result?.failures?.[0],
          firstGap: result?.physics?.coverage?.gaps?.[0],
        });
      };
      record();
      const options = [];
      if (implicitTrunk) options.push({ trunkFollow: 0 });
      if (v['foot-roll'] === undefined && original.effectiveStanceFit > 0) {
        if (original.effectiveFootRoll > 0) options.push({ footRoll: 0 });
        if (v['stance-fit'] === undefined)
          options.push({ footRoll: 0, stanceFit: 0.5 }, { footRoll: 0, stanceFit: 0 });
      }
      for (const adjustment of options) {
        for (const op of job.operations)
          if (op.op === 'planWalk' || op.op === 'walk') Object.assign(op.rhythm, adjustment);
        if (staged) rmSync(staged, { force: true });
        data = run(studio, args, JSON.stringify(job));
        delete data.saved;
        verifyCoverage(data);
        record();
        if (data.ok) break;
      }
      if (attempts.length > 1) data.walkAttempts = attempts;
    }
    if (staged && data.ok) {
      if (data.checked !== 'clip' || !lastCheck(data)?.ok)
        throw Error('No complete clip check was returned.');
      // A job may target a sibling while preserving the user's active tab.
      const reopen = ['--in', staged];
      if (data.clipId) reopen.push('--clip', data.clipId);
      let verificationJob;
      if (autoEvent || v.replay === 'start') {
        reopen.push('-');
        verificationJob = JSON.stringify({
          operations: [{ op: 'gait' }, { op: 'audit' }],
        });
      } else if (lastCheck(data).physics || physicsEvent) reopen.push('--audit');
      const verified = run(studio, reopen, verificationJob);
      if (
        verified.checked !== 'clip' ||
        verified.clipId !== data.clipId ||
        verified.format !== data.format ||
        verified.end !== data.end ||
        verified.fps !== data.fps ||
        !lastCheck(verified) ||
        (lastCheck(data).physics && !lastCheck(verified).physics)
      )
        throw Error('The saved timeline did not match the selected clip.');
      verifyCoverage(verified);
      data.verification = verified;
      if (!verified.ok) data.ok = false;
    }
    if (v.character && !video && data.ok) {
      const fit = run({ ...studio, cli: studio.exporter }, [
        '--in',
        staged,
        '--clip',
        data.clipId,
        '--inspect',
        '--character',
        v.character,
      ]);
      if (!fit.ok) {
        data.ok = false;
        data.renderCheck = fit;
        data.reason = fit.reason ?? 'Character playback did not pass.';
      } else {
        if (
          fit.clipId !== data.clipId ||
          !fit.forces?.complete ||
          fit.verification?.samples !== fit.samples ||
          !checkedCharacter(fit.character, v.character, fit.samples)
        )
          throw Error('Character verification did not match the selected clip.');
        data.character = fit.character;
      }
    }
    if (video && data.ok) {
      const turning = data.results.some(
        (op) => op.drive?.turn || Math.abs(op.route?.turnDeg ?? 0) > 5,
      );
      const rendered = v.film
        ? film(studio, staged, data, movie, v, turning, needsLoads)
        : preview(studio, staged, data, movie, v, turning);
      if (rendered.rejected) {
        data.ok = false;
        data.renderCheck = rendered.rejected;
        data.reason = rendered.rejected.reason ?? 'The motion failed the playback check.';
      } else {
        const checked = lastCheck(data.verification)?.physics ?? lastCheck(data)?.physics;
        const expected = [
          ...(checked?.boxes?.flatMap((box) => (box.prop ? [box.prop] : [])) ?? []),
          ...(checked?.obstacleProps ?? []),
        ];
        for (const id of expected)
          if (!rendered.props?.includes(id))
            throw Error(
              'The preview is missing the scene object ' +
                id +
                '. Check visibility and use a supported prop.',
            );
        copyFileSync(movie, video, constants.COPYFILE_EXCL);
        data.video = { ...rendered, saved: video };
      }
    }
    if (output && data.ok) {
      copyFileSync(staged, output, constants.COPYFILE_EXCL);
      data.saved = output;
    }
    if (report) {
      try {
        writeFileSync(report, JSON.stringify(data), { flag: 'wx' });
      } catch (error) {
        if (data.saved)
          throw Error('Saved ' + data.saved + ' but could not write the report. ' + error.message);
        throw error;
      }
    }
    const summary = summarize(data);
    if (data.verification && !data.verification.ok) {
      const failed = summarize(data.verification);
      summary.failures = failed.failures;
      summary.problems = failed.problems;
      if (failed.physics) summary.physics = failed.physics;
    }
    console.log(
      JSON.stringify({
        ...summary,
        reason: data.reason ?? data.verification?.reason,
        reopened: data.verification?.ok,
        saved: data.saved,
        video: data.video,
        character: data.character,
        renderCheck: data.renderCheck,
        report,
      }),
    );
    if (!data.ok) process.exitCode = 1;
  } finally {
    if (staged) {
      if (movie) rmSync(movie, { force: true });
      rmSync(staged, { force: true });
      rmdirSync(temp);
    }
  }
}

try {
  main();
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 2;
}
