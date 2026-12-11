import { demoMesh, demoKeys, demoPaint } from './manta';
import { disposeMesh, exportRig, importMesh } from './meshIO';
import { loadRig, saveRig, type RigDocument } from './rigProject';
import { createSkin, makeClip } from './skin';
import { freshRig } from './edits';
import { runRigTask, type RigMode } from './jobs';
import type { MeshData, Vec3, WeightResult } from './types';

export type Session = { mesh: MeshData; source: File | null; doc: RigDocument };
export function demoSession(): Session {
  const mesh = demoMesh();
  return {
    mesh,
    source: null,
    doc: { ...freshRig(mesh.joints!, demoKeys(mesh.joints!)), paint: demoPaint(mesh) },
  };
}
export function propose({ positions, triangles }: MeshData, mode: RigMode) {
  return runRigTask({ kind: 'suggest', positions, triangles, mode });
}
export async function readSession(file: File): Promise<Session> {
  const project = /\.poserig$/i.test(file.name) ? await loadRig(file) : null;
  const source = project ? project.source : file;
  const mesh = source ? await importMesh(source) : demoMesh();
  try {
    const doc =
      project?.doc ?? freshRig(mesh.joints ?? (await propose(mesh, 'auto')), mesh.motion?.keys);
    if (!project && mesh.motion) {
      doc.end = mesh.motion.end;
      doc.settings = { ...doc.settings, fps: mesh.motion.fps, strength: 0 };
    }
    if (doc.paint?.some((row) => row[0] * 3 >= mesh.positions.length))
      throw Error('Painted vertices do not match the embedded mesh.');
    return { mesh, source, doc };
  } catch (e) {
    disposeMesh(mesh);
    throw e;
  }
}

function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
export function saveProject({ mesh, doc, source }: Session) {
  download(saveRig(doc, source), mesh.name + '.poserig');
}
export async function saveGlb(
  { mesh, doc }: Session,
  binding: WeightResult,
  frames: Vec3[][] | null,
) {
  const skinned = createSkin(mesh, doc.joints, binding);
  try {
    const clip = frames ? makeClip(skinned, doc.joints, frames, doc.settings.fps) : null;
    const bytes = await exportRig(skinned, clip);
    download(
      new Blob([bytes], { type: 'model/gltf-binary' }),
      mesh.name + (frames ? '-motion' : '-rig') + '.glb',
    );
  } finally {
    skinned.geometry.dispose();
    skinned.skeleton.dispose();
  }
}
