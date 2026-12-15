"""Render verified Pose Studio GLBs in an isolated Blender 5 process."""

import bpy, sys, json
from bpy_extras.object_utils import world_to_camera_view
from pathlib import Path
from mathutils import Vector
from math import sin, cos, pi, radians, atan2, ceil

if not bpy.app.background or bpy.data.filepath:
    raise RuntimeError("This script only runs in an empty background session.")
dest = Path(sys.argv[sys.argv.index("--") + 1])
job = json.loads((dest / "stage.json").read_text(encoding="utf8"))
width, height, samples = job["width"], job["height"], job["samples"]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
r = sc.render
r.engine = "CYCLES"
r.fps = job["fps"]
r.resolution_percentage = 100
r.resolution_x = width
r.resolution_y = height
r.image_settings.file_format = "PNG"
r.image_settings.color_depth = "8"
r.image_settings.color_mode = "RGB"
r.image_settings.compression = 12
r.film_transparent = False
# Rebuild the render data for the modular outfits. Reusing a GPU
# scene across hundreds of deformations can lose the shared material
# for a run of frames while all transforms continue to load normally.
r.use_persistent_data = not any(job.get("characters", []))
r.use_file_extension = True
r.use_compositing = False
sc.view_settings.view_transform = "AgX"
sc.view_settings.look = "AgX - Medium High Contrast"
sc.view_settings.exposure = -0.08

# Keep preferences local to this factory-startup process.
pre = bpy.context.preferences.addons["cycles"].preferences
gpu = False
for backend in ["OPTIX", "METAL", "HIP", "CUDA", "ONEAPI"]:
    try:
        pre.compute_device_type = backend
        pre.refresh_devices()
    except (TypeError, RuntimeError, ValueError):
        continue
    for d in pre.devices:
        d.use = d.type == backend
    if any(d.use for d in pre.devices):
        gpu = True
        break
cy = sc.cycles
cy.device = "GPU" if gpu else "CPU"
cy.samples = samples
cy.use_denoising = True
cy.denoiser = "OPTIX" if gpu and backend == "OPTIX" else "OPENIMAGEDENOISE"
cy.use_adaptive_sampling = True
cy.adaptive_threshold = 0.04
cy.adaptive_min_samples = min(10, samples)
cy.max_bounces = 5
cy.diffuse_bounces = 2
cy.glossy_bounces = 2
cy.transmission_bounces = 2
cy.sample_clamp_indirect = 4
cy.use_animated_seed = True
cy.seed = 731
sc.world = bpy.data.worlds.new("Soft surround")
sc.world.use_nodes = True
bg = next(n for n in sc.world.node_tree.nodes if n.type == "BACKGROUND")
bg.inputs["Color"].default_value = (0.30, 0.36, 0.48, 1)
bg.inputs["Strength"].default_value = 0.11


def new_obj(label, data):
    o = bpy.data.objects.new(label, data)
    sc.collection.objects.link(o)
    return o


def material(label, col, rough=0.5, metal=0):
    m = bpy.data.materials.new(label)
    m.use_nodes = True
    bs = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bs.inputs["Base Color"].default_value = (*col, 1)
    bs.inputs["Roughness"].default_value = rough
    bs.inputs["Metallic"].default_value = metal
    return m


def face(cam, at):
    cam.rotation_euler = (Vector(at) - cam.location).to_track_quat("-Z", "Y").to_euler()


def mesh(label, verts, faces, mat):
    me = bpy.data.meshes.new(label)
    me.from_pydata(verts, [], faces)
    me.update()
    o = new_obj(label, me)
    o.data.materials.append(mat)
    return o


def light(label, at, power, sz, col, aim, size_y=None):
    d = bpy.data.lights.new(label, "AREA")
    d.energy = power
    d.size = sz
    d.color = col
    if size_y:
        d.shape = "RECTANGLE"
        d.size_y = size_y
    else:
        d.shape = "DISK"
    o = new_obj(label, d)
    o.location = at
    face(o, aim)
    return o


