import {
  AnimationClip,
  AnimationMixer,
  Bone,
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  LoadingManager,
  LoopOnce,
  Matrix3,
  Matrix4,
  Mesh,
  MeshPhongMaterial,
  MeshStandardMaterial,
  SkinnedMesh,
  Texture,
  Vector3,
} from 'three';
import type { Material, Object3D } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { fbxModel } from '../platform/modelFiles';
import { MAX_SOURCE_BYTES, PROP_EXTENSIONS } from '../platform/sourceFiles';
import type { Joint, MeshData, PoseKey, Vec3 } from './types';

async function loadLocal(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!PROP_EXTENSIONS.includes(extension))
    throw Error('Choose a GLB, self-contained glTF, FBX or OBJ file.');
  if (file.size > MAX_SOURCE_BYTES) throw Error('Choose a model below 256 MB.');
  const bytes = await file.arrayBuffer();
  if (extension === 'obj') return new OBJLoader().parse(new TextDecoder().decode(bytes));
  if (extension === 'fbx') return (await fbxModel(new Uint8Array(bytes), 'auto')).root;
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(data|blob):/i.test(url)) return url;
    throw Error('This model uses external files. Pack the mesh and textures into one GLB.');
  });
  const { scene, animations } = await new GLTFLoader(manager).parseAsync(bytes, '');
  scene.animations = animations;
  return scene;
}

function releaseMaterials(materials: Iterable<Material>) {
  const textures = new Set<Texture>();
  for (const material of new Set(materials)) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap)
      texture.image.close();
  }
}

export function disposeMesh(data: MeshData) {
  data.geometry.dispose();
  releaseMaterials(data.materials);
}

/** Sample the first clip that moves these joints, including parent armature transforms. */
function readMotion(root: Object3D, bones: Bone[], fit: Matrix4): MeshData['motion'] {
  if (!root.animations.length) return;
  const targets = new Set<string>();
  for (const bone of bones) {
    for (let node: Object3D | null = bone; node && node !== root; node = node.parent) {
      const name = node.name || node.uuid;
      if (targets.has(name + '.position')) break;
      for (const property of ['position', 'quaternion', 'scale'])
        targets.add(name + '.' + property);
    }
  }
  for (const source of root.animations) {
    const tracks = source.tracks.filter((track) => targets.has(track.name));
    if (!tracks.length) continue;
    const clip = new AnimationClip(source.name, -1, tracks);
    const duration = clip.duration;
    if (!(duration > 0 && Number.isFinite(duration))) continue;
    // Follow the densest channel's rate where possible. Long clips keep both
    // endpoints, compressing time only beyond the editor's 600 frames at 12 fps.
    let rate = 12;
    for (const { times } of tracks) {
      const span = times[times.length - 1] - times[0];
      if (span > 0) rate = Math.max(rate, Math.round((times.length - 1) / span));
    }
    const fps = Math.max(12, Math.min(30, rate, Math.floor(600 / duration + 1e-5)));
    const end = Math.max(1, Math.min(600, Math.round(duration * fps)));
    const intervals = Math.min(59, end);
    const mixer = new AnimationMixer(root);
    try {
      const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      const keys: PoseKey[] = [];
      const point = new Vector3();
      let moving = false;
      for (let i = 0; i <= intervals; i++) {
        const frame = Math.round((i * end) / intervals);
        mixer.setTime((frame / end) * duration);
        root.updateMatrixWorld(true);
        const positions = bones.map((bone, j) => {
          point.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(fit);
          const position: Vec3 = point.toArray();
          if (!position.every((v) => Number.isFinite(Math.fround(v))))
            throw Error('Invalid motion.');
          if (i && position.some((v, k) => Math.abs(v - keys[0].positions[j][k]) > 1e-7))
            moving = true;
          return position;
        });
        keys.push({ frame, positions });
      }
      if (moving) return { keys, fps, end };
    } catch {
      // A broken or unsupported take should not block an otherwise usable rig.
    } finally {
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    }
  }
}

