# Pose Studio agent commands

Use Node 22 in the repository root after `npm ci`. These commands use the editor's actual project codecs, skeletons, curve evaluator and pose solvers. Use `.pose` for an Animate library and `.poserig` for a position-based custom skeleton. No browser, API key, server or GPU is needed for file jobs. Normal editor sessions have no agent interface.

For full-body work, see [motion authoring and physical checks](MECHANICS.md). It covers walk and jump generation, plant repair, external loads, joint moments, contact forces, collision checks, normal-speed previews and verified GLB/FBX export. The quick preview uses a private Chromium session. The optional presentation renderer uses Blender 5 and FFmpeg. Authoring and inspection run headlessly in Node. Use [character playback checks](MECHANICS.md#check-a-walk-on-a-bundled-character) to inspect or render a rolling walk on either example outfit with `--character male` or `--character female`.

For a physical interaction, try an [opening door](agent/door.json) or a [stair climb](agent/stairs.json). The [scene action guide](agent/scene-actions.md) covers staging, measured contacts, between-frame inspection, repairs and replay.

## Repair a pose and reopen the project

```sh
node scripts/pose-agent.mjs docs/agent/high-step.json --out high-step.pose
node scripts/pose-agent.mjs --in high-step.pose
```

The [job](agent/high-step.json) creates a 24 fps body clip. It checks the starting pose, plants the support leg using IK, lifts the other ankle with Body follow, deliberately overbends two joints and copies the starting pose to the last frame. It then checks the peak, fixes the clip, reads the corrected bones and validates all 25 display frames. The peak has two overbends and a lateral knee violation. The rechecked clip should report `ok: true`, `bonesChecked: 89`, `framesChecked: 25` and `failures: []`. Open the file with **File → Open project** in Pose Studio. The second command reopens and checks the actual saved bytes.

This example exercises key editing and joint correction. It leaves the body off balance during single support. Run `node scripts/pose-agent.mjs --in high-step.pose --audit` to reproduce the physical failure. A successful pose check alone cannot tell you if a body can carry out the movement.

## Repair a physical motion and export it

Use the [plant and reach example](agent/repair.json) to see contact faults, a support correction and another physical check in one job. Inspect the two `audit` results around `stabilize`. Check the saved bytes before baking. Each export reopens its own result and verifies every sample.

```sh
node scripts/pose-agent.mjs docs/agent/repair.json --out planted.pose
node scripts/pose-agent.mjs --in planted.pose --audit
node scripts/pose-export.mjs --in planted.pose --out planted.glb --require-forces
node scripts/pose-export.mjs --in planted.pose --out planted.fbx --require-forces
```

Use fresh paths. Stop if a command fails and inspect the JSON. The GLB contains the body mesh. The FBX contains skeleton motion.

## Work with existing files

```sh
node scripts/pose-agent.mjs inspect.json --in source.pose
node scripts/pose-agent.mjs edit.json --in source.pose --clip CLIP_ID --out take-02.pose
```

An inspection job can be as small as the following.

```json
{
  "operations": [
    { "op": "describe" },
    { "op": "read", "frame": 0, "controls": ["hips", "forearm_l"], "bones": ["pelvis", "hand_l"] },
    { "op": "keys", "controls": ["forearm_l"] }
  ]
}
```

Use `-` in place of a job filename to read one JSON object on stdin. `npm run --silent agent -- ...` runs the same CLI. Without a job, `--in` checks the whole selected clip. The report lists clip IDs. The active clip is the default. Selecting another ID for a job preserves the user's active tab. Legacy project JSON and compressed libraries are accepted, including embedded assets. To start fresh, omit `--in` and include `"create": {"name":"Take 1","fps":24,"end":48}`. New clips use the editor's blank Manny body pose in FK. The last frame is inclusive.

Each invocation returns one JSON object on stdout. For example, redirect stdout to a new JSON file to export the inspection or sampled motion. `--out` writes the entire editable project to a new path, checks the whole exported clip even when the job only checked a pose, and refuses to overwrite an existing file. A failing check can still be saved for diagnosis. Inspect the exit code before treating a take as complete.

| Exit | Meaning |
| --- | --- |
| 0 | Commands ran. The last current check passed, or `checked` is `null` because no check was requested after the last edit. |
| 1 | Unresolved failures in the last current check. Inspect `results` and `fix.after.failures`. |
| 2 | Invalid command, file error or rejected edit. Inspect `error`. An invalid batch never commits edits. |

A report includes `version`, `clipId`, `name`, `fps`, `end`, `clips`, `edited`, `ok`, `checked` and ordered `results`. An issue is data, so a job can validate a bad pose, fix it and continue without restarting. Malformed instructions abort the batch. Save to a separate filename even when the original is already backed up.

## Command reference

Commands run in order on a detached copy of the selected clip. A frame may be fractional and must be within the clip. Use Manny control IDs from `describe`. Positions are metres, Y is up, +Z is forward, quaternions are [x, y, z, w], and angles are degrees. Left and right follow the character.

| Operation | Fields and behavior |
| --- | --- |
| `describe` | Returns recognized `operationFields`, `units`, the rig, active layer, view, frame, available controls, current modes through enabled controls, keyed frames, rotation orders, bones and active check settings. |
| `read` | Supply `frame`, optional `controls` and optional `bones`. Returns measured joints, the body's solved `spine` rotations, sampled active-track `raw` values, `evaluated` controls and requested solved bone transforms in rig world space. Each requested bone includes its driver, mode and measured motion in `metrics`. Controls default to all visible controls. Use `controls: []` for joint measurements only. |
| `sample` | Returns `fps` and a time-ordered `frames` array with the same measurements. Pass `controls` or `bones` to include those transforms. Use `"bones": "all"` on `sample` or `read` to export every solved transform without listing names. Both fields default to empty. Optional `from`, `to` and `substeps` restrict or densify the scan. |
| `path` | Drive an IK endpoint, hips, root or prop through timed world or relative points. Returns the peak solved miss. |
| `door` | [Unlatch, push and walk through](agent/door.json). Optional `side`, `widthM`, `massKg`, `handleHeightM`, `openDeg`, `latchDeg`, `dampingPerS`. Returns `door`, `contact`, `hand`, `steps` and a whole-clip check. |
| `stairs` | [Walk up a finite flight](agent/stairs.json) with `steps` risers. Optional `lead`, `riseM`, `runM`, `widthM` and `clearanceM`. Returns world marks, lift and contact times, rise, support fit and a whole-clip check. |
| `planWalk` | Preview a [step schedule](agent/rhythm.json) without writing keys. Give a path `distance` and optional `steps`, `cycle`, `lead`, `stanceWidth`, `clearance`, `rhythm` and [start-to-stop `turn`](agent/corner.json). Use the returned `operation` on a fresh take with the same timing. |
| `walk` / `jump` / `react` | Generate editable motion. Choose an [automatically timed walk](agent/rhythm.json) with `steps:"auto"` or specify the step count in [overground](agent/overground.json). For ordinary straight walking, start with [pelvis, rib and head motion](agent/trunk.json). Use `rhythm.trunkFollow` for the spine and compare `gait.trunk` and `physics.floorTwist` with the [same walk without this pass](agent/foot-roll.json). Use `rhythm.footRoll` and inspect `gait.review.rhythm.footwork` for the sharpest knee bend after landing and the lowest shoe point during swing. Compare the [earlier stance fit](agent/stance.json) with matching timing. Add [standing time and a staggered stop](agent/arrival.json) with `rest` and check `physics.standing` for the load on each foot. Read `gait.review.rhythm.stance` for when the knees take weight and the shoulders shift. Use [guided loading](agent/foot-loading.json) with `rhythm.transfer:1` and inspect `physics.transfers` for each exchange between feet. For [measured arm arcs](agent/wrist-path.json), set `rhythm.wristTravelM` and inspect `gait.review.rhythm.wrists` on each side. Add a [one-hand carry](agent/carry.json) for a loaded walk with an embedded case. Keep `drive: "spring"` for adjustable compliance, `impulseNs` for launch, or `react` for applied forces and gusts. See [driven motion](MECHANICS.md#driven-motion). |
| `gait` | Inspect each step with foot contacts on a common floor. Reports path length, displacement, changes of heading, knee timing, heel lift, toe motion, arm opposition, trunk twist and [walking cues](MECHANICS.md#overground-walking). Read-only. Follow with `audit` for a physical check. |
| `refineWalk` | Try [a checked walking pass](agent/refine-walk.json) on a copy of a straight, unloaded walk. Review `attempts`, `controls`, `reviewBefore`, `reviewAfter`, `reason` and `after`. The agent can choose `strength`, `favor`, `gaze`, `arms`, `relaxHands`, `rise` and `roll`. Compare both takes at real speed. |
| `spine` | Distribute point rotations across five joints. Optional weights, additive edits and damped timing are covered under [torso rotation](MECHANICS.md#torso-rotation). |
| `glance` | Turn toward a world-space `target` from `from` to `to` and return to the underlying motion. Set `arrive` and `leave` to time the hold. The [passing glance](agent/glance.json) also slows and accelerates. |
| `gesture` | Aim a palm or index finger at a fixed world point using `kind:"wave"` or `kind:"point"`. Choose a free `side` and specify `from`, `arrive`, `leave`, `to` and `target`. Read `worst`, `measured`, `fastest` and the per-beat `sweep`. The [greeting](agent/greeting.json) starts its glance before the wave. See [hand gestures](MECHANICS.md#hand-gestures). |
| `press` | Place the [index pad on a world mark](agent/press.json). Use a free hand with `side`, `target`, `from`, `arrive`, `leave` and `to`. For a visible spring set positive `travelM` and peak `forceN`. Read `physics.presses` after reopening. See [fingertip contact](MECHANICS.md#fingertip-contact). |
| `look` | Aim at world targets through the neck and, optionally, the spine. Use `lockGaze` for neck compensation and `preserveSupport` for a grounded turn. See the [walking glance](agent/turn.json). |
| `retime` | Scale, nudge, stagger or duplicate a selected range of key markers on the specified controls. Remeasure against the physical schedule. |
| `audit` / `stabilize` | Check full-body motion, or try plant, balance and airborne corrections. Use `audit` with `trace:true` for solved per-sample evidence. |
| `keys` | Optional `controls`. Returns sorted marker times and per-channel curves, including handles and modifiers. Channel values use the graph editor's units, including centimetres for translation. |
| `key` | Supply `frame` and a map of `controls`, `bends` or both. Example below. New values insert or replace specific channel groups without keying unrelated groups. Optional outgoing `interpolation` is `linear`, `step` or `bezier`. |
| `reach` | Supply `frame`, active `control`, world `p` and optional Body follow `strength` from 0 to 1. Use `hips`, FK `wrist_l` or `ankle_l`, IK `hand_l` or `foot_l`, or their right-side equivalents. Returns changed controls, requested and actual positions and `errorMeters`. Check the residual for unreachable targets. |
| `balance` | On a full-body base clip, bake foot contact, momentum, reach and gaze into editable rotations. Both legs in IK enable pelvis rotation and weight transfer. A free FK arm swings with shoulder inertia. Optional `strength` is greater than zero and at most 2, with a default of 1. Optional `carry` follows the requested shoulder with an unparented prop whose IK hand is already attached to it. Returns keyed times and the full clip check. |
| `copyPose` | Supply `from` and destination `frame`. Copies sampled active-layer values. Defaults to animated controls enabled at both frames. Animated grip also works in FK. Supply `controls` for explicit controls. Existing mode switches and attachments stay in place. |
| `mode` | Supply `frame`, `limb` (`arm_l`, `arm_r`, `leg_l`, `leg_r`) and `mode` (`fk` or `ik`). Uses the editor's limb matching. |
| `moveKey` / `deleteKey` | Supply `control` and `frame`. Moving also requires `to`. Operates on the full timeline marker, including attachment events. Occupied destinations and removal of a channel's final key are rejected. |
| `rules` | Read settings, patch geometric bends with `set`, patch individual bones with `bones`, set a timing profile with `motion`, or define a contact scene with `physics`. Overrides travel with the clip. `reset: true` clears all four groups. |
| `validate` / `fix` | Supply `frame` for one pose, or omit it for the whole clip. Validation never edits the clip. Fix returns `before`, `changes`, `blocked` and a remeasured `after` report. |

```json
{
  "operations": [
    {
      "op": "rules",
      "set": { "elbow_l": { "maxDeg": 125 } },
      "bones": { "head": { "maxTwistDeg": 50 }, "index_02_r": { "maxSplayDeg": 12 } }
    },
    {
      "op": "key",
      "frame": 8,
      "controls": {
        "hips": { "p": [0, -0.04, 0] },
        "chest": { "rotationDeg": [4, 8, 0] }
      },
      "bends": { "elbow_l": 135, "knee_r": 50 }
    },
    { "op": "validate", "frame": 8 },
    { "op": "fix" },
    { "op": "validate" }
  ]
}
```

For whole-body motion, use a whole-clip `validate` with `"motion": "run"` for a running cycle, `"motion": "heldRun"` for a two-handed carry, or `"motion": "transition"` for a change between held poses. These checks sample local rotation and translation on every solved bone, including fingers and helpers. They check speed, acceleration, easing and sudden changes. Running checks include the loop seam and look for joints that are unexpectedly static. A still grip or a fixed toe is allowed. The carry and transition checks also measure elbow motion relative to the shoulder line. Inspect `timing.bones`, `timing.arms` and `failures` for affected channels and frames. The checks leave the clip untouched. Correct the driving curves and repeat the same validation. Omit this option for intentionally stationary poses. To keep the check on a clip across edits and exports, set `{ "op": "rules", "motion": "heldRun" }` before saving the project. Use `null` to clear only the timing profile. Single-frame checks skip timing. Automatic pose fixes leave timing issues for a curve edit.

To add weight to a blocked animation, inspect the original keys and sample both hands and feet first. Run `{ "op": "balance", "strength": 0.85 }` once on the source clip. To keep a two-hand attachment together, use `{ "op": "balance", "carry": { "control": "prop:crate", "side": "r" } }` with the prop ID and leading side from that clip. The other hand keeps its existing parent. A fixed handle with world-space IK should omit `carry`. Optional `support` takes a list of pressure cues for the IK legs. Use increasing integer frames from zero through the end of the clip and repeat the first contact at a loop seam. For example, `[{"frame":0,"left":1,"right":0},{"frame":8,"left":0,"right":0},{"frame":12,"left":0,"right":1}]` describes a 12-frame take with left support, flight, then right support. Intermediate weights from 0 to 1 work for double support. The solver estimates support from the ankles when this list is omitted.

For an authored running cycle, add `"gait": "run"` to `balance` and include explicit `support` keys. Block out the travel and footprints first. Both legs need IK and a swing bracketed by pressure on that foot. The solver measures the distance between the hips, moves the recovering foot around the other leg, follows the shifting center of mass with the knees and damps lateral sway on a carried object. It writes editable foot and knee curves. Planted feet retain their authored transforms unless you also pass `soles`.

Add `"runHips": "authored"` when the run already has a keyed pelvis path. This keeps the keyed position and rotation while solving foot roll, knee recovery and upper-body motion. The pelvis can still shift for leg reach. Omit this option for the pressure-driven pelvis solve.

For heel strike and toe release, supply `soles` with arrays `l` and `r` of 4 to 512 hull points per shoe. Each point is a three-number offset from its ankle in root-aligned rest coordinates, in meters, with Y up and Z forward. Include the heel, sole, toe and bevels. Block each stance with flat footprints at the desired floor height. The solver rotates the rigid foot around successive contact edges and adds clearance during recovery. Check the contact point on the moving ground and inspect the seam from the side and rear.
 This pass changes the base curves, so start another take from the original when tuning strength. Enable a full-length loop with a repeated endpoint for a periodic solve. Use integer keys and bake active overlays or driven tracks first. Check the rendered preview for surface contact and save the checked result to a new file.

Control patches are active-layer track inputs, in the same space as `read.controls[id].raw`. Use `p`, a unit quaternion `q` or `rotationDeg` in the track's Euler order, hand `grip` with five values, or camera `fov`. FK bone controls are offsets from rest. Use `reach` for a spatial goal and `bends` for a solved angle. Body follow is limited to eligible body clips. The checker measures the authoring skeleton, including motion proportions, IK/FK, layer blending, mirrors and attachments. A standard pose check omits cloth and collision. Physical audits add the specific contact and obstacle tests described in the motion guide. Inspect a separately retargeted preview mesh independently.

## Agent checks and repairs

Choose settings for the intended action and character. Respect saved overrides. Correct a failing movement instead of raising a bound to make it pass. The manual editor never shows these settings, clamps playback or prevents saving a pose. Geometric rules measure a pose. A whole-clip [physical audit](MECHANICS.md#read-the-evidence) also estimates force, moment, floor support, flight and collisions from motion over time.

**Whole skeleton.** The agent evaluates every bone in the authoring skeleton, even when a first-person view hides some of them. Hidden controls remain unavailable for edits. Each profile in `describe.boneLimits` gives the supported fields for that bone. Patch only those fields. Each accepts `enabled`. An unknown bone, an unsupported field or an invalid value aborts the batch.

| Check | Measurement |
| --- | --- |
| `maxSwingDeg`, `maxTwistDeg` | Direction change and absolute axial roll relative to local bind orientation. The master allows travel and heading while restricting tilt. |
| `minFlexDeg`, `maxFlexDeg`, `maxSplayDeg` | Signed flexion and lateral swing in the bind bend plane where applicable. IK supplies the limb's bend plane. Finger measurements include hand grip. |
| `maxLengthChangePct` | Absolute percentage change from a rest segment's length. Reports `measuredPct` and `limitPct`, with angle fields set to null. |
| `maxOffsetDeg` | Change in direction of the parent-local translation. Catches sideways offsets even when the length stays constant. |
| `maxDeviationDeg`, `maxDriftMm` | A helper anchor's rotation and position relative to rest, or a follower's errors against its driven end. Drift uses `measuredMm` and `limitMm`. Repair the source of a derived bone. |

**Elbows and knees.** Independent `set` rules on `elbow_l`, `elbow_r`, `knee_l` and `knee_r` accept `enabled`, `minDeg` and `maxDeg`. These check the actual angle between consecutive solved segments in both FK and IK. Straight is 0° and fully folded is 180°. Axial twist alone cannot trigger a bend failure. Turning off a geometric check leaves the individual bone's other checks in effect. A degenerate segment returns `unmeasurable` with null angle fields.

Bounds are inclusive with a numerical tolerance of 0.0001. A clip scan samples all integer display frames, fractional keys, mode events and any saved draft frame. It cannot guarantee a continuous bound between samples. An example entry in `failures` follows.

```json
{
  "kind": "bend", "id": "elbow_l", "bone": "lowerarm_l", "joint": "elbow", "side": "left", "frame": 8,
  "mode": "fk", "control": "forearm_l", "rule": "maxBend",
  "measuredDeg": 135, "limitDeg": 125, "excessDeg": 10
}
```

`fix` projects an offending rotation onto its allowed range, restores damaged segment lengths or adjusts IK targets. It repairs violating keys first and rechecks the intervening samples. It preserves the existing limb modes. The solver may add keys. Run a whole-clip check after any single-frame edit. Inspect `blocked` and `after.failures` for unresolved constraints. Locks have the editor's meaning. They block new keys but allow editing an existing key. Saved unkeyed previews can be read and validated. Key or discard one in the editor before editing the clip.

## Custom rig files

```sh
node scripts/pose-agent.mjs --in source.poserig
node scripts/pose-agent.mjs rig-job.json --in source.poserig --out take-02.poserig
```

A native rig has one timeline. Omit `--clip`. Use `describe` to find the joint indices, pins, keyed frames, and all parent-to-child links. The child index identifies the bone. The parent is its pivot. Joint zero is the movable root with no incoming bone. The example below assumes an existing rig with joint 2 and at least 9 frames. Inspect the rig before choosing a target.

```json
{
  "operations": [
    { "op": "read", "frame": 0 },
    { "op": "rules", "bones": { "2": { "maxSwingDeg": 75 } } },
    { "op": "reach", "frame": 8, "joint": 2, "p": [0.3, 1.2, 0.1] },
    { "op": "validate", "frame": 8 },
    { "op": "fix" },
    { "op": "validate" }
  ]
}
```

Use integer frames. `key` accepts a sparse map such as `"positions": {"2": [0.3,1.2,0.1]}`. It writes explicit world positions. `reach` uses the editor's drag solver, respecting pins other than the grabbed joint. `copyPose`, `keys`, `moveKey`, `deleteKey` and `sample` operate on full positional poses. `read` returns positions and link metrics. `rules.bones` accepts `enabled`, `maxLengthChangePct`, `maxSwingDeg` and, where the pivot has an incoming link, `maxBendDeg`. Overrides stay with each link on save and when indices change.

Every link is checked, including tips, branches and arbitrary names. A link's swing uses the rest direction carried through its parents. A bend uses the actual angle between the pivot's incoming and outgoing links. Positional files have no independent axial roll channel. The agent checks authored motion using the same interpolation as the rig editor, before the optional dynamics pass. Automatic fixes carry descendants along and block any change that would move a pinned branch. The native codec preserves the embedded model, paint, contacts, obstacles and dynamics settings.

## Local live session

Run `npm run dev` and open `http://127.0.0.1:5173/?agent=1`. Once the Animate workspace is ready, run these calls in that tab. They use the existing active clip and its timing. No localhost command endpoint is opened. The bridge is absent in ordinary sessions and production builds.

```js
const agent = window.poseStudioAgent;
const view = agent.run([{ op: 'describe' }]);
const ops = [
  { op: 'key', frame: 8, bends: { elbow_r: 85 } },
  { op: 'fix' },
  { op: 'validate' }
];
const preview = agent.run(ops, { dryRun: true, expectedVersion: view.version });
if (preview.ok) {
  agent.run(ops, { expectedVersion: preview.version });
  agent.seek(8);
}
const bytes = await agent.exportProject();
```

On a fresh body clip, preview a new [case carry](MECHANICS.md#carry-a-case), [spring press](agent/press.json), [door](agent/door.json), [staircase](agent/stairs.json) or [beam crossing](agent/step-over.json) with `agent.run(ops, { dryRun: true })`. To commit it, use `await agent.runWithAssets(ops, { expectedVersion: preview.version })`. Storage verifies the model hash and the bridge rechecks the active document after the asynchronous import. Avoid overlapping edits. An ordinary synchronous call cannot create a new asset.

A dry run leaves the viewport, history and playback alone. A committed batch pauses playback and uses one ordinary undo step. The optional version guard rejects stale edits. `exportProject()` returns native `.pose` bytes with embedded assets and leaves the user's file and save state alone. Use the CLI for long unattended scans.

Run `npm test -- tests/agent` to exercise the example, failure cases, file preservation, FK/IK, animation layers and live editing.