def axis(x=0, y=0, z=0):
    return center + right * x + front * y + Vector((0, 0, z))


# Parent only the imported scene roots. Their animated local root tracks
# stay intact when the camera axes change for the replay.
actors = []
paths = {}
slots = {}
crowns = {}
late_panels = []
for i, floor in enumerate(job["floors"]):
    before = set(sc.objects)
    bpy.ops.import_scene.gltf(
        filepath=str(dest / (str(i) + ".glb")), bone_heuristic="BLENDER"
    )
    hide_panel = (job.get("event") or {}).get("hidePanel", [False] * len(job["floors"]))[i]
    stage = new_obj("Placement", None)
    rig = None
    character = job.get("characters", [None] * len(job["floors"]))[i]
    transform = None
    for o in sc.objects:
        if o in before or o == stage:
            continue
        if not o.parent:
            o.parent = stage
        if character and o.name.split(".")[0] == "PoseRoot":
            transform = o
        if o.type == "ARMATURE":
            rig = o
        if hide_panel and o.type == "MESH" and o.name.startswith(("PressPanel", "PressCap")):
            late_panels.append(o)
        if not character and o.type == "MESH" and len(o.data.vertices) < 2000 and not o.name.startswith(("CarryCase", "StepBeam", "PressPanel", "PressCap", "Staircase", "DoorFrame", "DoorLeaf", "DoorLever")):
            o.hide_render = True
    if not rig or len(rig.pose.bones) != (character["bones"] if character else 89):
        raise RuntimeError("Unexpected body skeleton")
    if character:
        if not transform:
            raise RuntimeError("Missing character travel")
        paths[rig] = transform
        head = next((o for o in sc.objects if o not in before and o.type == "MESH" and o.name.startswith("01 Head")), None)
        if not head:
            raise RuntimeError("Cannot frame the head of the selected character")
        crowns[rig] = head
        slots[rig] = {v: k for k, v in character["mapping"].items()}
        if any(name not in rig.pose.bones for name in slots[rig]):
            raise RuntimeError("Imported character joints do not match the verified GLB")
    actors.append((stage, rig, floor))


def path_point(rig):
    if rig in paths:
        return paths[rig].matrix_world.translation.copy()
    return rig.matrix_world @ rig.pose.bones["root"].head


def slot(rig, bone):
    return slots[rig].get(bone.name) if rig in slots else bone.name


pelves = {rig: next(b for b in rig.pose.bones if slot(rig, b) == "pelvis") for _, rig, _ in actors}
pair = len(actors) > 1
sc.frame_start = 0
sc.frame_end = job["count"] - 1
sc.frame_set(0)
# Measure the character head above its pivot. On these rigs the pivot
# is near the neck and a fixed mannequin margin clips the crown.
head_room = 0.215
for rig, head in crowns.items():
    evaluated = head.evaluated_get(bpy.context.evaluated_depsgraph_get())
    highest = max((evaluated.matrix_world @ Vector(v)).z for v in evaluated.bound_box)
    joint = next(b for b in rig.pose.bones if slot(rig, b) == "head")
    head_room = max(head_room, highest - (rig.matrix_world @ joint.head).z + 0.02)
front, right = Vector((0, -1, 0)), Vector((1, 0, 0))
center = Vector((0, 0, 0))
# Soft-edged studio cyclorama on a continuous ground plane.
slate = material("Slate", (0.019, 0.026, 0.039), 0.62, 0.045)
backdrop = [(45, 0), (-3, 0)]
for i in range(1, 49):
    t = pi * 0.5 * i / 48
    backdrop.append((-3 - 2.4 * sin(t), 2.4 * (1 - cos(t))))
backdrop.append((-5.4, 15))
verts = [axis(x, y, z) for y, z in backdrop for x in (-22, 22)]
faces = [(i * 2, i * 2 + 2, i * 2 + 3, i * 2 + 1) for i in range(len(backdrop) - 1)]
cyc = mesh("Horizon", verts, faces, slate)
for p in cyc.data.polygons:
    p.use_smooth = True
