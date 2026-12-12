# Pose Studio UI rule book

Version 5 · 12 December 2026

This is the design contract for desktop, tablet, phone, Android and the installed web app. It preserves the approved A controller ribbon and control inspector, with the C timeline layout and the Tablet Reference Control properties styling and colors. Every panel uses that same approved control-properties visual language; the current implementation is not the visual authority. Quick, menu, dialog and touch/floating panel backgrounds use **70% background alpha** (30% transparency) from the shared dark surface token. Fine-pointer desktop Properties and timeline docks are the explicit exception: they reserve scene space and use the opaque shared `--surface-dock` panel token. Inner timeline bands use only an **8% tint** over their single root surface; Transform follows the same flat inspector-section treatment without a separate inset shell. The scene fills the available workspace cell, and touch/coarse surfaces reserve space around the scene.

These are requirements for future UI work, not a claim that the current app already meets them. This document takes precedence over inconsistent legacy CSS and incidental details in generated images. A later explicit user decision updates this document. Do not silently introduce a second style for one panel.

[Open the interactive visual reference](ui-rulebook.html). It demonstrates corners, joined controls, interaction states, timeline opacity and the current shared tokens. Its examples illustrate this document; this document remains the source of truth. The approved Tablet Reference images are [a-portrait-tablet.png](../../../work/ui-layout-concepts/a-portrait-tablet.png) and [dynamic-a-properties.png](../../../work/ui-layout-concepts/dynamic-a-properties.png) (source paths `../../work/ui-layout-concepts/a-portrait-tablet.png` and `../../work/ui-layout-concepts/dynamic-a-properties.png`). They establish the Control properties panel treatment and are design references, not implementation or device verification.

## 1. The interface contract

1. **The scene is the workspace.** The 3D canvas fills the available workspace cell. On fine-pointer desktop, the Properties column and timeline row are reserved dock cells; the Properties open/collapsed preference alone determines its dock size, and an explicit open or collapse changes the host dimensions while the scene resize observer updates camera aspect without stretching or reframing the model. Selecting or deselecting a controller does not open, close or resize that dock. Timeline docking uses a stable three-row grid (scene, editor, transport): its editor row moves between `0px` and the user's saved editor height with the shared surface motion, while the scene and Properties cells resize with that row. Touch sheets share the workspace with the canvas. Only an explicitly expanded timeline takes over the whole editing area. A real window/orientation change may change the viewport aspect.
2. **Show tools where the work happens.** Controller actions appear near the selected controller. Numeric values and detailed settings belong in the Properties inspector. When the desktop dock is open with no controller selected, it shows the existing Animation properties (including the layer stack/settings and applicable preview links or camera settings) with small **Select all** and **Box select** actions. Selecting a controller returns to selected-control properties unless the user deliberately chose Animation context. Clip and project operations belong in the application controls.
3. **Give each visible control one job.** Keep one visible active-layer selector and one playback bar. A toolbar shortcut may share a command with a conventional menu; this is different from drawing the same selector twice.
4. **Preserve function while simplifying presentation.** A smaller device changes arrangement and disclosure, not the available animation features. Do not remove the control-properties panel to make a concept look cleaner.
5. **Use a consistent shape language.** Geometry communicates grouping. Joined buttons share an outline; independent buttons have space between them.
6. **Readability survives transparency.** Floating and touch panel backgrounds use the shared dark 70% alpha surface, leaving 30% transparency for the scene. Fine-pointer desktop dock roots use opaque `--surface-dock` so timeline and Properties data never stack over the scene. Inner timeline bands use only an 8% tint over their single root surface; Transform follows the flat inspector-section treatment. Verify contrast against the composited scene where transparency is used; keep control-properties content, text, labels, fields, keys, curves, handles and other data marks opaque.
7. **Respond immediately and settle smoothly.** Input feedback is immediate. Panels, disclosures and neighboring content move together without popping, bouncing or changing the camera.
8. **Browsing UI is not editing animation.** Selecting controls, changing panels, switching layers and opening menus do not pause playback or dirty the document by themselves.

## 2. Command placement and desktop conventions

### 2.1 Pose command map

The locations below are **Pose rules**. Import lives inside the Pose menu; Settings and compact workspace access may remain top right. They are not assertions that every desktop application uses these corners. Desktop guidance supports consistent, discoverable menus and direct access to frequent commands; exact placement varies by platform and application. [Microsoft menus and context menus](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/menus-and-context-menus)

| Region                     | What belongs here                                                                     | What does not belong here                                            |
| -------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Top left                   | Pose menu/project entry, then the **Animate** and **Character setup** workspace buttons, document name and save state; current clip/browser access | Selected-bone orientation, pivot or XYZ tools                        |
| Top centre                 | The preview character picker, while animating                                         | A second copy of it inside a menu                                    |
| Viewport top left          | The viewport's own **View** menu: Frame selected, Reset view, Player camera, Game view, Cinematic lighting, Camera preview, Motion trail; the status message follows it | Workspace switching, panel visibility, file commands                 |
| Top right                  | **Settings** utility access; compact Workspace/Panels and View access                 | A persistent **Import…** button, a second play bar, a second layer selector, individual bone settings |
| Beside the clip context    | One active animation-layer selector, with the layer name visible                      | Repeated layer pickers in the quick menu and inspector               |
| Beside selected controller | On touch/coarse pointers, a dedicated strip: Move/Rotate, orientation, pivot, Copy, Mirror, Reset and Ground; desktop fine pointers use a floating shelf at the left of the scene for the same actions | File import, application preferences, export setup                   |
| Control-properties inspector | Selected-control properties and their animated state; open desktop dock also shows Animation properties and small selection actions with no controller selected | A permanent application settings dump                                |
| Bottom edge                | Timeline/curves and one attached transport bar                                        | File/project controls repeated from the top                          |

Keep the top utilities small. Settings may use a gear with an accessible name and tooltip. Compact Workspace/Panels access may stay beside it. Import is exposed inside the Pose menu only; do not render a persistent Import button in any corner. On narrow screens, collect Settings and workspace access in one top-right menu rather than wrapping them into several permanent rows. Keep them reachable with no controller selected. Reserve native window-button space in desktop builds; do not draw utilities under minimize/maximize/close.

The Pose menu organizes **File, Edit, Pose, Key, Window and Help** command groups. Window holds panel visibility only; scene presentation belongs to the viewport's View menu and workspace switching to the title-bar buttons, so each command has one home. Use a native menu counterpart when the platform supplies one; the web app can expose these groups through its compact application menu. File contains New, Open, Recent, Save, Save as, Import and Export. Import is available inside the Pose menu/File group only; there is no persistent Import shortcut. Edit contains Undo/Redo and selection/clipboard commands. Settings changes app-wide preferences; Control properties changes the selected controller. The Pose menu and any native menu counterpart invoke the same command implementation.

### 2.2 Expected desktop behavior

