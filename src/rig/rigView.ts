import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  GridHelper,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  SkinnedMesh,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Joint, Obstacle, MeshData, Vec3, WeightResult } from './types';
import { createSkin, poseSkin } from './skin';

export interface StageState {
  joints: Joint[];
  binding?: WeightResult;
  points: Vec3[];
  selected: number;
  pins: number[];
  floor: number;
  weights: boolean;
  surface: boolean;
  obstacle?: Obstacle;
  brush?: { radius: number; paint: (seeds: number[]) => void };
  visible: boolean;
  orbit: boolean;
  locked: boolean;
  select: (id: number) => void;
  drag: (id: number, start: Vec3[], target: Vec3, commit: boolean) => void;
  cancel: () => void;
}
function influence(binding: WeightResult, joint: number) {
  const colors = new Float32Array((binding.indices.length / 4) * 3);
  const a = new Color(0x172433),
    b = new Color(0x18b8d4),
    c = new Color(0xffca69),
    color = new Color();
  for (let i = 0; i < binding.indices.length; i += 4) {
    let weight = 0;
    for (let k = i; k < i + 4; k++) if (binding.indices[k] === joint) weight += binding.weights[k];
    if (weight < 0.5) color.lerpColors(a, b, weight * 2);
    else color.lerpColors(b, c, (weight - 0.5) * 2);
    color.toArray(colors, (i / 4) * 3);
  }
  return new BufferAttribute(colors, 3);
}

