---
name: pose-studio
description: "Author, inspect, repair and render motion in Pose Studio. Use for Manny animation, .pose libraries, .poserig skeletons, spinal rotation, foot loading, contact and balance, impulse jumps, natural first steps, gait initiation, walking, turns, climbing stairs, opening doors, lever grasps, scene interactions, stepping over obstacles, carrying weight, waving, pointing, pressing buttons, fingertip contact, wind and force responses, motion audits, character retargeting, MP4 review, GLB or FBX delivery and the local agent bridge."
---

# Pose Studio

Use the local Pose Studio solver for authoring and verification. Keep the user's original projects, unrelated clips, unkeyed work and manual editor intact. Put scratch jobs and reports in the current task's work folder, even when the request comes from a different project.

## Start from any chat

Run the bundled [launcher](scripts/pose.mjs) with Node 22 after `npm ci` in the Pose Studio checkout. Resolve the script relative to this skill. From the checkout root in PowerShell, save its absolute path before changing to the task folder.

```powershell
$pose = (Resolve-Path '.agents/skills/pose-studio/scripts/pose.mjs').Path
$studio = node $pose --where | ConvertFrom-Json
```

For an existing project, start with `node $pose --in source.pose`.

The launcher uses this skill's checkout and resolves job and output paths from the caller's folder. For a separately installed copy, set `POSE_STUDIO_ROOT` to the absolute checkout path or pass `--studio PATH` on each call. An explicit path overrides the environment. `--where` returns the project, its command guide and tested jobs. Read `$studio.guide` for the exact operation schema as needed. The static preview lacks the CLI.

## Animate an action in a scene

Start with the contact that changes the scene. Identify what moves, which hand or foot drives it, where the character takes their weight and what keeps moving after release. Inspect normal speed first, then bracket the contact in slow motion. Use an empty Manny body take for either command below. Keep the user's original file and the private reports.

```powershell
node $pose --door r --door-kg 17 --open-deg 84 --out entry.pose --film entry.mp4 --replay handle --report entry.json
node $pose --stairs 5 --rise-mm 175 --run-mm 315 --lead l --out climb.pose --film climb.mp4 --track --report climb.json
```

- **Door.** Mirror the action with `--door l`. Set `--handle-mm` and `--door-width-mm` for the lever height and door width. The body looks, reaches, unlatches, pushes, releases and walks through. The half-speed cutaway hides only the fixed frame. For a quick grip check use `--in entry.pose --video grip.mp4 --around handle --slow 3`. Check `physics.door` for hand error, finger contact, skin penetration, push, release and final angle. Watch both arms clear the moving leaf. If an edit slips on an intact lever, run `--fix` on a copy. A misplaced prop or an arm out of reach needs its own correction.
- **Ascent.** `--stairs` counts risers. Each foot bears load at its own height. Review `physics.staircase.steps` for edge crossings, knee bend and load by side. Use `--in climb.pose --video edge.mp4 --around tread --slow 3` for the closest entry. Watch the trailing toe, shoulder response and the last transfer to the landing. Give a hard climb more time with `--seconds`. An isolated low key in the swing may be recoverable with `--fix` on a copy. Check `changes` for the foot, actual key frame and `raiseMm`. Keep a displaced staircase or a bad plant separate.
- Use `$studio.door`, `$studio.stairs` and `$studio.sceneActions` for editable jobs and diagnostics. Require a successful reopen and complete force coverage. Choose GLB for moving scene geometry. Keep the user-facing delivery to video unless requested otherwise.
- For other actions, use a spring press, a carried load or a low crossing when those match the task. Otherwise define world or prop-relative `path` targets, matching contact spans, loads and obstacles, then inspect actual solved contact and balance. A hand following a mark alone supplies no force. State what remains unmodeled.

## Make a walk from a short brief

Choose a finite take when someone sets off from rest or stops. For uninterrupted motion, start with a multi-stride loop. The launcher chooses the steps, distance and time, checks the whole body, reopens the saved take and renders two views. Work in an existing task folder with fresh names.

```powershell
node $pose --walk --cycle --video walk.mp4 --track --out walk.pose --report walk.json
```

