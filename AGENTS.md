# Project guidance

## Making and checking animation

For full-body animation, read [the motion guide](docs/MECHANICS.md). Specify intentional contacts and loads, inspect solved support and flight, and check a fixed-camera preview at normal speed. Keep private diagnostic overlays out of presentation videos. Preserve the editable project alongside any baked interchange files. Review the actual target rig again after retargeting.

Use [the agent commands](docs/AGENT.md) for pose work. Start with `node scripts/pose-agent.mjs --help`. The runnable [high step](docs/agent/high-step.json) shows a complete create, inspect, correct and export cycle. Prefer a single JSON batch. Inspect `describe` and `read` before editing unfamiliar clips.

Choose and tune the full skeleton’s motion checks yourself for the action and rig. Check every bone, including fingers, feet and helpers. For custom `.poserig` files, use the same CLI with the project’s link indices. Keep those settings in agent data, out of the manual interface and routine chat responses. Report the resulting motion and any unresolved problems. Respect any limits already set for the clip. Correct the pose instead of loosening a rule just to pass. Finish with whole-clip validation, check any blocked controls and reopen the new output. Keep source files intact. For interactive work use the opt-in local development bridge and its dry run before committing a batch.

For UI, styling, responsive layout and interface-interaction work, read [docs/UI_RULEBOOK.md](docs/UI_RULEBOOK.md) before editing. Treat it as the canonical design contract, together with later explicit user instructions. Check [.interface-design/system.md](.interface-design/system.md) for its entry point and [docs/ui-rulebook.html](docs/ui-rulebook.html) for visual examples.

Use shared tokens and component states. Do not copy incidental errors from generated concepts or introduce isolated CSS overrides that conflict with the rule book. Update the rule book when an intentional shared design decision changes. Verify rendered states relevant to the change and report what was actually tested; a generated concept is not evidence that the app was implemented or tested.

Before changing a new window, dialog or panel layout, run its reference through ImageGen first and implement from the result. Keep Pose Studio’s existing colors and behavior unless the user explicitly changes them.

## Resource discipline

The PC is shared with other active projects. Use one QA browser owned by the main task, run viewport checks sequentially, and close contexts and the browser in a `finally` block. Workers should reuse saved evidence and source checks rather than launching parallel browsers. Stop task-owned preview servers and temporary helpers when finished. Do not run builds in parallel or stop unrelated projects or shared Codex services.
