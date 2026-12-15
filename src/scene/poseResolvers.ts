import * as T from 'three';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { CONTROLS, isBoneControl } from '../core/controls';
import { controllerConstraints } from '../core/controllerConstraints';
import { setLayerBasisProvider } from '../core/layerSpaces';
import { fromMatrix, IDS, limbMode, matrix, setBodySourceResolver } from '../core/model';
import { BodySourceSampler } from './BodySourceSampler';
import { MannyRig } from './rig';

/** Use the same rest skeleton and layer spaces in the viewport and the headless editor. */
export function installPoseResolvers(template: T.Group) {
  const basisRig = new MannyRig(cloneSkeleton(template) as T.Group);
  setBodySourceResolver(
    new BodySourceSampler(new MannyRig(cloneSkeleton(template) as T.Group)).sample,
  );
  setLayerBasisProvider((values, p, frame) => {
    const world = { ...values };
    for (const id of IDS)
      if (id !== 'root' && id !== 'camera' && !isBoneControl(id) && CONTROLS[id].kind !== 'pivot')
        world[id] = fromMatrix(matrix(values.root).multiply(matrix(values[id])), values[id]);
    basisRig.setMotionRig(p.motionRig);
    basisRig.apply(
      world,
      Object.fromEntries(
        (['arm_l', 'arm_r', 'leg_l', 'leg_r'] as const).map((id) => [id, limbMode(p, id, frame)]),
      ),
      {},
      p.ikReference === 'fk',
      controllerConstraints(p),
    );
    return Object.fromEntries(
      IDS.filter((id) => isBoneControl(id) || CONTROLS[id].kind === 'pivot').map((id) => {
        const b = basisRig.bodyBone(id);
        return [
          id,
          {
            parent: b.parent!.getWorldQuaternion(new T.Quaternion()),
            rest: basisRig.rest.get(b.name)!.q.clone(),
            local: b.quaternion.clone(),
            parentPosition: b.parent!.getWorldPosition(new T.Vector3()),
            restPosition: basisRig.rest.get(b.name)!.p.clone(),
          },
        ];
      }),
    );
  });
}