- For exactly one repeating stride, add `--steps 2`. For a start and stop, omit `--cycle`. Omit `--out` for a temporary take. Review a fixed view without `--track` to check sliding. For a moving camera, watch the feet against the floor marks.
- For specific marks, first run `node $pose --plan-walk --distance 5.52 --seconds 4.3 --cycle --seed 23`. Pass the same options with `--walk` to generate it. Supply either or both marks. Check the returned count, travel, times and rounded end frame. Optional `--fps`, `--steps` and `--pace` control display rate, count and relative speeds.
- For a calibrated example use `$studio.trunk`. An ordinary straight unloaded walk coordinates heel roll, hip release, independent rib and head rotation, leg loading and wrist paths. It aims for 120 samples/s. The shortcut defaults to `--trunk-follow 1` with foot roll on level ground. Keep the seed and marks fixed and compare against `--trunk-follow 0` or `$studio.footRoll`. JSON jobs opt in with `rhythm.trunkFollow` from 0 to 1. A take with a load, turn or obstacle has separate defaults.
- `--walk` defaults to `--foot-placement 1` with foot roll on a straight, level, unloaded walk. It coordinates narrower steps, knee direction, shoe banking, toe-off and pressure. A finite take also uses `--start-from-rest 1` to prepare the body, roll off the first foot and build up the swing. Use the same options with `--plan-walk`. JSON jobs opt in with `rhythm.footPlacement` and `rhythm.startFromRest` from 0 to 1. Use `--foot-placement 0` to compare with the earlier fit. Keep the original seed, timing and editing choices.
- Read `gait.rhythm.footwork.closestPass` and `steepestLanding` in the summary. In the report, find the `gait` result and inspect `review.rhythm.footwork.observations`. Inspect the side, frame, patch and gap at the lowest pass, the knee at `strike` and `accepting`, and the ankle at `push` and `release`. Check `peakYield` and `reversal` for an abrupt catch. A reference cue locates a frame for review. It cannot certify a walk.
- Check `gait.peakLanding` in the summary and `steps[].landing` in the gait result. These locate peak knee and ankle acceleration across each touchdown, even on a short step. Compare motions at the same `sampleHz`. Look at the knee just before and after contact, especially on the first few steps.
- For a performance with a pause and a weight shift, try `node $pose --walk --distance 4.5 --seconds 7 --lead r --wait 0.7 --settle 1.1 --stagger 0.15 --finish-on l --substeps 4 --out arrival.pose --video arrival.mp4 --track`. Use `$studio.arrival` for the same timing with a glance. The seconds include both pauses. Keep the walking time when adding a pause. Use `--cycle` only for uninterrupted motion.
- Check `plan.rest` against `physics.standing.start` and `.finish`. Compare the solved `meanFraction.l` and `.r` with the intended support leg. Verify the shoe stays planted as the hands settle. A null mean signals incomplete evidence. Inspect the missing frames and recheck a revised take. Keep load estimates private.
- Use `$studio.stance` for the earlier stance and arm fit. Turns and carries have separate defaults. Inspect the motion from the side and front or three-quarter angle.
- Read `gait.review.rhythm.stance.observations` in the full report. Find the actual frames of peak knee bend, leg extension and pelvis rise. A knee that bends all at once can still pass validation. Compare `earlyBendDeg` with `laterBendDeg` and watch the foot roll from the heel. Check `shoulderShift.towardFootMm` against the front view. Keep these observations private.
- On a failed new walk the shortcut may first retry without the automatic torso pass, then without automatic foot roll and with less stance correction. Read `walkAttempts` and `rhythm.effectiveFootRoll`. All explicit blends stay fixed. An explicit `--foot-roll` also pins the stance choice. All attempts keep the marks, audit settings and force checks.
- Choose the hand action from the brief. Try `--wrist-travel 0.26` for a quiet walk, `0.37` for the default swing or `0.48` for a broader one. It sets the nominal front-to-back distance in metres relative to the pelvis. The controller also fits elbow bend and how the hand comes inward. Use `$studio.wristPath` for a complete example. Avoid combining this with `--arm-swing`.
- In the report, check `gait.review.rhythm.wrists` for the actual swing of each side on complete straight strides. Check the hand against the thigh at its closest pass in the video. Start, stop, load, pace and side emphasis may change the result. A carrying hand keeps its grip. Use `arms:false` for a refinement that should preserve the authored arms.
- For short contacts, set `--substeps 4` on `--walk` before generating the clip. This increases solve time and writes subframe keys. Refine, add a glance or edit the spine on the same sampling grid. Do not discard subframe keys when adjusting a take.
- Use `$studio.footLoading` to isolate loading with the original stance and arms. JSON jobs opt in with `rhythm.transfer:1`. For a softer influence, choose a blend between 0 and 1 using `--transfer`. Omit the guidance for unusual gaits, turns and carried loads. The shortcuts keep it off for turns and carries.
- Read `physics.transfers` in the full report. Compare each arriving side’s early, middle and late vertical load share, the first half-load crossing, and how the knee yields around that time. A transfer can span the loop seam. An incomplete exchange has missing force samples or insufficient timing detail. Inspect the feet before and after that span. The load split estimates one possible solution. Keep the complete force check on.
- For a broad turn, try `node $pose --walk --distance 5.87 --seconds 6 --turn-deg=-90 --turn-from 0.8 --turn-to 5 --video corner.mp4 --track`. Positive angles turn left from +Z toward +X. Omit `--cycle`. Use `$studio.corner` for a directed change of pace. `--lead` chooses the first foot, `--favor` adds a slight side emphasis, and `--variation` and `--arm-swing` adjust the performance.
- Inspect `gait.route` and the landing headings in the report. Keep deliberate bends out of straight-stride comparisons. The overhead camera remains fixed while the second view follows the body. Use `$studio.preview` with `--views overhead,threeQuarter --track --overlay` privately to check footprints. For a clean film use `$studio.film` with `--view threeQuarter --track --second overview`.
- Layer one glance on a walk or an existing take. Try `node $pose --in arrival.pose --glance-at=-1.85,1.42,5.87 --glance-frames 129,151,178,205 --attention 0.9 --out looking.pose --video look.mp4 --track --require-forces` on a finite walk. The point is in world metres. The frame list gives start, arrival, release and return. Supply just the start and return to let the controller pick the inner times. Use the same flags with `--walk` for a single command. Check head lead and chest follow-through from two angles.
- Use the same seed for revisions. Vary the actual intention first. For a person who notices something, ease the pace, turn the head toward the object, let the chest follow and recover the original heading. Start with `$studio.glance`. Use `$studio.footLoading` for a varying loop with measured loading timing, or `$studio.rhythm` for the same pace without that guidance. Adapt the target to the route. Omit acting when a clean cycle is requested.
- For a JSON job, `planWalk` is read-only. Reuse `plan.operation` on a new clip with the same timing, or use `walk` with `drive:"overground"` and `steps:"auto"`. With an explicit count include `rhythm:{}` to enable the varied controller. In `rhythm`, use one `pace` weight per landing, `favor` for a slight side emphasis, and `variation` for correlated differences. Keep the hands and gait consistent with the character. Never add random frame jitter.
- Check the solved step timings and `gait.review.rhythm.pairs` for differences between strides on the same side. A deliberate loop or a turn changes what to expect. The reference covers ordinary, straight, unloaded walking. Inspect gait before adding acting and watch the finished take at normal speed. Review the actual encoded frames across turns, releases and loop seams.
- Use `--video review.mp4` on a job or an existing full-body take to get a quick checked movie. For a polished real-time MP4 from the same command, use `--film review.mp4 --track --progress` instead. For example, `node $pose $studio.trunk --film walk.mp4 --track --repeat 2 --progress` needs no separate project output. It verifies the embedded rig, repeats a checked loop with root travel and decodes both camera angles. The optional `--size` and `--samples` set Blender resolution and Cycles samples. Inspect the rendered feet, lighting, articulated spine and seam before delivery. Walk shortcuts and physical videos require complete force coverage. Use `--require-forces` for the same check on a physical job that saves only a project. Read `physics.coverage.gaps` in the report for the frame and loaded feet. Revisit the timing or support geometry and run the whole clip again. Use `$studio.film` for custom camera angles. Add `--require-forces` when invoking the film renderer or exporter directly for physical animation. Send the user a playable video and keep the project, diagnostic numbers and scratch material private unless requested.

