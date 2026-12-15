import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { runOperations } from '../src/agent/commands';
import { loadAgentRig } from '../src/agent/headless';
import { angularResponse, jointResponse, supportedPath } from '../src/agent/physics';
import { type Clip, type PoseSampler } from '../src/agent/poseSampler';
import { blankProject } from '../src/core/assets';
import { clone, sample } from '../src/core/model';

let sampler: PoseSampler;
beforeAll(async () => {
  const b = await readFile('public/assets/manny.glb');
  sampler = await loadAgentRig(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
});
function guide(): Clip {
  const p = blankProject(sampler.rig.restControls);
  p.end = 18;
  p.loop = { enabled: true, start: 0, end: 18 };
  const clip = { project: p, frame: 0, drafts: {} };
  const answer = runOperations(clip, sampler, [
    {
      op: 'key',
      frame: 0,
      controls: { hips: { p: [0, 0, 0] }, upperarm_l: { rotationDeg: [0, 0, 0] } },
    },
    {
      op: 'key',
      frame: 6,
      controls: { hips: { p: [0.04, 0, -0.05] }, upperarm_l: { rotationDeg: [0, 0, 33] } },
    },
    {
      op: 'key',
      frame: 12,
      controls: { hips: { p: [-0.02, 0, -0.009] }, upperarm_l: { rotationDeg: [0, 0, 9] } },
    },
    {
      op: 'key',
      frame: 18,
      controls: { hips: { p: [0, 0, 0] }, upperarm_l: { rotationDeg: [0, 0, 0] } },
    },
  ]);
  return { ...clip, project: answer.project };
}
describe('physical secondary motion', () => {
  it('reproduces a continuous linear drive at different sampling rates', () => {
    const simulate = (rate: number) =>
      jointResponse(
        Array.from({ length: rate + 1 }, (_, i) => i / rate),
        rate,
        4.2,
        0.71,
      );
    const a = simulate(24),
      b = simulate(60);
    for (let i = 0; i <= 12; i++) expect(a[2 * i]).toBeCloseTo(b[5 * i], 9);
    expect(a[1]).toBeGreaterThan(0);
    expect(a[1]).toBeLessThan(1 / 24);
  });
  it('solves periodic velocity as well as displacement independently of the seam', () => {
    const x = [-1, -0.5, 1, 1.5, 0.1, 0, -0.8];
    const rotate = (v: number[]) => [...v.slice(3), ...v.slice(0, 3)];
    const run = (v: number[]) => jointResponse(v, 60, 2, 0.46, true);
    const at = rotate(run(x));
    run(rotate(x)).forEach((v, i) => expect(v).toBeCloseTo(at[i], 10));
    expect(jointResponse([3, 3, 3], 30, 5, 0.65, true)).toEqual(
      [3, 3, 3].map(() => expect.closeTo(3, 9)),
    );
  });
  it('keys independent shoulders and the whole spine without moving either foot or changing a source key', () => {
    const clip = guide(),
      before = clone(clip);
    const result = runOperations(clip, sampler, [{ op: 'balance' }]);
    expect(clip).toEqual(before);
    expect(result.checked).toBe('clip');
    expect(result.results[0]).toMatchObject({
      periodic: true,
      framesChecked: 19,
      bonesChecked: 89,
    });
    const a = result.project.tracks;
    for (const id of [
      'shoulder_l',
      'shoulder_r',
      'spine_01',
      'spine_02',
      'chest',
      'spine_04',
      'spine_05',
      'neck_01',
      'neck_02',
    ] as const) {
      const r = (at: number) => new Quaternion(...sample(a[id], at).q);
      expect(r(0).angleTo(r(18))).toBeLessThan(1e-6);
      expect(r(0).angleTo(r(6))).toBeGreaterThan(0.0001);
    }
    for (const id of ['hips', 'root', 'hand_r', 'hand_l', 'foot_l', 'foot_r'] as const)
      expect(a[id]).toEqual(clip.project.tracks[id]);
    for (let i = 0; i <= 18; i++) {
      sampler.solve(clip, i);
      const left = sampler.rig.position('foot_l'),
        right = sampler.rig.position('foot_r');
      sampler.solve({ ...clip, project: result.project }, i);
      expect(left.distanceTo(sampler.rig.position('foot_l'))).toBeLessThan(1e-8);
      expect(right.distanceTo(sampler.rig.position('foot_r'))).toBeLessThan(1e-8);
    }
  });
  it('is independent of the world position and heading of a stationary base', () => {
    const original = guide();
    const turned = runOperations(original, sampler, [
      { op: 'key', frame: 0, controls: { root: { p: [3, 0, -4], rotationDeg: [0, 90, 0] } } },
    ]);
    const solve = (source: Clip) =>
      runOperations(source, sampler, [{ op: 'balance' }]).project.tracks;
    const first = solve(original),
      second = solve({ ...original, project: turned.project });
    for (const id of ['chest', 'shoulder_l', 'shoulder_r'] as const) {
      const v = (tracks: typeof first) =>
        new Vector3(0.3, 0.4, -0.5).applyQuaternion(new Quaternion(...sample(tracks[id], 6).q));
      expect(v(first).distanceTo(v(second))).toBeLessThan(0.000001);
    }
  });
  it('rejects locked edits, unbound props, invalid amounts and partial loops atomically', () => {
    const clip = guide();
    for (const options of [
      { strength: NaN },
      { strength: -1 },
      { carry: { control: 'rifle', side: 'l' } },
      { carry: null },
    ]) {
      expect(() => runOperations(clip, sampler, [{ op: 'balance', ...options }])).toThrow();
    }
    clip.project.loop!.start = 1;
    expect(() => runOperations(clip, sampler, [{ op: 'balance' }])).toThrow(/loop/);
    clip.project.loop!.start = 0;
    clip.project.tracks.shoulder_l.keyLock = true;
    const copy = clone(clip);
    expect(() => runOperations(clip, sampler, [{ op: 'balance' }])).toThrow(/locked/i);
    expect(clip).toEqual(copy);
  });
});

describe('weight transfer and angular momentum', () => {
  it('carries inertia through a reversal and approaches the stop with decaying speed', () => {
    const aim = (n: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), n);
    const v = Array.from({ length: 62 }, (_, i) => aim(i < 5 ? 0 : 1));
    const a = angularResponse(v, 30, 3.7, 0.62, 0.38);
    expect(a[4].angleTo(aim(0))).toBeLessThan(1e-6);
    expect(a[5].angleTo(aim(0))).toBeLessThan(a[6].angleTo(aim(0)));
    expect(a[6].angleTo(a[7])).toBeGreaterThan(a[17].angleTo(a[18]));
    expect(Math.max(...a.map((q) => q.angleTo(aim(0))))).toBeGreaterThan(1.01);
    expect(a.at(-1)!.angleTo(aim(1))).toBeLessThan(1e-6);
    const first = angularResponse(v, 30, 3.7, 0.62, 0.38, true);
    const reverse = v.map((q, i) => (i % 2 ? q : new Quaternion(-q.x, -q.y, -q.z, -q.w)));
    angularResponse(reverse, 30, 3.7, 0.62, 0.38, true).forEach((q, i) =>
      expect(q.angleTo(first[i])).toBeLessThan(1e-6),
    );
  });
  it('respects both grounded boundaries and a force-free flight', () => {
    const cop = [0.18, 0.18, 0.18, 99, 99, 99, -0.18, -0.18, -0.18],
      weight = [1, 1, 1, 0, 0, 0, 1, 1, 1];
    for (const loop of [false, true]) {
      const v = supportedPath(cop, weight, 30, 0.85, loop);
      for (let i = 0; i < v.length; i++) {
        const acc =
          ((v[i - 1] ?? (loop ? v.at(-1)! : v[i])) -
            2 * v[i] +
            (v[i + 1] ?? (loop ? v[0] : v[i]))) *
          900;
        expect(acc).toBeCloseTo(((v[i] - cop[i]) * weight[i] * 9.81) / 0.85, 8);
      }
      expect(v[0]).toBeGreaterThan(v.at(-1)!);
    }
  });
  it('transfers load by rolling the pelvis, counter-rotates above it and keeps both IK feet fixed', () => {
    const c = guide();
    // Matching preserves the endpoints. The example uses the tool's regular limb-mode command.
    const modes = runOperations(c, sampler, [
      { op: 'mode', frame: 0, limb: 'leg_l', mode: 'ik' },
      { op: 'mode', frame: 0, limb: 'leg_r', mode: 'ik' },
    ]);
    const p = modes.project;
    const clip = { ...c, project: p };
    const support = [
      { frame: 0, left: 1, right: 0 },
      { frame: 9, left: 0, right: 1 },
      { frame: 18, left: 1, right: 0 },
    ];
    const output = runOperations(clip, sampler, [{ op: 'balance', support }]);
    const result = { ...clip, project: output.project };
    expect(output.checked).toBe('clip');
    expect(output.project.tracks.foot_l).toEqual(p.tracks.foot_l);
    const orientations = (k: 'hips' | 'chest', i: number) =>
      new Quaternion(...sample(result.project.tracks[k], i).q);
    const hip = (i: number) => orientations('hips', i);
    expect(hip(0).angleTo(hip(9))).toBeGreaterThan(0.1);
    expect(hip(0).angleTo(hip(18))).toBeLessThan(1e-6);
    expect(orientations('chest', 0).angleTo(orientations('chest', 9))).toBeGreaterThan(0.005);
    for (let f = 0; f <= 18; f++) {
      sampler.solve(clip, f);
      const l = sampler.rig.position('foot_l'),
        r = sampler.rig.position('foot_r');
      sampler.solve(result, f);
      expect(l.distanceTo(sampler.rig.position('foot_l'))).toBeLessThan(0.0001);
      expect(r.distanceTo(sampler.rig.position('foot_r'))).toBeLessThan(0.0001);
    }
    for (const wrong of [
      support.slice(1),
      [support[0], support[1], support[1]],
      [{ ...support[0], right: -0.01 }, support[2]],
    ]) {
      expect(() => runOperations(clip, sampler, [{ op: 'balance', support: wrong }])).toThrow(
        /support/,
      );
    }
  });
});

