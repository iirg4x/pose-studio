# Full-body animation and physical checks

Use these commands from the agent-enabled Pose Studio directory with Node 22 and the locked dependencies. Jobs run locally against the editor's own Manny solver and native `.pose` codec. Use [the main guide](AGENT.md) for general posing, layers, custom `.poserig` files, first-person clips and live transactions.

## Start with a complete take

```sh
node scripts/pose-agent.mjs docs/agent/overground.json --out walk.pose
node scripts/pose-agent.mjs --audit --trace --in walk.pose
node scripts/pose-preview.mjs --in walk.pose --out walk.png --frames 0,21,34,39,57
node scripts/pose-preview.mjs --in walk.pose --out walk.mp4
node scripts/pose-film.mjs --in walk.pose --out review.mp4 --view side --track --second threeQuarter
node scripts/pose-export.mjs --in walk.pose --out walk.glb
node scripts/pose-export.mjs --in walk.pose --out walk.fbx
```

For a first pass choose the [overground walk](agent/overground.json), [impulse jump](agent/launch.json), [reversing wind](agent/gust.json) or [torso rotation](agent/spine.json) job. The [spring walk](agent/stride.json) exposes stance compliance. The [timed walk](agent/walk.json) and [timed jump](agent/jump.json) support existing schedules. The [plant and reach](agent/repair.json) job deliberately slides the feet and moves a hand away from its mark. Compare the first audit with `stabilize.before`, `stabilize.after` and the final audit. The [high step](agent/high-step.json) demonstrates joint correction separately.

1. For existing files, select the intended clip with `--clip ID`. Inspect `describe`, `keys` and a short `sample` before editing. Preserve unkeyed work and existing limits. Keep numerical settings and raw checks private to the agent.
2. Specify world contacts, gravity, relevant loads and obstacles. Establish where weight is borne, where pressure can move and when the body is in flight. An unmarked foot is free when a contact list exists.
3. Block motion, inspect solved positions, correct errors and check a complete clip. Review a fixed side view and a three-quarter view at playback speed, including release, contact, recovery and any loop seam. A good physical score can coexist with unconvincing timing or acting.
4. Save to a fresh path and reopen those bytes with the same clip ID and checks. The native authoring command can save a failing take for diagnosis. Only deliver a passing result. The skill launcher stages and reopens before releasing a project. The separate GLB/FBX exporter checks the clip and reimports the baked samples.

All commands refuse to overwrite existing files. Exit 0 indicates success, 1 indicates outstanding checks and 2 indicates a rejected command or file error. Inspect `checked` as well as `ok`. A successful read has no validation guarantee.

## Authoring commands

Use an ordered JSON `operations` array. A new take also needs a `create` object with a name, fps and inclusive end frame. World axes are right-handed. Y is up, +Z is the mannequin's forward and +X is its left. Positions and offsets use metres, times use frame numbers, quaternions are unit `[x,y,z,w]`, and rotations with a `Deg` suffix use degrees.

### Driven motion

Use a fresh body take for generators. Set the scene before the generator and end with an audit. For a new impulse jump use the following job.

```json
{
  "create": { "name": "Push off", "fps": 30, "end": 84 },
  "operations": [
    { "op": "rules", "physics": { "massKg": 75 } },
    { "op": "jump", "takeoff": 26, "impulseNs": 165, "loadSeconds": 0.58 },
    { "op": "audit", "trace": true }
  ]
}
```

- For `jump` with `impulseNs`, specify the net upward push after supporting body weight, in N·s in still air, before velocity-dependent drag. Omit `land`. Loading, push, release, flight, touchdown and recovery are integrated from rest. A descending crossing chooses the nearest contact frame. The controller keeps the integrated position and velocity and flexes the legs to absorb impact. Static vertical wind is supported. Keep a vertical launch symmetric, with no payload, other forces or time-varying wind.
- Read `land`, `launchMps`, `measuredRiseM` and the `drive` record with impulse, air loss, simulated height, crossing, landing speed, force, residuals and integration rate. To compare masses, change only `massKg` and rerun on a fresh take. The same impulse accelerates a heavier body less. Optional `loadSeconds` changes the loading time. `stiffnessNpm` and `dampingNsPm` tune the effective landing spring and damper.
- For `walk` with `"drive":"spring"`, each step changes the target leg length. A vertical spring integrates load and velocity. A separate horizontal solve accounts for support, drag and the angular momentum of the moving segments. The two controller parameters above tune stance. Use the same footprint options as the timed walk. Start without an attached payload or applied load. Check for missed pressure, traction and roll intervals.
- For `react`, specify wind or applied forces. The planted body initially moves under the external input. A filtered load drives the delayed counter-lean, counter-rotation, arm and gaze response. `responseSeconds` sets the sensing time constant. `stanceWidth` is the full distance across the feet, `stagger` the signed difference in forward position, and stiffness and damping set effective stance impedance. Positive stagger puts the left foot ahead. The angular cue for a point load uses its bind-pose lever arm. The final audit measures the moving arm and body again. This generator assumes fixed feet and no carried payload. A stronger disturbance can require a recovery step, which should be staged separately.
- These modes default to a regional torso mass and sample-spaced dynamics. Keep body mass, load schedule and gravity grounded in the scene. The returned curves remain editable. Re-audit after any timing or pose edit. The checks assess the actual solved take, including subframes.

### Torso rotation

```json
{
  "op": "spine",
  "additive": true,
  "points": [
    { "frame": 6 },
    { "frame": 18, "flexionDeg": 12, "twistDeg": -19, "sideBendDeg": 4 },
    { "frame": 32 }
  ]
}
```

Use one or more ordered integer frames on a direct, editable body base. Omitted axes are zero. Points use forward flexion about X, twist about Y and lateral bend about Z, composed in YXZ order in the pelvis-relative bind frame. Positive twist faces +X, positive side bend moves the head toward −X. Targets interpolate along quaternion arcs using smooth timing. Optional `weights` gives five nonnegative shares from low to high, normalized by the command. The third control is `chest` on `spine_03`. The command changes rotations only. It preserves each link length, all translation channels and unrelated tracks.

The default replaces the existing curvature inside the window. With `additive:true` the correction composes over the original rotation at every sampled frame. Optional `responseHz` and `dampingRatio` create a delayed, damped follow-through with an independent response on each joint. Provide a hold at the end so the response can settle. Compare `measured` with the targets. If a new bend changes a contact, pressure or airborne moment, adjust the action and check the whole clip again.

Body `read`, `sample.frames` and `physics.samples` expose `spine.pelvisToChest` and `spine.joints`. Each joint names its bone and control and measures rotation, `lengthMm` and `lengthChangeMm` on the solved rig. Total rotation excludes rigid root and hip rotation. Inspect relative timing at the lower back, ribs, shoulders and head in the trace and in motion.

### Looking at a moving mark

The [walking glance](agent/turn.json) turns the head toward a world mark as the body walks past. Use `look` on a direct FK body. Provide `points` containing ascending integer `frame` and world `p`. The head's rest-frame +Z is the reference direction. This controls the neck and head. Eye motion needs a face rig.

- Use `spineShare` to spread part of the turn down through five spine joints. Zero keeps it in the neck and head. With `responseHz` and optional `dampingRatio` the head can lead the ribcage. `lockGaze:true` uses the remaining neck motion to compensate while the torso is still turning. Include a waypoint to choose a direction for a mark directly behind the head.
- Inspect `measured` at each mark and `worst.errorDeg` on the sampled interval, including between display frames. Optional `requireDeg` rolls back if the worst miss exceeds the request. Any native bone or physical failures are still reported separately.
- Both `look` and `spine` accept `preserveSupport:true` on a grounded take such as the spring walk. This first measures the pressure track and COM height before the edit. It refits hip position over the take for the new momentum, leaving the rotation of the hips, root and foot targets intact. The extra hip edit appears in `controls`. Read `support` and recheck the distribution of floor forces. An infeasible twist can still require a slower turn or different footfalls.
- This pass assumes an upright root that may translate and turn about world Y, direct base controls, IK legs, FK arms, declared continuous floor support, a static floor, the standard body and no extra applied forces. On a clip with three or four subdivisions, the aim, spine rotation and support refit write the full sampling grid. Keys between grid points remain protected. The grounded refit includes masses carried on bones. A prop with its own independent motion has no known load path through a particular arm. It preserves the pressure request it finds, so first correct any existing foot or support errors. Leave it off for a free jump, then check flight and spin independently.

#### A passing glance

Use `{"op":"glance","from":68,"arrive":82,"leave":105,"to":123,"target":[-2.7,1.39,5.38]}` to turn toward a fixed world mark and return to the original animation. The [passing glance](agent/glance.json) includes acceleration, a change of attention and the final stop. The neck leads the ribcage. A damped response follows the target throughout the window. The beginning and end return to the original local rotations.

- Provide integer `from` and `to` frames. Optional `arrive` and `leave` define the intended hold. Leave at least two frames to turn and two to return. The default uses the clip rate to choose both transitions.
- `attention` scales the part of the turn carried by the head and torso, from above zero to one. It defaults to 0.86. Set `spineShare` to route more or less through the ribs and `responseHz` to adjust response speed. Read `peak` for the observed turn relative to the input motion. The `worst` miss covers the hold only. Some miss is intentional. Use `look` for moving marks or a precise head lock.
- With declared contacts, `glance` defaults to `preserveSupport:true` and uses the grounded refit described above. The hip position can change before and after a turn. The rotation edits stay within its window. Use a non-looping take for a single passing event. Recheck foot forces, swing clearance and the arm nearest the torso. The solve does not animate the eyes.

### Hand gestures

Try the [greeting](agent/greeting.json). The walker carries a case on the left, turns toward a person, raises the free hand as the last step lands, waves twice and lowers the hand. For a directional point, use a separate mark. For example, this operation points toward the right of the original path in that take.

```json
{"op":"gesture","kind":"point","side":"r","from":113,"arrive":139,"leave":173,"to":202,"target":[-2.4,1.28,5.5]}
```

