# Animate a person interacting with a scene

Start with a new full-body Manny clip. Use Node 22 in the agent-enabled project with its locked dependencies. Each command below uses a new output name. The two JSON files are complete editable jobs.

```sh
node scripts/pose-agent.mjs docs/agent/door.json --out entry.pose
node scripts/pose-agent.mjs docs/agent/stairs.json --out climb.pose
node scripts/pose-agent.mjs --audit --trace --in entry.pose
node scripts/pose-agent.mjs --audit --trace --in climb.pose
node scripts/pose-film.mjs --in entry.pose --view backQuarter --replay side --detail handle --track --require-forces --out entry.mp4
node scripts/pose-film.mjs --in climb.pose --view profile --second backQuarter --track --require-forces --out climb.mp4
node scripts/pose-export.mjs --in entry.pose --out entry.glb --require-forces
```

The [Pose Studio skill](../../.agents/skills/pose-studio/SKILL.md) can run this sequence from another working directory. Resolve the launcher from the repository root first. The launcher checks the whole clip, reopens the candidate and verifies the movie before releasing it. Keep the report with the working files. Use fresh paths in existing directories.

```powershell
$pose = (Resolve-Path '.agents/skills/pose-studio/scripts/pose.mjs').Path
node $pose --door r --door-kg 17 --open-deg 84 --film entry.mp4 --replay handle --size 1920x1080 --out entry.pose --report entry.json
node $pose --stairs 5 --lead l --rise-mm 175 --run-mm 315 --film climb.mp4 --track --size 1920x1080 --out climb.pose --report climb.json
node $pose --in entry.pose --video grip.mp4 --around handle --slow 3
node $pose --in climb.pose --video toe.mp4 --around tread --slow 3
```

These launcher settings produce the [door movie](videos/Open-and-pass-through.mp4) and [stair movie](videos/Stair-ascent.mp4). The stair movie uses the launcher's default 4.96 seconds, rounded to end frame 149. The editable stair job above uses a slightly faster ascent ending at frame 145.

Use `--video` for a quick two-view inspection and `--film` for a Blender render. `--fps`, `--seconds` and `--substeps` set the display rate, duration and number of force intervals per display frame. The launcher defaults to 30 fps. At 30 fps it uses three force intervals per frame. Motion is in metres, +Y is up and the actor starts facing +Z. Hand and foot sides are the actor's.

In the manual editor these clips open with a view of both the character and the scene. Use the home view to restore this angle. Orbiting and scrubbing leave authored camera keys unchanged. A fast inspection video or a film has its own camera choices.

## Unlatch, push, release and walk through

[Door job](door.json) uses `{"op":"door","side":"r"}`. The chosen hand controls the latch side. The hinge is on the other side. The rig looks at the lever, turns through the spine, reaches over it and takes the load. The hand depresses the lever and accelerates the panel away. As the door swings clear, the fingers unwind, the arm leaves along the moving handle's tangent and the body steps through.

| Input | Default | Meaning |
| --- | --- | --- |
| `side` | `r` | Choose `l` to mirror the setup. |
| `widthM` | 0.95 | Panel width. The launcher accepts `--door-width-mm`. |
| `handleHeightM` | 1.085 | Spindle height above the floor. Use `--handle-mm`. |
| `massKg` | 17 | Door mass. Use `--door-kg`. Body mass is separate in `rules.physics.massKg`. |
| `openDeg` | 84 | Opening after coasting to rest. Use `--open-deg`. |
| `latchDeg` | 22 | Lever rotation required before swinging. |
| `dampingPerS` | 0.8 | Viscous hinge damping divided by rotational inertia. |

Use a take of 3.95 to 5.6 seconds. Allow room for a heavier or slower swing. `describe` includes the supported input ranges. Inspect the returned hand solve, foot marks and turn. The generated project contains ordinary world-relative tracks for the jamb, leaf and lever, with matching embedded meshes.

Read `physics.door` on the last whole-clip result. Check `touch`, `unlock` and `release` against the film. `peakHandErrorMm` measures drift of the material grip. `peakGripGapMm` checks thumb opposition and two curls. `peakSkinPenetrationMm` checks deformed hand vertices against the handle and stems, including the approach and withdrawal. There are extra geometry samples around contact. `peakPlacementErrorMm` measures displaced landmarks on the frame, leaf and lever. Other body segments use capsule tests. The half-speed handle replay hides the fixed frame for visibility. The complete geometry stays in the wide shot, project, audit and GLB.

