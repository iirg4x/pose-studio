import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createSkin, makeClip, poseSkin } from '../src/rig/skin';
import { disposeMesh, exportRig, importMesh } from '../src/rig/meshIO';
import type { Joint, Vec3 } from '../src/rig/types';

const triangle = [
  'o First',
  'v 3 1 2 1 0 0',
  'v 5 1 2 0 1 0',
  'v 4 5 2 0 0 1',
  'vt 0 0',
  'vt 1 0',
  'vt 0.5 1',
  'f 1/1 2/2 3/3',
].join('\n');

afterEach(() => vi.unstubAllGlobals());

describe('local rig mesh files', () => {
  it('centers a colored OBJ on the floor and retains UVs and material groups', async () => {
    const source = new File([triangle + '\no Other\nusemtl Blue\nf 3/3 2/2 1/1'], 'Fan.OBJ');
    const data = await importMesh(source);
    expect(data.name).toBe('Fan');
    expect([...data.positions.slice(0, 9)]).toEqual([-0.5, 0, 0, 0.5, 0, 0, 0, 2, 0]);
    expect([...data.triangles]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(data.geometry.attributes.uv.getX(2)).toBe(0.5);
    expect(data.geometry.attributes.color.getY(1)).toBe(1);
    expect(data.geometry.groups.map((g) => g.start)).toEqual([0, 3]);
    expect(data.materials.map((m) => m.name)).toContain('Blue');
    expect(data.joints).toBeUndefined();
    const dispose = vi.spyOn(data.materials[0], 'dispose');
    disposeMesh(data);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps a rigid FBX surface and its separate rest armature for rebinding', async () => {
    const text = `; FBX 7.4.0 project file
Objects: {
  Geometry: 1, "Geometry::Wing", "Mesh" {
    Vertices: *9 { a: -50,0,0,50,0,0,0,200,0 }
    PolygonVertexIndex: *3 { a: 0,1,-3 }
  }
  Model: 2, "Model::Wing", "Mesh" { }
  Model: 3, "Model::Base", "LimbNode" { }
  Model: 4, "Model::Tip", "LimbNode" {
    Properties70: {
      P: "Lcl Translation", "Lcl Translation", "", "A",0,200,0
    }
  }
}
Connections: {
  C: "OO",1,2
  C: "OO",2,0
  C: "OO",3,0
  C: "OO",4,3
}
`;
    const data = await importMesh(new File([text], 'Wing.fbx'));
    expect(data.triangles.length).toBe(3);
    expect(data.joints).toEqual([
      { name: 'Base', parent: -1, position: [0, 0, 0] },
      { name: 'Tip', parent: 0, position: [0, 2, 0] },
    ]);
    disposeMesh(data);
  });

  it('declines point clouds and unreadable formats', async () => {
    await expect(importMesh(new File(['v 1 0 0'], 'point.obj'))).rejects.toThrow(/faces/);
    await expect(importMesh(new File([], 'cube.blend'))).rejects.toThrow(/GLB/);
  });

  function triangleScene(uri: string) {
    return {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { mesh: 0, translation: [2, 0, 0], scale: [-1, 1, 1] }],
      buffers: [{ uri, byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    };
  }

  it('expands transformed glTF instances with consistent triangle winding', async () => {
    vi.stubGlobal('ProgressEvent', class {});
    const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const source = triangleScene(
      'data:application/octet-stream;base64,' + Buffer.from(vertices.buffer).toString('base64'),
    );
    const data = await importMesh(new File([JSON.stringify(source)], 'Pair.gltf'));
    expect([...data.triangles]).toEqual([0, 1, 2, 3, 5, 4]);
    expect([...data.positions.slice(9)]).toEqual([1, 0, 0, 0, 0, 0, 1, 1, 0]);
    disposeMesh(data);
  });

  it('never fetches linked geometry from a glTF', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const source = triangleScene('https://example.invalid/mesh.bin');
    await expect(importMesh(new File([JSON.stringify(source)], 'External.gltf'))).rejects.toThrow(
      /external/i,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('exports a reusable rest rig with animation and leaves the current pose alone', async () => {
    // Node supplies Blob but Three uses the browser's FileReader API for binary export.
    vi.stubGlobal(
      'FileReader',
      class {
        result?: ArrayBuffer;
        onloadend?: () => void;
        async readAsArrayBuffer(blob: Blob) {
          this.result = await blob.arrayBuffer();
          this.onloadend?.();
        }
      },
    );
    const data = await importMesh(new File([triangle], 'Leaf.obj'));
    const joints: Joint[] = [
      { name: 'Base', parent: -1, position: [0, 0, 0] },
      { name: 'Tip', parent: 0, position: [0, 2, 0] },
    ];
    const mesh = createSkin(data, joints, {
      weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      indices: new Uint16Array(12),
      fallbackVertices: 0,
      occupiedVoxels: 1,
    });
    const bent: Vec3[] = [
      [1, 0, 0],
      [3, 0, 0],
    ];
    poseSkin(mesh, joints, bent);
    const clip = makeClip(mesh, joints, [joints.map((j) => j.position), bent], 24);
    const bytes = await exportRig(mesh, clip);
    expect(mesh.skeleton.bones[0].position.x).toBe(1);
    const glb = await new GLTFLoader().parseAsync(bytes, '');
    expect(glb.animations[0].tracks).toHaveLength(4);
    expect(glb.scene.getObjectByName('Base')?.position.x).toBe(0);
    const result = await importMesh(new File([bytes], 'Rig.glb'));
    expect(result.joints).toEqual(joints);
    expect(result.positions).toEqual(data.positions);
    expect(result.triangles).toEqual(data.triangles);
    disposeMesh(result);
    mesh.geometry.dispose();
    mesh.skeleton.dispose();
    disposeMesh(data);
  });
});