# Delicate inlay and ruler marks provide an unmoving contact reference.
inlay = material("Inlay", (0.045, 0.054, 0.065), 0.54)
bright = material("Floor registers", (0.105, 0.14, 0.17), 0.48)
warm = material("Accent", (0.83, 0.295, 0.075), 0.5)


# Paint one world-fixed measuring lane per angle. Orient it with a
# straight crossing so the near row remains visible when the camera
# looks along the path. Batch the marks into three meshes per view.
registration = []


def lane(origin, direction, distance):
    for obj in registration:
        obj.hide_render = True
    registration.clear()
    sets = [([], []) for _ in range(3)]

    def rect(x, y, width, depth, group):
        positions, indices = sets[group]
        n = len(positions)
        positions.extend(
            axis(x + a * width / 2, y + b * depth / 2, 0.00025)
            for a, b in [(-1, -1), (1, -1), (1, 1), (-1, 1)]
        )
        indices.append((n, n + 1, n + 2, n + 3))

    reach = max(5, ceil(0.5 * distance + 3.0))
    for y in (-0.71, 0.53):
        rect(0, y, 2 * reach, 0.0035, 0)
        for i in range(-8 * reach, 8 * reach + 1):
            major = i % 4 == 0
            group = 2 if major and y > 0 else 1 if major else 0
            rect(
                0.125 * i,
                y,
                0.008 if major else 0.004,
                0.091 if i % 8 == 0 else 0.060 if major else 0.020,
                group,
            )
    for (vs, fs), mat in zip(sets, (inlay, bright, warm)):
        obj = mesh("Floor registration", vs, fs, mat)
        obj.location = origin
        obj.rotation_euler[2] = atan2(direction.y, direction.x)
        registration.append(obj)


# A broad face key, narrow shoulder edge and soft skylight.
light(
    "Key", axis(2.45, 2.6, 4.55), 495, 2.28, (1.0, 0.87, 0.74), axis(0, 0, 1.08), 1.85
)
light("Bounce", axis(-2.8, 1.25, 2.3), 105, 2.5, (0.58, 0.74, 1.0), axis(0, 0, 1), 3.6)
light(
    "Shoulder edge",
    axis(-2.1, -2.45, 3.3),
    610,
    2.5,
    (0.57, 0.78, 1.0),
    axis(0, 0, 1.2),
    0.64,
)
light(
    "Side strip",
    axis(3.45, -0.9, 2.45),
    290,
    1.0,
    (1.0, 0.93, 0.82),
    axis(0, 0, 1.2),
    2.9,
)
light("Ceiling", axis(0, -0.2, 4.8), 210, 3.4, (0.9, 0.94, 1), axis(), 1.2)
light("Sweep", axis(0, -2.05, 3.4), 72, 3.8, (0.51, 0.72, 1), axis(0, -4.9, 1.2), 1.25)
if crowns:
    # The embedded colour atlas has a black specular channel. Broad
    # fill and a low soft strip keep the shoe silhouettes legible.
    light("Face fill", axis(-1.2, 2.9, 1.8), 235, 2.5, (0.91, 0.94, 1), axis(0, 0, 1), 2.8)
    for mat in {m for o in sc.objects if o.type == "MESH" and o.name.startswith(("01 Head", "04 Feet")) for m in o.data.materials}:
        if not mat or not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                node.inputs["Specular IOR Level"].default_value = 0.24
                node.inputs["Roughness"].default_value = 0.64
light_origins = [(o, o.location.copy()) for o in sc.objects if o.type == "LIGHT"]
cam = new_obj("Review", bpy.data.cameras.new("Long lens"))
sc.camera = cam
cam.data.sensor_fit = "VERTICAL"
cam.data.sensor_height = 24
cam.data.lens = 90 if not pair else 105
cam.data.clip_start = 0.05
cam.data.clip_end = 100