The solver fits a push pulse to the requested final angle and duration. If the lever would travel beyond the calibrated working reach, it delays the latch and shortens the pulse. Read the actual event frames from the saved take. A uniform leaf has hinge inertia `massKg * widthM² / 3`. Applied torque accelerates it against dry and viscous friction. After release, hand force is zero and the leaf coasts to its first zero velocity. A torsional spring on the lever sets the downward force. The equal and opposite hand load feeds the body and foot solve. A heavier panel can follow the same timing by requiring a stronger push. Inspect the peak forces and per-sample `door`, `loads` and `dynamics`. These are model estimates. The latch has an ideal release and negligible moving mass.

If a keyed edit breaks the grasp, inspect `doorGrip`, `leverPenetration` and `handSlip`. Try `node $pose --in edited.pose --fix --out corrected.pose --report correction.json --require-forces`. The repair targets existing wrist and finger keys within a failed hold. It preserves the hand's timed release and refuses a displaced fixture. For `doorPlacement`, restore the affected prop or regenerate the interaction with new geometry. If the shoulder has moved past reach, repair the arm path. Inspect both sides of the opening again.

## Climb a flight of stairs

[Stair job](stairs.json) uses `{"op":"stairs","steps":5,"lead":"l","riseM":0.175,"runM":0.315}`. Set `steps` to the number of risers. The trailing foot joins the lead foot on the top landing. Set `widthM` for the flight width and `clearanceM` for the extra swing arc. The default rise and run are 0.165 and 0.33 m. Start with a duration near `0.62 * (steps + 3)` seconds, including preparation and settling. Use at least 24 fps for either action.

Each foot has a declared support span and a flat footprint on the actual tread. Pressure, hip height, toe roll, knee reach, torso rotation and arm swing are coordinated through the transfer. Only points on a supporting tread or the approach floor can carry weight. During double support, the force solver uses the actual heights of both patches, including the moment due to horizontal force at different elevations.

Read `physics.staircase.steps` and inspect the side, lift, landing, knee bend, peak supported load and missing samples. Each `edges` entry records the first overlap of the moving sole with that tread. Use this value to check the toe passing the nosing. The later minimum often approaches zero on a correct plant. `comRiseM` and `potentialGainJ` measure the body's actual change in height and gravitational energy. In a solved trace, `dynamics.cop` is the average contact position weighted by normal force. `wrenchPlanePoint` records the separate plane intersection used to resolve forces.

A displaced staircase fails the placement check. A foot cutting into a solid reports `obstacleClearance` with the foot, side, frame, tread and signed clearance in millimetres. For an isolated dip within the swing, try `node $pose --in edited.pose --fix --out raised.pose --report step.json --require-forces`. The repair uses neighboring heights to reconstruct one existing vertical key. It commits only after the entire candidate passes with full force coverage. Check `frames` and `raiseMm` in the change record. A planted shoe, displaced staircase or broader path error needs its own edit. Review the approach to the flagged edge, adjust the swing or give the transfer more time, then rerun the full audit. Keep the declared floor and tread heights aligned with visible geometry.

## Other actions and boundaries

Use [a spring press](press.json) for a button or touch, [a case](carry.json) for a carried mass and [a beam](step-over.json) for an isolated obstacle. For custom gestures, use [world or prop-relative paths](../MECHANICS.md#world-space-paths-sampling-and-timing), declare material contact spans and specify any external loads. A positional constraint alone supplies no physical interaction. Inspect both the scene motion and the character's reaction.

These two generators cover a push-away lever door and upward travel on regular stairs. They author new takes and preserve existing motion. They do not infer arbitrary room geometry, pull a door toward the body or simulate deformable contact. Use the authoring skeleton for these interactions. Outfit checks have their own supported walking scope. GLB includes the generated scene. FBX carries skeleton motion only. Check validation, force coverage, the saved clip and the decoded video separately. A passing sample audit cannot prove that every surface clears continuously or that the movement looks human.
