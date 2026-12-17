# Pose Studio

Pose Studio is a 3D animation editor for the Unreal Engine 5 Manny rig. It runs in the browser, as an installable offline web app, as a Windows desktop app and as an Android tablet app.

**Live app:** https://iirg4x.github.io/pose-studio/

## What it does

- Pose Manny with IK/FK limbs, attachments, props and a camera.
- Animate with a dope sheet and a graph editor side by side, plus animation layers and live mirroring.
- Reset any control to the skeleton's real rest pose.
- Retarget animations onto other characters, and export to Unreal (desktop app).
- Record animations to video.

Projects stay on your device: in browser storage, or in `.pose` files you save yourself.

The Project assets panel includes Epic’s original First Person template gun (`SK_FPGun`) as a built-in prop. It uses the normal transform and attachment tracks, is available offline, and travels with saved projects.

## Body follow on Unreal Manny

Open **Animate** with Manny in body view. Choose **Move** and drag a hand, a foot or the hips. **Body follow** is on by default. On touch screens the toggle is labeled **Follow**. Turn it off to work on controls individually.

A reach distributes movement through the shoulder and spine while the legs hold the stance. Lifting a foot shifts the pelvis toward the supporting leg. The solver uses the current skeleton, joint lengths and an estimate of balance. It preserves each limb's FK or IK mode. It does not model momentum, self-collision or uneven ground. First-person views, custom meshes and conflicting structural attachments or mirror links keep their own controls.

Release to key the affected controls together. With Auto key off, use **Key** or **K** to record the pose. One undo restores the previous pose.

[Watch the three viewport drags](docs/manny/Manny-Body-Follow.mp4) · [Inspect the bone measurements](docs/manny/Manny-Bone-Measurements.csv)

The recording uses the default Manny project and simulated pointer input in Chromium. The test overlay measures world-space joint displacement from the start of each drag. Green markers show the supporting ankles. Drift is the largest displacement of the supporting ankle and ball joints at each sample. The CSV includes the captured positions, in centimeters, before and after undo. The video plays the captured frames at 18 fps with holds for reading, so it does not measure rendering speed.

Run `npm test -- tests/mannyFollow.test.ts tests/linkedPose.test.ts tests/bodyHandles.test.ts` to check the rig, keying and hit testing.

## Agent workflow

Watch three clips made with Pose Studio. Each preview links to a 1080p, 60 fps MP4. Use the linked jobs to try each action or follow the [scene guide](docs/agent/scene-actions.md) for the exact filming commands.

| [Walk from rest](docs/agent/videos/Walk-from-rest.mp4) | [Open a door](docs/agent/videos/Open-and-pass-through.mp4) | [Climb five steps](docs/agent/videos/Stair-ascent.mp4) |
| --- | --- | --- |
| [![Walking from rest](docs/agent/videos/Walk-from-rest.jpg)](docs/agent/videos/Walk-from-rest.mp4) | [![Opening a door](docs/agent/videos/Open-and-pass-through.jpg)](docs/agent/videos/Open-and-pass-through.mp4) | [![Climbing stairs](docs/agent/videos/Stair-ascent.jpg)](docs/agent/videos/Stair-ascent.mp4) |
| [Walking job](docs/agent/character-walk.json) · First two steps replayed at half speed | [Door job](docs/agent/door.json) · Lever contact and release | [Stair job](docs/agent/stairs.json) · Side and rear views |

The [Pose Studio skill](.agents/skills/pose-studio/SKILL.md) is included in this checkout. After `npm ci` with Node 22, run these commands from the repository root to find the tools and make a checked walk with a two-view preview. The preview needs FFmpeg and Playwright Chromium (`npx playwright install chromium`). For the first movie above, use Blender 5 and FFmpeg and replace `--video walk.mp4 --track` with `--film walk.mp4 --replay start --size 1920x1080`.

```sh
node .agents/skills/pose-studio/scripts/pose.mjs --where
node .agents/skills/pose-studio/scripts/pose.mjs docs/agent/character-walk.json --out walk.pose --video walk.mp4 --track --require-forces
```

For interactions, use the [scene actions guide](docs/agent/scene-actions.md). [Open a door](docs/agent/door.json) with a moving hand contact and a swinging leaf, or [climb stairs](docs/agent/stairs.json) with individual tread contacts. The scene travels with the editable project and GLB export.

For full-body animation, start with the [planned walking loop](docs/agent/rhythm.json), [passing glance](docs/agent/glance.json), [overground walk](docs/agent/overground.json), [impulse jump](docs/agent/launch.json), [wind response](docs/agent/gust.json), [spine rotation](docs/agent/spine.json) or [contact repair](docs/agent/repair.json) job. The [motion guide](docs/MECHANICS.md) explains how to stage an action, inspect individual steps and physical loads, render a real-time preview or studio MP4 and export verified GLB or FBX motion.

Codex can work with poses and keyframes, check every bone, correct flagged motion and save a new `.pose` or `.poserig` file locally. The [agent guide](docs/AGENT.md) includes the JSON commands and a live development workflow. The manual editor requires no setup or additional controls.

After `npm ci`, run the example from the repository root.

```bash
node scripts/pose-agent.mjs docs/agent/high-step.json --out high-step.pose
node scripts/pose-agent.mjs --in high-step.pose
```

## Development

Requires Node.js 22.

For interface changes, follow the [UI rule book](docs/UI_RULEBOOK.md) and its
[interactive visual reference](docs/ui-rulebook.html). They define the shared
geometry, joined controls, surfaces, desktop conventions and responsive behavior.

```bash
npm ci
npm run dev
```

| Command               | What it does                                                 |
| --------------------- | ------------------------------------------------------------ |
| `npm run dev`         | Start the Vite dev server                                    |
| `npm test`            | Run the test suite (Vitest)                                  |
| `npm run typecheck`   | Type-check the app and tests                                 |
| `npm run lint:unused` | Find unused files, exports and dependencies (knip)           |
| `npm run format`      | Format with Prettier (`format:check` to verify)              |
| `npm run build:pwa`   | Build the installable web app into `dist-pwa/`               |
| `npm run package`     | Build the Windows desktop app                                |
| `npm run android:apk` | Build the Android APK (needs the Android SDK)                |

Every push to `main` runs the checks and tests, then deploys the web app to GitHub Pages.

## Code layout

| Path             | Contents                                                       |
| ---------------- | -------------------------------------------------------------- |
| `src/core`       | Animation model, keys and curves, layers, store (no rendering) |
| `src/core/fbx`   | FBX reader and writer, and the Unreal export packages          |
| `src/unreal`     | Unreal import script and the Manny skeleton shipped in exports |
| `src/scene`      | three.js scene, Manny rig, IK, attachments, retargeting        |
| `src/components` | React UI: desktop workspace, timeline, graph editor, panels    |
| `src/platform`   | Browser, Android and desktop storage and file access           |
| `shared`         | Project file codec and the web app build plugin                |
| `electron`       | Desktop app main process                                       |
| `android`        | Capacitor Android project                                      |
| `tests`          | Vitest suites, including tests against the real Manny rig      |
| `docs`           | Android and Unreal setup, QA reports                           |

See [CHANGELOG.md](CHANGELOG.md) for release notes.

## License

Pose Studio is free software under the [GNU General Public License v3.0 or later](LICENSE). You can use, study, change and share it; versions you distribute must stay under the GPL.

The license covers this project's code. Bundled third-party libraries keep their own licenses, and the Epic Games Manny model and other bundled assets remain the property of their owners. See [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
