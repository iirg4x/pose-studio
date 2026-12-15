import { pose, type Project } from '../core/model';
import { checkedFixture, mountFixture, type Fixture } from './actionProps';
import { appendParts, boxes, portableProp, type AppendMesh } from './generatedMesh';
import {
  doorHeight,
  doorIds,
  doorMotion,
  edgeSign,
  leverArm,
  leverDepth,
  leverRadius,
  spindleInset,
  type Door,
} from './doorMotion';

function build(door: Door) {
  const sign = edgeSign(door.side);
  const w = door.widthM,
    h = doorHeight,
    handle = door.handleHeightM;
  const brass = ['Satin brass', 0xe4ae62, 0.73, 0.31] as const;
  function fixture(
    id: Fixture['id'],
    name: string,
    materials: Parameters<typeof boxes>[0],
    make: (box: ReturnType<typeof boxes>['box']) => void,
  ): Fixture {
    const { parts, box } = boxes(materials);
    make(box);
    const append: AppendMesh = (json, chunks, start, label) =>
      appendParts(json, chunks, start, label, materials, parts);
    return { id, name, append, model: portableProp(name, append) };
  }
  const jamb = fixture(
    doorIds.jamb,
    'DoorFrame',
    [['Ivory painted oak', 0xe5dcca, 0.01, 0.55], ['Reveal', 0x58483d, 0.08, 0.45], brass],
    (box) => {
      for (const a of [-1, 1]) {
        const x = sign * (w / 2 + a * (w / 2 + 0.048));
        box(0, [x, h / 2, 0], [0.082, h, 0.138], 0.004);
        for (const z of [-1, 1]) {
          box(0, [x, (h + 0.047) / 2, 0.071 * z], [0.091, h + 0.047, 0.019], 0.003);
          box(0, [x + sign * a * 0.024, (h + 0.05) / 2, 0.082 * z], [0.022, h + 0.05, 0.01], 0.003);
        }
        box(1, [x, 0.054, 0], [0.089, 0.108, 0.149], 0.003);
      }
      box(0, [(sign * w) / 2, h + 0.047, 0], [w + 0.188, 0.086, 0.161], 0.004);
      for (const z of [-1, 1])
        box(0, [(sign * w) / 2, h + 0.068, 0.082 * z], [w + 0.178, 0.024, 0.012], 0.002);
      for (const y of [0.23, h / 2, h - 0.23]) {
        box(2, [-sign * 0.007, y, 0.024], [0.024, 0.109, 0.025], 0.011, 3);
        for (const t of [-0.028, 0.028])
          box(1, [-sign * 0.007, y + t, 0.024], [0.025, 0.002, 0.026], 0.0007);
      }
      box(2, [sign * (w + 0.009), handle, 0], [0.006, 0.107, 0.05], 0.002);
    },
  );
  const panel = fixture(
    doorIds.panel,
    'DoorLeaf',
    [
      ['Deep teal enamel', 0x246164, 0.06, 0.41],
      ['Recessed panel', 0x224f54, 0.03, 0.5],
      ['Raised bead', 0x347374, 0.06, 0.39],
      brass,
      ['Dark lock barrel', 0x47352c, 0.36, 0.3],
    ],
    (box) => {
      const x = (sign * w) / 2;
      box(0, [x, h / 2 + 0.004, 0], [w - 0.014, h - 0.017, 0.037], 0.004, 2);
      for (const z of [-1, 1]) {
        for (const [y, height] of [
          [0.492, 0.672],
          [1.494, 0.862],
        ]) {
          const width = w - 0.286;
          box(1, [x, y, z * 0.019], [width, height, 0.0028], 0.0012);
          for (const n of [-1, 1]) {
            box(2, [x + (n * width) / 2, y, z * 0.022], [0.023, height + 0.023, 0.011], 0.003);
            box(2, [x, y + (n * height) / 2, z * 0.022], [width, 0.023, 0.011], 0.003);
            box(
              0,
              [x + n * (width / 2 - 0.028), y, z * 0.021],
              [0.01, height - 0.05, 0.007],
              0.002,
            );
            box(
              0,
              [x, y + n * (height / 2 - 0.028), z * 0.021],
              [width - 0.054, 0.01, 0.007],
              0.002,
            );
          }
        }
        const sx = sign * (w - spindleInset);
        box(3, [sx, handle - 0.042, z * 0.025], [0.072, 0.174, 0.015], 0.007, 2);
        box(4, [sx, handle - 0.086, z * 0.035], [0.016, 0.029, 0.008], 0.0035);
        box(3, [sx, handle, z * 0.041], [0.046, 0.046, 0.027], 0.013, 3);
      }
    },
  );
  const handleBar = fixture(
    doorIds.handle,
    'DoorLever',
    [brass, ['Brushed end', 0xaf7341, 0.71, 0.33]],
    (box) => {
      const radius = leverRadius;
      for (const z of [0, 2 * leverDepth]) {
        const axis = z === 0 ? 1 : -1;
        box(0, [sign * leverArm, 0, z + axis * 0.037], [0.031, 0.031, 0.091], 0.014, 4);
        box(0, [sign * 0.007, 0, z], [0.17, 2 * radius, 2 * radius], radius - 0.0004, 4);
        box(1, [-sign * 0.076, 0, z], [0.004, 2 * radius + 0.0003, 2 * radius + 0.0003], 0.0018, 2);
      }
    },
  );
  return [jamb, panel, handleBar];
}

let recent: { key: string; assets: Fixture[] } | undefined;
function doorAssets(door: Door) {
  const key = [door.side, door.widthM, door.handleHeightM].join(',');
  if (recent?.key !== key) recent = { key, assets: build(door) };
  return recent.assets;
}
export function doorProps(p: Project, q: Door) {
  return doorAssets(q).map((piece) => checkedFixture(p, piece));
}
export function mountDoor(p: Project, door: Door, grid: number) {
  const [jamb, panel, handle] = doorAssets(door);
  const law = doorMotion(door, p.fps);
  mountFixture(p, jamb, [{ frame: 0, ...pose([...door.hinge]) }]);
  const first = door.touch * grid,
    last = Math.min(Math.ceil(law.stopFrame * grid), p.end * grid);
  const frames = [0, ...Array.from({ length: last - first + 1 }, (_, i) => (i + first) / grid)];
  const samples = frames.map((frame) => ({ frame, ...law.sample(frame) }));
  mountFixture(
    p,
    panel,
    samples.map(({ frame, motion }) => ({ frame, ...pose([...door.hinge], motion.toArray()) })),
  );
  mountFixture(
    p,
    handle,
    samples.map(({ frame, center, lever }) => ({
      frame,
      ...pose(center.toArray(), lever.toArray()),
    })),
  );
}