/** Read bind space, even when a glTF happens to have a posed default scene. */
function readRig(
  root: Object3D,
  meshes: Mesh[],
  fit: Matrix4,
): Pick<MeshData, 'joints' | 'motion'> {
  const bind = new Map<Bone, Matrix4>();
  for (const mesh of meshes) {
    if (!(mesh instanceof SkinnedMesh)) continue;
    const { bones, boneInverses } = mesh.skeleton;
    bones.forEach((bone, i) => bind.set(bone, boneInverses[i].clone().invert()));
  }
  const ids = new Map<Object3D, number>(),
    bones: Bone[] = [],
    joints: Joint[] = [];
  // Scene traversal preserves parent-first ordering even for shuffled skin indices.
  root.traverse((bone) => {
    if (!(bone instanceof Bone) || (bind.size && !bind.has(bone))) return;
    let ancestor = bone.parent;
    while (ancestor && !ids.has(ancestor)) ancestor = ancestor.parent;
    const parent = ancestor ? ids.get(ancestor)! : -1;
    const point = new Vector3()
      .setFromMatrixPosition(bind.get(bone) ?? bone.matrixWorld)
      .applyMatrix4(fit);
    if (parent >= 0 && point.distanceToSquared(new Vector3(...joints[parent].position)) < 1e-12) {
      ids.set(bone, parent);
      return;
    }
    ids.set(bone, joints.length);
    bones.push(bone);
    joints.push({
      name: bone.name || 'Joint ' + (joints.length + 1),
      parent,
      position: point.toArray() as Vec3,
    });
  });
  // Independent armatures cannot share a joint tree without altering the model.
  if (
    joints.length < 2 ||
    joints.length > 128 ||
    joints.some((j, i) => (i > 0 && j.parent < 0) || !j.position.every(Number.isFinite))
  )
    return {};
  return { joints, motion: readMotion(root, bones, fit) };
}