## Review a walk on the actual character

Check the intended rig early. When the task names a game or an existing character, inspect its scale, rest pose, bones and contact points. Preserve original actions and the editable source. Test the transfer and review the actual destination mesh in its own scene. Never present a mannequin or a bundled demo as the user's game character.

For either bundled example outfit, first check a rolling walk in memory. Use the same .pose file for both characters. Keep the stage consistent between revisions.

```powershell
node $pose $studio.characterWalk --out take.pose --require-forces
node $pose --in take.pose --character male --report boots.json
node $pose --in take.pose --character male --video pass.mp4 --around boots --slow 3
node $pose --in take.pose --character female --film fitted.mp4 --replay start --progress
```

- `--character male` and `--character female` also work with `--walk`. Choose an unloaded walk with rolling contacts on a stationary floor. Full-length cycles support `--repeat`. For loaded walks, props, obstacles or a hand contact, use the authoring rig and check the destination separately. Use `--video` to inspect the fitted animation quickly. Use `--film` for presentation.
- For a quick character review, choose `--around boots` for the closest boot surfaces, `--around knee` for peak knee acceleration or `--around hands` for fingers passing the trousers and belt. Each uses a tracked close-up of the fitted character and includes the measured frame. Use `--focus body` to see the hip and arms. For a joint failure select its numerical frame. Other automatic events such as `--around landing` still refer to the original body. Check the exact frame index in `video.focusIndex`.
- The editable .pose stays on Manny. Each outfit gets its own step length, pelvis height, knee bend and rolling contact fit. Hanging arms adjust to clear the trousers. Confirm that the resulting swing still suits the performance. Check `character.rootTravelM` against the intended path. Look at heel-down, knee extension, the toe leaving the floor, foot passage, hands against clothing and the loop seam. Compare the same timing at normal speed before slowing a shot.
- Keep the generating job with the take. If a free swing bends too far only after transfer, inspect the reported frame between release and landing. In a copy of a generated walk, try a smaller `rhythm.footRoll` blend, then a smaller `rhythm.footPlacement` blend separately. Keep the step count, travel, timing, seed and rules fixed. Check the source, the destination and the loop seam after each change. Confirm heel lift, toe clearance and the knee in motion. For a hand-authored take, adjust the relevant driving keys instead. Avoid regenerating over it.
- Read `character` for an inspection, `video.character` for a movie or `renderCheck.failures` if withheld. Check `boneChecks` for coverage and peak knee and elbow bends, and `peaks` for floor contact and timing. A joint can pass on Manny and fail after transfer. Use `slot` for the source, `bone` for the target and the fractional frame to inspect adjacent poses. Correct the source movement, keep the rules and recheck the whole walk. Force coverage applies to the authoring body. The character check covers the imported skeleton, skinned boots and hand clearance at the lower outfit. Inspect the rest of the body visually. For a requested baked asset use `node $studio.exporter --in take.pose --character male --out take.glb`. Send the playable MP4 for visual review.