type Drag = {
  id: number;
  pointer: number;
  plane: Plane;
  offset: Vector3;
  start: Vec3[];
  x: number;
  y: number;
  moved: boolean;
};
export function rigView(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement, data: MeshData) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  const ctx = overlay.getContext('2d')!;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  renderer.setPixelRatio(dpr);
  const scene = new Scene(),
    camera = new PerspectiveCamera(38, 1, 0.01, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.12;
  controls.maxDistance = 24;
  const key = new DirectionalLight(0xfff8ed, 2.15),
    rim = new DirectionalLight(0x9acaff, 2.3);
  key.position.set(2, 4, 2);
  rim.position.set(-3, 2, -4);
  const grid = new GridHelper(12, 60, 0x657580, 0x546272);
  grid.material.transparent = true;
  grid.material.opacity = 0.29;
  scene.add(grid, key, rim, new HemisphereLight(0xe4efff, 0x847c84, 1.48));
  const materials = data.materials.length === 1 ? data.materials[0] : data.materials;
  const heat = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide });
  let model: Mesh = new Mesh(data.geometry, materials);
  scene.add(model);
  let state: StageState | undefined, drag: Drag | undefined;
  let projected: Vector3[] = [],
    width = 0,
    height = 0;
  const ray = new Raycaster();
  data.geometry.computeBoundingSphere();
  const sphere = data.geometry.boundingSphere!;
  const pointers = new Set<number>();
  let obstacle: Mesh | undefined;
  const obstacleMaterial = new MeshBasicMaterial({
    color: 0x95bcd9,
    side: DoubleSide,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const paintTarget = new Mesh(data.geometry, heat);
  let stroke: { pointer: number; seeds: Set<number>; x: number; y: number } | undefined;
  function sampleStroke(x: number, y: number) {
    if (!state?.brush || !stroke) return;
    // Painting is only enabled at rest. Intersect the undeformed mesh so we
    // don't need to skin every triangle again for every brush sample.
    const hit = ray.intersectObject(paintTarget, false)[0];
    if (!hit?.face) return;
    const { a, b, c } = hit.face;
    const coords = hit.barycoord?.toArray() ?? [1, 0, 0];
    stroke.seeds.add([a, b, c][coords.indexOf(Math.max(...coords))]);
    const radius =
      (state.brush.radius * height) / (2 * Math.tan((camera.fov * Math.PI) / 360) * hit.distance);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(3, radius), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,.7)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = 'rgba(66,216,233,.1)';
    ctx.fill();
    stroke.x = x;
    stroke.y = y;
  }
  function showObstacle(next: Obstacle | undefined) {
    if (obstacle && next?.positions !== state?.obstacle?.positions) {
      obstacle.geometry.dispose();
      scene.remove(obstacle);
      obstacle = undefined;
    }
    if (!next) return;
    if (!obstacle) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(next.positions, 3));
      geometry.setIndex(new BufferAttribute(next.triangles, 1));
      obstacle = new Mesh(geometry, obstacleMaterial);
      scene.add(obstacle);
    }
    obstacle.position.fromArray(next.offset);
    obstacle.scale.setScalar(next.scale);
  }
  function releaseMesh() {
    scene.remove(model);
    if (model instanceof SkinnedMesh) {
      model.skeleton.dispose();
      model.geometry.dispose();
    }
  }
  function draw() {
    if (!state || width <= 0 || height <= 0) return;
    renderer.render(scene, camera);
    ctx.clearRect(0, 0, width, height);
    projected = [];
    if (!state.visible) return;
    projected = state.points.map((p) => {
      const q = new Vector3(...p).project(camera);
      return q.set(((q.x + 1) * width) / 2, ((1 - q.y) * height) / 2, q.z);
    });
    ctx.lineCap = 'round';
    ctx.beginPath();
    state.joints.forEach(({ parent }, i) => {
      if (parent < 0 || Math.abs(projected[i].z) > 1 || Math.abs(projected[parent].z) > 1) return;
      ctx.moveTo(projected[parent].x, projected[parent].y);
      ctx.lineTo(projected[i].x, projected[i].y);
    });
    ctx.strokeStyle = '#142735bb';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = '#b2f6fa';
    ctx.lineWidth = 1.65;
    ctx.stroke();
    const { selected, pins } = state;
    function dot(i: number) {
      const { x, y, z } = projected[i];
      if (Math.abs(z) > 1) return;
      const active = i === selected,
        pinned = pins.includes(i),
        r = active ? 6 : 4;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#ffbd5c' : pinned ? '#42d8e9' : '#effeff';
      ctx.fill();
      ctx.strokeStyle = '#183042';
      ctx.stroke();
      if (active || pinned) {
        ctx.strokeStyle = active ? '#ffbd5c' : '#42d8e9';
        ctx.beginPath();
        ctx.arc(x, y, r + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    projected.forEach((_, i) => {
      if (i !== selected) dot(i);
    });
    dot(selected);
  }
  function fit(view: 'home' | 'front' | 'side' | 'top' = 'home') {
    const direction =
      view === 'home'
        ? new Vector3(1.1, 1.68, 2.9)
        : view === 'front'
          ? new Vector3(0, 0, 1)
          : view === 'top'
            ? new Vector3(0, 1, 0.001)
            : new Vector3(1, 0, 0);
    const distance =
      (sphere.radius * 1.16) / Math.tan((camera.fov * Math.PI) / 360) / Math.min(1, camera.aspect);
    controls.target.copy(sphere.center);
    camera.position.copy(controls.target).addScaledVector(direction.normalize(), distance);
    controls.update();
    draw();
  }
  function resize() {
    const first = !width;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    overlay.width = Math.round(width * dpr);
    overlay.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (first) fit();
    else draw();
  }
  function update(next: StageState) {
    const rebuild = next.binding !== state?.binding;
    if (rebuild) {
      releaseMesh();
      model = next.binding
        ? createSkin(data, next.joints, next.binding)
        : new Mesh(data.geometry, materials);
      scene.add(model);
    }
    if (model instanceof SkinnedMesh) {
      if (rebuild || next.points !== state?.points) poseSkin(model, next.joints, next.points);
      if (rebuild || next.weights !== state?.weights || next.selected !== state?.selected) {
        if (next.weights && next.binding) {
          model.geometry.setAttribute('color', influence(next.binding, next.selected));
          model.material = heat;
        } else {
          const original = data.geometry.getAttribute('color');
          if (original) model.geometry.setAttribute('color', original);
          else model.geometry.deleteAttribute('color');
          model.material = materials;
        }
      }
    }
    if (next.obstacle !== state?.obstacle) showObstacle(next.obstacle);
    canvas.style.cursor = next.brush && !next.orbit ? 'crosshair' : '';
    grid.position.y = next.floor;
    state = next;
    draw();
  }
  const coords = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left,
      y = e.clientY - rect.top;
    ray.setFromCamera(new Vector2((2 * x) / width - 1, 1 - (2 * y) / height), camera);
    return { x, y };
  };
  // The parent owns each skinned segment. At the hit triangle, interpolate
  // the four vertex influences, then choose the closer end of that segment.
  function surfaceJoint({ binding, joints, points }: StageState) {
    if (!binding || !(model instanceof SkinnedMesh)) return -1;
    const hit = ray.intersectObject(model, false)[0];
    if (!hit?.face) return -1;
    const { a, b, c } = hit.face;
    const weights = new Float32Array(joints.length);
    const mix = hit.barycoord?.toArray() ?? [1 / 3, 1 / 3, 1 / 3];
    [a, b, c].forEach((vertex, i) => {
      for (let k = vertex * 4; k < vertex * 4 + 4; k++)
        weights[binding.indices[k]] += binding.weights[k] * mix[i];
    });
    const owner = weights.indexOf(Math.max(...weights));
    let best = Infinity,
      target = owner;
    joints.forEach(({ parent }, i) => {
      if (i !== owner && parent !== owner) return;
      const distance = hit.point.distanceToSquared(new Vector3(...points[i]));
      if (distance < best) {
        best = distance;
        target = i;
      }
    });
    return target;
  }
  function down(e: PointerEvent) {
    if (
      !state ||
      state.locked ||
      state.orbit ||
      (!state.visible && !state.surface && !state.brush) ||
      e.button !== 0
    )
      return;
    if (drag || stroke) {
      e.stopImmediatePropagation();
      return;
    }
    if (!e.isPrimary || pointers.size) return;
    const { x, y } = coords(e);
    if (state.brush) {
      e.stopImmediatePropagation();
      canvas.setPointerCapture(e.pointerId);
      stroke = { pointer: e.pointerId, seeds: new Set(), x, y };
      sampleStroke(x, y);
      return;
    }
    let id = -1,
      best = e.pointerType === 'touch' ? 23 : 12;
    projected.forEach((p, i) => {
      const d = Math.hypot(x - p.x, y - p.y);
      if (Math.abs(p.z) <= 1 && d < best) {
        best = d;
        id = i;
      }
    });
    if (id < 0 && state.surface) id = surfaceJoint(state);
    if (id < 0) return;
    e.stopImmediatePropagation();
    canvas.setPointerCapture(e.pointerId);
    const p = new Vector3(...state.points[id]);
    const plane = new Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new Vector3()),
      p,
    );
    const intersection = ray.ray.intersectPlane(plane, new Vector3());
    if (!intersection) return;
    drag = {
      pointer: e.pointerId,
      id,
      start: state.points,
      x,
      y,
      moved: false,
      plane,
      offset: p.sub(intersection),
    };
    state.select(id);
  }
  function move(e: PointerEvent, commit = false) {
    if (stroke?.pointer === e.pointerId) {
      e.stopImmediatePropagation();
      const { x, y } = coords(e);
      if (Math.hypot(x - stroke.x, y - stroke.y) > 3) sampleStroke(x, y);
      return;
    }
    if (!state || drag?.pointer !== e.pointerId) return;
    e.stopImmediatePropagation();
    const { x, y } = coords(e);
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < (e.pointerType === 'touch' ? 5 : 2))
      return;
    drag.moved = true;
    const hit = ray.ray.intersectPlane(drag.plane, new Vector3());
    if (hit) state.drag(drag.id, drag.start, hit.add(drag.offset).toArray(), commit);
  }
  function up(e: PointerEvent) {
    pointers.delete(e.pointerId);
    if (stroke?.pointer === e.pointerId) {
      move(e);
      const { seeds } = stroke;
      stroke = undefined;
      draw();
      state?.brush?.paint([...seeds]);
      return;
    }
    if (drag?.pointer !== e.pointerId) return;
    move(e, true);
    drag = undefined;
  }
  function cancel(e: PointerEvent) {
    pointers.delete(e.pointerId);
    if (stroke?.pointer === e.pointerId) {
      stroke = undefined;
      draw();
      return;
    }
    if (drag?.pointer !== e.pointerId) return;
    drag = undefined;
    state?.cancel();
  }
  function startOrbit(e: PointerEvent) {
    pointers.add(e.pointerId);
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  controls.addEventListener('change', draw);
  // Pointer events own canvas gestures. Suppress the browser's fling so
  // the next tap on a toolbar button isn't swallowed after a short drag.
  function ownTouch(e: TouchEvent) {
    if (e.cancelable) e.preventDefault();
  }
  canvas.addEventListener('touchstart', ownTouch, { passive: false });
  canvas.addEventListener('pointerdown', down, true);
  canvas.addEventListener('pointerdown', startOrbit);

  canvas.addEventListener('pointermove', move, true);
  canvas.addEventListener('pointerup', up, true);
  canvas.addEventListener('pointercancel', cancel, true);
  canvas.addEventListener('lostpointercapture', cancel, true);
  resize();
  return {
    update,
    fit,
    dispose() {
      observer.disconnect();
      controls.dispose();
      canvas.removeEventListener('touchstart', ownTouch);
      canvas.removeEventListener('pointerdown', down, true);
      canvas.removeEventListener('pointerdown', startOrbit);

      canvas.removeEventListener('pointermove', move, true);
      canvas.removeEventListener('pointerup', up, true);
      canvas.removeEventListener('pointercancel', cancel, true);
      canvas.removeEventListener('lostpointercapture', cancel, true);
      releaseMesh();
      obstacle?.geometry.dispose();
      obstacleMaterial.dispose();
      grid.dispose();
      heat.dispose();
      renderer.dispose();
    },
  };
}
