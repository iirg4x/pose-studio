import * as T from 'three';
import { reviewActor, type FittedReview } from './reviewActor';
import { decodeProject } from '../../shared/project-codec.mjs';
import { validateLibrary } from '../core/library';
import { installPoseResolvers } from '../scene/poseResolvers';
import { MannyRig } from '../scene/rig';
import { fullSkinLoader } from '../scene/skinInfluences';
import { Observer, sampleShoes } from './motionObservations';
import { measureShoe } from './contactGeometry';
import { validateMotion } from './validation';
import { reviewSample, reviewTimeline, trackValue, type ReviewTiming } from './reviewTimeline';
import { physicalSettings } from './physicalModel';
import { PoseSampler } from './poseSampler';
import { demand } from './motionAudit';
import { matrix } from '../core/model';
import { sceneProps } from './sceneProps';
import { propPlacement } from './payloadBox';

type View = 'front' | 'side' | 'profile' | 'threeQuarter' | 'backQuarter' | 'rear' | 'overhead';
interface Options extends ReviewTiming {
  character?: FittedReview;
  clip?: string;
  focus?: 'body' | 'feet' | 'upper' | 'press' | 'handle';
  views: View[];
  overlay: boolean;
  track?: boolean;
  width: number;
  height: number;
}
const dirs: Record<View, [number, number, number]> = {
  front: [0, 0.042, 1],
  side: [-1, 0.055, 0],
  profile: [-1, Math.tan(Math.PI / 180), 0],
  threeQuarter: [-0.75, 0.2, 1],
  rear: [0, 0.07, -1],
  backQuarter: [-1, 0.26, -0.79],
  overhead: [0, 1, 0],
};
const label: Record<View, string> = {
  front: 'Front',
  side: 'Side',
  profile: 'Profile',
  threeQuarter: 'Three-quarter',
  rear: 'Rear',
  backQuarter: 'Rear three-quarter',
  overhead: 'Overhead',
};
const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