| Convention         | Pose requirement                                                                                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Familiar shortcuts | Preserve Ctrl/Cmd+S, O, N, Z, X, C, V and A for their familiar save/open/new/undo/clipboard/select-all roles in the correct scope. Redo supports Ctrl+Y on Windows and Ctrl/Cmd+Shift+Z where appropriate. Display actual supported shortcuts in menus and tooltips. |
| Scope              | Text editing owns text shortcuts. A numeric field must not turn Delete into delete-bone or Space into playback. Timeline clipboard actions affect timeline selection; scene clipboard actions affect scene selection.                                                |
| Context menu       | Right-click offers commands relevant to the target or selection. Every essential action also has a visible or menu route for touch and keyboard users.                                                                                                               |
| Ellipsis           | Use an ellipsis when more input is required before completing the action: Import…, Open…, Export…. Do not append it to immediate actions such as Copy or Reset rotation.                                                                                             |
| Menu feedback      | Mark checked toggles and exclusive choices, separate unrelated command groups, and retain stable order. A disabled command remains recognizable and explains why when useful.                                                                                        |
| Escape             | Cancel an active uncommitted drag/edit first; otherwise close the topmost transient surface. Do not close several layers and clear the selection on the same keypress. Restore focus to the opener when it still exists.                                             |
| Dialog actions     | Use clear verbs such as Save, Discard changes and Cancel. Enter activates the applicable default only when valid; Escape cancels a dismissible dialog. Destructive choices are never an accidental default.                                                          |
| Save protection    | Warn before losing unsaved project changes. Switching clips/poses within the same project does not itself produce a save prompt. Saving, saved and failed are different visible states.                                                                              |
| Undo               | A continuous drag or field edit is one undoable transaction. Opening a menu, choosing a panel or selecting a bone is not an animation edit.                                                                                                                          |
| Native environment | Preserve normal window movement/resizing and browser navigation, zoom and text behavior. Do not promise interception of browser/OS-reserved shortcuts such as closing a tab.                                                                                         |
| Progress           | Long imports/exports show real progress when known, a busy state otherwise, and cancellation where supported. Errors explain recovery and preserve the user's work.                                                                                                  |