angles = {
    "front": -6,
    "threeQuarter": -49,
    "side": -80,
    "profile": -90,
    "rear": -169,
    "backQuarter": -124,
    "overview": 0,
}
count = 0
period = job.get("period", job["count"] - 1)
repeating = job["count"] > period + 1


def seek(f):
    if not repeating:
        sc.frame_set(f)
        return
    # A translated loop includes the endpoint. Emit that endpoint only
    # once, carrying the measured GLB root travel into each new stride.
    lap, sample = divmod(f, period)
    if f == job["count"] - 1:
        lap, sample = lap - 1, period
    for stage, origin in placements.items():
        stage.location = origin + advances[stage] * lap
    sc.frame_set(sample)


def in_detail(name, detail):
    if name in {"root", "center_of_mass", "interaction"} or name.startswith("ik_"):
        return False
    if detail in {"press", "handle"}:
        return name.endswith("_" + job["event"]["side"]) and name.startswith(
            ("hand_", "index_", "middle_", "thumb_", "ring_", "pinky_")
        )
    if detail == "feet":
        return name.startswith(("calf_", "foot_", "ball_"))
    if detail == "upper":
        return not name.startswith(("thigh_", "calf_", "foot_", "ball_"))
    return True


def include_detail(bounds, p, name):
    # Include the extent of the skin past the joint centres. Frame the
    # entire passage once so head bob and foot clearance remain visible.
    radius = 0.07
    if name.startswith(("foot_", "ball_")):
        radius = 0.16 if crowns else 0.12
    elif name == "head":
        radius = 0.15
    lo, hi = bounds
    for k in range(3):
        lo[k] = min(lo[k], p[k] - radius)
        hi[k] = max(hi[k], p[k] + radius)
    if name == "head":
        hi.z = max(hi.z, p.z + (head_room if crowns else 0.19))


def detail_camera(regions, bases, offsets):
    # Both lanes use the same tracking offsets and height. Fit the union
    # in root-relative space so differences in sway and reach stay visible.
    lo, hi = Vector((1e6, 1e6, 1e6)), Vector((-1e6, -1e6, -1e6))
    for samples, base in zip(regions, bases, strict=True):
        for (a, b), offset in zip(samples, offsets, strict=True):
            a = a - base - offset
            b = b - base - offset
            for k in range(3):
                lo[k], hi[k] = min(lo[k], a[k]), max(hi[k], b[k])
    aim = (lo + hi) * 0.5
    # Fit all eight corners in perspective for the chosen camera angles.
    # Account for the shallower depth at the near corner and title room.
    span = 0.1
    for x in (lo.x, hi.x):
        for y in (lo.y, hi.y):
            for z in (lo.z, hi.z):
                d = Vector((x, y, z)) - aim
                toward = -d.y * cos(elev) + d.z * sin(elev)
                vertical = d.z * cos(elev) + d.y * sin(elev)
                if pair:
                    # Orthographic, with centres at 26% and 74% of the
                    # canvas. Protect the centre gutter and both labels.
                    span = max(span, 2.41 * abs(vertical), 4.62 * abs(d.x) * height / width)
                else:
                    size = max(abs(vertical), abs(d.x) * height / width)
                    span = max(span, 2.20 * size + toward * 24 / cam.data.lens)
    return aim, span


# Match on the crossing step. Both views share an uninterrupted
# physical clock, including the frame immediately before the cut.
shots = [(i, v, 0, None) for i, v in enumerate(job["angles"])]
cut = job.get("event") or {}
if cut.get("exitView") and 0 < cut["exitFrame"] < job["count"] // job.get("stride", 1):
    first = shots[0]
    shots[:1] = [(0, first[1], 0, cut["exitFrame"]), (0, cut["exitView"], cut["exitFrame"], None)]