- Set the four integer frames for departure from the source motion, arrival at the mark, release and return. The target is a fixed point in world metres. Keep it ahead or to the side, beyond the reach of the hand. The controller solves the moving shoulder and elbow plane, shares roll between forearm and wrist, and delays the individual fingers. A wave faces the palm toward the mark. A point aligns the visible index links. For a wave, set `beats` to one through eight and optionally vary `amplitude`. Allow time to raise and lower the arm and at least six display frames for each beat.
- Use the full-body base with the active arm in FK. Carrying or planting that hand blocks the gesture. The arm keys return to the original local values at the boundaries. With declared contacts, `preserveSupport` defaults to true. Use a grounded, non-looping clip with planted IK legs. Refitting the hips can affect the full interval of support. If pressure alone cannot absorb the added twist, the solver can turn the upper spine within the gesture and compensate at the neck. Check `controls` and `support`. Locked channels stay protected.
- Read `worst.errorDeg` over the hold and `measured` for the wrist, direction and aim error at important frames. Supply `requireDeg` when the aim needs to block a miss. Check `fastest` for the interval with the highest wrist speed in world metres per second. Each `sweep` reports inward and outward frames and the lateral span in metres relative to the moving shoulder and target. Check the final `audit` and its force coverage again after any further edit. Inspect the hand against the body and the intended mark in motion. This gesture does not solve a grasp or a physical interaction at the mark.

### Fingertip contact

The [button example](agent/press.json) looks toward a mark and presses it. Use `react` with `posture:"upright"` for a quiet standing start or start from a supported interval in a finite walk. The default `react` stance remains `"ready"` for larger disturbances. Plan a glance before the reach. Leave enough room for the wrist behind the mark. For the default standing figure facing +Z, the right hand is on the negative X side.

```json
{"op":"press","side":"r","from":9,"arrive":34,"leave":48,"to":73,"target":[-0.27,1.32,0.69],"travelM":0.016,"forceN":12}
```

- Give four ordered integer frames for reaching out, starting contact, ending contact and settling. Allow at least four, two and four display frames for these intervals. `target` is a world point in metres on the resting face. Optional `direction` points **into** the surface. It defaults to horizontal root facing at arrival. With no travel, the point stays fixed and the reaction is a sine-squared pulse, peaking at `forceN` (default 10 N). Set both travel and force to zero for a light touch. The local JSON operation defaults to this fixed geometry with a pulse. The skill's `--press` shortcut creates a visible button by default.
- Positive `travelM` mounts an upright panel with the centre of its button at the chosen mark, a world-bound post, and an independently animated cap. Use horizontal direction, 0.001–0.025 m of travel and 0.01–300 N at full travel. The prescribed cap stroke starts and ends at rest. The force on the finger opposes the inward direction. The audit measures the solved cap displacement along the spring axis and multiplies it by stiffness `forceN/travelM` in N/m. Editing the keys changes the force. The spring is ideal and massless. The motion is prescribed, with contact and loads checked by inverse dynamics. This is not a deformable skin, spring-mass or impact simulation.
- Use a grounded base clip with stationary supports, declared foot contacts, upright root, IK legs, FK arms and a free pressing hand. Finish other support edits first. Adding a press to an existing external load, a loop or an airborne take is unsupported. The approach folds the elbow then reaches through the shoulder, blends the fingers separately and uses a calibrated offset on `index_03_l` or `index_03_r`. The arm and support solves alternate. The moving arm's share of total mass contributes to vertical travel and to the pressure target in double support. Leg reach, friction, net moment and support are still checked on the entire animation.
- `worst` measures maximum tip error in millimetres during contact, including intervals between the baked keys. Use `requireMm` (default 2) to reject a miss. `poses` contains contact points on the authoring grid. `support.shift` describes the requested mass-height and pressure adjustments. A panel adds two ordinary project props with embedded GLBs. Use `runWithAssets` for live edits, or the headless CLI. The native project remains editable. GLB includes both prop tracks and verifies their transforms on import. FBX carries the skeleton only.
- For a panel read `physics.presses[]` for peak frame, force, travel, maximum tip error and placement errors. Trace rows carry `presses`, `contacts`, `loads`, `dynamics.jointLoads` and support forces. Additional contact samples are reported separately in `additionalFingerSamples`. They do not change the derivative clock. The signal measures a point on the bundled rig. Inspect the rendered surface and the rest of the hand as well.
- A hand contact can specify a `marker` on a finger of the same hand. The `offset` then lives in that bone's frame. `target` is world space or local to `relativeTo`. In `handSlip`, the marker names the affected bone and the hand control drives its curl. `buttonPlacement` identifies a displaced, rotated or scaled mount or an off-axis, over-travelled or unreleased cap. `buttonPenetration` checks for a pad passing through the face on approach, contact or release. Repair placement before refitting. On a generated panel `fix` can restore an existing index grip key or aim an existing wrist key within reach. It leaves the prop, support, other fingers and timing alone.
- For a fast inspection run the skill with `--video inspect.mp4 --around press --slow 3`. The camera faces the working hand and centres on measured peak reaction. Use `--film contact.mp4 --replay press` for a full-speed take and a newly sampled, half-speed insert around the same contact, with about 0.23 seconds of source on either side. The insert expects one visible panel in a single take.

### Doors and stairs

Use the [scene action guide](agent/scene-actions.md) to generate either take with embedded props. Inspect `physics.door` for the moving hand, contact forces, hinge and lever motion. Inspect `physics.staircase.steps` for the solids each shoe crosses, knee response and load on each support. Both jobs start on an empty full-body take and preserve the separate manual authoring workflow.

### Overground walking

Use the [eight-step job](agent/overground.json) on a fresh body for an ordinary walk on level ground. Check a plain walk before adding a gaze target or a deliberate turn.

- `{"op":"walk","drive":"overground","steps":8,"distance":4.72,"lead":"l"}` approaches from rest and settles with both feet level. Set `steps` to an integer from 3 through 80. Supply forward `distance` in metres, including the shorter first and braking steps. The last foot closes. The nominal step length is `distance / (steps - 1.4)`. For example, to change pace, choose a cadence in steps per minute and set the inclusive end frame to the nearest integer to `fps * (steps + 1.72) * 60 / cadence`. Inspect actual intervals after frame rounding. Test a fresh take for each change.
- Use at least 20 fps, a nominal step between 0.32 and 0.82 m and a step duration between 0.385 and 0.90 seconds. These are authoring ranges. A combination can still fail the physical checks. Start near the example. Use the timed controller for specific footprints, backward travel or paths with several distinct bends. Use `walk.carry` for a hand-held case. Keep other imposed loads, custom soles, pre-existing payloads, moving ground and spring constants out of this generator.
- `stanceWidth` sets the lateral distance between flat shoe centres. Use 0.135 to 0.34 m, with 0.152 m as the default. `clearance` shapes the swing and accepts 0.005 to 0.12 m, with 0.022 m as the default. Check the actual clearance around contact. Query `describe.overground` for ranges. The model rolls around a planted heel, transfers support across the sole and holds the forefoot as the rear of the shoe lifts. Toe motion is keyed independently of the ankle. Foot curves and planted pivots are fitted at subframes.
- The body follows pressure through both feet, accounting for link momentum and air drag. A leg reach calculation on the posed rig shapes height. The solve alternates horizontal balance with a smoothed vertical path, then refits pressure where the supporting patch changes. Five spine rotations, opposing arm swing and gaze stabilization are timed separately. This is a procedural controller with a reduced mass model and inverse dynamics. It cannot identify unique contact forces, internal muscle loads or an individual's gait.

#### Carry a case

Run [the one-handed carry](agent/carry.json) on a fresh body. Both `planWalk` and an overground `walk` accept `"carry":{"side":"r","massKg":12}`. Use `l` for the left hand. The mass belongs to the case. Keep the person's mass in `rules.physics.massKg`. To see the effect of weight, keep the same timing, distance, hand and seed, change only the case mass in both operations and compare the two films.

- The planner returns reusable settings. The generator controls the carrying shoulder, bends the spine away from the load, keeps the other arm free and solves balance including the case. A damped wrist follows the acceleration of the grasp with the case inertia about its handle. Its rigid handle follows the hand throughout the take. There is no pickup, handoff or release in this controller.
- The case works with turns, a passing glance and straight repeating walks. Check `gait.route` and `gait.review.rhythm` for timing and path. A loaded walk has `review.referenceExcluded:"loaded"`. The ordinary arm-swing reference and `refineWalk` assume empty hands.
- Read `physics.totalKg`, `physics.boxes`, `coverage` and the carrying wrist in the joint results. Use `audit` with `trace:true` for the solved centre, orientation, clearance, grip and attachment at each sample. Check that the same case ID appears in the video or GLB report. The generated case is a normal visible prop, embedded in the native project. Only a fresh take can generate it.
- If `openGrip` points to the carrying hand, use a whole-clip `fix` on a copy and recheck. It can restore existing grip keys on an unlayered, continuously held generated case. A `loadAttachment` issue needs a placement correction at the reported prop. Fixing the fingers cannot reconnect a detached prop. Keep failed samples out of a deliverable.

#### Step over a low beam

Try the [two-foot crossing](agent/step-over.json). Specify `"stepOver":{"heightM":0.12,"atM":2.4}` on both `planWalk` and the overground `walk`, or reuse the plan's operation. Use a finite straight walk with at least five landings. The marks need room before and after both crossing steps. The beam can accompany a hand-held case or rests.