export async function setup(options: Options) {
  const { clip: id, views, overlay, sheet, width, height } = options;
  const data = await decodeProject(new Uint8Array(await (await fetch('/clip.pose')).arrayBuffer()));
  const library = validateLibrary(data);
  const clip = library.clips.find((c) => c.id === (id ?? library.activeId));
  if (!clip) throw Error('Unknown clip.');
  const p = clip.project;
  if (p.editing !== 'body') throw Error('This camera review needs a full-body clip.');
  const focus = options.focus ?? 'body';
  const periodic = !!p.loop?.enabled && p.loop.start === 0 && p.loop.end === p.end && p.end >= 2;
  const { frames, extended } = reviewTimeline(options, p.end, p.fps, periodic);
  const fitted = options.character
    ? reviewActor(await fullSkinLoader().loadAsync('/fitted.glb'), options.character, p.end, p.fps)
    : undefined;
  const { scene: author } = await fullSkinLoader().loadAsync('/manny.glb');
  installPoseResolvers(author);
  const character = fitted?.scene ?? author;
  const rig = new MannyRig(author),
    sampler = new PoseSampler(rig);
  const cfg = physicalSettings(sampler, clip, p.physicalModel ?? {});
  if (extended && !fitted) {
    const result = validateMotion(sampler, clip);
    if (!result.ok || !result.physics?.loopTravel || !result.physics.coverage.complete)
      throw Error(
        'Repeat playback needs a passing full-clip physics audit, including the seam and force coverage.',
      );
  }
  const pads = cfg.loads.filter((l) => l.spring);
  const pad = focus === 'press' ? pads[0] : undefined;
  if (focus === 'press' && pads.length !== 1)
    throw Error('Select a clip with a single spring panel for a press close-up.');
  const door = cfg.door;
  const grip = focus === 'handle' ? door : undefined;
  if (focus === 'handle' && !grip) throw Error('Choose a door take for a lever close-up.');
  const detailSide = grip?.side ?? pad?.body.at(-1);
  const shoes = focus === 'feet' && !fitted ? sampleShoes(sampler, clip, cfg) : undefined;
  const props = await Promise.all(
    sceneProps(p).map(async ({ id, asset, model, fixed }) => {
      const { scene: group } = await fullSkinLoader().parseAsync(model.bytes.slice().buffer, '');
      group.traverse((o) => {
        if (o instanceof T.Mesh) {
          o.castShadow = true;
          o.receiveShadow = true;
          o.frustumCulled = false;
        }
      });
      const box = new T.Box3().setFromObject(group);
      const corners = Array.from(
        { length: 8 },
        (_, i) =>
          new T.Vector3(
            i & 1 ? box.max.x : box.min.x,
            i & 2 ? box.max.y : box.min.y,
            i & 4 ? box.max.z : box.min.z,
          ),
      );
      return { id, group, corners, fixed, placement: propPlacement(asset) };
    }),
  );
  if (grip) {
    const jamb = props.find((o) => o.id === 'prop:door_frame');
    if (jamb) jamb.group.visible = false;
  }
  const position = (slot: 'root' | 'pelvis') =>
    fitted ? fitted.position(slot) : rig.position(slot);
  const poseFrame = (f: number) => {
    if (fitted) return fitted.seek(f);
    const values = sampler.solve(clip, f);
    for (const prop of props) {
      const node = prop.group;
      matrix(values[prop.id])
        .multiply(prop.placement)
        .decompose(node.position, node.quaternion, node.scale);
      node.updateMatrixWorld(true);
    }
  };
  const observer = new Observer(sampler, clip, cfg);
  const gridStep = cfg.substeps;
  const rows =
    overlay && !fitted
      ? Array.from({ length: p.end * gridStep + 1 }, (_, i) => observer.read(i / gridStep, false))
      : [];
  const displacement = new T.Vector3();
  if (extended) {
    poseFrame(0);
    const origin = position('root');
    poseFrame(p.end);
    displacement.copy(position('root')).sub(origin);
  }
  // Keep lateral weight transfer visible when following a bend. The
  // overhead camera stays in world space for contact inspection.
  const bounds = new T.Box3(),
    worldBounds = new T.Box3();
  const roots: T.Vector3[] = [];
  const route =
    options.track && !detailSide
      ? Array.from({ length: p.end + 1 }, (_, f) => {
          if (rows.length) {
            roots.push(rows[f * gridStep].root);
            return rows[f * gridStep].pelvis;
          }
          poseFrame(f);
          roots.push(position('root'));
          return position('pelvis');
        })
      : [];
  const axis = route.length ? route[p.end].clone().sub(route[0]).setY(0) : new T.Vector3();
  if (axis.length() < 0.1) axis.setScalar(0);
  else axis.normalize();
  const radiusFrames = Math.max(1, Math.round(0.34 * p.fps));
  const weights = Array.from(
    { length: 2 * radiusFrames + 1 },
    (_, i) => 1 + Math.cos((Math.PI * (i - radiusFrames)) / (radiusFrames + 1)),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  const motion = route.map((r) => r.dot(axis));
  const transverse = new T.Vector3(axis.z, 0, -axis.x);
  const ascent = cfg.staircase ? roots.map((r) => r.y) : [];
  const bends = roots.map((r) => r.dot(transverse));
  const dolly = bends.length && Math.max(...bends) - Math.min(...bends) > 0.15;
  const offsetAt = (f: number) => {
    if (!motion.length) return new T.Vector3();
    const window = (values: number[], direction: T.Vector3) => {
      const travel = extended ? direction.dot(displacement) : undefined;
      return (
        weights.reduce(
          (sum, w, i) => sum + w * trackValue(values, f + i - radiusFrames, travel),
          0,
        ) /
          total -
        values[0]
      );
    };
    return axis
      .clone()
      .multiplyScalar(window(motion, axis))
      .addScaledVector(transverse, dolly ? window(bends, transverse) : 0)
      .setY(ascent.length ? window(ascent, new T.Vector3(0, 1, 0)) : 0);
  };
  const samples = frames.map((time) => {
    const { frame, lap } = reviewSample(time, p.end);
    const shift = displacement.clone().multiplyScalar(lap);
    return { time, frame, lap, shift, offset: offsetAt(time) };
  });
  const laps = [...new Set(samples.map((q) => q.lap))];
  const projections = views.map((view) => {
    const dir = new T.Vector3(...dirs[view]).normalize();
    if (door && view !== 'overhead') {
      if (view === 'backQuarter') dir.set(grip ? -0.95 : -0.56, grip ? 1.52 : 0.36, -1).normalize();
      if (grip && view === 'side') dir.set(-1, 0.51, -0.44).normalize();
      if (door.side === 'l') dir.x = -dir.x;
    }
    if (pad && view !== 'overhead') {
      if (view === 'threeQuarter') dir.set(-0.82, 0.28, -0.68).normalize();
      if (pad.body.endsWith('_l')) dir.x = -dir.x;
      dir.applyAxisAngle(new T.Vector3(0, 1, 0), Math.atan2(-pad.forceN[0], -pad.forceN[2]));
    }
    const right = (view === 'overhead' ? new T.Vector3(0, 0, 1) : new T.Vector3(0, 1, 0))
      .cross(dir)
      .normalize();
    const up = dir.clone().cross(right).normalize();
    const region = new T.Box2();
    const point = (v: T.Vector3) => region.expandByPoint(new T.Vector2(v.dot(right), v.dot(up)));
    return { view, dir, right, up, region, point };
  });
  for (const { frame, shift, offset } of samples) {
    poseFrame(frame);
    const include = (point: T.Vector3, name?: string) => {
      const world = point.add(shift);
      worldBounds.expandByPoint(world);
      const moving = world.clone().sub(offset);
      bounds.expandByPoint(moving);
      for (const proj of projections) {
        const v = proj.view === 'overhead' ? world : moving;
        proj.point(v);
        if (!fitted && name === 'head') proj.point(v.clone().setY(v.y + 0.19));
        if (!cfg.staircase && (name === 'foot_l' || name === 'foot_r'))
          proj.point(v.clone().setY(cfg.floorY));
      }
    };
    if (pad) {
      const cap = props.find((o) => o.id === pad.spring!.cap)!;
      for (const c of cap.corners) include(c.clone().applyMatrix4(cap.group.matrixWorld));
    }
    if (grip) {
      const handle = props.find((o) => o.id === 'prop:door_lever')!;
      for (const x of [-0.095, 0.095])
        include(new T.Vector3(x, 0, 0).applyMatrix4(handle.group.matrixWorld));
    }
    if (focus === 'body')
      for (const { group, corners, fixed } of props) {
        if (fixed && options.track) continue;
        for (const c of corners) include(c.clone().applyMatrix4(group.matrixWorld));
      }
    fitted?.bounds(focus, include);
    for (const [name, bone] of fitted?.bones ?? rig.bones) {
      if (
        name === 'root' ||
        name.startsWith('ik_') ||
        name === 'interaction' ||
        name === 'center_of_mass'
      )
        continue;
      const leg = /^(calf|thigh|ball|foot)_/.test(name);
      if (focus === 'feet' && !/^(calf|foot|ball)_[lr]$/.test(name)) continue;
      if (focus === 'upper' && leg) continue;
      if (
        detailSide &&
        (!/^(hand|index|thumb|middle|ring|pinky)_/.test(name) || name.at(-1) !== detailSide)
      )
        continue;
      include(bone.getWorldPosition(new T.Vector3()), name);
    }
    if (shoes)
      for (const side of ['l', 'r'] as const) {
        const foot = measureShoe(rig, side, shoes[side], cfg.floorY);
        include(foot.heel);
        include(foot.toe);
      }
  }
  bounds.max.y += focus === 'feet' || detailSide ? 0.07 : 0.19;
  bounds.min.y =
    focus === 'upper' || detailSide
      ? bounds.min.y - 0.06
      : Math.min(cfg.floorY, bounds.min.y - 0.055);
  const center = bounds.getCenter(new T.Vector3()),
    size = bounds.getSize(new T.Vector3());
  const scene = new T.Scene();
  character.traverse((o) => {
    if (o instanceof T.Mesh) {
      o.frustumCulled = false;
      o.castShadow = true;
      o.receiveShadow = true;
      if (fitted) {
        for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
          if (mat instanceof T.MeshPhysicalMaterial) mat.specularIntensity = 0.36;
          if (mat instanceof T.MeshStandardMaterial) mat.roughness = 0.62;
        }
        return;
      }
      const m = new T.MeshStandardMaterial({ color: 0xc3ced9, metalness: 0.14, roughness: 0.56 });
      o.material = m;
    }
  });
  scene.add(character);
  for (const prop of props) scene.add(prop.group);
  const hemi = new T.HemisphereLight(0xd8e9ff, 0xa6b4c4, 1.6);
  const key = new T.DirectionalLight(0xffeddb, 2.9);
  key.position.copy(center).add(new T.Vector3(-3.6, 5.7, 3.1));
  key.target.position.copy(center);
  key.castShadow = true;
  const radius = Math.max(2.2, 0.65 * size.length());
  Object.assign(key.shadow.camera, {
    left: -radius,
    right: radius,
    bottom: -radius,
    top: radius,
    near: 0.1,
    far: 30,
  });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.007;
  key.shadow.bias = -0.0003;
  const rim = new T.DirectionalLight(0x9edcfe, 3.4);
  rim.position.set(2, 2, -4);
  scene.add(hemi, key, key.target, rim);
  if (fitted) {
    const fill = new T.DirectionalLight(0xfaeede, 2.3);
    fill.position.set(1.3, 1.1, 3.6);
    const edge = new T.DirectionalLight(0xb1d9ff, 3.4);
    edge.position.set(1.3, 2.6, -2.7);
    hemi.intensity = 3.5;
    scene.add(fill, edge);
  }
  const stageCenter = worldBounds.getCenter(new T.Vector3());
  const extent = Math.max(20, Math.ceil(worldBounds.getSize(new T.Vector3()).length() + 8));
  const plane = new T.Mesh(
    new T.PlaneGeometry(Math.max(200, extent), Math.max(200, extent)),
    new T.ShadowMaterial({ opacity: 0.45 }),
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(stageCenter.x, cfg.floorY, stageCenter.z);
  plane.receiveShadow = true;
  scene.add(plane);
  const grid = new T.GridHelper(extent, Math.min(4000, extent * 4), 0x5e8193, 0x567082);
  const fadeCenter = new T.Vector2(center.x, center.z);
  grid.position.set(Math.round(stageCenter.x), cfg.floorY - 0.0002, Math.round(stageCenter.z));
  grid.material.transparent = true;
  grid.material.opacity = 0.21;
  grid.material.onBeforeCompile = (shader) => {
    shader.uniforms.centerXZ = { value: fadeCenter };
    shader.uniforms.fadeRadius = { value: Math.max(2.8, size.length() + 0.6) };
    shader.vertexShader =
      'varying vec2 worldXZ;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nworldXZ=(modelMatrix*vec4(position,1.)).xz;',
      );
    shader.fragmentShader =
      'varying vec2 worldXZ; uniform vec2 centerXZ; uniform float fadeRadius;\n' +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        'diffuseColor.a*=1.-smoothstep(fadeRadius*.34,fadeRadius,distance(worldXZ,centerXZ));\n#include <opaque_fragment>',
      );
  };
  scene.add(grid);
  const planeHome = plane.position.clone(),
    gridHome = grid.position.clone();

  const renderer = new T.WebGLRenderer({
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  if (fitted) renderer.toneMappingExposure = 2.15;
  const w = sheet ? width : Math.floor(width / views.length),
    h = height;
  renderer.setSize(w, h, false);
  const cameras = projections.map(({ view, dir, right, up, region }) => {
    const dims = region.getSize(new T.Vector2()),
      mid = region.getCenter(new T.Vector2());
    const home = view === 'overhead' ? stageCenter : center;
    const aim = home
      .clone()
      .addScaledVector(right, mid.x - home.dot(right))
      .addScaledVector(up, mid.y - home.dot(up));
    const span =
      view === 'overhead'
        ? Math.max(1.65, dims.y * 1.16 + 0.55, ((dims.x * 1.16 + 0.55) * h) / w)
        : detailSide
          ? Math.max(0.23, dims.y * 1.1 + 0.11, ((dims.x + 0.12) * h) / w)
          : focus === 'feet'
            ? Math.max(0.83, 1.19 * dims.y + 0.14, ((dims.x + 0.21) * h) / w)
            : Math.max(1.18 * dims.y + 0.06, ((dims.x + 0.38) * h) / w);
    const dx = (span * w) / h / 2,
      dy = span / 2;
    const distance = 8 + radius;
    const cam = new T.OrthographicCamera(-dx, dx, dy, -dy, 0.01, Math.max(100, 2 * distance + 10));
    cam.position.copy(aim).addScaledVector(dir, distance);
    if (view === 'overhead') cam.up.set(0, 0, 1);
    cam.lookAt(aim);
    cam.updateMatrixWorld();
    return cam;
  });
  const cameraHomes = cameras.map((c) => c.position.clone()),
    lightHome = key.position.clone();
  const out = canvas(sheet ? w * frames.length : width, sheet ? h * views.length : h);
  const context = out.getContext('2d')!;
  const paint = (sample: (typeof samples)[number], col: number) => {
    const { frame: f, shift, lap, time } = sample;
    poseFrame(f);
    const index = Math.round(f * gridStep);
    const onGrid = Math.abs(f * gridStep - index) < 1e-7;
    const marks = overlay && fitted ? fitted.contactMarks(cfg.floorY) : [];
    const row = overlay && !fitted ? (onGrid ? rows[index] : observer.read(f, false)) : undefined;
    const response =
      row && onGrid
        ? demand(
            rows,
            index,
            p.fps * gridStep,
            cfg,
            periodic,
            cfg.dynamicsStep === 'sample' ? 1 : gridStep,
          )
        : null;
    // Solve the original rig in its own world. Translate the stage,
    // lights and cameras in the opposite direction on each lap, so
    // skin, attached props and contact markers keep the same origin.
    const offset = sample.offset.clone().sub(shift);
    plane.position.copy(planeHome).sub(shift);
    grid.position.copy(gridHome).sub(shift);
    key.position.copy(lightHome).add(offset);
    key.target.position.copy(center).add(offset);
    fadeCenter.set(center.x + offset.x, center.z + offset.z);
    for (let j = 0; j < views.length; j++) {
      const camera = cameras[j],
        view = views[j];
      camera.position.copy(cameraHomes[j]);
      if (view !== 'overhead') camera.position.add(offset);
      else camera.position.sub(shift);
      camera.updateMatrixWorld();
      const x = sheet ? col * w : j * w,
        y = sheet ? j * h : 0;
      context.save();
      context.translate(x, y);
      context.beginPath();
      context.rect(0, 0, w, h);
      context.clip();
      const grad = context.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#101c28');
      grad.addColorStop(0.65, '#243747');
      grad.addColorStop(1, '#192b39');
      context.fillStyle = grad;
      context.fillRect(0, 0, w, h);
      renderer.render(scene, camera);
      context.drawImage(renderer.domElement, 0, 0);
      const screen = (v: T.Vector3, pass = lap) => {
        const n = v
          .clone()
          .addScaledVector(displacement, pass - lap)
          .project(camera);
        return [((1 + n.x) * w) / 2, ((1 - n.y) * h) / 2] as const;
      };
      const dot = (v: T.Vector3, color: string, r = 4) => {
        context.beginPath();
        context.arc(...screen(v), r, 0, Math.PI * 2);
        context.fillStyle = color;
        context.fill();
        context.strokeStyle = '#0e2635';
        context.lineWidth = 1;
        context.stroke();
      };
      for (const mark of marks) dot(mark.point, mark.side === 'l' ? '#78cfff' : '#ffa775', 2.5);
      if (row) {
        if (view === 'overhead') {
          context.save();
          context.setLineDash([5, 5]);
          context.strokeStyle = 'rgba(255,255,255,0.46)';
          context.lineWidth = 1.2;
          context.beginPath();
          for (const pass of laps)
            for (let i = 0; i < rows.length; i += gridStep) {
              const p = screen(rows[i].root, pass);
              if (!i) context.moveTo(...p);
              else context.lineTo(...p);
            }
          context.stroke();
          context.setLineDash([]);
          if (!cfg.groundVelocity.some(Boolean))
            for (const pass of laps)
              for (const c of cfg.contacts ?? []) {
                if (
                  !c.target ||
                  c.relativeTo ||
                  c.patch !== 'roll' ||
                  !c.effector.startsWith('foot_')
                )
                  continue;
                const yaw = T.MathUtils.degToRad(c.yawDeg ?? 0);
                const local = (x: number, z: number) =>
                  screen(
                    new T.Vector3(...c.target!).add(
                      new T.Vector3(x, 0, z).applyAxisAngle(new T.Vector3(0, 1, 0), yaw),
                    ),
                    pass,
                  );
                const color = c.effector === 'foot_l' ? '#78cfff' : '#ffa775';
                context.strokeStyle = color;
                const localTime = time - pass * p.end;
                context.globalAlpha =
                  localTime >= c.from && localTime <= c.to ? 1 : localTime < c.from ? 0.68 : 0.32;
                context.lineWidth = 1.7;
                context.beginPath();
                context.moveTo(...local(0, -0.115));
                context.lineTo(...local(0, 0.115));
                context.lineTo(...local(-0.046, 0.048));
                context.moveTo(...local(0, 0.115));
                context.lineTo(...local(0.046, 0.048));
                context.stroke();
              }
          context.restore();
        }
        context.strokeStyle = '#7af4d1';
        context.lineWidth = 1.6;
        if (row.support.length) {
          context.beginPath();
          row.support.forEach((v, i) =>
            i ? context.lineTo(...screen(v)) : context.moveTo(...screen(v)),
          );
          context.closePath();
          context.fillStyle = 'rgba(94,232,197,.22)';
          context.fill();
          context.stroke();
        }
        context.beginPath();
        context.setLineDash([4, 5]);
        context.moveTo(...screen(row.com));
        context.lineTo(...screen(row.com.clone().setY(row.supportY ?? cfg.floorY)));
        context.stroke();
        context.setLineDash([]);
        for (const witness of row.witnesses) {
          dot(witness.target, '#79f7da', 4);
          if (witness.point.distanceTo(witness.target) > 0.004) dot(witness.point, '#ff867e', 4);
        }
        dot(row.com, '#7af4d1', 5);
        if (response?.cop && row.support.length) dot(response.cop, '#ffc074', 5);
      }
      if (sheet || overlay) {
        const size = sheet ? 13 : 16;
        context.font = '600 ' + size + 'px Arial';
        context.fillStyle = '#deebf3';
        context.textAlign = 'left';
        context.fillText(label[view], 16, 26);
        context.textAlign = 'right';
        context.fillStyle = '#a1bfd4';
        context.font = size + 'px Consolas,monospace';
        context.fillText('F ' + String(Number(f.toFixed(4))).padStart(3, '0'), w - 16, 26);
      }
      context.fillStyle = '#0b172196';
      context.fillRect(0, 0, 1, h);
      context.fillRect(0, 0, w, 1);
      context.restore();
    }
    if (renderer.getContext().isContextLost())
      throw Error('The preview renderer lost its graphics context.');
  };
  const png = () => out.toDataURL('image/png').split(',')[1];
  if (sheet) samples.forEach((sample, i) => paint(sample, i));
  const step = (i: number) => {
    if (!sheet) paint(samples[i], 0);
    return png();
  };
  return {
    meta: {
      clipId: clip.id,
      name: p.name,
      fps: p.fps,
      frames,
      views,
      focus,
      ...(grip ? { cutaway: 'DoorFrame' } : {}),
      repeat: options.repeat ?? 1,
      slow: options.slow ?? 1,
      ...(options.around === undefined ? {} : { around: options.around }),
      ...(extended ? { loopTravel: displacement.toArray() } : {}),
      width: out.width,
      height: out.height,
      camera: axis.lengthSq() && views.some((v) => v !== 'overhead') ? 'tracking' : 'fixed',
      viewCameras: views.map((v) => (axis.lengthSq() && v !== 'overhead' ? 'tracking' : 'fixed')),
      rig: options.character?.id ?? 'Manny authoring skeleton',
      ...(fitted && overlay ? { overlay: 'bootSurface' } : {}),
      externalAssets: false,
      ...(props.length ? { props: props.map((q) => q.id) } : {}),
    },
    step,
  };
}