describe('pressure-guided running', () => {
  const support = [
    { frame: 0, left: 1, right: 0 },
    { frame: 4, left: 1, right: 0 },
    { frame: 5, left: 0, right: 0 },
    { frame: 8, left: 0, right: 0 },
    { frame: 9, left: 0, right: 1 },
    { frame: 13, left: 0, right: 1 },
    { frame: 14, left: 0, right: 0 },
    { frame: 17, left: 0, right: 0 },
    { frame: 18, left: 1, right: 0 },
  ];
  const foot: [number, number, number][] = [
    [-0.05, -0.1, -0.09],
    [0.05, -0.1, -0.09],
    [-0.05, -0.1, 0.14],
    [0.05, -0.1, 0.14],
  ];
  function setup() {
    const c = guide();
    const m = runOperations(c, sampler, [
      { op: 'mode', frame: 0, limb: 'leg_l', mode: 'ik' },
      { op: 'mode', frame: 0, limb: 'leg_r', mode: 'ik' },
    ]);
    const clip = { ...c, project: m.project };
    const l = sample(m.project.tracks.foot_l, 0).p;
    const r = sample(m.project.tracks.foot_r, 0).p;
    const up = runOperations(clip, sampler, [
      {
        op: 'key',
        frame: 0,
        controls: { foot_l: { p: l }, foot_r: { p: [r[0], r[1] + 0.19, r[2] - 0.18] } },
      },
      { op: 'key', frame: 4, controls: { foot_l: { p: l } } },
      {
        op: 'key',
        frame: 9,
        controls: { foot_l: { p: [l[0], l[1] + 0.19, l[2] - 0.18] }, foot_r: { p: r } },
      },
      { op: 'key', frame: 13, controls: { foot_r: { p: r } } },
      {
        op: 'key',
        frame: 18,
        controls: { foot_l: { p: l }, foot_r: { p: [r[0], r[1] + 0.19, r[2] - 0.18] } },
      },
    ]);
    return { ...clip, project: up.project };
  }
  it('brings the boot out, points the toe, updates the pole and preserves ordinary support without a hull', () => {
    const clip = setup(),
      before = clone(clip);
    const result = runOperations(clip, sampler, [{ op: 'balance', gait: 'run', support }]);
    const a = result.project.tracks,
      b = before.project.tracks;
    expect(clip).toEqual(before);
    for (let f = 0; f <= 4; f++)
      expect(sample(a.foot_l, f).p).toEqual(sample(b.foot_l, f).p.map((v) => expect.closeTo(v, 6)));
    expect(sample(a.foot_l, 10).p[0]).toBeGreaterThan(sample(b.foot_l, 10).p[0] + 0.015);
    expect(sample(a.foot_r, 0).p[0]).toBeLessThan(sample(b.foot_r, 0).p[0] - 0.015);
    expect(
      new Quaternion(...sample(a.foot_l, 10).q).angleTo(new Quaternion(...sample(a.foot_l, 0).q)),
    ).toBeGreaterThan(0.8);
    expect(a.knee_l).not.toEqual(b.knee_l);
    for (const key of ['foot_l', 'foot_r', 'knee_l', 'knee_r'] as const) {
      expect(sample(a[key], 18).p).toEqual(sample(a[key], 0).p.map((v) => expect.closeTo(v, 5)));
    }
  });
  it('preserves a reachable authored hip cycle through both pressure passes and still solves the limbs', () => {
    const clip = setup();
    const frames = [0, 4, 9, 13, 18];
    const keyed = runOperations(
      clip,
      sampler,
      frames.map((frame) => {
        const phase = Math.sin((Math.PI * frame) / 9);
        return {
          op: 'key' as const,
          frame,
          controls: {
            hips: {
              p: [0.009 * phase, 0, -0.09] as [number, number, number],
              rotationDeg: [phase * 2, phase, 0] as [number, number, number],
            },
          },
        };
      }),
    );
    const before = keyed.project.tracks;
    const result = runOperations({ ...clip, project: keyed.project }, sampler, [
      { op: 'balance', gait: 'run', runHips: 'authored', support },
    ]);
    const after = result.project.tracks;
    for (let f = 0; f <= 18; f++) {
      const original = sample(before.hips, f);
      const baked = sample(after.hips, f);
      expect(baked.p).toEqual(original.p.map((v) => expect.closeTo(v, 6)));
      expect(new Quaternion(...baked.q).angleTo(new Quaternion(...original.q))).toBeLessThan(1e-6);
    }
    expect(after.foot_l).not.toEqual(before.foot_l);
    expect(after.knee_l).not.toEqual(before.knee_l);
    expect(after.shoulder_r).not.toEqual(before.shoulder_r);
    expect(after.chest).not.toEqual(before.chest);
    expect(() =>
      runOperations(clip, sampler, [{ op: 'balance', runHips: 'authored', support }]),
    ).toThrow(/runHips/);
  });
  it('pivots around the heel and toe without changing the contact plane', async () => {
    const { rocker } = await import('../src/agent/gait');
    const vertices = foot.map((v) => new Vector3(...v));
    for (let i = -12; i <= 26; i++) {
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (i * Math.PI) / 180);
      const offset = rocker(rotation, new Quaternion(), vertices);
      const moved = vertices.map((p) => p.clone().applyQuaternion(rotation).add(offset));
      const pin = i <= 0 ? 0 : 2;
      expect(moved[pin].distanceTo(vertices[pin])).toBeLessThan(1e-8);
      expect(Math.min(...moved.map((p) => p.y))).toBeCloseTo(-0.1, 8);
    }
  });
  it('accepts real footprint inputs, rejects malformed contacts and honors locks', () => {
    const clip = setup();
    const soles = { l: foot, r: foot };
    const solve = () =>
      runOperations(clip, sampler, [{ op: 'balance', gait: 'run', soles, support }]);
    const t = solve().project.tracks.foot_l;
    expect(
      new Quaternion(...sample(t, 0).q).angleTo(new Quaternion(...sample(t, 4).q)),
    ).toBeGreaterThan(0.4);
    expect(() => runOperations(clip, sampler, [{ op: 'balance', gait: 'run' }])).toThrow(/support/);
    expect(() =>
      runOperations(clip, sampler, [
        { op: 'balance', gait: 'run', soles: { l: [], r: foot }, support },
      ]),
    ).toThrow(/soles/);
    expect(() =>
      runOperations(clip, sampler, [
        { op: 'balance', gait: 'run', support: support.map((k) => ({ ...k, left: 1 })) },
      ]),
    ).toThrow(/swing/);
    clip.project.tracks.knee_l.keyLock = true;
    expect(solve).toThrow(/locked/i);
  });
});