function flatten(root: Object3D, name: string, meshes: Mesh[]): MeshData {
  let vertices = 0,
    indices = 0;
  const channels = new Map<string, number>();
  for (const mesh of meshes) {
    const g = mesh.geometry;
    const copies = mesh instanceof InstancedMesh ? mesh.count : 1;
    const count = g.index?.count ?? g.attributes.position.count;
    if (count % 3) throw Error('This file contains incomplete triangles.');
    vertices += g.attributes.position.count * copies;
    indices += count * copies;
    for (const uv of ['uv', 'uv1', 'uv2', 'uv3']) if (g.hasAttribute(uv)) channels.set(uv, 2);
    if (g.hasAttribute('color')) channels.set('color', 4);
  }
  if (!vertices || !indices) throw Error('No mesh surfaces found. Choose a model with faces.');
  // Guard the expanded size as even tiny glTF files can reference many instances.
  if (vertices > 3_000_000 || indices > 12_000_000)
    throw Error('This mesh is too large. Simplify it before rigging.');
  const geometry = new BufferGeometry(),
    positions = new Float32Array(vertices * 3),
    triangles = new Uint32Array(indices);
  const normals = new Float32Array(vertices * 3);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setIndex(new BufferAttribute(triangles, 1));
  for (const [key, size] of channels) {
    const buffer = new Float32Array(vertices * size);
    if (key === 'color') buffer.fill(1);
    geometry.setAttribute(key, new BufferAttribute(buffer, size));
  }

  const materials: Material[] = [],
    slots = new Map<Material, number>();
  const slot = (source: Material) => {
    if (!slots.has(source)) {
      slots.set(source, materials.length);
      // OBJLoader uses Phong, which glTF cannot represent directly.
      materials.push(
        source instanceof MeshPhongMaterial
          ? new MeshStandardMaterial({
              name: source.name,
              color: source.color,
              map: source.map,
              vertexColors: source.vertexColors,
              flatShading: source.flatShading,
            })
          : source,
      );
    }
    return slots.get(source)!;
  };
  let vertex = 0,
    index = 0;
  const point = new Vector3(),
    world = new Matrix4(),
    normalMatrix = new Matrix3();
  for (const mesh of meshes) {
    const g = mesh.geometry;
    if (!g.hasAttribute('normal')) g.computeVertexNormals();
    const { position, normal } = g.attributes;
    const count = g.index?.count ?? position.count;
    const copies = mesh instanceof InstancedMesh ? mesh.count : 1;
    for (let instance = 0; instance < copies; instance++) {
      if (mesh instanceof InstancedMesh) {
        mesh.getMatrixAt(instance, world);
        world.premultiply(mesh.matrixWorld);
      } else world.copy(mesh instanceof SkinnedMesh ? mesh.bindMatrix : mesh.matrixWorld);
      normalMatrix.getNormalMatrix(world);
      for (let i = 0; i < position.count; i++) {
        point
          .fromBufferAttribute(position, i)
          .applyMatrix4(world)
          .toArray(positions, (vertex + i) * 3);
        point
          .fromBufferAttribute(normal, i)
          .applyNormalMatrix(normalMatrix)
          .toArray(normals, (vertex + i) * 3);
      }
      for (const [key] of channels) {
        const attr = g.getAttribute(key);
        if (!attr) continue;
        const target = geometry.getAttribute(key);
        for (let i = 0; i < attr.count; i++) {
          if (key === 'color')
            target.setXYZW(
              vertex + i,
              attr.getX(i),
              attr.getY(i),
              attr.getZ(i),
              attr.itemSize === 4 ? attr.getW(i) : 1,
            );
          else target.setXY(vertex + i, attr.getX(i), attr.getY(i));
        }
      }
      // Reflections reverse face winding.
      const flip = world.determinant() < 0;
      for (let i = 0; i < count; i++) {
        const id = g.index ? g.index.getX(i) : i;
        if (!Number.isInteger(id) || id < 0 || id >= position.count)
          throw Error('Invalid mesh triangle.');
        const offset = flip && i % 3 ? (i % 3 === 1 ? 1 : -1) : 0;
        triangles[index + i + offset] = vertex + id;
      }
      const source = mesh.material;
      if (Array.isArray(source) && g.groups.length) {
        for (const group of g.groups)
          geometry.addGroup(
            index + group.start,
            group.count,
            slot(source[group.materialIndex ?? 0]),
          );
      } else geometry.addGroup(index, count, slot(Array.isArray(source) ? source[0] : source));
      vertex += position.count;
      index += count;
    }
  }
  if (!positions.every(Number.isFinite))
    throw Error('The model contains invalid vertex positions.');
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox!,
    center = bounds.getCenter(point);
  const size = bounds.getSize(new Vector3()),
    scale = 2 / Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(scale)) throw Error('This mesh has no measurable size.');
  const fit = new Matrix4()
    .makeScale(scale, scale, scale)
    .setPosition(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  geometry.applyMatrix4(fit);
  return { name, geometry, materials, positions, triangles, ...readRig(root, meshes, fit) };
}

export async function importMesh(file: File): Promise<MeshData> {
  const root = await loadLocal(file);
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  root.traverse((node) => {
    if (node instanceof Mesh && node.geometry.hasAttribute('position')) meshes.push(node);
  });
  try {
    return flatten(root, file.name.replace(/\.[^.]+$/, ''), meshes);
  } catch (error) {
    releaseMaterials(meshes.flatMap((m) => m.material));
    throw error;
  } finally {
    for (const g of new Set(meshes.map((m) => m.geometry))) g.dispose();
    for (const mesh of meshes) if (mesh instanceof SkinnedMesh) mesh.skeleton.dispose();
  }
}

/** Export in bind pose without disturbing the visible frame or including editor helpers. */
export async function exportRig(
  mesh: SkinnedMesh,
  clip: AnimationClip | null,
): Promise<ArrayBuffer> {
  const copy = clone(mesh) as SkinnedMesh;
  for (const parent of [copy, ...copy.skeleton.bones]) {
    for (const child of [...parent.children]) if (!(child instanceof Bone)) parent.remove(child);
  }
  copy.pose();
  copy.updateMatrixWorld(true);
  const data = await new GLTFExporter().parseAsync(copy, {
    binary: true,
    onlyVisible: false,
    animations: clip ? [clip] : [],
  });
  if (!(data instanceof ArrayBuffer)) throw Error('Could not export the rig as a GLB.');
  return data;
}