## When the first step looks like a kick

Inspect the whole body from before the heel rises through the second landing. Run this example for a start, walk, stop, glance and press. Use `--in` on an existing take to inspect it without generating new motion.

```powershell
node $pose $studio.start --out approach.pose --report approach.json --require-forces
node $pose --in approach.pose --video first.mp4 --around start --slow 2
node $pose --in approach.pose --film approach.mp4 --replay start --progress
```

- Read `gait.start` for the lead side, lift, landing and opposite step. Check whether the pelvis moves over the supporting foot, the free heel peels up, the knee leads the ankle, and the body settles into the landing. Inspect the rear heel and arm swing at the same time. A large `pickupMps2` with little lateral transfer can look like a kick. Review `start.review` only on comparable level starts. These are cues for inspection. They never override an audit.
- On a generated take, compare `--start-from-rest 0` and `1` while keeping foot placement and speed fixed. Review the timing of the back foot too. For authored motion, work on a copy. Shift weight before release, let the heel lift around the planted forefoot and let the shin unfold after the knee moves forward. Refit support and recheck the entire scene after each change. Preserve the destination, hand contacts and later timing.
- If the pickup improves, check `brakingMps2` for a late stop. Watch the pelvis through heel-down. Negative `lowPointMs` means it bottomed out early. Read `acceptance.verticalSpeedMps` (positive up), compare hip and shoulder rotation, then check each elbow at lift and both landings. A plausible wrist arc can hide a stiff elbow.
- For a leg that appears to stretch, inspect `gait.start.extension` and `kneeReboundDeg`. Review the straightest frame through heel contact and the next weight transfer. The `earlyRebend` cue flags a leg that folds back before taking weight. Check `spareReachMm` and the knee acceleration in `gait.steps[0].landing`. Let the knee yield before heel rise and delay the last part of the ankle swing. Keep the heel mark and the footfall time, then check both legs again. Use `$studio.characterWalk` for a repeatable right-foot start.
- Check `gait.peakRelease` and `steps[].release` for a catch as the toes leave. Use `--around release --focus feet --slow 3`. Compare the same sample rate. Check `gait.footPlacement.closest` and `overlaps` in the full report with both sole heights. A negative horizontal gap alone cannot establish a collision.
- `--replay start` shows the full take in real time, then the first two steps from another angle at half speed. With `--compare` it isolates the same opening in both takes. Watch normal speed first and send only the playable movie. Use a numbered frame for a cycle or a clip without two alternating steps from double support.

## Inspect a problem in motion

Keep a real-time overview. Use a separate close view to diagnose a catch, a sliding shoe or a late shoulder. Choose new names for every review.

```powershell
node $pose --in walk.pose --video landing.mp4 --focus feet --track --slow 4 --around landing --window 0.8
node $pose --in walk.pose --video seam.mp4 --focus upper --track --slow 2 --around 0
node $pose --in walk.pose --video turn.mp4 --track --around torque --window 0.8 --slow 2
node $pose --in walk.pose --video head.mp4 --track --around head --window 0.6 --slow 3
node $pose --in walk.pose --video loops.mp4 --track --repeat 3
node $pose --in walk.pose --film contact.mp4 --replay feet --progress
```