for shot, view, first_frame, end_frame in shots:
    # Sample the entire solved path before choosing one stable lens and
    # centre. The two actors share scale, floor and the same physical clock.
    overview = view == "overview"
    profile = view == 'profile'
    elev = radians(48 if overview else 1 if profile else 6)
    cam.data.type = "PERSP"
    detail = job.get("detail", "body") if shot > 0 and job.get("replay") else "body"
    close_up = detail != "body"
    regions = []
    track = (close_up or job.get("track", False)) and not overview
    follow_rise = track and job.get("stairs", False)
    frames = range(job["count"])
    # Both real-time cameras take the same samples. Half speed uses
    # every key of the denser GLB. Include the same final pose.
    display = frames if shot > 0 and job.get("replay") else frames[::job.get("stride", 1)]
    display = display[first_frame:end_frame]
    event = job.get("event")
    starting = event and event["kind"] == "start"
    if starting and (pair or shot > 0):
        display = range(event["fromSample"], event["toSample"] + 1, job.get("stride", 1) if shot == 0 else 1)
        for prop in late_panels:
            prop.hide_render = True
    panel = detail == "press"
    handle = detail == "handle"
    if handle:
        display = range(event["fromSample"], event["toSample"] + 1)
        elev = radians(28)
        # Cut the fixed jamb away in this shot only. It crosses the
        # line of sight just as the fingers uncurl over the moving bar.
        for obj in sc.objects:
            if obj.type == "MESH" and obj.name.startswith("DoorFrame"):
                obj.hide_render = True
        cap = next(o for o in sc.objects if o.type == "MESH" and o.name.startswith("DoorLever"))
    elif job.get("doorSide") and view == "backQuarter":
        elev = radians(12)
    if panel:
        # Keep the camera on the switch, including approach and release.
        # Avoid following the wrist into the face of the panel.
        display = range(event["fromSample"], event["toSample"] + 1)
        elev = radians(11)
        cap = next(o for o in sc.objects if o.type == "MESH" and o.name.startswith("PressCap"))
    lateral = 0
    top = 0
    depth = 0
    bases = []
    tracks = []
    ground_paths = []
    root_path = []
    placements, advances = {}, {}
    for stage, rig, floor in actors:
        path = []
        if close_up or follow_rise:
            regions.append([])
        stage.rotation_euler[2] = radians(-angles[view])
        if job.get("doorSide"):
            angle = -114 if handle else -142 if view == "backQuarter" else angles[view]
            stage.rotation_euler[2] = radians(-angle) * (1 if job["doorSide"] == "r" else -1)
        if event and event["kind"] == "press":
            # Match the working side and orient the camera relative to
            # the spring axis, even after a turn in the approach.
            yaw = atan2(event["axis"][0], event["axis"][2])
            stage.rotation_euler[2] = radians(-angles[view]) * (1 if event["side"] == "r" else -1) - yaw
        stage.location = Vector((0, 0, -floor))
        if repeating:
            placements[stage] = stage.location.copy()
            sc.frame_set(0)
            initial = path_point(rig)
            sc.frame_set(period)
            advances[stage] = path_point(rig) - initial
        lo, hi = Vector((1e6, 1e6, 1e6)), Vector((-1e6, -1e6, -1e6))
        for f in frames:
            seek(f)
            root = rig.matrix_world
            if close_up or follow_rise:
                regions[-1].append((Vector((1e6, 1e6, 1e6)), Vector((-1e6, -1e6, -1e6))))
            if handle and f in display:
                for x in (-0.1, 0.1):
                    include_detail(regions[-1][-1], cap.matrix_world @ Vector((x, 0, 0)), "DoorLever")
            if panel and f in display:
                include_detail(regions[-1][-1], cap.matrix_world.translation, "PressCap")
            if track:
                body = path_point(rig) if pair else root @ pelves[rig].head
                body.z = path_point(rig).z if follow_rise else 0
                path.append(body)
                if not ground_paths:
                    base = path_point(rig)
                    base.z = 0
                    root_path.append(base)
            for b in rig.pose.bones:
                name = slot(rig, b)
                if not name or name == "root" or name.startswith("ik_"):
                    continue
                p = root @ b.head
                if (close_up or follow_rise) and in_detail(name, detail):
                    include_detail(regions[-1][-1], p, name)
                for k in range(3):
                    lo[k] = min(lo[k], p[k])
                    hi[k] = max(hi[k], p[k])
        centerXY = (lo + hi) * 0.5
        centerXY.z = 0
        bases.append(centerXY)
        if track:
            ground_paths.append(path)
        lateral = max(lateral, hi.x - lo.x + 0.24)
        top = max(top, hi.z + head_room)
        depth = max(depth, hi.y - lo.y)
    # Include the lintel as well as headroom during the opening.
    if job.get("doorSide") and not close_up:
        top = max(top, 2.24)
    # Keep the frame large enough at the near end of a path in perspective.
    span = max(top * 1.21, (2 if pair else 1) * lateral * 1.1 * height / width)
    span += 0.5 * depth * 24 / cam.data.lens
    if overview:
        span = max(
            1.14 * (top * cos(elev) + depth * sin(elev)),
            1.12 * (2 if pair else 1) * lateral * height / width,
        )
        cam.data.type = "ORTHO"
        cam.data.ortho_scale = span
    lane_center = center
    lane_axis = right
    lane_length = lateral
    if track:
        tracks = ground_paths[0]
        if pair:
            # A single camera follows the common root, preserving differences
            # in hip travel as well as height. Never stabilize each actor.
            shift = ground_paths[1][0] - tracks[0]
            # A standing start can alter the weight transfer and transient
            # root speed. Keep one camera and verify both silhouettes.
            tolerance = 0.16 if starting else 0.02
            if any((ground_paths[1][f] - tracks[f] - shift).length > tolerance for f in display):
                raise RuntimeError(
                    "Tracked comparison needs matching horizontal root paths. Use a fixed camera for different routes."
                )
            bases[1] = bases[0] + shift
        # Follow the bend on the root path only, preserving pelvic sway
        # and vertical weight transfer. On straight walks lock that axis.
        axis_of_travel = tracks[-1] - tracks[0]
        axis_of_travel.z = 0
        axis_of_travel.normalize()
        cross = Vector((axis_of_travel.y, -axis_of_travel.x, 0))
        bends = [(p - bases[0]).dot(cross) for p in root_path]
        turning = max(bends) - min(bends) > 0.15
        if not turning and not pair and axis_of_travel.length > 0.5:
            lane_center = (root_path[0] + root_path[-1]) * 0.5 - bases[0]
            lane_axis = axis_of_travel if axis_of_travel.x >= 0 else -axis_of_travel
            lane_length = (root_path[-1] - root_path[0]).length

        def track_sample(k):
            if repeating:
                # Use translated neighbors outside the first/last cycle.
                # Clamping there makes a steadily walking actor speed up
                # at the beginning and slow down at the end of the shot.
                lap, phase = divmod(k, period)
                return tracks[phase] + (tracks[period] - tracks[0]) * lap
            return tracks[max(0, min(k, len(tracks) - 1))]

        n = max(1, round(0.34 * job["fps"]))
        weights = [1 + cos(pi * d / (n + 1)) for d in range(-n, n + 1)]
        offsets = []
        for f in frames:
            pos = sum(
                (
                    track_sample(f + d) * w
                    for d, w in zip(range(-n, n + 1), weights)
                ),
                Vector(),
            ) / sum(weights)
            offset = axis_of_travel * (pos - bases[0]).dot(axis_of_travel)
            if turning:
                shift = sum(
                    bends[max(0, min(f + d, len(bends) - 1))] * w
                    for d, w in zip(range(-n, n + 1), weights)
                ) / sum(weights)
                offset += cross * shift
            if follow_rise:
                # Follow only the smoothed rise of the route. The pelvis
                # can still lower, rotate and move over each support.
                offset.z = pos.z
            offsets.append(offset)
        span = max(top * 1.19, (3.16 if pair else 1.58) * height / width)
        if pair:
            # Keep identical angles and scale for each silhouette.
            cam.data.type = "ORTHO"
            cam.data.ortho_scale = span
    target = Vector((0, 0, top * (0.51 if track else 0.535)))
    if panel or handle:
        offsets = [Vector((0, 0, 0)) for _ in frames]
        target, span = detail_camera(
            [[r[f] for f in display] for r in regions], bases, [offsets[f] for f in display]
        )
    elif close_up or follow_rise:
        target, span = detail_camera(regions, bases, offsets)
    if profile or (pair and close_up):
        cam.data.type = 'ORTHO'
        cam.data.ortho_scale = span
    for i, (stage, rig, floor) in enumerate(actors):
        dx = (i - 0.5) * 0.48 * span * width / height if pair else 0.0
        stage.location = Vector((dx, 0, -floor)) - bases[i]
        if repeating:
            placements[stage] = stage.location.copy()
    lane(lane_center, lane_axis, lane_length)
    # The cyclorama has a flat floor then a curved rear wall. Keep the
    # wall behind all actors, including long fixed and overview shots.
    pad = 0.0 if track else max(0.0, depth / 2 + 1.2 - 3.0)
    side_extent = 22 if track else max(22, lateral + 10)
    for i, (y, z) in enumerate(backdrop):
        y += pad if i == 0 else -pad
        for j, x in enumerate((-side_extent, side_extent)):
            cyc.data.vertices[i * 2 + j].co = axis(x, y, z)
    cyc.data.update()
    dist = cam.data.lens * span / 24
    if profile:
        dist = max(35, dist)
    ahead = front * (dist * cos(elev)) + Vector((0, 0, dist * sin(elev)))
    cam.location = target + ahead
    face(cam, target)
    def check_composition():
        # Protect the requested region before rendering either close or wide.
        for f in display:
            seek(f)
            if track:
                cam.location = target + ahead + offsets[f]
                bpy.context.view_layer.update()
            if handle:
                for x in (-0.1, 0.1):
                    point = world_to_camera_view(sc, cam, cap.matrix_world @ Vector((x, 0, 0)))
                    if not (point.z > 0 and .01 < point.x < .99 and .01 < point.y < .99):
                        raise RuntimeError("Lever outside replay on frame " + str(f))
            if panel:
                for corner in cap.bound_box:
                    point = world_to_camera_view(sc, cam, cap.matrix_world @ Vector(corner))
                    if not (point.z > 0 and .01 < point.x < .99 and .01 < point.y < .99):
                        raise RuntimeError("Button outside replay on frame " + str(f))
            for lane_index, (_, rig, _) in enumerate(actors):
                for bone in rig.pose.bones:
                    name = slot(rig, bone)
                    if not name or not in_detail(name, detail):
                        continue
                    p = rig.matrix_world @ bone.head
                    if name == "head":
                        p.z += head_room - 0.02 if rig in crowns else 0.15
                    point = world_to_camera_view(sc, cam, p)
                    inside = 0.015 < point.x < 0.985 and 0.01 < point.y < 0.99
                    if pair and (close_up or starting):
                        x = 0.74 if lane_index else 0.26
                        inside = inside and abs(point.x - x) < 0.231 and point.y < 0.925
                    if point.z <= 0 or not inside:
                        raise RuntimeError(
                            "Subject outside camera on frame "
                            + str(f)
                            + " at "
                            + bone.name
                            + ". Choose another view or canvas."
                        )
    check_composition()
    for index, f in enumerate(display):
        seek(f)
        if track:
            cam.location = target + ahead + offsets[f]
        # The light rig and backdrop follow the camera in the horizontal
        # plane. Inlays stay in the scene, exposing any planted-foot slip.
        shift = offsets[f] if track else center
        cyc.location = Vector((shift.x, shift.y, 0))
        for obj, initial in light_origins:
            obj.location = initial + shift
        r.filepath = str(dest / (str(shot) + "-%06d.png" % (first_frame + index)))
        bpy.ops.render.render(write_still=True)
        count += 1
        if (index + 1) % max(1, len(display) // 20) == 0 or index + 1 == len(display):
            print("POSE_PROGRESS " + str(count), flush=True)
print("POSE_RENDERED " + str(count), flush=True)