Shortcut familiarity, discoverability and input-specific scope follow [Microsoft keyboard accelerator guidance](https://learn.microsoft.com/en-us/windows/apps/develop/input/keyboard-accelerators). Keyboard menu navigation and checked/disabled menu semantics follow the [WAI-ARIA menu pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/). The save, undo and animation-specific behavior above is Pose policy.

### 2.3 Keyboard structure

Scene **Mirror pose** takes selected source controls from either side and writes their counterparts; the destination does not need to be selected. Selecting both sides swaps their poses from one source snapshot. Ctrl/Cmd+C copies the selected controller pose, Ctrl/Cmd+V pastes normally, and Ctrl/Cmd+Shift+V pastes that copied snapshot onto its mirrored counterpart, independent of the current selection. Preserve text-field clipboard ownership and the timeline’s keyframe clipboard scope.

On fine-pointer desktop, **T** toggles the Properties dock using the same command as its toolbar control. The shortcut is ignored while a text or numeric field owns keyboard input.

Use native buttons, inputs and selects where their semantics fit. A custom widget must implement its full interaction contract, not just its visual appearance. Tab reaches and leaves a toolbar; arrow keys navigate its buttons. Do not put an arrow-key-operated numeric editor into a toolbar that consumes the same arrows without a clear editing mode. Use semantic groups for small button sets rather than assigning `role="toolbar"` everywhere. [WAI-ARIA toolbar pattern](https://www.w3.org/WAI/ARIA/apg/patterns/toolbar/)

A modal dialog traps focus within itself while open, has a visible close/cancel path and returns focus on dismissal. A nonmodal inspector does not trap focus or block the scene. [WAI-ARIA dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)

## 3. Geometry tokens

The desktop Animate workspace uses the existing slate palette. Mix the opaque dock from 56% panel and 44% canvas. Reserve the 16px studio corner for inset work surfaces and the floating desktop tool shelf. The Properties symbol has a 12px corner on desktop. Frame the Keys and Curves tabs with a 2px inset around 8px buttons.

All dimensions below are CSS pixels, independent of device pixel ratio. Use semantic tokens. Keep the same geometry language across input devices; increase touch targets rather than making every corner more rounded on phones.

### 3.1 Radius

| Token             | Value  | Use                                                                                         |
| ----------------- | ------ | ------------------------------------------------------------------------------------------- |
| `--radius-flush`  | `0px`  | Shared edges, joined interiors and surfaces flush against a screen edge                    |
| `--radius-shared` | `8px`  | The standard radius for controls, joined shells, panels, menus, popovers, dialogs and badges |

The compatibility aliases `--radius-flair`, `--radius-control`, `--radius-group`,
`--radius-panel` and `--radius-dialog` all resolve to `--radius-shared`. Use the
shared token for new surfaces. Keep an interior edge square when controls touch,
and keep a flush edge square when a surface docks to the viewport. Circles are
reserved for geometry that is actually circular: a slider thumb, a status dot or a
radial tool. Play and Pause use the shared rounded square. A button's selected, pressed or hover state never changes its radius.

A panel touching a viewport edge loses the corners on that edge. A full-width bottom timeline is flush on its left, right and bottom edges. Do not put a floating rounded card inside another card to simulate docking. For nested surfaces that genuinely touch, the inner curve follows the outer curve minus the border/inset; never use an inner radius larger than its container.

### 3.2 Size and spacing

| Property                          | Desktop with fine pointer        | Touch/coarse pointer              |
| --------------------------------- | -------------------------------- | --------------------------------- |
| Standard button/input height      | 32px                             | 44px minimum                      |
| Icon button target                | 32 × 32px                        | 44 × 44px minimum                 |
| Compact table/track row           | 32px minimum                     | 44px minimum                      |
| Icons                             | 16px; 18px for primary transport | 20px                              |
| Panel padding                     | 12px                             | 12px; 16px for standalone dialogs |
| Related independent-control gap   | 8px                              | 8px                               |
| Separate control-group gap        | 12px                             | 12px                              |
| Section separation                | 16px                             | 16px                              |
| Safe gap from scene control/gizmo | 12px minimum                     | 16px minimum                      |

Spacing uses **4, 8, 12, 16, 24, 32px**. The deliberate exceptions are 1px borders, 2px focus rings and the defined radii. A 4px gap is for an icon and its label, not for squeezing two unrelated touch buttons together. Invisible hit areas may enlarge a target only if they do not overlap neighboring targets. Device mode considers pointer capability as well as width; a large touchscreen still needs touch-sized targets.

## 4. Shoulder-to-shoulder controls

This section applies to segmented choices, playback clusters, split buttons, XYZ groups and contiguous action rows.

### 4.1 One group, one silhouette

- The wrapper owns **one 1px outer border and the shared 8px radius**. It has **0 padding and 0 gap**.
- Children have **0 border radius**. Their backgrounds fill their entire cell, right up to the shared edge. The wrapper clips the backgrounds to its rounded outer silhouette.
- Interior boundaries use one 1px separator, never two touching borders. The separator does not alter target width when selection changes.
- The first and last items appear rounded only where they meet the wrapper's outside corners. A middle item's highlight is rectangular. No inset pills, circular highlights or gaps between adjacent selected cells.
- Vertical groups follow the same rule at the top/bottom. A two-row grid has just four rounded outside corners; the shared cross is square. Add one separator per shared edge.
- A split button uses the same shell. Its main action and disclosure arrow have different actions and separate focus targets, with one shared separator.
- Joined groups never wrap arbitrary individual buttons onto a new line. Move a complete group, change to an intentional grid, or use an overflow menu.

### 4.2 Highlight and interaction geometry

| State            | Appearance                                           | Geometry                                              |
| ---------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| Rest             | Neutral surface, readable label                      | Full cell; no floating inset background               |
| Hover            | Neutral lighter fill                                 | Same cell and corners; no size/position change        |
| Pointer down     | Pressed fill                                         | Same cell; no scaling or movement                     |
| Selected mode    | Cyan fill and dark ink; selected semantics           | Fills the cell to shared boundaries                   |
| Selected + hover | Slightly brighter cyan                               | Preserve selected appearance and same shape           |
| Selected + press | Slightly darker cyan                                 | Preserve selected meaning; no neutral reset           |
| Keyboard focus   | 2px cyan inset ring, or dark inset ring on cyan fill | Per-control ring remains visible inside clipped shell |
| Disabled         | Muted label, no active hover/press response          | Retains footprint and separators                      |

Several adjacent selected toggles make a continuous selected area with a subtle separator. They remain separate controls. Mutually exclusive groups have one selected value. Mixed multi-selection uses an explicit mixed mark/value, not an invented half-selected glow.

**State meaning matters:** Move/Rotate and IK/FK are persistent choices. Copy, Ground, Reset location and Reset rotation are commands: their pressed feedback ends on release. They must not remain latched like toggles. An open menu trigger can show an expanded state, which ends when its menu closes. Keyboard focus is independent of all these states.

### 4.3 List-row selection is a separate visual state

Joined mode buttons and list rows communicate different things and do not share the same selected fill:

| Surface                          | Selected treatment                                                                 | Meaning                                      |
| -------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- |
| Joined mode button               | `--accent` cyan fill with `--accent-ink` dark ink; fills its joined cell           | The active mode or persistent direct choice |
| Active-layer/menu list row       | `--selection` dark row with readable `--text`, plus a cyan check or inset edge; no full cyan field | The current item in a list                  |

List-row selection keeps its readable text and row footprint on hover, focus and selection. Do not apply the joined-button cyan field to an active-layer menu or another list of choices.

### 4.4 Reference geometry

```css
.joined {
  display: inline-flex;
  gap: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-shared);
  overflow: hidden;
  isolation: isolate;
}
.joined > button {
  margin: 0;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.joined > button + button {
  border-inline-start: 1px solid var(--border);
}
.joined > button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.joined > button[aria-pressed='true']:focus-visible {
  outline-color: var(--accent-ink);
}
```

This is a geometry example, not a replacement for semantic radio groups, tabs or their keyboard behavior. If a child opens a menu, render the menu outside the clipped shell through the shared overlay system. Do not disable clipping and reintroduce corner leaks.

## 5. Color, opacity and depth

### 5.1 Palette

| Token              | Value     | Role                                         |
| ------------------ | --------- | -------------------------------------------- |
| `--canvas`         | `#12171e` | App backing surface                          |
| `--inset`          | `#1b2835` | Opaque field wells                           |
| `--panel`          | `#192735` | Inspector/panel surface base                 |
| `--raised`         | `#223140` | Raised menu/control surface                  |
| `--hover`          | `#2d4153` | Neutral hover                                |
| `--pressed`        | `#365064` | Neutral pressed                              |
| `--border`         | `#3a4d60` | 1px boundaries and separators                |
| `--border-subtle`  | `color-mix(in srgb, #3a4d60 45%, transparent)` | Section separators and quiet boundaries      |
| `--text`           | `#e3e9f1` | Main text                                    |
| `--secondary`      | `#b9c3cf` | Labels and supporting text                   |
| `--muted`          | `#7f8c9d` | Low-priority metadata/disabled labels        |
| `--accent`         | `#42d8e9` | Active tools, focus and playhead             |
| `--accent-ink`     | `#06222a` | Text/icons on cyan                           |
| `--accent-hover`   | `#7bdef0` | Selected hover                               |
| `--accent-pressed` | `#4dbdd4` | Selected press                               |
| `--selection`      | `#243e49` | Selected rows and subtle selections          |
| `--amber`          | `#e6bf77` | Authored keys                                |
| `--red`            | `#e98383` | Errors/destructive emphasis; labelled X axis |
| `--green`          | `#95ccb4` | Success; labelled Y axis                     |
| `--axis-z`         | `#75b6f2` | Labelled Z axis                              |
| `--surface-quick`  | `rgb(18 29 40 / 70%)` | Quick ribbon, inspector and tablet panel surfaces; 30% transparent |
| `--surface-menu`   | `rgb(18 29 40)`       | Menus, popovers and floating panels; opaque      |
| `--surface-timeline` | `rgb(18 29 40 / 70%)` | Timeline and curve data root surface; 30% transparent |
| `--surface-ruler`  | `rgb(18 29 40 / 70%)` | Ruler and transport root surface; 30% transparent |
| `--surface-dock`   | `color-mix(in srgb, var(--panel) 56%, var(--canvas))` | Opaque fine-pointer desktop dock roots |

This palette is the approved Tablet Reference Control properties treatment for every panel, including inspectors, menus, dialogs, library surfaces, touch sheets, timeline, transport and ruler surfaces. Floating/touch panel roots use the same `rgb(18 29 40 / 70%)` background alpha; fine-pointer desktop dock roots use opaque `--surface-dock`. Inner timeline bands use only an 8% tint and never add a second opaque backing layer, while Transform uses the same flat inspector-section treatment. Color communicates state or axis identity. Keep axis letters visible; color alone is insufficient. Keep control-properties content, text, labels and data marks at full opacity. Verify contrast against the composited scene where a surface is transparent. Do not implement disabled states by fading an entire panel or its separators.

### 5.2 Opacity is a surface token

| Surface                                  | Background            | Rule                                          |
| ---------------------------------------- | --------------------- | --------------------------------------------- |
| Timeline, transport and curve plot root | `rgb(18 29 40 / 70%)`; fine-pointer desktop `--surface-dock` | Transparent floating/touch root; opaque reserved desktop dock |
| Timeline ruler, toolbar and track labels | `rgb(18 29 40 / 70%)` | 30% transparent; text remains opaque                       |
| Inner timeline bands                    | `8% tint over root`   | No opaque backing layers                                  |
| Transform section                       | `transparent root`   | Same flat inspector-section treatment; no nested inset shell |
| Quick ribbon, inspector and tablet panels | `rgb(18 29 40 / 70%)`; fine-pointer desktop inspector dock `--surface-dock` | Approved Control properties surface; desktop dock reserves scene space |
| Dropdown/context menu                    | `rgb(18 29 40 / 70%)` | 30% transparent; text and marks remain opaque      |
| Standalone dialog                        | `rgb(18 29 40 / 70%)` | Shares the menu surface and the shared 8px outer geometry |
| Numeric/text fields                      | `#1b2835`             | Solid                                         |

Set alpha on the **background color**, never the container's `opacity`. Floating/touch panel roots use the shared `rgb(18 29 40 / 70%)` background-alpha token; fine-pointer desktop dock roots use opaque `--surface-dock`. Inner timeline bands use only an 8% tint over their single root; do not stack a second opaque backing layer. Transform uses the same flat inspector-section treatment without a separate inset backing layer. Control-properties content, text, icons, labels, curves, handles, fields, keyframes and other data marks remain opaque. Verify composited contrast over bright and dark scene content where transparency is used. Do not compensate with neon curves or heavy blur. The inset palette remains `#1b2835`; do not use the current implementation's incidental panel colors as a reference.

The timeline is a data-editing surface with a single root surface, not a blurred glass effect. Fine-pointer desktop uses the opaque dock root; touch/coarse floating timelines use the transparent timeline token. Do not use backdrop blur on it. Other small overlays may use up to 6px blur only after measuring the cost; the design must remain complete with blur disabled. Never animate blur.

### 5.3 Elevation

Use one restrained shadow vocabulary. Shadows belong to floating surfaces, not to each button inside them.

| Surface         | Shadow                                              |
| --------------- | --------------------------------------------------- |
| Quick tools     | `0 2px 5px #060a1030, 0 6px 18px #060a1040`         |
| Inspector       | `0 3px 10px #05090f45, 0 18px 44px -10px #05090f80` |
| Menu/popover    | `0 4px 12px #05090f55, 0 16px 36px -6px #05090f80`  |
| Dialog          | `0 8px 24px #03070d55, 0 28px 80px -12px #03070da0` |
| Bottom timeline | `0 -6px 22px -10px #05090f80`                       |

Embedded content inherits its parent surface and gets no second shadow. Use the shared overlay stack: scene < persistent controls/timeline < quick menu/inspector < dropdowns < modal < tooltip. A dropdown must not be clipped by its panel; a tooltip must not appear above an unrelated modal.

## 6. Typography, labels and icons

- Use the existing system family: `"Segoe UI", system-ui, sans-serif`. Preserve native readability across platforms rather than downloading another font for one panel.
- Desktop labels/body: 13px, line-height 18px. Touch: 14px, line-height 20px. Editable text/numeric inputs on phones: 16px. Metadata: 12px, never the only place an essential value appears. Panel headings: 15px/20px, weight 600.
- Numeric values and frame counts use tabular numerals. XYZ labels and units line up; unit changes must not move neighboring fields. Preserve practical precision while editing, without showing meaningless floating-point noise.
- Use sentence case and concise verbs. Name the affected scope when it matters: Reset rotation, Paste keys, Ground toes. A controller name is a small flair, not a second tall title bar.
- Use the existing Lucide icon family with consistent stroke weight. Mirror, Rotate, Copy and Settings need distinct symbols. Do not use an icon merely to fill space.
- Icon-only desktop actions get tooltips and accessible names. Touch must have visible labels or a discoverable equivalent; hover cannot be the only explanation.
- Long names ellipsize within their allocated width. Provide full names on focus/tooltip and in rename. Never let a clip/bone name push transport controls off-screen.

Normal-size text must meet 4.5:1 contrast against the **composited** surface. Test bright and dark scene content, not only isolated color swatches. [WCAG contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) Pose also requires clear focus, selected shapes and labelled axes; do not claim accessibility compliance from color checks alone.

## 7. The controller quick menu

| State                             | Required behavior                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| No controller selected            | Quick menu absent; desktop Properties keeps its chosen open/collapsed state and a collapsed dock leaves its restore handle reachable |
| One selected, idle (touch/coarse pointer) | A stable strip below the scene or at the left in short landscape. Include Properties and More            |
| One selected, idle (desktop fine pointer) | Float compact icon tools inside the left edge of the scene, independent of Properties |
| Multiple selected, idle           | One strip for the selection. Show count where space permits and mixed values in Properties         |
| Pointer down inside drag deadzone | Select without changing the pose; do not flash-hide the menu                                       |
| Committed controller manipulation | Quick menu hides, leaving the controller and gizmo clear                                           |
| Released/cancelled manipulation   | Menu returns at the settled selection after the surface transition                                 |
| Playback/scrubbing                | Quick menu hidden while motion is active; selection persists                                       |
| Playback paused                   | Menu returns if a visible selection still exists                                                   |
| Selected control off-screen (touch/coarse pointer) | Keep the selected-control actions and inspector available independently of camera movement |
| Selected control off-screen (desktop fine pointer) | Keep the selection-only pose shelf available on the left; the enabled inspector retains its selection and a frame-selection route |

Start with a drag threshold of 4px for mouse and 8px for touch/pen; tune through real input testing without allowing a tap to create a key. Do not scale this threshold with device pixel ratio.

Place the ribbon outside the controller and its gizmo, with the defined minimum gap on touch/coarse pointers. On fine-pointer desktops, the selection tools float in one narrow column inside the left edge of the viewport. Group mode, orientation and pivot, clipboard, and reset actions with light dividers. Use a distinct icon, accessible name and tooltip per action. Keep the shelf independently scrollable in short windows and the Properties restore button at the upper right. Touch layouts reserve space outside the viewport for Move, Rotate and More. Keep orientation, pivot, clipboard, mirroring, resets, grounding and applicable foot controls inside More. An attachment bone picker may temporarily reveal eligible controls even when other controls are normally hidden.

The ribbon contains Move/Rotate, orientation, pivot and direct pose actions. Adjust opens the touch inspector. On fine-pointer desktop, selection changes do not resize the Properties dock; only the explicit Properties open/collapse action changes its dock size, and a collapsed no-selection dock keeps its restore handle reachable. Numeric editing space in that inspector is distinct from gizmo orientation; label it **Edit space** to avoid two ambiguous World selectors.

## 8. Panels and disclosure

### 8.1 Control properties are retained

A tinted symbol and the active control or animation name lead the inspector header. Use softly filled axis fields and quiet dividers. Center the working camera in the visible canvas and use the same framing in viewport recordings. Keep edge shading off recordings, game view and camera previews. Keep the context label below it and the context switch and collapse actions at the right. Section icons precede their labels. Use one trailing chevron per disclosure. Touch actions stay clear of the panel and the scene.

Desktop **Maximize viewport** temporarily hides the rail and both docks. Keep the inspector and timeline mounted so **Restore panels** returns to the same editor state, zoom and sizes. Preserve the user's saved dock preferences. Keep the orientation guide clear of the rail.

On fine-pointer desktop, the Properties inspector is enabled and open by default, remains docked when no controller is selected, and keeps a persistent open/collapsed preference. That preference alone determines the dock size: selecting or deselecting a controller never opens, closes or resizes it. When open with no controller selected, show the existing Animation properties, including the layer stack/settings and applicable preview links or camera settings, plus small **Select all** and **Box select** actions. Selecting a controller returns to its selected-control properties unless the user deliberately chose Animation context. The selected-control inspector contains numeric Location/Rotation XYZ with edit space; per-axis layer Additive/Replace and animated weights/transitions; IK/FK where applicable; grounding/reach; attachment parent picker and inheritance; and interpolation. Grip, camera FOV and prop asset fields appear for the corresponding selection. Modifiers remain channel/curve tools with a route from the selected channel; do not create a second conflicting modifier editor.

Character setup uses the same fine-pointer dock frame as Animate. The title bar keeps its own solid strip above the workspace, the Characters list is docked on the left and Bone mapping on the right with opaque `--surface-dock`, and the scene fills the cell between them. Neither workspace floats panels over the scene on fine-pointer desktop.

One group is expanded initially: Transform. Remember deliberate expansion while the current task remains valid. Transform follows the same flat section surface as the rest of the inspector; do not add a separate outline or inset container. On phones, Transform / Rig / Layer tabs may organize these same settings. The Layer tab edits the selected control’s influence in the already-active layer; it is not another active-layer picker. A tab change preserves draft input and scroll context. One scroll container owns the panel body; a short row of buttons never gains its own scrollbar.

Keep the inspector stable during numeric edits and preview playback. Its toolbar Properties toggle is a persistent open/collapsed preference across deselection and reselection. Only an explicit manual collapse changes the desktop dock size; selecting or deselecting a controller does not open, close or resize it. With no controller selected, an open dock shows the existing Animation properties and the small **Select all** and **Box select** actions; selecting returns to selected-control context unless the user deliberately chose Animation context. A collapsed no-selection dock keeps its restore handle reachable. Touch/coarse contextual behavior remains unchanged: the quick ribbon auto-hides with controller motion, and closing a quick menu must not unexpectedly close the contextual inspector. Selection changes update the same inspector, not a new overlapping copy.

On fine-pointer desktop, the toolbar toggle and **T** use a horizontal Properties-dock slide over `--motion-surface: 200ms` with `--motion-ease`; the scene column reflows in lockstep. Keep the inspector’s internal geometry fixed while the dock is clipped or revealed. During exit it remains mounted but inert, and rapid toggles reverse from the current position. Reduced motion applies the final state immediately. Manual resizing applies immediately and does not change the stored open/collapsed preference; selection changes never change that preference or dock size.

### 8.2 Use the correct surface

| Surface           | Use                                                      | Placement and dismissal                                                  |
| ----------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| Menu              | A short list of commands/choices                         | Anchored to its trigger; click-away and Escape close                     |
| Quick ribbon      | Immediate selected-control tools                         | Outside the scene on touch/coarse pointers, desktop fine pointers use the floating pose shelf |
| Panel / tablet sheet | Control properties and panel content                    | Uses the approved Tablet Reference surface hierarchy; touch sheets reserve a side or lower area |
| Inspector         | Properties needing live scene feedback                   | Persistent right dock on fine-pointer desktop; its open/collapsed preference alone sets dock size, while touch/coarse uses a contextual sheet |
| Standalone dialog | Import setup, export setup, settings, project management | Centered within available viewport; scrollable body if needed            |
| Inline edit       | Rename or one numeric/text value                         | In context, with predictable commit/cancel                               |

All panels use the approved Tablet Reference Control properties styling and colors. Dropdowns flip/clamp to available screen bounds. Prefer layouts that avoid panel overlap. If a floating menu or panel must overlap another surface, the upper surface owns the visual stack: only the scene may show through its transparent background. Within the covered lower region, underlying panel text, controls and panel background must be masked; they must not form stacked text or competing controls. Use the rounded border of the floating surface for both masking and input blocking. The shadow can shade neighboring controls without erasing them or intercepting input. Mask only that covered region; do not replace the transparent top panel with an opaque top surface. Do not close or reset the obscured surface solely because it is covered; restore its full visible state when the upper surface is dismissed. Open one transient command menu at a time; nested submenus are an exception within that menu. Close buttons stay reachable when content scrolls. On touch/coarse layouts, click-away dismisses transient menus and unpinned contextual inspectors when there is no active edit; the fine-pointer desktop Properties dock stays mounted according to its open/collapsed preference. Neither behavior turns the dismissing click into an unintended bone drag/keyframe. Explicitly pinned inspectors survive outside clicks and remain overlays. A modal with unsaved draft input uses its own cancel/discard behavior; an outside click must not silently destroy that draft.

## 9. Timeline and curve editor

The desktop Keys header exposes the selection filter and zoom beside track options. The transport uses a full-height scrub target, a thin filled track and one Auto key control. Frame-step buttons and text captions yield space on narrow windows. Keep frame movement immediate while the docks use the shared surface transition.

- The interpolation picker uses one typed catalogue and one uniform scrollable layout: **Constant, Linear, Bézier, Sinusoidal, Quadratic, Cubic, Quartic, Quintic, Exponential, Circular, Back, Bounce and Elastic**. Do not give the last option a special layout or a different control size. Easing choices are **Auto, In, Out and InOut**; Auto resolves to In for the easing families and Out for the dynamic Back, Bounce and Elastic families. Back preserves visible overshoot. Elastic amplitude uses the channel's native units, its period is measured in frames and may be fractional (for example, 12.8), and equal-valued endpoints may still oscillate. Legacy Spring and legacy Bounce descriptors remain preserved outside the canonical manual choices and may be retained for compatible sampled fits when Blender Elastic is not valid; do not add Spring as a new canonical option. The interpolation core is checked against 144 Blender 4.3.2 oracle cases, with a verified worst absolute error of 2.57e-6.

- **Reduce keyframes** distinguishes motion reconstruction from curve preservation. **Rebuild baked easing** identifies flat holds and eased moves, flattens small drift using a visible percentage of the channel range, and fits editable handles at their boundaries. Its preview reports measured frame and between-frame deviation; never label these measurements as a guaranteed error bound. **Preserve curve · adaptive**, Bézier and Linear modes retain their explicit error limits. Full-curve reduction modes may detect Blender-style Noise from baked samples and retain it as an editable modifier over sparse base keys; Linear and range-limited modes do not run that detector. The detector searches negative phases and different octave counts with a conservative finite model of a linear base plus one additive Noise modifier. Count active curvature rather than flat holds as evidence for a noise search. Full-curve cleanup and dense imports may also infer editable Bounce or Elastic interpolation from sampled values. Require visible damped overshoot or at least two observed decreasing rebounds; do not label ordinary easing or an under-sampled impact as a procedural fit. A validated motion span may keep ordinary fitted keys outside its bounds. Prefer the longest validated span, show the inferred mode and measured deviation per axis, and leave all inferred parameters editable. Reserve samples for validation and reject fits that fail between-sample or combined-transform checks; if validation fails, ordinary key reduction remains the fallback. Existing modifiers, loop boundaries, attachment/space switches and locked curves are excluded from detection. Dense FBX/GLB fitting runs in a cancellable `AnimationImport` worker and reports progress per track. Keep the original/rebuilt overlay, retained-key marks, Apply preview and one-step Undo. Flat holds use equal values; merge drift-equivalent hold boundaries instead of retaining redundant interior keys. After fitting, test redundant boundaries by refitting their neighboring span against dense source samples inside the selected drift budget; check the complete culled curve before accepting the result and roll back unsuccessful culling without discarding the existing sparse reconstruction. The drift setting identifies stable motion; the displayed measured deviation remains the accuracy report. Compare constrained and free endpoint tangents against observed motion: soft departures and arrivals may use horizontal handles, sharp departures may use a vertical free handle, and finite slopes must remain available when those constraints lose meaningful motion. Truly straight phases use Linear interpolation. Significant peaks and troughs between holds remain explicit anchors with horizontal handles; a sparse key count must not erase those motion features. Preserve attachment/space switches, procedural segments, loop boundaries and excluded ranges. The UI may report a measured baked-sample fit; it must not imply exact recovery of the authored modifier parameters.
- Keep the timeline beside the scene in short landscape windows and above playback elsewhere. Inset touch panels, timeline and playback use the opaque dock surface. Retain the subtle 8% tint on internal bands.
- On fine-pointer desktop, keep one stable three-row grid for scene, editor and transport. Opening or closing the timeline animates the editor row from `0px` to the user's saved height, or back to `0px`, over `--motion-surface: 200ms` with `--motion-ease`; the inner timeline keeps its full geometry and is revealed or clipped as the row moves. The scene and Properties cells reflow in lockstep. Do not fade or bounce the timeline. A manual splitter drag applies immediately, and an interrupted or repeated toggle reverses smoothly from its current position. Reduced motion makes the row change instant. Touch/coarse docking remains contextual and full-screen.
- Expanded height starts around 20–28% of the available viewport. Allow deliberate resizing on desktop/tablet. On short screens, collapse extra rows before sacrificing all scene feedback. One transport remains reachable in every state.
- Keys and Curves use the same outer editor size and preserve the user's resize state when switching between them. On touch/coarse input, show one editor at a time while retaining that shared size and resize preference.
- Ruler, track labels, data region and toolbar are visibly distinct through alignment and the single transparent root. Do not add opaque backing layers or color every row brightly. Use one subtle 8% selected-row tint while labels and data marks remain opaque.
- With no scene control selected, show all controls. With selection, show selected controls automatically, even if the timeline was closed when selection changed. Show an aggregate all-selected-controls row only for two or more selected controls.
- Expand a bone into per-axis Location/Rotation tracks. Units and axis identity stay clear. The curve editor supports the same selection and clipboard operations as the key timeline, including paste.
- Normal keys are amber diamonds. Selected keys retain amber identity with a cyan outline/size cue; key selection is not a large square behind the diamond. Tangent handles appear only for relevant selected keys.
- Interpolation is visible in the connecting segment: held/jumping Constant, straight Linear, smooth Bézier, or the actual named eased curve from the canonical catalogue. Constant values may remain flat; do not draw a fake wave just to identify interpolation. A focused segment can expose its name, easing direction and dynamic parameters in a uniform picker. Loop continuity belongs to the first/last boundary, not a repeated marker on every key.
- Keep graph guides restrained and zoom-aware. Show useful units and ticks without a wall of labels or dense graph paper.
- Separate time-only and value-only dragging, with a visible axis lock. Dragging a value must not introduce an accidental frame change. The playhead is draggable in both Keys and Curves.
- Box selection begins in available data-area whitespace, with a clear threshold and visible rectangle. Do not reserve one tiny start zone. Distinguish selection from panning and key dragging by hit target and input mode.
- Timeline scrolling stays in the track/data region; the ruler and transport remain stable. Nested menus scroll independently only when their own content exceeds the visible bounds.
- Measure curve/effect geometry from the committed editor bounds before first paint so the initial viewBox and placement do not visibly correct from fallback dimensions. Continue observing later size changes without reintroducing a first-paint correction.

### 9.1 Direct timing and viewport controls

Keep a visible multi-select toggle beside track options. A selection exposes frame nudges,
interpolation and Timing. Set a duration from the first key, stagger controls in selection order or
duplicate at the playhead. Reject overlaps in these commands. Undo restores the edit and its
key selection. On touch, drag bare lanes to scroll and pinch around a frame to zoom. When hit
areas overlap, resolve the nearest frame.

Curve tools adapt to the plot width. With a key selected, show its frame and value with
separate time and value movement constraints where they fit. The overflow retains access on
short and narrow screens. Two fingers pan and zoom the graph without committing a key edit.

Frame a selected controller without changing its limb mode. Reset returns to the default
camera. Orbit reserves drags for navigation, even on a controller. Fine moves controls at
one quarter speed. Keep the touch tools in a small joined group away from the posing area.

## 10. Responsive layout and full-screen behavior

| Form factor                    | Layout rule                                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop                        | Compact application utilities, Settings/Workspace access at top right, Pose-menu Import, a fine-pointer shelf inside the left edge of the viewport (touch/coarse pointers have a separate action strip), a Properties dock whose open/collapsed preference alone sets its size (300–340px when open), and a wide bottom timeline. Extra space belongs to the scene. |
| Portrait tablet                | Same hierarchy with touch targets and the approved Control properties styling. Properties and Timeline may remain visible together in clear side/lower regions; if either collides with the selected control, use the phone disclosure model. |
| Phone portrait                 | Two compact rows at the top. Place quick actions between the scene and transport. Properties and expanded timeline alternate in the same lower workspace above a single transport bar. |
| Phone landscape / short window | Prefer compact transport and one open editor at a time. Keys and Curves retain the same outer size and resize state when switched. Panels use available height with a scrollable body; essential actions do not fall below the viewport. |

Layout follows available width **and height**, pointer capability, zoom and the actual browser viewport. Do not identify every phone solely by a user-agent string or an Android CSS class.

Touch docking follows the available space. Fine-pointer desktop uses a real dock frame: the opaque Properties column and timeline/transport rows reserve layout space in a stable scene/editor/transport grid, the viewport host receives the remaining dimensions, and the scene resize observer updates its camera aspect. Properties collapses to a separate restore button by explicit user action; selecting or deselecting a controller never changes the dock size, including when no controller is selected. The timeline collapses to transport, with its editor row moving between zero and the saved height during the shared transition. At desktop sizes above 740 × 540, leave 8px gutters for the splitters. Use 16px corners on the inset viewport, Properties and timeline. Keep the 56px transport on the outer canvas with a compact cyan Play button with the shared corner radius. Smaller windows use the compact 40px transport.

The canvas/background continues behind any OS safe area. Protect interactive targets with real reported insets only where necessary; do not hard-code a black home-button shelf or a guessed bottom padding. Do not add the same inset at the app root, panel and transport. Account for browser bars and the software keyboard once through the shared viewport/overlay bounds. A focused field and its commit/cancel path must stay visible when the keyboard opens.

Do not stretch a portrait layout to fit landscape or shrink desktop controls to touch size. Never remove access to a feature solely because the device is smaller. Responsive tabs and overflow disclosures are allowed when their purpose is clear and the feature remains reachable. Width changes may relocate or disclose groups; they do not silently discard their functionality.

### 10.1 Compact portrait workspace

Start in Pose on touch devices, including tablets with trackpads. Keep the desktop inspector preference independent. One header holds the project, clip, layer, history and tools. Put history in the tools menu on very narrow screens. Keep the native time slider and key commands above the four thumb controls. Reveal frame stepping in Timeline on narrow phones. Use a compact rounded square for Play and Pause, with a 34px face inside a 44px target. Indicate the current workspace with accent text and icons. Keep the tappable area at least 44px even when the visual is smaller.

Pose exposes Move, Rotate and More. Adjust offers axis selection, a horizontal jog wheel, Fine and step controls. One continuous drag is one undo action. Keep precise number entry under Numeric values. In compact Adjust, show the current space on the closed row. When open, offer World, Root, Parent and Local in a single row with one pressed choice. Use the same preference and coordinate conversions as the desktop picker. Explain an inactive limb mode and require an explicit switch before keying it. When nothing is selected, offer Rig in place of Adjust. Library opens animations and saved poses.

Keep the canvas interactive while the inspector is open. Phone sheets reserve space below the scene. Swipe the grip down to close a drawer, or up on the timeline to expand. Always provide button alternatives. Wide tablets can show the timeline and inspector together. A paired trackpad preserves the touch tabs and targets. Keep labels beside icons in tablet navigation. At landscape widths of 1000px and above, put playback beside navigation. A tall portrait tablet can start with numeric fields open until the user sets a preference. Let viewport tools follow the available canvas width. Short landscape layouts move navigation to the left and the editor to the right.

### 10.2 Menus and Library

Use the shared menu surface, focus treatment and row sizing. Keep the command catalog in
`editorMenus` shared between search, touch and desktop. Keep native select semantics and provide
the system picker on browsers without customizable selects.

Use the same disclosure pattern at every depth. Place the section icon and label first, then a
short current value when useful, with a rotating chevron at the trailing edge. Keep the title
stable for keyboard and screen reader users. Opening a group should reveal its contents in the
owning scroller while keeping the section heading visible. Respect reduced motion. Escape
dismisses the innermost menu and returns focus to its trigger.

Keep bone groups and their children on a single surface. Indent child rows and distinguish
the selection target from the expansion target. Give touch rows at least 44px of hit area.
Use subtle filled fields and a tinted selection for secondary choices.

The Library has Clips, Poses and Sequence tabs. Keep the character visible beside the desktop
panel. On touch, use the existing drawer with scrollable content. A sequence starts at the
playhead. Add current or saved poses, use the arrows to reorder and enter frames between poses.
Loop adds a final interval back to the first pose. Ping-pong retraces the same intervals.
Insert writes ordinary keys on the editable layer in one undo step, replacing matching keys
at the step frames. Keep the draft temporary and scoped to the active clip.

### Animation assistance and custom meshes

Keep motion inside Animate. Standard controls expose Auto motion under Animation
properties. Predict pose uses different keyed poses to learn position or rotation.
Gravity arc and Spring fill a gap between unlocked position keys in one undo step.

In Animate, Body follow starts enabled for the native Manny body. In Move, drag
a palm, foot or the hips directly. Keep FK and IK modes intact. Preserve stance
contacts, preview the whole response while dragging and commit it as one undo
step. With Auto key off, Key or K records the linked pose. A tap selects without
keying. Escape or a second touch cancels. Keep Follow alongside Fine on touch
and Body follow in the viewport shortcuts on desktop. Hide it on incompatible
rigs, first-person layers and structural mirror or attachment setups.

Select Custom mesh in the preview picker or choose Animate custom mesh from the
application menu. Keep the same Animate and Character setup switch, title bar and
square transport. The model picker returns to the original project. Retain edits
when switching. Save custom rigs as .poserig with the source mesh, contact settings,
obstacle and painted corrections. Export GLB from Animate for a baked clip or
Character setup for a rest skin. A GLB or embedded glTF can supply the first
compatible skeletal clip as editable pose examples.

In Animate, drag a joint or surface to key one pose. Drag an amber timeline marker
to retime without replacing an occupied key. Keep the transport outside the scrolling
inspector. Cyan rings mark pins. The prediction slider controls the contribution
of the local fit to drags. Predict pose adds a key on an empty frame. Mesh contacts
evaluate deformed vertices against the floor and optionally check self-intersections
and one obstacle at sampled frames. Report unresolved contacts without rewriting keys.

Character setup edits rest joints. Refine weights smooths the voxel result along the
surface. Influence shows the selected bone's heat map. Paint and Erase adjust normalized
weights in one undo step per stroke. Orbit protects both posing and painting.
Keep the inspector beside the viewport on wide screens and below on portrait phones.

## 11. Motion, performance and continuity

| Token/behavior     | Requirement                                             |
| ------------------ | ------------------------------------------------------- |
| `--motion-quick`   | 130ms for hover/selection feedback                      |
| `--motion-surface` | 200ms for menus, inspectors and disclosures             |
| `--motion-ease`    | `cubic-bezier(0.2, 0.8, 0.2, 1)`                        |
| Popover movement   | 4–8px maximum; no long travel or bounce                 |
| Reduced motion     | Immediate changes (`0ms`) for docking and disclosure; no opacity fallback |

User input takes effect immediately; animation must not delay commands or interpolate the controller behind the pointer. Do not throttle UI transitions to timeline FPS or 30Hz. Use compositor-friendly opacity/transform for floating surfaces and display-timed scheduling for necessary JS animation. Actual refresh support is verified on the target device, not inferred from a CSS duration.

Closing elements remain mounted until their exit finishes. For elements in document flow, animate the occupied space and neighboring movement together. Fading a child and then snapping its parent height closed fails this rule. Hidden/closing controls stop receiving input; an interrupted transition reverses from its current state.

For fine-pointer desktop timeline docking, the shared grid owns the transition: the editor row moves between `0px` and the current user size, while the inner timeline remains at full geometry and is revealed or clipped by the moving row. Scene and Properties resize with the same grid transition. Keep the timeline fully visible while open; do not add a fade, bounce or separate inner-panel animation. Disable the shared transition during manual splitter drags so the drag applies directly. Repeated toggles reverse from the current position. Under reduced motion, apply the final row size immediately. Touch/coarse behavior is unchanged.

For fine-pointer desktop Properties docking, the toolbar toggle and **T** own the matching horizontal transition: the dock moves between its open width and zero width over the same 200ms easing while the scene column reflows with it. The inspector geometry stays fixed and is clipped or revealed by the dock; a closing dock stays mounted but inert until its exit completes. Repeated toggles reverse from the current position, reduced motion applies the final state immediately, and manual resizing remains immediate. Selection changes do not alter the dock preference or width.

Only explicit playback controls or an actual controller/keyframe edit pause the running animation. Layer selection, pose-layer inspection, menu opening and panel resizing do not pause it. Editing an animated value can establish a stable edit frame; merely focusing its field cannot.

Opening timeline, curves or motion trails must not start full-scene recomputation on every UI event. Hidden panels/trails perform no unnecessary continuous work. Keep scrolling and pointer updates local; measure frame time with representative rigs and keys. Reuse the existing performance baseline and record before/after evidence for expensive UI work.

Startup recovery and project opening use the same shared loading status. Mount it before restoring local storage or reading a selected project, clear it on cancellation or failure, and let the existing open flow report viewport preparation. Do not render a covered pre-ready scene while the workspace is still being prepared. Where dependencies allow, startup begins storage restore and project import work in parallel, preloads Manny, shares parsed prop GLTF resources between active and preview contexts, and borrows resources for the default Manny rest template. Grip thumbnails load lazily after the workspace is ready and never block the first usable view. Recovery validates freshly read snapshots in place and preserves the durable original if validation fails. Saved data uses the compact v4 baseline while retaining legacy v3 matching. Instrumentation must measure the full user-visible interval from startup/open/recover request through the first usable workspace, including status mount, file read, decode, validation, recovery, viewport preparation and asset/model preparation; report phase timings separately from the total and do not claim a speedup until that end-to-end interval is measured. Animation and character navigation are view changes; they must not capture full-library undo snapshots or serialize the entire library merely to change tabs.

## 12. Implementation discipline

Use `src/design-system.css` as the central token owner when implementing this contract. Reuse `src/elevation.css` and `src/motion.css` for depth and motion. Existing tokens with older values are migration inputs, not exceptions. Layout styles belong to their component/responsive layer; semantic colors, radii and interaction states do not get redefined in each device stylesheet.

Build shared Button, JoinedGroup, Field, Menu, Panel and Dialog behaviors before adding one-off variants. A selected class, `aria-pressed`, `aria-selected` and checked state must not produce conflicting appearances. Distinguish a command, toggle, radio choice and tab in the component API. Use the existing icon family.

Do not fix a local inconsistency with another global `!important` layer or a final appended CSS override. Remove or migrate the conflicting rule when changing that component. Keep a single overlay positioning/focus system and a single viewport-bounds source. Preserve user project data and playback while making presentation changes.

Before changing the layout of a new window, dialog or panel, create a reference-based ImageGen restyle from its current view (or a complete brief for a not-yet-existing window). Compare it to the established palette, preserve every real action, and use that concept as the layout reference. Validate the implemented window itself afterward; an image is not a runtime test.

Any intentional exception records the component, reason and new shared rule here. A later design change updates the visual reference at the same time. Do not update this document merely to justify an accidental regression.

## 13. Review gate

Before accepting a UI change, inspect the rendered app, not only source or generated concepts. Use relevant checks from this list; a documentation-only change does not require a full application build.

### Geometry and readability

- [ ] Outer radii resolve to `--radius-shared` except the compact portrait chrome in §10.1; shared edges are square.
- [ ] First/middle/last, vertical, grid and split-button selected/hover/focus states preserve the group silhouette.
- [ ] Play and Pause have the same compact rounded-square face on every device.
- [ ] Floating/touch panel backgrounds, except the portrait chrome in §10.1, use `rgb(18 29 40 / 70%)` (30% transparency); fine-pointer desktop dock roots use opaque `--surface-dock`. Inner timeline bands use only an 8% tint over their single root and Transform keeps the flat inspector-section treatment. Verify composited contrast where transparency is used while keeping control-properties content, labels, fields, keys, curves, handles and track boundaries opaque and readable.
- [ ] Text, keyframes, handles and focus rings remain opaque and legible.
- [ ] Long names, large text/zoom and translated-length labels do not eject controls off-screen.

### Interaction and placement

- [ ] Import is discoverable inside the Pose menu/File group only; Settings and compact Workspace/Panels access may remain at the top right.
- [ ] One active-layer selector and one playback bar are visible.
- [ ] Fine-pointer desktop Properties stays docked through selection changes; its explicit open/collapsed preference alone determines dock size, and no selection shows Animation properties plus **Select all** and **Box select** when open. A collapsed no-selection dock keeps its restore handle reachable; selecting returns to selected-control context unless Animation context was deliberately chosen. Touch/coarse contextual behavior remains available.
- [ ] No selection, one selection, multi-selection, dragging, playback and off-screen selection all follow the quick-menu state table.
- [ ] Properties and all control-specific sections remain accessible on every size.
- [ ] Menus dismiss cleanly, return focus and never leak the dismissing click into a pose edit.
- [ ] Layouts avoid panel overlap where possible; when overlap is necessary, only the scene shows through the transparent top surface, the covered lower region masks its panel text, controls and background, and the obscured surface returns when the top surface is dismissed. Do not replace the top surface with an opaque panel.
- [ ] Keyboard focus, shortcuts, tab/arrow navigation and text-input scope work.
- [ ] Reset/Copy/Ground are commands, not latched toggles.
- [ ] Opening/closing inspector or timeline does not alter camera framing.
- [ ] Layer changes and UI navigation do not pause playback or trigger inappropriate save prompts.

### Responsive and motion verification

- [ ] Check at least a 1440×900 desktop, an 800×1280 portrait tablet, a 390×844 phone and an 844×390 short landscape viewport; also check the actual supported device dimensions.
- [ ] When verification is performed, browser/PWA, toolbar expanded/collapsed, software keyboard and orientation changes have no cutoff or blank bottom shelf.
- [ ] Selected controllers and their gizmos are not covered by quick-menu placement.
- [ ] No unnecessary nested scrollbar, disappearing toolbar or timeline squash appears.
- [ ] Keys and Curves use equal outer panel dimensions, preserve resize state, and show one editor at a time on touch/coarse input.
- [ ] Curve/effect geometry is measured from committed bounds before first paint; later resize observation does not cause a visible fallback correction.
- [ ] Exit animations and neighboring layout finish together; reduced-motion behavior is usable.
- [ ] Fine-pointer timeline docking uses the stable scene/editor/transport rows: the editor row moves between `0px` and the saved size with shared 200ms easing, inner timeline geometry stays full and is clipped/revealed by the row, scene and Properties resize together, splitter drags are immediate, repeated toggles reverse, and reduced motion is instant. Touch/coarse behavior remains contextual and full-screen.
- [ ] Fine-pointer Properties docking responds identically from its toolbar control and **T**: the fixed inspector slides horizontally between open and collapsed widths over the shared 200ms easing, the scene reflows in lockstep, the closing inspector remains mounted but inert, rapid toggles reverse, reduced motion is instant, manual resizing is immediate, and selection does not change the dock preference or size.
- [ ] Timeline/curve/trail performance is checked on representative content; simulated screenshots are not reported as physical-device verification.

This review gate lists target checks; this documentation does not claim physical iPhone, browser/PWA or accessibility compliance verification.

## 14. Design provenance

The user-approved concept direction is A's nearby controller ribbon and complete control-properties inspector, the C timeline arrangement, a full-screen scene on all devices, and the Tablet Reference Control properties styling and colors. Portrait tablet, phone and desktop concepts demonstrate responsive arrangements, not exact pixel or behavior specifications. The approved visual references are `../../work/ui-layout-concepts/a-portrait-tablet.png` and `../../work/ui-layout-concepts/dynamic-a-properties.png`.

This version records these explicit corrections: Import belongs inside the Pose menu and has no persistent button; Settings and compact Workspace/Panels access may remain at the top right; every panel follows the Tablet Reference Control properties treatment; floating/touch surfaces use the tokens in `src/design-system.css`, while fine-pointer desktop Properties and timeline/transport docks use opaque `--surface-dock`; inner timeline bands use only an 8% tint over their single root and Transform follows the flat inspector-section treatment; both touch and desktop layouts reserve scene space; and transparency never applies to control-properties content, text, labels, fields or data marks. Latest direct live feedback superseded the original 70% transparency choice, while requiring overlapping floating surfaces to let only the scene show through and to mask only the covered lower region's panel text, controls and background; the lower surface remains mounted and restores on dismissal. Active-layer list rows use dark `--selection` with readable `--text` and a cyan check or inset edge; joined mode buttons retain their cyan selected cells. The inset palette remains unchanged. Verify composited contrast to preserve legibility without imposing a separate minimum-alpha gate or adding a second opaque backing layer. Generated concept images and current implementation styling that differ from the approved references are superseded by these rules. Numerical values, example key shapes and icons inside generated images are illustrative, not animation data or implementation authority.

The linked Microsoft and W3C documents support the desktop/keyboard/accessibility conventions cited in place. The spacing, radii, colors, opacity, motion timings and command map are the Pose design system, not universal industry standards.