- For a neck or shoulder catch, inspect `gait.trunk` in the summary. It reports rotations relative to the travel heading. `--around head` selects the highest head angular acceleration and an upper-body close-up. Watch the lead-in and recovery. A deliberate turn of attention may be the peak.
- Use `--around torque` for the largest single-foot twisting demand, or the two-foot peak if both stay down. Read `physics.peakTorque` for the support, frame and main contributors. The complete audit gives signed terms at `physics.floorTwist.peaks.l`, `.r` and `.both`. Check cancellation between arms and legs, the weight shift and the time allowed to redirect the swing. Recheck support and contacts after edits. A peak alone does not indicate failure.
- Use `--around pass` for the closest swing to the floor, `landing` for the largest knee acceleration near contact, or a fractional frame. The reports locate the event in the reopened project and give its exact `video.focusIndex` in the replay. `--window` is source time in seconds. `--slow` samples real subframes, with a divider from 1 to 4. A finite interval clips at its ends. For loop continuity inspect the seam from both sides, then repeat the complete cycle at normal speed. Use `--repeat` separately from `--around`. Keep overlays private. Verify `video.decodedFrames` against `video.frames`.

For a matched comparison, save each take and run `node $pose --in earlier.pose --compare updated.pose --labels Earlier,Updated --film comparison.mp4 --replay upper --progress`. The second file appears on the right. Keep the same frame rate and duration. A tracked view needs matching ground paths. Choose `--compare-clip ID` for a different clip in the second file. Confirm `video.comparison` as well as the primary verification. Compare the same event at real speed first.

For a finished video with a replay, use `--film` and `--replay feet`, `upper`, `body`, `start`, `press` or `handle`. This pairs a tracked real-time view with a half-speed second angle. For a greeting, use `upper` and watch the hands relative to the chest. Check `video.shotFrames` for the cut and `video.replay.sourceHz` for the denser pose sampling. Physical quantities still use the original time scale. Keep `--around` and `--slow` for the quick inspection movie.

## Clear a low obstacle

For a straight walk, start with `$studio.stepOver` or the shortcut below. The first foot to move may be different from the foot leading over the bar.

```powershell
node $pose --walk --distance 5.2 --seconds 6.4 --step-over 0.12 --obstacle-at 2.4 --out crossing.pose --report crossing.json --video crossing.mp4 --track
node $pose --in crossing.pose --video closest.mp4 --track --focus feet --around crossing --slow 3 --window 1.2
```

Omit `--obstacle-at` to place the beam along the route. Height, position along +Z, `--obstacle-depth` and `--obstacle-margin` use metres. Leave space for at least five landings. A case can stay in one hand. Check both entries in `physics.crossings` and the beam in `video.props`. Inspect the leading heel, trailing toe, balance and recovery at normal speed. The close view targets the smallest measured clearance, including passes between frames. For a miss, move the approach marks or allow more time. Keep the intended obstacle and clearance. Use the crossing plan again for revisions. Level-walk refinement leaves high steps alone.

## Carry weight

For an ordinary one-hand carry, use the built-in case. Keep the timing and route identical across weight studies. Inspect both silhouettes at normal speed. Check the free arm, the shoulder above the handle, the shift across the spine and clearance from the thigh. Compare the pressure and wrist loads, then watch the foot plants again.

```powershell
node $pose --walk --distance 4.5 --seconds 5.2 --lead l --seed 58 --variation 0.72 --carry-kg 1 --hand r --out light.pose --report light.json --video light.mp4 --track
node $pose $studio.carry --out heavy.pose --report heavy.json --require-forces
node $studio.film --in light.pose --compare heavy.pose --view threeQuarter --second side --track --out weight.mp4
```

- In `planWalk` or an overground `walk`, set `carry:{side:"r",massKg:12}`. The case stays in that hand. Use `l` for the left hand. The solver handles the embedded model, fingers, wrist, arm loading and counterbalance. Leave the case mass out of body mass and avoid counting it again as an applied force. You can combine a carry, a corner and a glance.
- Read `physics.boxes`, `coverage`, the wrist moments and the per-sample pressure trace. A loaded take skips ordinary arm-swing targets. Keep `refineWalk` for straight, unloaded motion. Check `video.props` for the case. Full-body GLB includes the visible case. FBX exports the skeleton.
- For `openGrip`, run whole-clip `--fix` on a copy, inspect the edited keys, then recheck. For `loadAttachment`, inspect the prop and its parent at the flagged frame. Restore the intended placement directly. The grip test measures finger geometry. It cannot establish grip strength. For other shapes, see the box payload section of `$studio.mechanics` and inspect the visible mesh separately.