- `heightM` is 0.025 to 0.18 above the floor. Optional `atM` is the beam centre in world Z metres. Leave it out to place the beam near the middle of the travel. `depthM` is 0.025 to 0.16 along Z, default 0.065. Width is 0.88 across X. `marginM` requests 0.015 to 0.075 of clear air above the box, default 0.04. These are controller settings. Start with four substeps at 30 fps or two at 60 fps.
- The plan preserves overall time and distance while changing approach, crossing and recovery steps. Read `crossing.index` as the zero-based landing index for the leading foot. It can differ from the first moving foot. Each shoe has its own rise, pivot and landing. The head inclines during approach, the arms spread and the pressure path is refitted. The leading and trailing foot distinction and separate placement and clearance observations follow [this overground study](https://pmc.ncbi.nlm.nih.gov/articles/PMC11174552/). The generated trajectories are procedural.
- Read `physics.crossings` for each actual pass over a floor box. Each entry gives the side, obstacle, time interval, lowest frame, world point, observed clearance and required minimum in millimetres. The solver clips the convex sole against the box footprint. Near an edge it evaluates extra subframes on the rig and bisects entry and exit. The count in `additionalSoleSamples` is separate from the body and force samples. The extra frames can put the minimum outside the regular trace. This is still sampled geometry.
- `obstacleClearance` uses `comparison:"minimum"`. A positive excess is the shortfall. Adjust the approach, room for the next landing or swing height and rerun both sides. Check `obstaclePlacement` before interpreting a visible near miss. `gait.steps[].obstacles` identifies the elevated swings, and `gait.review.crossing` separates the affected strides from ordinary level walking. Automatic level-walk refinement preserves the take.
- The beam is a world-bound prop embedded in the editable library, included in the preview and GLB. Check `physics.obstacleProps` against the movie's `props`. For an opt-in live generation use `runWithAssets`. For existing scenes set `marginM` on a stationary box rising from the floor and optionally bind a separate prop by its ID. The prop needs matching axes, centre and dimensions. Other collisions still use the scene's geometric proxies. This controller clears a bar. It provides no raised support surface for a stair or platform.

#### Plan and vary steps

On a body clip use `{"op":"planWalk","distance":5.52,"cycle":true,"rhythm":{"seed":23}}` to see the actual step count, release and landing frames, footprint centres and clearance before generating keys. It returns a ready-to-use `operation`. Choose the same fps, end frame and floor on a fresh clip. The planner does no physical validation and leaves the existing project alone. It ranks integer counts by step length and duration, then checks normalized footfalls against the authoring ranges. An explicit count or the length of `pace` fixes the number of steps.

Use `{"op":"walk","drive":"overground","steps":"auto","distance":5.52,"cycle":true,"rhythm":{"seed":23}}` to plan and generate in one operation. Automatic counts enable the varied controller. With a numeric count, provide a `rhythm` object to use it. A numeric walk without `rhythm`, `turn` or `carry` retains its original behavior.

- The [multi-stride loop](agent/rhythm.json) uses relative speed weights, one per landing. A larger value requests a faster step. The total duration and distance stay fixed. Use a gradual sequence to enter and leave a change of pace. The last step of a start-to-stop take still closes beside the planted shoe. `rhythm.pace` accepts 0.76 through 1.24. Avoid combinations that push individual steps outside the walking range.
- Keep `seed` fixed to reproduce a performance. Use a nonnegative 31-bit integer. `variation` from 0 to 1 controls correlated changes in stride, timing, width, clearance and arm excursion. It defaults to 0.7. The controller samples once per step. `favor` accepts `l` or `r` for a subtle asymmetric emphasis. `armSwing` scales excursion from 0.45 to 1.4. Keep a deliberate character choice consistent across shots.
- The contact clock shares phase velocity across landings. Ankle roll, lowering of the forefoot and reach reserve shape the foot path. For each strike, intersecting the reach circles of both legs gives a desired horizontal adjustment. The solver measures how shifts of pressure under the loaded feet affect each strike and fits them together. A compliant axial rotation uses the required free moment and upper-body inertia to redistribute rapid twists through the ribs and arms. The neck compensates for the change, and the mass solve recomputes the actual pressure. Inspect `drive.peakCounterturnDeg` and the final audit. These are reduced-model corrections, and a schedule can still be infeasible.
- Inspect `gait.review.rhythm.intervalMs` and `lengthM` for the count, range, mean and population standard deviation of through steps. `pairs` reports root-mean-square differences between successive complete strides of the same side, after time alignment and removal of net travel. It measures pelvis height and lateral movement, wrist advance, knee bend, torso twist and head pitch. A single two-step loop has no independent comparison. A deliberate gesture can account for a large difference. These observations do not affect validation.

#### Diagnose a start from rest

The [start example](agent/start.json) plans five steps, walks to a switch, glances at it and presses it. `rhythm.startFromRest` blends the first transfer, two opening swings, arm pickup and the transition into normal stride from 0 to 1. Use a finite, straight walk without a case or obstacle. `rest.beforeSeconds` delays the action. An explicit stance width or clearance takes precedence over the fitted default. The opposite heel can stay planted longer during the first transfer. Reuse the plan to preserve landing times, destination and the later event schedule.

`rhythm.footPlacement` blends heel spacing, knee direction, the swing shoe's yaw and bank, and the path of pressure through the supporting foot. It also coordinates toe-off with the other heel landing when foot roll is on. A value of 1 enables the full fit on a level unencumbered walk or cycle. JSON jobs default both fields to zero. Generated poses and explicit shoe models in saved projects remain intact. The two controls have different purposes. A continuous loop has no start. With a coarse sampling interval, the foot placement and roll controllers spread the heel and toe rotations over more time and allow the knee to bend on contact. The adjustment fades between 60 and 120 samples per second. This preserves the declared landing and lift frames and leaves the loop checks unchanged.

- Run `gait` and `audit` on the saved take. The `start` block uses the first two alternating swings after declared double support. It omits loops and ambiguous contact sequences. The event identifies the first foot, its lift and landing, then the opposite lift and landing. `from` and `to` bound a short review. Double support alone cannot establish that the actor was completely still.
- Compare `shiftMm` toward the supporting side, `heelAtLiftMm` on the leading foot and `dropMm` at the first landing, all relative to the beginning of the review. A positive drop is down. `pickupMps2` locates peak forward ankle acceleration in the first 70% of the swing. `stanceExcursionDeg` measures variation in support-knee bend while the other foot travels. `backPitchDeg` measures the trailing shoe at landing, positive for heel up. Wrist changes are forward relative to the pelvis. A large ankle acceleration with little shift or settling can read as a kick even with ordinary peak knee bend.
- Check `brakingMps2` as well. It gives the lowest signed forward ankle acceleration from mid-swing through heel-down. A gentler pickup can leave a sharper slowdown near landing. Look at the adjacent frames before editing.
- In `start.acceptance`, `lowPoint` gives the maximum pelvic drop in millimetres, with its frame, between first and opposite lift. `start.lowPointMs` measures its timing relative to heel-down. A positive offset means the pelvis continues to lower after contact. `verticalSpeedMps` at heel-down is positive upward. The `earlyRise` prompt checks event order, independent of the reference percentiles. Compare `pelvis` and `shoulders` at heel-down with the start. Positive `leadForwardDeg` and `leadDownDeg` mean the leading side rotated forward and down. `elbowBendDeg` follows each arm through first lift, first landing and opposite landing.
- Each entry in `start.review` identifies the frame, joint, side, value and units for inspection. These prompts never change validation. The reference is for unloaded, forward starts. A load or hand contact during the opening, a turn through more than five degrees, an obstacle underfoot or unusual travel or swing time suppresses these prompts. Check `start.comparable` and `start.referenceExcluded`. The measurements remain available. A later hand contact leaves the opening eligible. Derivatives depend on the sampling interval. Compare takes at the same rate. `steps[].release` and `steps[].landing` locate knee and ankle acceleration peaks around both ends of each swing. Inspect the highlighted frame and the neighboring poses.
- `gait.footPlacement` measures the signed gap between the horizontal projections of both articulated soles at the gait sample rate. Review `closest` and each run of `overlaps` together with the two vertical clearances. Negative values indicate intersecting projections. A raised shoe can pass above another. Neither a positive gap nor a clear projection proves that entire meshes remain clear between samples. `landings` reports heel spacing, lateral knee position relative to the hip-to-ankle line and shoe heading relative to the root. A negative spacing means the heels have crossed.
- Render `node scripts/pose-film.mjs --in approach.pose --out start.mp4 --track --view side --replay threeQuarter --detail start --require-forces`. A solo movie plays the full take then the opening at half speed. With `--compare revised.pose`, both shots cover the same opening interval on a shared clock, allowing up to 16 cm of transient root-path difference within that interval. The start review omits a later switch if its approach begins after the review. The full take keeps the switch.

**Reference and adaptation.** Matto Leeuwis, Nikki van Aerts, Ajay Seth and Patrick Forbes, [Data and code for *The energetic cost of human standing balance and gait initiation over a range of natural postures*, DataverseNL v1.1](https://doi.org/10.34894/RAWEHM), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), with the [accompanying study](https://doi.org/10.1371/journal.pcbi.1013522). We selected predictable forward starts in experiment 2, mirrored the leading side and aligned inverse-kinematic angles, markers and force records at estimated release, landing and opposite release. The analysis retained 286 starts from 19 participants with usable timing and tracking. We estimated the release events from declining vertical force and the landing from heel speed and height after most of the forward travel. We computed medians, rounded outer percentiles and timing profiles, then adjusted the controller for this skeleton, its articulated shoes and the available sampling rates. For upper-body timing we compared the shoulder markers, paired front and rear pelvis markers and the shoulder, outer elbow and wrist vectors. The recorded markers and rig landmarks differ. Individual trials can depart from these profiles. The recordings are not bundled.

#### Rolling contact and shared load

Unless a physical sole is already specified, the two fitted walking controls select `soleProfile` set to `contour`. This samples the underside of Manny's shoe at multiple stations from the rounded heel to the toe edge, including the medial and lateral sides. Its momentary support patch follows the lowest section. Use `flat` for the earlier model. Custom sole samples and a fitted contour are mutually exclusive. The contact surface is an approximation to the skinned mesh.

The pressure curves in `walkingPressure.ts` adapt [Horst et al., Mendeley Data v2](https://data.mendeley.com/datasets/svx74xcrjr/2) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We transformed force-plate coordinates into the direction of travel, reflected the foot side and aligned the landing, single support and push-off portions of the same 168 development trials. We fitted the forward and outward offsets to the shoe geometry. The pressure target does not bypass the friction and moment checks.

For moving double support on the contour model the solver first finds a feasible set of contact forces. It then prefers a compressive direction toward a common height to model braking and propulsion. The preference eases in as ground-relative horizontal speed increases from 0.25 to 0.65 m/s. Blending the two feasible solutions preserves the vertical loads, net horizontal force, turning moment and friction cones. If the redistribution fails to converge it keeps the original solution. See `compressiveSamples` and the trace's `dynamics.distribution.shearModel`. The division between the feet is an estimate. The same total force and moment can admit multiple solutions.

#### Wait, walk and settle

Use the [arrival example](agent/arrival.json) for a person who waits, walks 4.5 metres, looks at a fixed point and comes to rest. Both `planWalk` and `walk` accept the same `rest` object for a finite overground take. The object is optional. Omitting it keeps the original feet and start and stop timing.

- `beforeSeconds` and `afterSeconds` default to zero. The planner rounds each to the nearest frame and subtracts both from the clip duration before choosing the cadence. A positive interval needs at least one frame. The moving interval includes preparation, acceleration and braking. Lengthen the clip to add a pause at the same walking speed.
- `finishOn` chooses the support leg at the end. It defaults to the last foot to land. The starting weight is on the foot opposite `lead`. With both feet planted, the model can redistribute that weight in response to motion, a turn, a carried case or air loads.
- `staggerM` sets the final fore-and-aft separation of the shoe centres, measured along the final route heading. Choose 0 through 0.24 metres. The default is 0.14. The selected foot finishes ahead. The starting separation is half the final one. The relaxed shoe turns out during its swing and remains fixed after landing. An explicit `stanceWidth` also sets the standing width.
- Read `planWalk.rest` or `walk.drive.rest` for the resolved frame counts and sides. The first lift follows the initial wait and the last heel lands before the final settle. The spine, hands and head continue through this transfer. These are authored movement targets. The support solver fits leg reach, pressure and axial response to the resulting body motion.

For a checked take with declared contacts, `physics.standing.start` and `.finish` measure the opening or closing double support next to a single-foot step. Their `from` and `to` span the contact. `window` describes the samples used for `meanFraction.l` and `.r`, the two average shares of vertical load. Use up to 160 ms nearest the outside edge, shortening the window for brief contacts. The exact endpoints cannot supply a centred acceleration. Missing force solutions give `complete:false`, `missingFrames` and a null mean. The shares describe one feasible force distribution. Compare them with the desired sides and review the motion in a fixed view. Loops, flight boundaries and continuous two-foot stands do not provide these walking transitions.

#### Torso rotation through contact

The [trunk example](agent/trunk.json) uses `rhythm.trunkFollow:1`. A JSON job without the field keeps the earlier motion. A value from 0 through 1 blends toward coordinated hip, rib, shoulder and head directions. The solver distributes local rotation over five spine links and compensates at the neck in the travel frame. It preserves the span of each vertebral segment. Pace, starts and braking still affect lean. The first twist correction allows more of the specified motion through. The later pressure and contact corrections remain active. When `footRoll` is on, the leg targets, toe release and approach to the heel also account for the new hip path.

The level-walking motion curves adapt the [Horst et al. recordings](https://data.mendeley.com/datasets/svx74xcrjr/2) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We aligned the same 168 development trials at the two heel strikes and toe-off, removed the heading and mean orientation, and fitted low-order periodic curves to marker directions across the pelvis, trunk, shoulders and head. The fits use alternating lateral motion and a twice-per-stride lean. The spine arcs, angular gains and contact adjustments have been adapted to the rig. Marker directions approximate body segments. They cannot recover a specific person's vertebral angles.

Read `gait.trunk` to find a neck catch or sudden shoulder turn. For `head`, `ribs`, `pelvis` and `shoulders`, inspect `yawRangeDeg`, `rollRangeDeg`, `peakSpeed`, `peakAcceleration` and `rmsDegPerSec2`. The motion is relative to root heading. The shoulder line measures heading and tilt from the actual upper arm origins, without estimating pitch. Peak speeds and accelerations use rotation vectors on the solved motion, with a centred difference spanning approximately 25 ms on either side. The exact interval is in `halfWindowMs`. Compare like sample rates. A full loop wraps through frame zero. An intentional glance can be the largest event.

Use `physics.floorTwist.peaks.l`, `.r` and `.both` to distinguish peak demand under each foot alone and under both feet. Counts include samples where a pressure point and a vertical moment were defined. At each peak, in signed N·m around world +Y,

```text
freeMomentNm = bodyNm + externalNm + pressureNm
bodyNm = sum(segments[].orbitNm + segments[].spinNm)
```

Each segment's orbit term removes translation of the combined centre of mass. Spin accounts for rotation about its own centre. Payloads have their own entries. The external term subtracts applied forces and couples. The pressure term shifts the moment from the centre of mass to the centre of pressure. Drag through the centre changes the floor force. See the [force-plate equations](https://isbweb.org/software/movanal/vaughan/kistler.pdf) for the pressure-point convention. Segment contributions are sorted by magnitude and can cancel one another. The peak is a demand on the whole active contact patch. Check `physics.coverage` before treating it as a feasible reaction. Under double support it cannot establish how much each shoe twists. None of these descriptive peaks changes the pass criteria.

With the skill launcher use `--around head` and `--around torque` in a tracked video. The former selects the largest head angular acceleration. The latter selects the largest single-support moment magnitude when available, otherwise the double-support peak. Both use the reopened output, including fractional frames. Inspect a full stride before changing the approach or counterrotation.

#### From heel contact to the next step

Use the [eight-step example](agent/foot-roll.json) for ordinary level walking. A positive `rhythm.footRoll` brings the heel through contact, delays the last part of the toe peel and adjusts ankle recovery in the air. It also coordinates the release of the leading hip, the counterrotation of the ribcage and the height objective of the support solve. The hands still follow their own arcs. The world-space contacts, the skeleton's available reach and the pressure solve constrain the result. The optional blend runs from 0 to 1. A positive value defaults `transfer` and `stanceFit` to 1 when omitted. Prior jobs without the new option keep their movement.

Near extension a small change in reach can create a large change in knee velocity. After the height fit the solver smooths the measured knee bend, then solves for a small change in pitch around the incoming heel. `drive.heelCorrectionDeg` reports the largest change in degrees. The solver then recomputes mass, momentum and support before the audit.

Read `gait.steps[].landing` even on a short start or stop without a full stride. For the knee and ankle it gives the frame and peak magnitude of the world-space acceleration in m/s² during the 90 ms before and after contact. These are centred differences of positions on the solved time grid, with translated neighbours at a loop boundary. A finite clip uses only samples with both neighbours. Compare at the same `sampleHz`. The skill summary gives the highest knee peak and the corresponding step in `gait.peakLanding`. Inspect that frame and the motion on either side. A short acceleration peak is a diagnostic, independent of the reference bands.

The solver reduces toe shaping on short steps, outside the calibrated walking speed range and when the sampling rate cannot resolve short contact transitions. A short step can still put the knee near extension. With both `trunkFollow` and `footRoll`, the final heel fit also depends on the time resolution and can remain active when the toe profile tapers. Read `drive.rhythm.heelFit` for its blend and `drive.heelCorrectionDeg` for the result. See `drive.rhythm.footRoll` and `effectiveFootRoll` for the requested blend and applied fraction. The skill uses `--foot-roll 1` by default on straight unloaded walks with a fitted stance, aiming at 120 samples per second with two to four samples per display frame. Set `--substeps` to choose the grid. A JSON job uses its own physical settings.

Run `gait` on the saved animation. In `review.rhythm.footwork.observations`, each row gives the side and frame bounds of a complete straight stride, with the same phase clock as the stance review below. Check these measurements against a side view.

- `strike`, `accepting`, `push`, `release` and `swing` give the solved frame, phase, knee bend, forward shank angle, foot pitch, ankle rise and pelvis displacement. The reference for the foot and ankle is their own mean over 16 through 25 percent of this stride. Positive pitch points the forefoot down. `swing` finds the high ankle between 61 and 89 percent.
- `earlyYield` measures knee bend gained in the first 2 percent of the stride. `peakYield` locates the steepest two-point interval through 12 percent. `reversal` sums extension through 9 percent and locates the largest single drop. Check for a catch and an immediate straightening even if the strike pose looks right.
- `clearance` is the lowest sampled shoe point in the middle 60 percent of the following swing, with patch, frame and signed distance above the floor in mm. A negative value is below ground. A null means that window had no sample. Use the contact audit to check the rest of the swing. Inspect the actual mesh for visual clipping.
- `reference` and `cues` follow the stance conventions below, using the same 168 aligned strides. Marker coordinates and the two-link shoe on this rig differ. Treat a cue as a frame to inspect. It never changes audit acceptance.

#### When the supporting leg takes weight

Start from the [stance example](agent/stance.json) for an ordinary, unencumbered walk. It combines a measured free-arm path, pressure timing and `rhythm.stanceFit:1`. Without `footRoll`, a missing `stanceFit` selects the earlier movement. Values from 0 through 1 blend in an earlier completion of the swing, a smooth heel roll, more bend as the loaded leg carries the body forward and an opposing bend in the lower and upper spine. The default clearance accounts for the articulated toe. Explicit clearance, footfall locations and timing are preserved. The arc through the air is fitted against the fixed contacts, including a penalty on sudden changes in acceleration.

The fit tapers at slow and fast cruising speeds outside ordinary walking. Check `drive.rhythm.effectiveStanceFit` before comparing takes. The skill starts a straight unladen walk with the combined settings. Its `--stance-fit N` pins the requested blend before the speed taper. With an implicit foot roll, a failed new walk can be tried again with the original contact timing, followed by half stance fit and then zero if the stance was implicit too. An explicit `--foot-roll` keeps both settings fixed. Read `walkAttempts` for the choices and the first failure or force gap of each. The skill retains the original sampling grid, pace, destinations and all explicit inputs. It never retries an existing clip or a JSON job this way. For the original untuned arm and stance with loading guidance, pass `--arm-swing 1 --stance-fit 0`.

Inspect `gait.review.rhythm.stance.observations` for each complete straight stride. `from` and `to` are contacts of the same foot. Frames wrap into the clip at the loop seam. Each timing includes its phase `pct` on the aligned stride, the frame, the knee angle and change in pelvis height relative to the line joining the two contacts. The three contact landmarks are 0, 50 and 61 percent for the same-side strike, opposite strike and same-side toe release. The next strike completes the stride.

- Inspect `atStrike`, `accepting` and `loaded` at 0, 5 and 15 percent. A large `earlyBendDeg` followed by little or negative `laterBendDeg` can make the knee seem to snap back. Review touchdown and the next few frames from the side.
- `loadPeak` is the deepest knee bend in the first quarter. `extension` is the least bend from 22 to 46 percent. `crest` marks the high point of the pelvis in the first 45 percent. Check the timing of those events together with `physics.transfers`.
- `shoulderShift.towardFootMm` measures the shoulder midpoint relative to the pelvis at 10 percent of the stride. It removes the straight interpolation between the two endpoint offsets. A positive value indicates a shift toward the accepting foot. Inspect a front or three-quarter view before changing the spine.
- Each `cues` entry reports the joint, frame, metric, value, unit and direction. Use the side and stride bounds of its parent observation. `stance.reference` maps the metric to its 10th, 50th and 90th percentiles across the 168 aligned [Horst et al. walks](https://data.mendeley.com/datasets/svx74xcrjr/2) adapted under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). An external load suppresses the comparison. An incomplete stride or deliberate turn may have no observation. These are review cues for timing and have no effect on the physical audit.

#### An arm swing with a target distance

The [wrist path example](agent/wrist-path.json) requests 0.37 m of forward travel, measured between the back and front of the arc relative to the pelvis. Set `rhythm.wristTravelM` between 0.21 and 0.56 m. Try 0.26 for a quieter swing or 0.48 for a broader one. Choose either this target or the original `armSwing` scale. The fitted arc accounts for how the wrist moves inward, the elbow bends and the plane of the bend rotates. An analytic two-link solve uses the mannequin's upper arm and forearm lengths and bakes rotations into the normal editable tracks. The body and pressure solves still include the arms. A hand holding a case keeps its grip.

Inspect `gait.review.rhythm.wrists` for each complete straight stride. `travelMm` is the actual forward range on the stride axis. `lateralMm` is the side-to-side range. `forward`, `trailing` and `nearest` give signed offsets and frames. Nearest is the least outward distance from the pelvis centreline. Check surface clearance separately. A wrist with a payload on the hand has `loaded:true` and is excluded from the skill’s compact travel summary. Compare the sides in the film at the closest pass. Pace, side emphasis, starting and stopping, torso corrections and a later refinement can change the result. The nominal distance is a performance choice.

The curves in `wristPath.ts` adapt the [Horst et al. recordings](https://data.mendeley.com/datasets/svx74xcrjr/2) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We aligned right heel contact, opposite contact, right toe-off and the next right contact to 0, 50, 61 and 100 percent. We took median right-arm trajectories per participant across the same 168 trials and ranked the 57 participants by wrist travel. We used the lowest 14, middle 23 and highest 14, leaving three between each group. The fits retain a mean and three Fourier harmonics of each group median. The solver blends adjacent fits, rescales the forward excursion and mirrors the timing for the opposite arm. The three examples describe walking styles. They are neither a population standard nor a test of physical feasibility.

#### How weight passes between the feet

The [foot-loading loop](agent/foot-loading.json) walks eight steps, with a change of pace, at 30 fps. It solves the pose and support at four samples per frame. In a fresh take, use `rhythm.transfer` from 0 through 1 for the blend toward measured loading timing. Zero or omission in a JSON job preserves the original rhythm controller. The skill's straight, unloaded walking shortcut selects 1. Use this reference for ordinary straight walking on a level surface. Carried loads, turns and deliberately unusual motion can have very different loading.

- The timing and total vertical force profiles in `stepLoading.ts` are rounded adaptations of the 168 synchronized trials in [Horst et al., Mendeley Data v2](https://data.mendeley.com/datasets/svx74xcrjr/2), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Each transfer runs from the second plate's contact to the first plate's release. The incoming share is the second vertical force divided by their sum. Total force was normalized using the summed vertical impulses of both stances divided by the time for two steps. The support profile uses the median single-support section of the aligned force record. Timings, endpoints and amplitude have been adapted for this rig. The recordings stay outside the program.
- During double support the pressure target advances between the two footprints. During sole roll it moves into the smaller heel or toe patch before the flat portion leaves the floor. The solver fits the vertical acceleration shape while keeping both legs within reach, then adjusts turning moment and recomputes support. The reference sets a target. The actual forces come from the motion of the links, gravity, external loads and wind.
- Read `physics.transfers` with declared contacts, even without a trace. Each exchange between opposite single-foot supports names the arriving `side`, `from`, `to`, `wraps`, `durationMs` and `sampleCount`. On a loop the times stay in the original clip, so the last span may wrap through zero. `arrivingFraction.early`, `.middle` and `.late` estimate the arriving foot's vertical share at 20%, 50% and 80% of the overlap. `halfFrame` is its first upward crossing of half the load, or null without a crossing. `peakBodyWeights` covers the overlap. A single sample or missing force solution gives `complete:false`, null measurements and any `missingFrames`. Holds and hops have no exchange.
- A feasible split between feet can have several solutions. Check the direction and timing of the handoff, the knee accepting the weight, heel rise and the measured pressure. Inspect `physics.coverage` separately for whole-clip coverage. Use `rules.physics.substeps` before creating motion, especially for short contacts. Changing sample spacing later also changes the finite differences used to estimate acceleration. Refit at the intended spacing and check the reopened output.

#### Turn while walking

The [corner example](agent/corner.json) plans a right turn, slows slightly in the middle, looks into the bend and comes to a stop. In either `planWalk` or an overground `walk`, set `"turn":{"yawDeg":-90,"fromM":0.8,"toM":5}`. Positive headings turn left from +Z toward +X. Distances are metres along the ground path. Omitting both stations uses the entire path. A turn enables the varied controller and needs a start-to-stop take. For an abrupt turn, extend the bend or choose more, shorter steps.

- The integrated heading curve enters and leaves the bend with zero curvature. Each landing has its own world position and heading. The swinging shoe follows the arc around its supporting leg. The pelvis, knee targets, foot rotations and planted pivots are converted back to local controls under a turning root. Head and rib orientation anticipate the bend. Speed squared times curvature supplies the inward acceleration for the bank response. Pressure, link motion and turning moments are then fit on this path.
- Compare `plan.displacement` and `endYawDeg` with `gait.route.displacementM`, `rootPathM`, `turnDeg` and `endYawDeg`. Each step includes the measured `headingDeg` of the root, shoe, pelvis, shoulders and face. Shoe headings include natural toe-out. A turning stride in `gait.review.turning` is excluded from the straight-line reference comparison. Keep all contact and effort checks on. A short take may have no complete strides to compare.
- Use `node scripts/pose-preview.mjs --in corner.pose --out marks.mp4 --views overhead,threeQuarter --track --overlay` to check planted marks and the path against a fixed floor. For presentation use `node scripts/pose-film.mjs --in corner.pose --out walk-around.mp4 --view threeQuarter --track --second overview`. The second camera stays above the full route.

#### Inspect a walk

Use `{"operations":[{"op":"gait"},{"op":"audit","trace":true}]}` to examine an existing walk. `gait` uses solved bone positions and measured heel locations at two or more samples per frame. It requires explicit foot contacts on a common floor with a gap for the swing. Adjacent heel, sole and toe spans form one stance. A moving floor's velocity is subtracted from measured travel.

Each step includes its side, lift, landing, step length, cadence, knee action at strike, peak loading flexion, minimum support flexion, peak swing bend, heel lift, toe rotation, opposite wrist lead and rotation between pelvis and ribs. Extremes include the actual sample frame. Missing neighboring steps or truncated support phases yield null measurements. `through` selects forward steps with alternating neighbors for comparison. Review `findings` for a crouch through stance, low recovery, rigid toe or weak arm opposition. Each names the joint, side, frame, measured value, comparison value and unit. These are editorial cues for an unencumbered forward walk. A deliberate shuffle or guarded performance may have them. They neither edit keys nor change `ok`. An audit can pass while a walk still looks awkward.

Inspect the full body from the side and a three-quarter angle. Check the first shift onto one leg, clearance as the feet pass, heel contact, the rise of the back heel and the return to rest. `--track` follows the smoothed ground path and keeps vertical motion and side sway visible. Use `--second` for another real-time view. `--replay` supplies a half-speed replay. For example, run `node scripts/pose-film.mjs --in walk.pose --out contact.mp4 --track --view threeQuarter --replay side --detail feet --require-forces`. For a solo or paired replay choose `--detail feet`, `upper` (the default for a non-overhead solo replay) or `body`. Close views follow the horizontal path with one fixed framing for the whole passage, preserving visible rise and fall. Comparisons default to the full body. The overview always uses the full body. For a close comparison both subjects share one scale, equal lanes and a fixed vertical camera position. With `--track --compare` both takes share one orthographic camera following their common root path. Except for the dedicated start comparison, use the same horizontal travel within 2 cm at every sample, allowing a constant starting offset. For different paths use a fixed view. The first take appears on the left. In the tracking shot the lights and backdrop follow the view. Floor marks stay fixed along straight crossings. The film and GLB/FBX export commands accept `--require-forces` to withhold output if the physical audit finds any missing force solutions. Inspect `forces.gaps` on rejection. Use `--progress` for line-delimited JSON on stderr during validation, rendering, encoding and verification.

The timing reference was [Horst, Lapuschkin, Samek, Müller and Schöllhorn, Mendeley Data v2 (2019)](https://data.mendeley.com/datasets/svx74xcrjr/2), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See their [accompanying paper in Scientific Reports](https://doi.org/10.1038/s41598-019-38748-8). The development comparison aligned force-plate contacts with marker trajectories, estimated limb angles from calibrated clusters and compared median profiles across 168 usable trials. Positions and timing were adapted to the authoring mannequin and its shoes. The generated controls are original poses. The program runs offline without the recordings.

#### Reviewing and refining an existing walk

`gait.review` compares complete alternating strides on a level floor. It samples the solved character, measures displacement relative to the line of travel and aligns both heel contacts and the first toe release at 0%, 50%, 61% and 100% for comparison. A repeated endpoint wraps in translated space. A stride may cross zero. Consult `from`, `to`, `side` and `seconds` together. Starts, closures, gaps without supporting contact and non-walking cadences can leave no complete reference stride. A missing comparison has a null `meanDeparture`.

The reference ranges in `walkReview.ts` are rounded 10th, 50th and 90th percentiles from the development sample credited above. The head comparison uses the pitch of the front head marker relative to the lateral markers, sampled over two step periods. The reference shoulder line uses the acromion markers. The rig uses the upper arm origins. Other landmarks differ too. These are descriptive comparisons for ordinary adult walking on a flat surface. They are inappropriate for a prescribed gait, a deliberate limp or unusual loading.

Inspect `review.strides[].values` and `review.cues` for loading, strike and support knee bend, time of the recovering knee peak, heel lowering, vertical and lateral pelvis excursion, head pitch, shoulder and pelvis rotation, their relative twist and the two ends of the wrist swing. Arm extrema are relative to the pelvis. Negative hand-trail timing falls before heel contact. The range of each outlying observation, measured value, side, frame and suggested action are machine-readable. `meanDeparture` averages distance outside each reference interval in units of the corresponding median-to-edge distance, capped at five per measurement. It only helps compare edits of the same stride. A zero value cannot certify a natural performance.

Try a separate edit of an unloaded, forward +Z base walk with fixed rolling foot contacts, a translating root, leg IK and arm FK. Use a still floor, one to four subdivisions per frame and constant air speed. Work before adding acting or attachments. A full translating loop is supported. Keep the input and inspect the new take before choosing either one.

```powershell
node scripts/pose-agent.mjs docs/agent/walk-cycle.json --out first.pose
node scripts/pose-agent.mjs docs/agent/refine-walk.json --in first.pose --out second.pose
node scripts/pose-film.mjs --in first.pose --compare second.pose --labels "Original,Refined" --view side --second threeQuarter --track --repeat 3 --progress --out matched.mp4
```

- `{"op":"refineWalk"}` checks the original first. `strength` runs from 0 to 1 and defaults to 1. Set any of `arms`, `gaze`, `rise` and `roll` to false to leave those corrections out. Small head corrections are spread across both neck joints and the head. They preserve a large existing turn. If head acting matters, set `gaze:false`. The arm phase adjustment is intended for a walking swing. Set `arms:false` for a gesture. An optional `favor` of `l` or `r` gives that arm slightly more excursion. Opt into `relaxHands:true` only for an empty, relaxed grip. Changing or strongly closed grips are skipped.
- The pass preserves root keys, timing, stance marks, contact declarations, project rules and control modes. It can change ankle rotation around the planted heel, terminal swing, weight transfer, upper-body timing and relaxed fingers. It recomputes the hip path for the changed link motion, including wind and inertial demand. Hip translation can change even when `rise` is disabled.
- Check `controls`, `reason`, `attempts`, `reviewBefore`, `reviewAfter`, `before` and `after`. An edit must improve the comparison on the same strides and pass full validation with resolved support forces and moment coverage. A candidate with excess knee bend can be rejected even when other measurements improve. Further attempts reduce the adjustment or keep the foot curves. If none qualify, `controls` is empty and the original keys remain. An unchanged valid take can still return `ok:true`. Watch both versions at normal speed.

#### Repeatable stride

The [cycle job](agent/walk-cycle.json) starts in motion and maintains speed. Choose `cycle:true`, an even number of steps from 2 to 80 and a total distance of `steps * stepLength`. For a uniform numeric walk, use an integer frame count per two steps. The clip end is the frame count per stride times `steps / 2`. The varied controller accepts any feasible integer clip end and repeats the whole phrase. Keep wind constant through the seam.

The cyclic balance solve carries velocity and angular momentum across the seam. Each endpoint uses the support polygon at its own world position. Check `audit.physics.loopTravel`, `distributionCounts` and both feet with `gait`. An interval that crosses the seam can have its peak on the other side of frame zero.

```sh
node scripts/pose-agent.mjs docs/agent/walk-cycle.json --out cycle.pose
node scripts/pose-film.mjs --in cycle.pose --out continuous.mp4 --track --view threeQuarter --repeat 3 --progress
```

The native loop and both interchange exports retain root travel. For playback, translate the next cycle by the exported `loopTravel` and skip its duplicate first frame. For example, three repeats of 32 intervals at two samples per frame produce 193 samples including the final endpoint.

### Walk and jump

```json
{
  "create": { "name": "First walk", "fps": 30, "end": 96 },
  "operations": [
    { "op": "walk", "steps": 4, "distance": 1.05, "lead": "l" },
    { "op": "audit", "trace": true }
  ]
}
```

- `walk` accepts a step count, signed forward distance and optional starting side `l` or `r`. The last step brings both feet level. `stanceWidth` sets the initial full distance between foot centers. `clearance` shapes the swing in metres. For exact staging, replace the count with ordered steps such as `{"side":"l","lift":15,"land":27,"to":[0.105,0,0.422],"yawDeg":5,"clearance":0.07}` and omit `lead` and `distance`. Each mark specifies the flat sole center. Leave double support between swings. A heel strike and toe release shift the pivot during stance.
- Timed `jump` accepts integer `takeoff` and `land` frames for the last and first grounded poses. Optional `tuck` sets additional foot lift in metres. Optional `stanceWidth` sets the full stance width. Allow a loading phase and recovery. The symmetric vertical jump solves a gravity arc for the whole center of mass (COM), adjusts torso rotation for sagittal angular momentum and checks the result in three dimensions. Inspect `airSeconds`, `launchMps`, `ballisticRiseM` and `measuredRiseM`. The latter measures display frames and can miss a subframe apex.
- The motion generators require a fresh, nonlooping Manny body at the original bind pose, a stationary horizontal floor and at least 12 fps. Set scene options first without a contact list. The generators write contacts, editable FK, IK, grip, root, pelvis, spine and pole curves. A demanding schedule can still fail. Change the marks or timing and regenerate on a fresh take. Use `balance` for secondary movement on existing authored keys.

### World-space paths, sampling and timing

```json
{
  "operations": [
    { "op": "mode", "limb": "arm_l", "mode": "ik", "frame": 0 },
    {
      "op": "path",
      "control": "hand_l",
      "points": [
        { "frame": 0, "p": [0.4777, 1.0447, 0.157], "arc": [0.018, 0.032, 0] },
        { "frame": 18, "p": [0.34, 1.28, 0.34] }
      ]
    },
    { "op": "sample", "from": 15, "to": 18, "substeps": 2, "bones": ["hand_l", "head"] },
    { "op": "audit" }
  ]
}
```

Use `path` for `root`, `hips`, an active IK hand or foot, or an existing project prop. Give at least two strictly increasing integer frames. Supply `q` on every point or none. `ease` is `smooth` by default, using a quintic with zero endpoint speed and acceleration, or `linear`. An optional `arc` adds a displacement at the midpoint of the outgoing segment. `offset` is a material point local to the driven body. With `relativeTo`, points and orientations use a distinct solved bone or project prop as a moving reference. Check `peakErrorMm`, `peakAngleDeg` and `worst` on the solved result. Optional `requireMm` aborts the transaction on a position miss. Use a base track with no active blend, driver, attachment or modifier on the edited control. Keep incompatible keys intact and edit their driver instead.

`sample` accepts a closed `from` through `to` window and one through four `substeps` per display frame. It also includes authored keys and the window endpoints. Omit these options for the legacy whole-timeline scan. Keep responses small by choosing specific controls or bones.

`retime` uses the graph editor's marker and handle logic. Supply `controls` in the desired order, `from`, `to` and an `edit` of `{"kind":"scale","factor":1.5}`, `{"kind":"nudge","frames":2}`, `{"kind":"stagger","frames":1}` or `{"kind":"duplicate"}`. A duplicate also needs a top-level destination `at`. Scaling pivots at the first selected marker. Stagger offsets successive tracks. The result includes the new selection and end. The physical schedule, mode switches and loop range remain independent. Check these against the retimed keys. Overlapping markers abort the job.

## Describe the physical scene

To inspect once, use `{"op":"audit","trace":true}` or `--audit --trace --in file.pose`. This leaves a legacy file unchanged. To keep the scene with the clip, set `rules.physics`. An empty object opts into the defaults. Existing fields survive a patch. Lists replace their entire prior list. `air`, `spine`, `tolerances` and `maxMomentNm` merge by name. `physics:null` clears just the physical scene. A saved scene runs on subsequent whole-clip checks, fixes and exports. A single-frame `validate` checks pose geometry alone.

```json
{
  "op": "rules",
  "physics": {
    "massKg": 75,
    "gravityMps2": 9.81,
    "floorY": 0,
    "friction": 0.8,
    "groundVelocity": [0, 0, 0],
    "substeps": 2,
    "contacts": [
      { "effector": "foot_l", "from": 0, "to": 36 },
      { "effector": "foot_r", "from": 0, "to": 36 },
      { "effector": "hand_l", "from": 18, "to": 36, "target": [0.34, 1.28, 0.34] }
    ],
    "loads": [
      { "body": "hand_l", "from": 20, "to": 30, "forceN": [0, -10, 0] }
    ],
    "obstacles": [
      { "name": "post", "min": [0.65, 0, 0.15], "max": [0.75, 1.8, 0.25] }
    ]
  }
}
```

- `air` accepts `densityKgM3`, effective `dragAreaM2` (coefficient times reference area), world `windMps` and ordered `windKeys` entries of the form `{"frame":36,"windMps":[15,0,0]}`. Wind interpolates smoothly from the initial value and holds the last key. Zero density or area disables drag. The default is still air with density 1.225 kg/m³ and effective area 0.5 m², both adjustable assumptions. One relative-wind force acts at the COM. Its magnitude is half density times effective area times relative speed squared. See [NASA's drag equation](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/drag-equation/).
- `spine` within the physical scene tunes the generated controller's `frequencyScale`, `dampingRatio`, `flexionScale` for load-induced rounding and `twistScale`. Each joint has a separate rotational response and receives motion from the preceding segment. The motors and control poses are artistic parameters. No link is stretched to imitate curvature.
- The numeric scene fields above show the defaults. The horizontal floor can translate with constant velocity in m/s. All contact and load ranges are inclusive integer frames. Order ranges for each effector and avoid overlaps.
- Omit `contacts` to infer foot support from actual sole height. With a list, only listed feet support the body. An empty list declares the entire clip airborne. A declared floating foot raises a gap failure and supplies no support. Hand holds check the point in 3D. Add an explicit reaction load when a hand supports weight.
- A foot `patch` can be `sole`, `heel`, `toe` or `roll`. A fixed patch without a target captures the entry point, projected to the floor. A supplied foot `target` is a world point on `floorY` at entry. On a rolling foot provide a flat sole-center mark and optional `yawDeg`. A plant advances with the moving floor. For a point contact, replace the patch with a bone-local `offset`.
- A hand `target` is world space or local to a `relativeTo` bone or prop such as `prop:crate`. Omit the target to capture the actual starting point in that space. Use `offset` to measure a grip point away from the wrist.
- `loads` describe non-floor forces **on the body** and optional `torqueNm`, both in world axes. `body` is the solved bone or prop at which they act. `offset` is local. The default `envelope` is `hold`. A `pulse` uses a sine-squared envelope from zero to the supplied peak and back to zero over a nonzero span. Use `payloads`, e.g. `[{"body":"hand_l","massKg":2,"offset":[0,0.05,0]}]`, for point masses carried throughout the clip. Count each interaction once. Supplying both the mass and its reaction would double-count it.
- To model volume and spin, add `"box":{"sizeM":[0.18,0.3,0.42],"rotation":[0,0,0,1]}` to a payload. The local `offset` locates the box centre. Dimensions are full lengths along its local axes. The optional unit quaternion is ordered x, y, z, w relative to the supporting bone. A uniform box contributes rotational inertia, angular momentum and kinetic energy. The audit tests the oriented volume against the floor and obstacles, plus body capsules and other boxes when self-collision is enabled. The supporting hand is excluded from body overlap with its own case.
- Set `box.prop` to an existing prop ID on a bone-mounted load to compare all eight corners against the prop transform and placement, including scale. This assumes that the visible model uses the same centre and axes. For a hand, `box.handle` accepts `center` in the box frame, `spanM` along local Z and `radiusM`. The grip proxy checks whether at least two finger chains wrap under and back around the rail. It estimates neither skin pressure nor grip strength. The handle and small hardware are outside the box contact approximation.
- `obstacles` are named world boxes (`min`, `max`) or spheres (`center`, `radius`). Body capsule intersections and ground penetration are sampled. `selfCollision` defaults to true. Adjacent tissue is excluded. These are geometric approximations and can miss mesh collisions or intersections between samples.
- `soles` can specify two arrays `l` and `r` of rigid sole points relative to each ankle in rest-world axes. Each needs at least four points spanning a nonzero area. The default uses the measured Manny footprint scaled by foot length, including the ball joint.
- `maxMomentNm` accepts character-specific peak resultant moments by bone ID on either side of `upperarm`, `lowerarm`, `hand`, `thigh`, `calf` or `foot`. With `trunk: "regional"` it also accepts `spine_01` and `spine_03` at the abdomen and thorax boundaries. Supply calibrated values only. This check is optional because strength depends on character and task. Pose and bend limits still apply independently. Timing profiles are in the [main guide](AGENT.md).
- For deliberate overrides see `PhysicalModel` and `defaults` in [physicalModel.ts](../src/agent/physicalModel.ts). Each tolerance name includes its unit or quantity. Keep source-specific settings with the source. Correct motion and avoid increasing a threshold to pass a failed take.

## Read the evidence

Every full check includes the active geometric checks on the solved skeleton. `physics.ok` covers mechanics alone. Read the enclosing result's `ok` for all checks, including angular limits and any configured timing profile.

- Each physical issue includes `kind: "physical"`, `id`, `rule`, `bone`, `joint`, `side`, `control`, optional `other`, the peak `frame`, contiguous `from` and `to`, `measured`, `limit`, `unit`, `excess` and a suggested `remedy`. A derived helper can have no editable control. Geometric failures use their original angle and distance fields.
- `physics.coverage.complete` requires dynamics samples, resolved forces and full joint load coverage. `coverage.gaps` lists the affected frames, active supports and causes even without a full trace. Review these separately from pass or fail. A numerical solver that cannot certify a split may leave a warning without proving a violation.
- `physics.spans` records declared or inferred holds and the resolved patch changes. `peak` reports drift, gap, penetration, overlap, unsupported pressure distance, load in body weights, required friction and flight residuals. A null metric has no eligible samples. Inspect the counts and `warnings` alongside peaks.
- `trace:true` adds `physics.samples` on the uniform time grid. Each sample gives the COM, pelvis, clearances, witness points and targets, floor support polygon, applied loads and overlaps. `dynamics` includes COM velocity and acceleration, wind, drag, drag power in the world frame, kinetic and potential energy, angular momentum about the COM, required floor force and moment, pressure point (`cop`), signed support margin, minimum friction ratio, free yaw moment and flight errors. A positive margin lies inside the polygon. Floor moments are about the vertical projection of the COM. Additional off-grid keys receive pose and geometry checks without fabricating uniformly sampled acceleration data.
- `dynamics.distribution` looks for unilateral forces inside circular friction cones at the vertices of the loaded foot patches. A solved distribution gives one possible split of vertical and horizontal forces, pressure centers and free moments by foot. `forceErrorN` and `momentErrorNm` give reconstruction errors. A separating direction can demonstrate an infeasible combined turn and shear even when separate checks pass. Failure to converge produces an unresolved status. Review `distributionCounts` and warnings. An inferred split is non-unique.
- `dynamics.jointLoads` gives net proximal forces and moments in world axes on both arms and legs. The regional model also estimates the net demand across the base of the abdomen and the base of the ribcage. These two regional moments cannot resolve the load on individual vertebrae. A hand entry represents the wrist. `peakMomentNm` records peaks and frames. Distal segment inertia, external forces and the estimated foot reactions contribute. Ground forces too small to resolve, an indeterminate distribution or a prop with no explicit limb load path can leave these estimates unavailable. `effortSamples` records coverage. An explicit moment rule also flags missing estimates. Supply forces at measured grip points when the distribution of a two-handed load is known.

### Repair and remeasure

Use `fix` for angular and skeletal violations. Use `stabilize` for physical holds, floor clearance, balance and flight. Both return before and after reports. The following batch operates on a copy of the selected clip when paired with a new output path.

```json
{
  "operations": [
    { "op": "audit" },
    { "op": "stabilize", "plants": true, "support": true, "iterations": 4 },
    { "op": "audit", "trace": true }
  ]
}
```

- Use active IK controls for plants and two IK legs for support correction. The solver holds measured material points, compensates for foot pivots and lowers the pelvis when needed for reach. It estimates a pressure trajectory with a tridiagonal solve and remeasures the assembled body.
- Flight repair holds takeoff and landing positions fixed and solves the centre of mass under gravity, applied forces and relative wind. An iterative pass updates velocity-dependent drag. The default pair of samples per frame is reproduced with editable Bézier handles. The default uses declared contacts. Explicit `flight:true` also permits inferred intervals. A root adjustment can restore the COM arc while leaving excessive launch, landing or spin demands. Rework the surrounding keys.
- Options `plants`, `support` and `flight` default to enabled. Inspect `controls`, `passes`, `notes`, `blocked` and `after.failures`. The solver retains a lower-error pass and rejects new joint or timing failures. It does not silently switch limbs, clear overrides or rewrite driven tracks. Apply a smaller targeted path or retime the drive if correction is blocked. For a collision, alter the route or pole. For an impact, allow more time to absorb the momentum.

## Review and deliver

- A replay bakes and reimports two pose intervals for every normal-speed interval, then renders every second sample in the first view and every sample in the second. The animation clock and force audit keep the requested physical timing. Check `replay.sourceHz` separately from `clips[].forces.sampleHz`. The first pose of the second shot is at zero-based output index `shotFrames[0]`. An N-frame real-time shot gets a 2N−1-frame replay with one copy of each endpoint. Both angles are checked by decoding the combined MP4.
- For a presentation run `node scripts/pose-film.mjs --in take.pose --out motion.mp4 --view side --replay backQuarter`. It reopens the full-body take, checks and round-trips its baked GLB, frames the path in an isolated background Blender 5 scene, encodes H.264 and decodes every frame before writing the MP4. Optional `--replay` adds a half-speed second angle. For a solo take it follows the torso. `--compare another.pose` uses the second file's active clip. Select a different one with `--compare-clip ID`. Both takes use the same scale. Give them names with `--labels Earlier,Updated` or let the film show their masses when those differ. Match frame rate and length. Use `--view` or `--replay` with `front`, `threeQuarter`, `side`, `profile`, `rear` or `backQuarter`. For obstacle clearance `profile` uses a near-level orthographic side view. `--size 1600x900`, `--samples 24` and `--substeps 2` are the defaults. Use `POSE_BLENDER` for a custom Blender executable and the same FFmpeg discovery as the preview. Frames are temporary. A failing motion check blocks this presentation path. Use the quick preview during iteration.

- The preview command uses a temporary Playwright Chromium context, without starting a server or using the editor's storage. Install Chromium for the project's Playwright version if absent. MP4 uses an installed FFmpeg on `PATH`, `POSE_FFMPEG` or the local Python `imageio_ffmpeg` package. No network service is required.
- Use a fresh `.png` for a sheet of up to ten frames, including fractional times. Use a fresh `.mp4` for real-time playback. Optional `--from` and `--to` choose an inclusive integer range. Use `--frames` for explicit PNG times instead of a range. `--views threeQuarter,side` is the default. Other choices are `front`, `rear` and `overhead`. The overhead view stays fixed and adds the root path and planned step arrows when the overlay is enabled. Cameras hold still by default. The optional `--track` follows the filtered ground path through a bend at a constant height and scale. Keep a fixed view to examine foot slide. `--overlay` marks the COM, contact targets, support and pressure for private diagnosis. Leave it off for presentation.
- For a close view, use `--focus feet` or `--focus upper` on a sheet or preview. The default is `body`. For example, run `node scripts/pose-preview.mjs --in walk.pose --out heel.mp4 --track --focus feet --around 61 --window 0.8 --slow 4`. The movie samples the actual curves every quarter frame and plays them at the project frame rate. A speed divider of 1 through 4 affects only the preview clock.
- `--around FRAME` includes the requested fractional time exactly. `--window` is the total source duration in seconds, default 0.9. The interval shortens at the ends of a finite take. A checked loop can continue past either end. For the installed launcher, `--around landing` selects the peak knee acceleration and `--around pass` selects the smallest mid-swing clearance across the steps of the verified clip. The summary gives `video.event`, `video.focusIndex` and `video.around`. In the gait result, use `steps[].landing` and `steps[].clearance` to choose a different pass. These step measurements are available even without a complete aligned stride.
- For unbroken translated playback, use `--repeat 3` with the entire MP4 preview. A repeat or wrapped window requires a complete full-length loop, a passing seam check and complete force coverage. The camera follows the translated motion and the floor stays fixed. The inclusive final pose is shown only once at each join. Frame numbers can extend into adjacent laps. For one lap at normal speed `frames` still runs from 0 to `end`. Before saving, the preview checks the decoded frame count against the requested clock.
- The exporter writes a skinned Manny GLB with its original embedded geometry, weights and textures, or an animation-only FBX on the matching Unreal skeleton. All 89 bones are baked with root motion. The default rate uses the saved subdivisions, falling back to two samples per display frame. `--substeps` sets one to four. The exporter reloads every sample and compares world positions and orientations before writing. The FBX uses the editor's frame-one convention. File duration stays `end / fps`. A movie displays the inclusive final frame for one additional frame interval.
- By default these review and interchange paths use the full-body authoring mannequin. Visible generated doors, staircases, switches, beams and cases appear in preview, film and GLB. The GLB reimport also checks their world transforms at every sample. FBX carries the skeleton alone. External scenery, other props, preview skins, audio and camera tracks stay in the native project. The interchangeable body export expects the original Manny proportions. Keep the editable `.pose` for those extra assets. Review a retargeted character again on its actual mesh and proportions before relying on the contact marks.

### Check a walk on a bundled character

Generate one editable source take. Then fit the same timing to either example outfit in an isolated export. Reuse the same input for subsequent inspections. Supply a fresh name for each output.

```powershell
node scripts/pose-agent.mjs docs/agent/character-walk.json --out start.pose
node scripts/pose-export.mjs --in start.pose --character male --inspect
node scripts/pose-export.mjs --in start.pose --character female --out fitted.glb
node scripts/pose-preview.mjs --in start.pose --character female --around knee --slow 3 --track --out catch.mp4
node scripts/pose-film.mjs --in start.pose --character female --out fitted.mp4 --view side --replay threeQuarter --detail start --track
```

The presets use the project's `example-fantasy-male.glb` and `example-fantasy-female.glb`. Select a full-body Manny clip with an unloaded overground walk, rolling contacts for both feet and a stationary floor. A cycle must fill the clip. Use the regular authoring rig for props, external loads, obstacles, hand contacts and FBX. Other meshes still use the manual editor. This path never selects or changes the project's preview outfit. `--inspect` runs the complete GLB round trip in memory.

Use `pose-preview.mjs` for quick checks on the same verified GLB as the full render. With `--character`, use `--around boots` for the closest boot surfaces or `--around knee` to find the highest knee acceleration. Use `--around hands` for the closest hand to the trousers or belt. For a full figure add `--focus body`. Inspect selected frames with `--frames 0,10.5,23 --out sheet.png` in a separate call. The optional private `--overlay` marks actual boot points within two millimetres of the floor. Blue denotes the left shoe and orange the right. Pressure and centre of mass remain on the authoring rig.

Both characters use the editor's anatomical transfer. The solver maps each toe hinge, scales horizontal travel for the character's leg and shoe proportions and fits pelvis height and both knees together. It registers each stance using the lowest moving patch of the actual skinned boot. It reevaluates the skin after IK where the shin also moves the heel. A single `PoseRoot` carries the translated path. Times, beat count and heading stay in the original animation clock. Check `character.rootTravelM` in metres before using a fixed mark in a game. This is the end displacement, so a bend can cover a longer path.

The visible hand shape includes the fingers. At each key the fitter checks both hands against the lower outfit. If needed, it adjusts the hanging arc at the shoulder by a consistent amount for the take. It tapers this adjustment as the arm rises. This avoids local changes of direction whenever a hand passes the thigh. See `character.shoulderAdjustmentDeg` for the correction. The imported playback must independently clear the trousers and belt on both sides. `character.peaks.handClearance` gives a conservative separation bound for the closest hand. Zero means the convex shapes could not be separated. It does not measure penetration depth. This check excludes other parts of the body and intentional contact with clothing.

The playback loader compares the 68 bones and travel transform with the fitted animation at every key. The character audit also checks the interpolated midpoint of each interval. `character.boneChecks` counts the imported bones, enabled checks, helpers and samples. For 53 mapped bones, the audit expresses the local rotations in calibrated anatomical axes and applies the clip's joint rules. Body turns are removed before assessing pelvic rotation. The other 15 bones must hold their local bind transforms. The knee and elbow checks use the angle of the actual segments on the destination skeleton. See `character.boneChecks.peakBends` for those measurements. A movement that passes on the source can still fail after fitting. Use the reported `slot` to find the corresponding source control and `bone` to inspect the destination.

`character.peaks` identifies penetration, stance gap, accumulated tangential slip, a conservative boot separation, the margin from a fully straight IK leg, knee and pelvis accelerations and any loop seam. Slip accumulates over a stance even across frame zero. Acceleration uses intervals near 1/60 second. The peak reports include the joint, side, fractional source frame, measurement, direction, limit and unit. Failures give the worst violation on each affected joint and a suggested correction. A failed check withholds output. Review the offending pose and its neighbours, adjust the step or timing on the source, then rerun the transfer. For an explicitly coarse GLB with a seam failure, inspect the default bake before changing the motion.

The character bake defaults to four subdivisions below 48 fps and two otherwise. Explicit GLB `--substeps` overrides this. Both real-time camera angles sample the checked bake on the same clock. The film verifier also checks every decoded frame for a dropped outfit material under the studio lighting. This screen is specific to these two outfits. Watch the resulting footage at speed.

`authoringRig` and the force coverage describe the original body. The transfer requires complete source force coverage. `character.forces` is `authoringRigOnly`. The target checks measure kinematics and geometry without inferring a mass distribution, muscle forces or shoe pressure for a stylised mesh.

## Model and scope

The mass model uses the limb mass, longitudinal COM and transverse gyration coefficients from [Winter, table 4.1](https://www.kinovea.org/tools/references/2009%20-%20Winter%20-%20Table%204.1%20-%20Anthropometric%20data.pdf). The default legacy `trunk` model is `lumped`. In `regional` mode the pelvis, abdomen and thorax use separate mass fractions and landmark-based centres. A filled elliptical section follows each region's solved rotation. Section diameters in metres, measured on the bundled mannequin near the respective centres, are 0.329 by 0.244 at the pelvis, 0.294 by 0.220 at the abdomen and 0.296 by 0.229 at the thorax. Their second moments use the uniform-section approximation, scaled by thigh length. Twist now contributes to energy, angular momentum and moments even if those centres are stationary. The head remains a point mass. The feet and hands use the available rig endpoints as approximations. A payload defaults to a point mass. An oriented uniform box uses three rotating principal offsets of length `sizeM / sqrt(12)`. The solver combines segment forces with the time derivative of transverse angular momentum. See [MIT's discussion of humanoid dynamics](https://underactuated.csail.mit.edu/humanoids.html), [pressure and moment balance](https://scaron.info/robotics/zero-tilting-moment-point.html), [contact wrench constraints](https://scaron.info/publications/icra-2015.html) and [net joint forces in inverse dynamics](https://opensimconfluence.atlassian.net/wiki/spaces/OpenSim/pages/53088203). The smooth path uses a [minimum-jerk reach profile](https://graphics.cs.cmu.edu/nsp/course/15-464/Fall05/papers/flashHogan.pdf) between stationary targets. An added arc or moving reference changes that trajectory.

The timed generators preserve existing motion. The newer controllers model the phases of a [countermovement jump](https://www.hawkindynamics.com/hubfs/UNDERSTANDINGTHEKEYPHASESOFTHECOUNTERMOVEMENTJUMPFORCE-TIMECURVE-R1.pdf?hsLang=en-us#page=11) and use [pelvis and thorax coordination](https://link.springer.com/article/10.1186/1743-0003-7-9) as a motion reference. They do not reproduce an individual athlete. A single COM drag force omits aerodynamic torque and segment-level air flow. The simplified limb model omits each limb link's axial spin inertia.

By default central differences span one display frame on either side where possible. `dynamicsStep: "sample"` uses one uniform subdivision on either side. They shorten near boundaries and contact transitions. Open endpoints have no central estimate. A full-length loop with a repeated endpoint uses translated wrap samples and checks position, rotation and velocity continuity. Review partial loops explicitly. Increasing subdivisions improves contact coverage. It does not create real performance data.

These estimates depend on the mass model, marks and declared forces. They do not establish muscle recruitment, tissue stress, measured ground reactions, continuous collision freedom or photorealism. Use observations, measured trajectories and visual review for the specific action. A reference video alone does not identify forces, mass or depth.
