import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeProject } from '../shared/project-codec.mjs';
import { validateLibrary } from '../src/core/library';
import { freshRig } from '../src/rig/edits';
import { saveRig } from '../src/rig/rigProject';

function cli(args: string[], input?: unknown) {
  const result = spawnSync(process.execPath, ['scripts/pose-agent.mjs', ...args], {
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: 'utf8',
    timeout: 30000,
  });
  if (result.error) throw result.error;
  expect(result.stderr).toBe('');
  return { code: result.status, report: JSON.parse(result.stdout) };
}

it('runs the bundled skill from another folder and reopens a corrected take there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pose skill '));
  const root = process.cwd();
  const launcher = join(root, '.agents/skills/pose-studio/scripts/pose.mjs');
  const invoke = (...args: string[]) => {
    const result = spawnSync(process.execPath, [launcher, ...args], {
      cwd: dir,
      env: { ...process.env, POSE_STUDIO_ROOT: '' },
      encoding: 'utf8',
      timeout: 30000,
    });
    if (result.error) throw result.error;
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return JSON.parse(result.stdout);
  };
  const name = 'repaired step.pose';
  try {
    const paths = invoke('--where');
    expect(paths).toMatchObject({
      root,
      cli: join(root, 'scripts/pose-agent.mjs'),
      example: join(root, 'docs/agent/high-step.json'),
      supportedStep: join(root, '.agents/skills/pose-studio/references/supported-step.json'),
    });
    expect(invoke(paths.example, '--out', name)).toMatchObject({
      ok: true,
      checked: 'clip',
      reopened: true,
      saved: join(dir, name),
    });
  } finally {
    await unlink(join(dir, name)).catch(() => {});
    await rmdir(dir);
  }
}, 60000);

it('runs the documented workflow, reopens the native file, signals failures and never overwrites input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pose-agent-'));
  const path = join(dir, 'step.pose');
  try {
    const created = cli(['docs/agent/high-step.json', '--out', path]);
    expect(created).toMatchObject({ code: 0, report: { ok: true, checked: 'clip', saved: path } });
    const results = created.report.results;
    expect(results[1]).toMatchObject({ op: 'validate', ok: true, framesChecked: 1 });
    expect(results[3].errorMeters).toBeLessThan(0.0001);
    expect(results[6].failures).toMatchObject([
      { joint: 'elbow', side: 'right', frame: 12, rule: 'maxBend' },
      { joint: 'knee', side: 'left', frame: 12, rule: 'maxBend' },
      { joint: 'knee', bone: 'calf_l', side: 'left', frame: 12, rule: 'maxSplayDeg' },
    ]);
    expect(results[7].changes).toHaveLength(3);
    expect(results.at(-1)).toMatchObject({ ok: true, framesChecked: 25, bonesChecked: 89 });
    const bytes = await readFile(path);
    const workspace = validateLibrary(await decodeProject(bytes));
    expect(workspace.clips[0].project.name).toBe('High step');
    const reopened = cli(['-', '--in', path], {
      operations: [{ op: 'sample', bones: ['pelvis', 'foot_r'] }, { op: 'validate' }],
    });
    expect(reopened).toMatchObject({ code: 0, report: { ok: true, edited: false } });
    const frames = reopened.report.results[0].frames;
    expect(frames).toHaveLength(25);
    const distance = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
    expect(distance(frames[0].bones.pelvis.p, frames[24].bones.pelvis.p)).toBeLessThan(1e-5);
    for (const f of frames)
      expect(distance(f.bones.foot_r.p, frames[0].bones.foot_r.p)).toBeLessThan(1e-4);
    const failed = cli(['-', '--in', path], {
      operations: [{ op: 'key', frame: 6, bends: { elbow_l: 166 } }, { op: 'validate' }],
    });
    expect(failed).toMatchObject({ code: 1, report: { ok: false, checked: 'clip' } });
    const conflict = cli(['--in', path, '--out', path]);
    expect(conflict.code).toBe(2);
    expect(conflict.report.error).toMatch(/EEXIST/);
    expect(await readFile(path)).toEqual(bytes);
  } finally {
    await unlink(path).catch(() => {});
    await rmdir(dir);
  }
}, 60000);

it('dispatches a native rig without loading a body clip and validates the saved rig again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'poserig-agent-'));
  const source = join(dir, 'input.poserig'),
    target = join(dir, 'fixed.poserig');
  try {
    const doc = freshRig([
      { name: 'Base', parent: -1, position: [0, 0, 0] },
      { name: 'Knee.R', parent: 0, position: [0, -1, 0] },
      { name: 'Ankle.R', parent: 1, position: [0, -2, 0] },
    ]);
    doc.end = 4;
    const bytes = new Uint8Array(await saveRig(doc, null).arrayBuffer());
    await writeFile(source, bytes);
    const run = cli(['-', '--in', source, '--out', target], {
      operations: [{ op: 'key', frame: 2, positions: { 2: [0, 0, 0] } }, { op: 'fix' }],
    });
    expect(run).toMatchObject({
      code: 0,
      report: { format: 'poserig', ok: true, checked: 'clip' },
    });
    expect(run.report.results[1].before.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          joint: 'Knee.R',
          side: 'right',
          frame: 2,
          rule: 'maxBendDeg',
          measuredDeg: 180,
        }),
      ]),
    );
    expect(cli(['--in', target])).toMatchObject({
      code: 0,
      report: { ok: true, results: [{ framesChecked: 5, bonesChecked: 2 }] },
    });
    expect(new Uint8Array(await readFile(source))).toEqual(bytes);
  } finally {
    for (const path of [source, target]) await unlink(path).catch(() => {});
    await rmdir(dir);
  }
}, 60000);