## Direct a hand and gaze

For a complete greeting, run `node $pose $studio.greeting --out greeting.pose --video greeting.mp4 --track --require-forces`. The head turns first. The free hand waves as the walker stops with a case. For a point on the earlier arrival, use `node $pose --in arrival.pose --point r --toward=-1.85,1.53,5.87 --gesture-frames 132,154,185,207 --out point.pose --video point.mp4 --track`.

- Use `--wave l` or `--point r` on a finite walk or an existing FK arm. Choose a free hand. Specify start, arrival, release and return frames. Supply a world target in metres or omit `--toward` to share `--glance-at`. Vary `--beats` and `--amplitude` for a wave. Leave the hand time to settle.
- Inspect `gesture.worst` for palm or index aim, `fastest` for wrist speed and `sweep` for the size and timing of each beat relative to the shoulder. Check the fingers and elbow on the actual rig. Read `support` and verify both feet after the turn. An aimed hand carries no new physical contact. See hand gestures in `$studio.mechanics`.

## Reach and press

Use `node $pose --press r --video inspect.mp4 --around press --slow 3 --out touch.pose` for a standing press with a gaze lead. Inspect the approach, contact and release in both views. For delivery use `node $pose --in touch.pose --film contact.mp4 --replay press` to include the full body and a close-up. Read `$studio.press` for editable JSON.

- On a non-looping planted take use `--press l|r --gesture-frames FROM,ARRIVE,LEAVE,TO --toward X,Y,Z` in world metres. Share a preceding `--glance-at` by omitting `--toward`. For example, use `--walk --steps 5 --distance 2.6 --settle 3 --stagger 0.12 --press r --glance-at=-0.26,1.32,3.28 --glance-frames 88,109,148,175 --gesture-frames 104,130,144,173`. Keep the hand free and do other support edits first.
- The shortcut creates a 16 mm spring button with a 12 N peak. Use `--press-axis X,Y,Z` into the panel, `--force-n` and `--travel-mm` to vary it. For a fixed mark without a prop use `--travel-mm 0`, and add `--force-n 0` for a touch. Actual cap displacement sets the spring load. See fingertip contact in `$studio.mechanics` for the model and its scope.
- Check `press.worst`, `physics.presses`, force coverage, the hand mesh and the supporting feet. A misplaced panel needs a placement edit. For a slipped fingertip on the generated cap try `--fix` on a copy and recheck the result. A point aims beyond reach and does not apply force.

## Author and refine

- For a new animation, write a JSON job with `create` (name, fps, inclusive end frame) and ordered `operations`. For an existing file use `--in`, omit `create`, and inspect `describe`, `read` and relevant `keys` before editing. Check the clip list and use `--clip ID` to target a specific library entry.
- Choose timing and key poses for the action. Use sparse keys, plant support contacts before moving the body and review transitions at the apex and between keys. Compare the first and last solved transforms for a loop. Check hand or foot travel for sliding and inspect any reach residual.
- In `.pose`, use enabled control IDs for `key`, `mode` and `reach`. Key local track inputs from `read.controls[id].raw`. World targets use metres and Y up. Use `bends` for solved flexion. `sample` with `"bones":"all"` exports every solved transform into the report.
- In `.poserig`, omit `--clip`. Inspect joint indices and pins, then use integer frames and sparse `positions` or `reach` with a joint index. Each child index identifies an incoming link. The format records positions, so independent axial roll cannot be measured.
- Manage full-skeleton checks internally, including fingers, toes, spine, twist bones and helpers. Respect existing overrides and choose any necessary `rules` for the action. Keep numerical limits and raw diagnostics out of routine chat and the editor. Correct the motion and keep checks active.
- For edits, check the relevant poses, repair only within the requested scope, then validate the entire clip. Inspect `fix.blocked`, `fix.after.failures` and any later failures. Adjust the driving control or neighboring keys when a correction is blocked. Preserve pins, layer intent and existing modes. Pause for a genuine unresolved choice such as discarding an unkeyed draft.

## Full-body motion

Read `$studio.mechanics` for the current JSON contract and model assumptions. Use the shipped jobs as starting points for original takes. The editable body solver uses metres, Y up and +Z forward. Keep the user's original take intact.

1. Establish the action, beats, contact marks and loads. On a fresh clip use the overground walk in `$studio.overground`, an impulse-driven jump in `$studio.launch`, or a planted force response in `$studio.gust`. Keep `$studio.stride` for adjustable spring compliance. Use the timed versions if the user specifies exact footfalls. For existing keys, use `path` for smooth IK or world motion and `retime` for selected markers. Check `sample` around events with `from`, `to` and `substeps`. Keep contacts in sync with edits.
2. Set `rules.physics` for durable checks. Declare actual holds and airborne spans, moving surfaces, carried mass, known reaction forces and relevant obstacles. Respect existing measurements. Avoid invented character-specific strength settings. If the scene is unknown, label inferred contacts and assumptions.
3. Run `audit` with `trace:true`. Inspect gap and slide at material points, collisions, pressure, friction, per-foot forces, joint moments, relative wind, drag and airborne COM and spin. Check sample coverage and warnings. Inspect timing, hands, head, weight shifts and follow-through. The double-support force split is an estimate with multiple possible solutions.
4. Correct angular faults with `fix`. Use `stabilize` for measured plant errors, balance or a bounded ballistic interval. Read its notes and blocked list. Repose, reroute or retime remaining issues and remeasure the whole clip. Preserve FK choices, layers, pins and locked keys. Never weaken a rule solely to clear a failure.
5. Inspect multiple views and normal-speed playback after reopening. Check the first contact, departure, weight transfer, recovery and seam. Keep overlays for private review. The default preview and interchange exporter use the authoring mannequin. Recheck on the actual target mesh after retargeting.

For the back, check `spine.pelvisToChest` and `spine.joints` in `read` or `audit` samples. Use the `spine` job in `$studio.spine` to shape rotation over five controls. Set `additive:true` to preserve existing curvature. Inspect lumbar and thoracic timing at contact and recovery. Check pelvis and rib counter-rotation from behind. Keep link lengths unchanged. Confirm planted feet and whole-body momentum after a torso edit.

For a uniform one-stride loop use `$studio.walkCycle`. For a longer repeating performance use `$studio.rhythm`. Read `describe.overground` before changing dimensions. The allowed `stanceWidth` is 0.135 to 0.34 metres between shoe centres. Check the repeated endpoint in translated space, including foot pressure and velocity. Preserve `loopTravel` when repeating exported motion. Review at least three passes using `--track --repeat 3` in the film command. Add `--progress` to receive JSON status lines on stderr during the render.

For human walking, start with `drive:"overground"` and a clear side view. Set the count, distance and end frame together using the timing formula in the motion guide. Inspect the walk before adding acting. Use `--gait` or the `gait` operation on a take with foot contacts. Look for weight acceptance, a straightening support leg, heel lift with a planted forefoot, a folding swing knee, opposed arm swing and pelvic rotation. Review the real-time motion through acceleration and braking. A balanced shuffle can still pass an audit. Use the findings as cues for the intended performance. Keep diagnostic numbers private.

For an ordinary straight walk, read `gait.review.strides` and `gait.review.cues` in the report. If the walk looks stiff, make a separate pass with `--refine-walk` or the [job returned by `--where`](scripts/pose.mjs) as `$studio.refineWalk`. The example adds a slight right arm emphasis and softens a constant, relaxed grip. Change or omit `favor` for the character. Preserve intentional acting with `arms:false` or `gaze:false`. Inspect `refinement.changed`, failed attempts and any cues that remain. An unchanged result is possible. Compare the two MP4 views at normal speed and keep the take that reads better. Never chase a reference statistic at the expense of the performance. Leave a deliberate limp, stealth step, distinctive posture or carried load alone.

```powershell
node $pose $studio.walkCycle --out work/base.pose --report work/base.json
node $pose $studio.refineWalk --in work/base.pose --out work/pass.pose --report work/pass.json
node $studio.film --in work/base.pose --compare work/pass.pose --labels "Original,Refined" --out work/pair.mp4 --track --repeat 3 --view side --second threeQuarter --progress
```

The left take is the original. The right is the candidate. For a tracked pair keep the same horizontal root path. Use a fixed camera when paths differ. Inspect the encoded MP4 across at least one seam and each support change.

For a single passing glance, use `glance` with a fixed world `target` and integer `from` and `to`. Optional `arrive` and `leave` mark the hold. The original head motion returns after the turn. With declared contacts the default refits the hips on a grounded non-looping take. Check the observed turn and the pressure path.

For a directed turn, use `look` for world marks, `spineShare` for the fraction of the turn through the ribs and `lockGaze` to steady the head while the chest follows. The older `$studio.turn` demonstrates a large rotation. Scale the turn to the acting and preserve a clear arm swing. For a grounded walk, `preserveSupport:true` refits hip position after a `look` or `spine` edit. Inspect the solved aim, gait, pressure and foot forces again.

For comparisons, change one physical input at a time. Use the same time scale, floor and camera for each take. Keep mass, force and drag estimates distinct from measured performance. For a rapid draft, use `$studio.preview`. For a clean final MP4, use `$studio.film` with local Blender 5 and FFmpeg. Its `--replay` gives a second angle at half speed. Use `--compare second.pose` with equal lengths and frame rates. Inspect the encoded video for framing and timing. Deliver playable videos by default. Keep intermediate files private unless the user explicitly wants them.

Example commands use new paths in an existing work directory. Use `$studio.repair` to exercise the physical failure and correction loop. Compare its two audits around `stabilize`. For a checked interchange example, bake the saved plant with `--require-forces`.

```powershell
node $pose $studio.overground --out work/walk.pose --report work/author.json
node $pose --gait --in work/walk.pose --report work/gait.json
node $pose $studio.launch --out work/jump.pose --report work/jump.json
node $pose $studio.gust --out work/gust.pose --report work/gust.json
node $pose $studio.repair --out work/plant.pose --report work/plant.json --require-forces
node $pose --audit --in work/walk.pose --report work/audit.json
node $studio.preview --in work/walk.pose --out work/poses.png --frames "0,21,34,39,57" --overlay
node $studio.preview --in work/walk.pose --out work/playback.mp4
node $studio.film --in work/walk.pose --out work/review.mp4 --view side --track --second threeQuarter --progress
node $studio.film --in work/jump.pose --out work/landing.mp4 --view side --replay backQuarter
node $studio.exporter --in work/plant.pose --out work/plant.glb --require-forces
node $studio.exporter --in work/plant.pose --out work/plant.fbx --require-forces
```

Use `--stabilize --in source.pose --out repaired.pose --report work/repair.json` for a measured correction on a separate take. GLB includes the skinned Manny body. FBX is skeleton animation only. The exporter reimports the result and checks every baked sample. Use a native project for the camera, additional props and layers. Prefer the existing .poserig checks for positional rigs. First-person and custom rig clips lack the full-body inertial model.

## Execute and verify

Use a single batch where possible. Choose fresh file names in existing directories.

To test both kinds of repair, run the following pair on the bundled example. First create a high step and correct the elbow and knee. This passes joint checks but still loses balance. The [second job](references/supported-step.json) records the physical failure, shifts weight over the right shoe, switches the free leg to IK, gives its knee a clear direction and fits the counter-rotation of the chest. It keeps the original duration and raised ankle mark. The output must pass the final audit with complete force coverage.

```powershell
node $pose $studio.example --out high-step.pose --report work/example.json
node $pose $studio.supportedStep --in high-step.pose --out supported.pose --report work/support.json --require-forces
```

This second job is specific to the high-step example. On an existing performance inspect the keys, intended supports, pole direction and ankle marks first. Preserve the existing control modes unless changing them is part of the requested edit. If a support repair stalls, check `stabilize.notes` and the reported gaps. Moving the knee target well beyond the ankle arc can prevent a rapid flip of the bend plane. Recheck at the same sampling rate or finer.

These are independent examples for an existing project and a custom rig.

```powershell
node $pose work/edit.json --in source.pose --out take-02.pose --report work/edit-result.json
node $pose --fix --in source.poserig --out repaired.poserig --report work/rig-result.json
```

Use `-` for a job on stdin. Omit `--out` for read-only inspection or a dry run. `--report` saves all ordered operation results as JSON for the agent. For example, save the following job to `work/inspect.json` and run `node $pose work/inspect.json --in source.pose --report work/inspect-result.json`.

```json
{"operations":[{"op":"describe"},{"op":"read","frame":0,"controls":[],"bones":["pelvis","head"]},{"op":"validate"}]}
```

Exit 0 means the job ran successfully. A null `checked` means no current check ran, as expected for a plan. Exit 1 identifies unresolved motion and exit 2 indicates a rejected job or file error. For a deliverable, require `checked: "clip"`, `ok: true`, `reopened: true` and the requested `saved` path. The launcher stages exports privately, reopens the same clip and releases only a passing new file. For a video check `video.saved`, `video.frames`, `video.fps` and `video.camera`. Earlier diagnostic failures can be intentional. Report the resulting motion, verification and any unresolved issues in plain language. Checks cover sampled authoring motion and do not certify collision-free playback.

For an explicitly requested live edit, use the **Local live session** section of the project guide. The development tab needs `?agent=1`. Preview with `dryRun` and the current version, commit the reviewed batch with `expectedVersion`, and refresh stale state before retrying. Use `await agent.runWithAssets(...)` when a live edit introduces a case, beam, switch, door or staircase. The regular editor stays unchanged.
