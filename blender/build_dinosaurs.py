"""
Primal Valley — Blender 4.5 Headless Dinosaur Sculpting & Rigging Pipeline.

Builds all 5 prehistoric species as cohesive, voxel-remeshed, smoothed,
AO-baked vertex-colored organic meshes with separate keratin/eye/tooth/feather
materials, clean smart-projected UVs, and named skeletal armatures exported
as glTF 2.0 binary (.glb) files into public/models/.

Coordinate convention:
  - Built in Blender space: +Z UP, -Y FORWARD, +X LEFT
  - Exported with export_yup=True -> Three.js: +Y UP, +Z FORWARD, +X LEFT
  - Lowest foot vertex grounded at exact z = 0.000 before export

Run:
  LD_LIBRARY_PATH=/tmp/blender_libs/usr/lib/x86_64-linux-gnu \
    /tmp/blender_dl/blender-4.5.18-linux-x64/blender -b --factory-startup \
    -P blender/build_dinosaurs.py
"""

import math
import os
import random
import bpy
import bmesh
from mathutils import Vector, Matrix, bvhtree


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# Scene & Material Helpers
# ---------------------------------------------------------------------------

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb_to_linear(c):
    c = max(0.0, min(1.0, c))
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    h = h.lstrip("#")
    return (
        int(h[0:2], 16) / 255.0,
        int(h[2:4], 16) / 255.0,
        int(h[4:6], 16) / 255.0,
    )


def clamp01(v):
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def lerp(a, b, t):
    return a + (b - a) * t


def lerp_rgb(c1, c2, t):
    t = clamp01(t)
    return (
        lerp(c1[0], c2[0], t),
        lerp(c1[1], c2[1], t),
        lerp(c1[2], c2[2], t),
    )


def smoothstep(e0, e1, x):
    t = clamp01((x - e0) / max(1e-6, e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def value_noise3(x, y, z):
    """Fast deterministic smooth 3D trigonometric pseudo-noise for hide markings."""
    n = (
        math.sin(x * 1.7 + y * 0.9 + z * 1.3) * 0.45
        + math.sin(x * 3.1 - z * 2.7 + y * 1.9) * 0.30
        + math.cos(y * 4.3 + x * 2.1 - z * 3.7) * 0.25
    )
    return n * 0.5 + 0.5


def make_material(name, base_hex=None, roughness=0.84, metalness=0.02, use_vertex_color=False, emission_hex=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metalness

    if use_vertex_color:
        vcol = nt.nodes.new("ShaderNodeVertexColor")
        vcol.layer_name = "Col"
        nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
    elif base_hex is not None:
        r, g, b = hex_rgb(base_hex)
        bsdf.inputs["Base Color"].default_value = (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), 1.0)

    if emission_hex and emission_strength > 0.0:
        er, eg, eb = hex_rgb(emission_hex)
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (srgb_to_linear(er), srgb_to_linear(eg), srgb_to_linear(eb), 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def link_object(obj):
    bpy.context.collection.objects.link(obj)
    return obj


def set_smooth(mesh):
    n = len(mesh.polygons)
    if n > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * n)
    mesh.update()


# ---------------------------------------------------------------------------
# Catmull-Rom Organic Tube & Sculpting Primitives (Blender Z-up, -Y forward)
# ---------------------------------------------------------------------------

def eval_catmull_rom(pts, t):
    n = len(pts)
    if n == 1:
        return pts[0].copy()
    t = clamp01(t)
    scaled = t * (n - 1)
    idx = min(int(scaled), n - 2)
    u = scaled - idx
    p0 = pts[max(0, idx - 1)]
    p1 = pts[idx]
    p2 = pts[idx + 1]
    p3 = pts[min(n - 1, idx + 2)]
    u2 = u * u
    u3 = u2 * u
    return 0.5 * (
        (2.0 * p1)
        + (-p0 + p2) * u
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
    )


def eval_catmull_tangent(pts, t):
    eps = 0.004
    a = eval_catmull_rom(pts, max(0.0, t - eps))
    b = eval_catmull_rom(pts, min(1.0, t + eps))
    d = b - a
    if d.length < 1e-6:
        return Vector((0.0, -1.0, 0.0))
    return d.normalized()


def make_organic_tube_obj(name, points, radii_fn, tubular_segs=18, radial_segs=14, cross_mod_fn=None, cap_ends=True, mat=None):
    """
    Build a smooth watertight organic loft mesh along a 3D Catmull-Rom spline.
    radii_fn(t) -> (rx, rz) where rx = lateral width radius, rz = dorsal-ventral radius.
    cross_mod_fn(t, ang, rx, rz) -> (dx, dz) optional anatomical shaping (flat belly, spine ridge, jaw flare).
    """
    pts = [Vector(p) for p in points]
    bm = bmesh.new()
    rings = []

    ref_right = Vector((1.0, 0.0, 0.0))
    ref_up = Vector((0.0, 0.0, 1.0))

    for i in range(tubular_segs + 1):
        t = i / tubular_segs
        p = eval_catmull_rom(pts, t)
        tangent = eval_catmull_tangent(pts, t)

        # Twist-free world-X reference frame (same trick for vertical necks & pillar legs)
        ref = ref_right if abs(tangent.dot(ref_right)) < 0.92 else ref_up
        up = ref.cross(tangent).normalized()
        right = tangent.cross(up).normalized()
        # Ensure right stays broadly +X when possible for consistent anatomical cross_mod_fn
        if abs(tangent.x) < 0.85 and right.x < 0:
            right = -right
            up = -up

        rx, rz = radii_fn(t)
        ring = []
        for j in range(radial_segs):
            ang = (j / radial_segs) * math.tau
            if cross_mod_fn is not None:
                cx, cz = cross_mod_fn(t, ang, rx, rz)
            else:
                cx = math.cos(ang) * rx
                cz = math.sin(ang) * rz
            pos = p + right * cx + up * cz
            ring.append(bm.verts.new(pos))
        rings.append(ring)

    for i in range(tubular_segs):
        r0 = rings[i]
        r1 = rings[i + 1]
        for j in range(radial_segs):
            jn = (j + 1) % radial_segs
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))

    if cap_ends:
        # Rounded dome caps for clean voxel remeshing
        p_start = eval_catmull_rom(pts, 0.0)
        t_start = eval_catmull_tangent(pts, 0.0)
        rx0, rz0 = radii_fn(0.0)
        vc_start = bm.verts.new(p_start - t_start * min(rx0, rz0) * 0.42)
        r0 = rings[0]
        for j in range(radial_segs):
            jn = (j + 1) % radial_segs
            bm.faces.new((vc_start, r0[jn], r0[j]))

        p_end = eval_catmull_rom(pts, 1.0)
        t_end = eval_catmull_tangent(pts, 1.0)
        rx1, rz1 = radii_fn(1.0)
        vc_end = bm.verts.new(p_end + t_end * min(rx1, rz1) * 0.42)
        r1 = rings[-1]
        for j in range(radial_segs):
            jn = (j + 1) % radial_segs
            bm.faces.new((vc_end, r1[j], r1[jn]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)

    obj = bpy.data.objects.new(name, mesh)
    if mat:
        obj.data.materials.append(mat)
    return link_object(obj)


def make_sphere_blob(name, center, scale_xyz, rot_euler=(0, 0, 0), segs=16, rings=12, mat=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(center)
    obj.scale = Vector(scale_xyz)
    obj.rotation_euler = rot_euler
    if mat:
        obj.data.materials.append(mat)
    return link_object(obj)


def make_feather_blade(name, length, width, thickness, bend_down=0.08, curve_side=0.0, mat=None):
    """Sculpted curved airfoil feather plume with central rachis thickness."""
    bm = bmesh.new()
    segs_l = 7
    rings = []
    for i in range(segs_l + 1):
        t = i / segs_l
        y = t * length
        z = -bend_down * (t * t)
        x = curve_side * math.sin(t * math.pi * 0.85)
        w = width * math.sin(max(0.08, t) ** 0.55 * math.pi * 0.94)
        th = thickness * (1.0 - t * 0.72)
        if i == segs_l:
            w = max(0.004, w * 0.25)
            th = max(0.002, th * 0.3)
        ring = [
            bm.verts.new((x - w * 0.5, y, z)),
            bm.verts.new((x, y, z + th * 0.65)),
            bm.verts.new((x + w * 0.5, y, z)),
            bm.verts.new((x, y, z - th * 0.55)),
        ]
        rings.append(ring)

    for i in range(segs_l):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(4):
            jn = (j + 1) % 4
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))

    # Cap base & tip
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    if mat:
        obj.data.materials.append(mat)
    return link_object(obj)


def make_curved_frill_obj(name, mat):
    """Sculpted thick scalloped concave Triceratops bone frill facing forward (-Y)."""
    bm = bmesh.new()
    seg_u = 28
    seg_v = 14

    def eval_frill(u, v, thick_off):
        ang = u * math.pi * 0.49
        scallop = 1.0 + (v ** 2.1) * math.sin((u * 0.5 + 0.5) * math.pi * 9.0) * 0.042
        rx = (0.34 + 1.12 * (v ** 0.78)) * scallop
        ry = (0.28 + 1.56 * v) * scallop
        x = math.sin(ang) * rx
        z = math.cos(ang * 0.75) * ry - 0.14
        # Dish forward gracefully & arch backward
        y = v * 0.80 - (u * u) * v * 0.36 + thick_off
        return Vector((x, y, z))

    front_grid = []
    back_grid = []
    for iv in range(seg_v + 1):
        v = iv / seg_v
        f_row = []
        b_row = []
        # Thick muscular crest base tapering gracefully to a sturdy rounded rim
        half_t = (1.0 - v * 0.45) * 0.095 + 0.025 * math.sin(v * math.pi)
        for iu in range(seg_u + 1):
            u = (iu / seg_u) * 2.0 - 1.0
            # Raised radial bone ridge thickness along midline and lateral squamosal arches
            ridge = 0.045 * (math.exp(-u * u * 16.0) + 0.65 * math.exp(-((abs(u) - 0.68) ** 2) * 18.0)) * (1.0 - v * 0.35)
            f_row.append(bm.verts.new(eval_frill(u, v, -(half_t + ridge))))
            b_row.append(bm.verts.new(eval_frill(u, v, +(half_t + ridge * 0.6))))
        front_grid.append(f_row)
        back_grid.append(b_row)

    for iv in range(seg_v):
        for iu in range(seg_u):
            bm.faces.new((front_grid[iv][iu], front_grid[iv][iu + 1], front_grid[iv + 1][iu + 1], front_grid[iv + 1][iu]))
            bm.faces.new((back_grid[iv][iu], back_grid[iv + 1][iu], back_grid[iv + 1][iu + 1], back_grid[iv][iu + 1]))

    # Stitch rim & base & side edges for watertight shell
    for iu in range(seg_u):
        bm.faces.new((front_grid[seg_v][iu], front_grid[seg_v][iu + 1], back_grid[seg_v][iu + 1], back_grid[seg_v][iu]))
        bm.faces.new((back_grid[0][iu], back_grid[0][iu + 1], front_grid[0][iu + 1], front_grid[0][iu]))
    for iv in range(seg_v):
        bm.faces.new((front_grid[iv][0], front_grid[iv + 1][0], back_grid[iv + 1][0], back_grid[iv][0]))
        bm.faces.new((back_grid[iv][seg_u], back_grid[iv + 1][seg_u], front_grid[iv + 1][seg_u], front_grid[iv][seg_u]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    if mat:
        obj.data.materials.append(mat)
    return link_object(obj)


# ---------------------------------------------------------------------------
# Boolean-Free Voxel Remesh + Smooth + Decimate Pipeline
# ---------------------------------------------------------------------------

def join_and_remesh_organic(parts, name, voxel_size, target_tris, smooth_iters=8, mat=None):
    """Fuse multiple organic sub-parts via Voxel Remesh -> Smooth -> Decimate into one seamless mesh."""
    bpy.ops.object.select_all(action='DESELECT')
    for obj in parts:
        # Apply transforms first
        obj.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(parts) > 1:
        bpy.ops.object.join()

    merged = bpy.context.view_layer.objects.active
    merged.name = name

    # Voxel remesh fuses all intersecting muscles/limbs/neck/head/toes with ZERO seam cracks!
    rem = merged.modifiers.new(name="VoxelRemesh", type='REMESH')
    rem.mode = 'VOXEL'
    rem.voxel_size = voxel_size
    rem.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=rem.name)

    # Smooth organic skin flow
    sm = merged.modifiers.new(name="Smooth", type='SMOOTH')
    sm.factor = 0.52
    sm.iterations = smooth_iters
    bpy.ops.object.modifier_apply(modifier=sm.name)

    # Clean decimate to hit real-time game triangle budget while preserving silhouette
    cur_tris = sum(max(1, len(p.vertices) - 2) for p in merged.data.polygons)
    if cur_tris > target_tris:
        dec = merged.modifiers.new(name="Decimate", type='DECIMATE')
        dec.decimate_type = 'COLLAPSE'
        dec.ratio = clamp01(target_tris / float(cur_tris))
        bpy.ops.object.modifier_apply(modifier=dec.name)

    set_smooth(merged.data)
    if mat:
        merged.data.materials.clear()
        merged.data.materials.append(mat)
    return merged


def apply_box_uv(obj, scale=0.35):
    """Deterministic seamless triplanar box projection UV for reptilian scale bump maps."""
    mesh = obj.data
    uv_layer = mesh.uv_layers.new(name="UVMap") if not mesh.uv_layers else mesh.uv_layers.active
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            v = mesh.vertices[mesh.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer.data[li].uv = (v.x * scale, v.y * scale)
            elif ax >= ay and ax >= az:
                uv_layer.data[li].uv = (v.y * scale, v.z * scale)
            else:
                uv_layer.data[li].uv = (v.x * scale, v.z * scale)


# ---------------------------------------------------------------------------
# Vertex Color Camouflage Painting + BVHTree Ambient Occlusion Baker
# ---------------------------------------------------------------------------

def bake_anatomical_vertex_colors(obj, palette, pattern="bands", ao_radius=1.1, ao_strength=0.45):
    """
    Paint rich dorsal-to-ventral countershading, organic stripes/mottling/spots,
    subtle ridge highlights, AND raycast BVHTree ambient occlusion directly into
    sRGB -> Linear vertex color attribute 'Col'.
    """
    mesh = obj.data
    # Remove any old color attrs
    while len(mesh.color_attributes) > 0:
        mesh.color_attributes.remove(mesh.color_attributes[0])
    cattr = mesh.color_attributes.new(name="Col", type='FLOAT_COLOR', domain='POINT')

    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    bvh = bvhtree.BVHTree.FromBMesh(bm)

    # Pre-compute Fibonacci hemisphere directions for fast clean AO
    ao_dirs = []
    n_rays = 14
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(n_rays):
        z = (i + 0.5) / n_rays
        r = math.sqrt(max(0.0, 1.0 - z * z))
        theta = i * golden
        ao_dirs.append(Vector((math.cos(theta) * r, math.sin(theta) * r, z)))

    # Bounding box for normalized height / dorsal counter-shading
    zs = [v.co.z for v in bm.verts]
    ys = [v.co.y for v in bm.verts]
    z_min, z_max = min(zs), max(zs)
    y_min, y_max = min(ys), max(ys)
    z_span = max(0.001, z_max - z_min)
    y_span = max(0.001, y_max - y_min)

    base_rgb = hex_rgb(palette["base"])
    dark_rgb = hex_rgb(palette["dark"])
    belly_rgb = hex_rgb(palette["belly"])
    accent_rgb = hex_rgb(palette["accent"])
    highlight_rgb = hex_rgb(palette.get("highlight", palette["belly"]))

    for v in bm.verts:
        p = v.co
        n = v.normal.normalized() if v.normal.length > 1e-6 else Vector((0, 0, 1))
        nz_up = n.z  # +1 dorsal top, -1 ventral belly
        h_norm = (p.z - z_min) / z_span
        y_norm = (p.y - y_min) / y_span

        # 1) Counter-shading (darker dorsal, warm pale underside/throat)
        ventral_mask = smoothstep(0.16, -0.52, nz_up) * (1.0 - smoothstep(0.75, 0.95, h_norm) * 0.35)
        col = lerp_rgb(base_rgb, belly_rgb, ventral_mask * 0.92)

        # 2) Rich dorsal saddle darkening
        dorsal_mask = smoothstep(0.12, 0.78, nz_up) * smoothstep(0.22, 0.62, h_norm)
        col = lerp_rgb(col, dark_rgb, dorsal_mask * 0.58)

        # 3) Organic species hide markings (strong readable contrast at game camera distance!)
        warp = value_noise3(p.x * 0.7, p.y * 0.7, p.z * 0.7) * 1.15
        if pattern == "bands":
            # Bold irregular T-Rex saddle bands down flank & tail
            stripe_val = math.sin((p.y * 1.7 + warp * 2.4)) * 0.5 + 0.5
            mask = smoothstep(0.46, 0.78, stripe_val) * smoothstep(-0.32, 0.20, nz_up)
            col = lerp_rgb(col, dark_rgb, mask * 0.76)
            # Warm ochre tiger-fleck speckles on flanks
            speck = value_noise3(p.x * 4.2, p.y * 4.2, p.z * 4.2)
            col = lerp_rgb(col, accent_rgb, smoothstep(0.58, 0.84, speck) * 0.42 * (1.0 - ventral_mask))
        elif pattern == "raptor_stripes":
            # High-contrast tiger chevron stripes + rusty dorsal plumage transition
            stripe_val = math.sin((p.y * 3.6 + abs(p.x) * 1.3 + warp * 1.9)) * 0.5 + 0.5
            mask = smoothstep(0.44, 0.76, stripe_val) * smoothstep(-0.28, 0.22, nz_up)
            col = lerp_rgb(col, dark_rgb, mask * 0.84)
            # Fiery amber flank sheen
            flank = smoothstep(0.32, 0.72, h_norm) * smoothstep(0.08, 0.65, abs(n.x))
            col = lerp_rgb(col, accent_rgb, flank * 0.46)
        elif pattern == "mottled":
            # Triceratops rugged forest-olive mottled armor & warm tan battle-scar ridges
            patch = value_noise3(p.x * 1.45, p.y * 1.35, p.z * 1.45)
            mask = smoothstep(0.38, 0.70, patch) * smoothstep(-0.38, 0.26, nz_up)
            col = lerp_rgb(col, dark_rgb, mask * 0.72)
            speck = value_noise3(p.x * 3.1 + 5.1, p.y * 3.1, p.z * 3.1)
            col = lerp_rgb(col, accent_rgb, smoothstep(0.56, 0.82, speck) * 0.46 * (1.0 - ventral_mask))
        elif pattern == "speckled":
            # Brachiosaurus striking sun-dappled woodland-slate hide!
            patch = value_noise3(p.x * 0.95, p.y * 0.92, p.z * 0.95)
            col = lerp_rgb(col, dark_rgb, smoothstep(0.38, 0.68, patch) * 0.68 * smoothstep(-0.32, 0.35, nz_up))
            dapple = value_noise3(p.x * 2.3 + 2.1, p.y * 2.1, p.z * 2.3)
            col = lerp_rgb(col, accent_rgb, smoothstep(0.56, 0.80, dapple) * 0.48 * (1.0 - ventral_mask * 0.5))
            # Subtle horizontal neck/torso shadow bands
            band = math.sin(p.z * 1.15 + warp * 1.6) * 0.5 + 0.5
            col = lerp_rgb(col, dark_rgb, smoothstep(0.62, 0.90, band) * 0.28 * smoothstep(0.15, 0.75, h_norm))
        elif pattern == "para_stripes":
            # Parasaurolophus vibrant teal/turquoise flank bars & golden crest accent
            stripe_val = math.sin((p.y * 2.6 + warp * 2.0)) * 0.5 + 0.5
            mask = smoothstep(0.46, 0.78, stripe_val) * smoothstep(-0.24, 0.42, nz_up)
            col = lerp_rgb(col, dark_rgb, mask * 0.74)
            gold_spot = smoothstep(0.60, 0.86, value_noise3(p.x * 3.2, p.y * 2.8, p.z * 3.2))
            col = lerp_rgb(col, accent_rgb, gold_spot * 0.52 * smoothstep(-0.1, 0.55, nz_up))
            # Subtle golden-ochre blush toward snout/head
            head_t = 1.0 - smoothstep(0.0, 0.26, y_norm)
            col = lerp_rgb(col, accent_rgb, head_t * 0.30)

        # 4) Subtle top-ridge highlight for sculpture readability
        ridge_hi = smoothstep(0.52, 0.96, nz_up) * 0.18
        col = lerp_rgb(col, highlight_rgb, ridge_hi)

        # 5) Fast local raycast Ambient Occlusion via BVHTree
        tangent = Vector((1, 0, 0)) if abs(n.x) < 0.8 else Vector((0, 1, 0))
        bitan = n.cross(tangent).normalized()
        tangent = bitan.cross(n).normalized()
        hits = 0.0
        origin = p + n * (ao_radius * 0.03)
        for d in ao_dirs:
            wd = (tangent * d.x + bitan * d.y + n * d.z).normalized()
            hit_loc, _, _, hit_dist = bvh.ray_cast(origin, wd, ao_radius)
            if hit_loc is not None:
                hits += 1.0 - clamp01(hit_dist / ao_radius)
        ao = 1.0 - (hits / n_rays) * ao_strength
        # Clamp AO nicely so shadows stay lush and warm, never pitch black
        ao = max(0.38, min(1.0, ao))
        col = (col[0] * ao, col[1] * ao, col[2] * ao)

        # Convert sRGB palette color to Linear for Blender FLOAT_COLOR attribute
        cattr.data[v.index].color = (
            srgb_to_linear(col[0]),
            srgb_to_linear(col[1]),
            srgb_to_linear(col[2]),
            1.0,
        )

    bm.free()


# ---------------------------------------------------------------------------
# Reusable Anatomical Sub-Builders (Feet, Legs, Eyes, Teeth, Claws)
# ---------------------------------------------------------------------------

def build_splayed_toes_parts(foot_center, toe_count, width, height, length, skin_mat, claw_mat, prefix, sickle_side=0):
    """Return (skin_parts, claw_parts) for a fleshy grounded foot with splayed articulated toes."""
    fx, fy, fz = foot_center
    skin_parts = []
    claw_parts = []

    # Grounded fleshy heel pad (bottom at exact fz)
    skin_parts.append(
        make_sphere_blob(
            f"{prefix}_heel",
            (fx, fy - length * 0.06, fz + height * 0.48),
            (width * 0.44, width * 0.42, height * 0.56),
            segs=12, rings=8, mat=skin_mat,
        )
    )

    if toe_count == 1:
        # Columnar elephantine sauropod pad
        skin_parts.append(
            make_organic_tube_obj(
                f"{prefix}_pad",
                [(fx, fy, fz + height * 0.08), (fx, fy - length * 0.02, fz + height * 0.72), (fx, fy + length * 0.04, fz + height * 1.45)],
                lambda t: (lerp(width * 0.48, width * 0.40, t), lerp(width * 0.48, width * 0.40, t)),
                tubular_segs=7, radial_segs=12, mat=skin_mat,
            )
        )
        for i in (-1, 0, 1):
            nx = fx + i * width * 0.24
            ny = fy - width * 0.42
            claw_parts.append(
                make_sphere_blob(
                    f"{prefix}_nail_{i}",
                    (nx, ny, fz + height * 0.20),
                    (width * 0.11, width * 0.14, height * 0.22),
                    segs=10, rings=7, mat=claw_mat,
                )
            )
        return skin_parts, claw_parts

    spreads = [-0.36, 0.0, 0.36] if toe_count == 3 else [-0.42, -0.14, 0.14, 0.42]
    lens = [length * 0.80, length * 1.02, length * 0.80] if toe_count == 3 else [length * 0.72, length * 0.96, length * 0.96, length * 0.72]

    for i, (ang, t_len) in enumerate(zip(spreads, lens)):
        dx = math.sin(ang)
        dy = -math.cos(ang)  # -Y forward
        is_sickle = (sickle_side != 0) and ((sickle_side == 1 and i == 0) or (sickle_side == -1 and i == toe_count - 1))

        if is_sickle:
            pts = [
                (fx + dx * width * 0.10, fy + dy * width * 0.08, fz + height * 0.56),
                (fx + dx * t_len * 0.55, fy + dy * t_len * 0.55, fz + height * 0.95),
                (fx + dx * t_len * 0.88, fy + dy * t_len * 0.88, fz + height * 1.15),
            ]
        else:
            pts = [
                (fx + dx * width * 0.10, fy + dy * width * 0.08, fz + height * 0.54),
                (fx + dx * t_len * 0.55, fy + dy * t_len * 0.55, fz + height * 0.34),
                (fx + dx * t_len, fy + dy * t_len, fz + height * 0.22),
            ]
        skin_parts.append(
            make_organic_tube_obj(
                f"{prefix}_toe_{i}",
                pts,
                lambda t: (lerp(width * 0.17, width * 0.10, t), lerp(height * 0.52, height * 0.32, t)),
                tubular_segs=7, radial_segs=8, mat=skin_mat,
            )
        )

        if is_sickle:
            s_pts = [
                (fx + dx * t_len * 0.82, fy + dy * t_len * 0.82, fz + height * 1.08),
                (fx + dx * t_len * 1.18, fy + dy * t_len * 1.18, fz + height * 2.22),
                (fx + dx * t_len * 1.62, fy + dy * t_len * 1.62, fz + height * 1.68),
                (fx + dx * t_len * 1.72, fy + dy * t_len * 1.72, fz + height * 0.80),
            ]
            claw_parts.append(
                make_organic_tube_obj(
                    f"{prefix}_sickle_{i}",
                    s_pts,
                    lambda t: (lerp(width * 0.068, width * 0.012, t), lerp(height * 0.42, width * 0.012, t)),
                    tubular_segs=10, radial_segs=8, mat=claw_mat,
                )
            )
        else:
            c_pts = [
                (fx + dx * t_len * 0.90, fy + dy * t_len * 0.90, fz + height * 0.26),
                (fx + dx * t_len * 1.18, fy + dy * t_len * 1.18, fz + height * 0.28),
                (fx + dx * t_len * 1.38, fy + dy * t_len * 1.38, fz + height * 0.06),
            ]
            claw_parts.append(
                make_organic_tube_obj(
                    f"{prefix}_claw_{i}",
                    c_pts,
                    lambda t: (lerp(width * 0.088, width * 0.016, t), lerp(height * 0.28, width * 0.016, t)),
                    tubular_segs=6, radial_segs=7, mat=claw_mat,
                )
            )

    return skin_parts, claw_parts


def build_digitigrade_leg_parts(hip, thigh_dy, thigh_dfwd, thigh_r, shin_dy, shin_dfwd, shin_r, meta_dy, meta_dfwd, meta_r, foot_size, side, skin_mat, claw_mat, prefix, sickle=False):
    """
    Build Blender Z-up, -Y forward avian Z-bend leg:
      hip -> forward knee -> backward ankle -> forward foot pad at ground.
    Returns (skin_parts, claw_parts, joint_dict).
    """
    hx, hy, hz = hip
    kx, ky, kz = hx, hy - thigh_dfwd, hz - thigh_dy
    ax, ay, az = hx, ky - shin_dfwd, kz - shin_dy
    fx, fy, fz = hx, ay - meta_dfwd, az - meta_dy

    skin_parts = []
    # Muscular flared thigh blended deep into flank
    skin_parts.append(
        make_organic_tube_obj(
            f"{prefix}_thigh",
            [
                (hx - side * thigh_r * 0.50, hy + thigh_dfwd * 0.20, hz + thigh_r * 0.45),
                (hx - side * thigh_r * 0.08, (hy + ky) * 0.52, (hz + kz) * 0.52 + thigh_r * 0.14),
                (kx, ky, kz),
            ],
            lambda t: (
                lerp(thigh_r * 1.24, shin_r * 1.06, t ** 0.72),
                lerp(thigh_r * 1.56, shin_r * 1.20, t ** 0.72),
            ),
            tubular_segs=10, radial_segs=12, mat=skin_mat,
        )
    )
    # Powerful calf/drumstick
    skin_parts.append(
        make_organic_tube_obj(
            f"{prefix}_shin",
            [
                (kx, ky - shin_r * 0.18, kz + shin_r * 0.38),
                (kx, (ky + ay) * 0.48 - shin_r * 0.10, (kz + az) * 0.55),
                (ax, ay, az),
            ],
            lambda t: (
                lerp(shin_r * 1.15, meta_r * 1.08, t ** 0.75),
                lerp(shin_r * 1.38, meta_r * 1.16, t ** 0.75),
            ),
            tubular_segs=9, radial_segs=10, mat=skin_mat,
        )
    )
    # Slender metatarsus reaching ankle->toes
    skin_parts.append(
        make_organic_tube_obj(
            f"{prefix}_meta",
            [
                (ax, ay + meta_r * 0.10, az + meta_r * 0.30),
                (ax, (ay + fy) * 0.5, (az + fz) * 0.5),
                (fx, fy, fz + foot_size[1] * 0.32),
            ],
            lambda t: (
                lerp(meta_r * 1.08, meta_r * 0.88, t),
                lerp(meta_r * 1.15, meta_r * 0.94, t),
            ),
            tubular_segs=7, radial_segs=9, mat=skin_mat,
        )
    )

    f_skin, f_claws = build_splayed_toes_parts(
        (fx, fy, fz), 3, foot_size[0], foot_size[1], foot_size[2],
        skin_mat, claw_mat, f"{prefix}_foot", sickle_side=(side if sickle else 0),
    )
    skin_parts.extend(f_skin)

    joints = {
        "hip": Vector((hx, hy, hz)),
        "knee": Vector((kx, ky, kz)),
        "ankle": Vector((ax, ay, az)),
        "foot": Vector((fx, fy - foot_size[2] * 0.25, fz)),
    }
    return skin_parts, f_claws, joints


def build_pillar_leg_parts(hip, thigh_dy, shin_dy, thigh_r, shin_r, bow_x, foot_size, toe_count, side, is_front, skin_mat, claw_mat, prefix):
    hx, hy, hz = hip
    kx = hx + side * bow_x
    ky = hy + (0.08 if is_front else -0.04)
    kz = hz - thigh_dy
    fx = kx - side * bow_x * 0.45
    fy = ky + (-0.16 if is_front else 0.02)
    fz = kz - shin_dy

    skin_parts = []
    skin_parts.append(
        make_organic_tube_obj(
            f"{prefix}_thigh",
            [
                (hx - side * thigh_r * 0.44, hy, hz + thigh_r * 0.56),
                (hx + side * bow_x * 0.72, (hy + ky) * 0.5, (hz + kz) * 0.54),
                (kx, ky, kz),
            ],
            lambda t: (lerp(thigh_r * 1.18, shin_r * 1.04, t), lerp(thigh_r * 1.32, shin_r * 1.12, t)),
            tubular_segs=10, radial_segs=12, mat=skin_mat,
        )
    )
    skin_parts.append(
        make_organic_tube_obj(
            f"{prefix}_shin",
            [
                (kx, ky, kz + shin_r * 0.36),
                ((kx + fx) * 0.5, (ky + fy) * 0.5, (kz + fz) * 0.5),
                (fx, fy, fz + foot_size[1] * 0.36),
            ],
            lambda t: (lerp(shin_r * 1.06, shin_r * 0.88, t), lerp(shin_r * 1.10, shin_r * 0.92, t)),
            tubular_segs=8, radial_segs=12, mat=skin_mat,
        )
    )
    f_skin, f_claws = build_splayed_toes_parts(
        (fx, fy, fz), toe_count, foot_size[0], foot_size[1], foot_size[2],
        skin_mat, claw_mat, f"{prefix}_foot",
    )
    skin_parts.extend(f_skin)

    joints = {
        "hip": Vector((hx, hy, hz)),
        "knee": Vector((kx, ky, kz)),
        "foot": Vector((fx, fy - foot_size[2] * 0.2, fz)),
    }
    return skin_parts, f_claws, joints


def make_eye_assembly(prefix, pos, radius, iris_hex, socket_mat, iris_mat, pupil_mat, yaw_angle=0.0, slit=False):
    px, py, pz = pos
    objs = []
    # Dark fleshy recessed socket rim
    sock = make_sphere_blob(
        f"{prefix}_sock", (px, py + radius * 0.16, pz),
        (radius * 1.18, radius * 0.65, radius * 0.95),
        rot_euler=(0, 0, yaw_angle), segs=12, rings=8, mat=socket_mat,
    )
    objs.append(sock)

    ball = make_sphere_blob(
        f"{prefix}_iris", (px, py, pz),
        (radius, radius, radius),
        rot_euler=(0, 0, yaw_angle), segs=14, rings=10, mat=iris_mat,
    )
    objs.append(ball)

    # Pupil positioned toward outward gaze direction (-Y rotated by yaw_angle around Z)
    gaze = Vector((math.sin(yaw_angle), -math.cos(yaw_angle), 0.0))
    pup_pos = Vector((px, py, pz)) + gaze * (radius * 0.56)
    p_scale = (radius * 0.22, radius * 0.56, radius * 0.54) if slit else (radius * 0.50, radius * 0.56, radius * 0.50)
    pupil = make_sphere_blob(
        f"{prefix}_pupil", pup_pos, p_scale,
        rot_euler=(0, 0, yaw_angle), segs=10, rings=8, mat=pupil_mat,
    )
    objs.append(pupil)
    return objs


def make_tooth_cone(name, pos, radius, height, rot_euler, mat):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=7,
        radius1=radius, radius2=radius * 0.08, depth=height,
    )
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(pos)
    obj.rotation_euler = rot_euler
    obj.data.materials.append(mat)
    return link_object(obj)


# ---------------------------------------------------------------------------
# Armature Construction & Smooth Deterministic Bone Weighting
# ---------------------------------------------------------------------------

def point_to_segment_dist(p, a, b):
    ab = b - a
    denom = ab.length_squared
    if denom < 1e-8:
        return (p - a).length
    t = clamp01((p - a).dot(ab) / denom)
    proj = a + ab * t
    return (p - proj).length


def build_armature_and_bind(name, bone_defs, weighted_groups, ground_z_shift=0.0):
    """
    Create Blender Armature with bone_defs = list of (bone_name, head_vec, tail_vec, parent_name_or_None).
    weighted_groups = list of dicts:
      {"obj": obj, "mode": "rigid", "bone": "head"}
      OR {"obj": obj, "mode": "smooth", "bones": [list_of_bone_names], "sigma": 0.85, "filter_fn": optional}
    """
    arm_data = bpy.data.armatures.new(f"{name}_ArmatureData")
    arm_obj = bpy.data.objects.new(f"{name}_Armature", arm_data)
    link_object(arm_obj)

    bpy.ops.object.select_all(action='DESELECT')
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')

    shift = Vector((0.0, 0.0, -ground_z_shift))
    edit_bones = {}
    bone_segs = {}
    for bname, head, tail, parent in bone_defs:
        eb = arm_data.edit_bones.new(bname)
        bh = Vector(head) + shift
        bt = Vector(tail) + shift
        if (bt - bh).length < 0.05:
            bt = bh + Vector((0.0, -0.2, 0.0))
        eb.head = bh
        eb.tail = bt
        eb.roll = 0.0
        eb.use_connect = False
        if parent and parent in edit_bones:
            eb.parent = edit_bones[parent]
        edit_bones[bname] = eb
        bone_segs[bname] = (bh.copy(), bt.copy())

    bpy.ops.object.mode_set(mode='OBJECT')

    # Apply exact Z grounding shift to all mesh objects as well
    all_objs = [g["obj"] for g in weighted_groups]
    for obj in all_objs:
        obj.location.z -= ground_z_shift
        bpy.ops.object.select_all(action='DESELECT')
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Assign clean deterministic bone weights directly into vertex groups
    for g in weighted_groups:
        obj = g["obj"]
        mesh = obj.data
        mode = g["mode"]
        obj.vertex_groups.clear()

        if mode == "rigid":
            vg = obj.vertex_groups.new(name=g["bone"])
            all_idx = [v.index for v in mesh.vertices]
            if all_idx:
                vg.add(all_idx, 1.0, 'REPLACE')
        else:
            bone_names = g["bones"]
            sigma = g.get("sigma", 0.9)
            vgs = {bn: obj.vertex_groups.new(name=bn) for bn in bone_names}
            inv_2s2 = 1.0 / max(1e-5, 2.0 * sigma * sigma)
            # Pre-check optional custom anatomical bias function
            bias_fn = g.get("bias_fn")

            for v in mesh.vertices:
                p = v.co
                weights = []
                for bn in bone_names:
                    a, b = bone_segs[bn]
                    d = point_to_segment_dist(p, a, b)
                    if bias_fn is not None:
                        d = bias_fn(bn, p, d)
                    w = math.exp(-d * d * inv_2s2)
                    weights.append((bn, w))
                weights.sort(key=lambda x: x[1], reverse=True)
                top = weights[:4]
                total = sum(w for _, w in top)
                if total < 1e-8:
                    vgs[weights[0][0]].add([v.index], 1.0, 'REPLACE')
                else:
                    for bn, w in top:
                        nw = w / total
                        if nw > 0.015:
                            vgs[bn].add([v.index], nw, 'REPLACE')

        # Parent mesh to armature with Armature modifier
        obj.parent = arm_obj
        mod = obj.modifiers.new(name="Armature", type='ARMATURE')
        mod.object = arm_obj

    return arm_obj


def export_species_glb(species, arm_obj, meshes):
    """Export single species armature + meshes as clean glTF 2.0 binary (.glb)."""
    bpy.ops.object.select_all(action='DESELECT')
    arm_obj.select_set(True)
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj

    out_path = os.path.join(OUT_DIR, f"{species}.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_normals=True,
        export_texcoords=True,
        export_vertex_color='ACTIVE',
        export_skins=True,
        export_materials='EXPORT',
    )
    total_tris = sum(sum(max(1, len(p.vertices) - 2) for p in m.data.polygons) for m in meshes)
    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"[EXPORTED] {species}.glb | tris={total_tris} | size={size_kb:.1f} KB")


def compute_min_z(objs):
    min_z = 1e9
    for obj in objs:
        for v in obj.data.vertices:
            wz = (obj.matrix_world @ v.co).z
            if wz < min_z:
                min_z = wz
    return min_z


# ---------------------------------------------------------------------------
# Species 1: TYRANNOSAURUS REX (Apex Predator, ~12m long, ~5.6m tall)
# ---------------------------------------------------------------------------

def build_trex():
    clear_scene()
    base_y = 3.22

    skin_mat = make_material("DinoSkin", roughness=0.84, metalness=0.02, use_vertex_color=True)
    accent_mat = make_material("DinoAccent", base_hex="#2f2419", roughness=0.76, metalness=0.02)
    claw_mat = make_material("DinoHornClaw", base_hex="#cfc0a2", roughness=0.46, metalness=0.03)
    tooth_mat = make_material("DinoTooth", base_hex="#ece3d2", roughness=0.28, metalness=0.04)
    mouth_mat = make_material("DinoMouth", base_hex="#68231e", roughness=0.42, metalness=0.02)
    sock_mat = make_material("DinoEyeSocket", base_hex="#18130e", roughness=0.88)
    iris_mat = make_material("DinoEyeIris", base_hex="#e6a622", roughness=0.14, metalness=0.05, emission_hex="#c98614", emission_strength=0.18)
    pupil_mat = make_material("DinoEyePupil", base_hex="#050505", roughness=0.08)

    skin_parts = []
    accent_parts = []
    claw_parts = []
    tooth_parts = []
    mouth_parts = []
    eye_parts = []

    # 1) Massive sculpted predator torso (deep barrel chest, arched back, pinched waist, heavy pelvis)
    def trex_torso_cross(t, ang, rx, rz):
        # Slightly pear-shaped ribcage & flattened dorsal spine
        s = math.sin(ang)
        c = math.cos(ang)
        z_mod = rz * (1.0 + (0.09 if s > 0 else -0.05) * abs(s))
        x_mod = rx * (1.0 + 0.08 * math.sin(max(0, -s) * math.pi))
        return c * x_mod, s * z_mod

    skin_parts.append(
        make_organic_tube_obj(
            "trex_torso",
            [
                (0.0, 1.85, base_y - 0.06),
                (0.0, 0.35, base_y + 0.16),
                (0.0, -0.95, base_y + 0.36),
                (0.0, -2.18, base_y + 0.32),
            ],
            lambda t: (
                lerp(0.92, 0.86, abs(t - 0.50)) + math.sin(t * math.pi) * 0.50,
                lerp(1.00, 0.94, abs(t - 0.48)) + math.sin(t * math.pi) * 0.66,
            ),
            tubular_segs=22, radial_segs=16, cross_mod_fn=trex_torso_cross, mat=skin_mat,
        )
    )

    # Broad sculpted hip muscle haunches (glutes / caudofemoralis transition into tail)
    for s in (-1, 1):
        skin_parts.append(
            make_sphere_blob(
                f"trex_haunch_{s}", (s * 0.62, 0.52, base_y + 0.18),
                (0.58, 1.15, 0.84), rot_euler=(-0.12, 0, s * 0.08), segs=14, rings=10, mat=skin_mat,
            )
        )
        # Shoulder muscle crest
        skin_parts.append(
            make_sphere_blob(
                f"trex_shoulder_{s}", (s * 0.68, -1.62, base_y + 0.06),
                (0.46, 0.72, 0.68), segs=12, rings=10, mat=skin_mat,
            )
        )

    # 2) Heavy counterbalancing muscular tail tapering smoothly
    skin_parts.append(
        make_organic_tube_obj(
            "trex_tail",
            [
                (0.0, 1.35, base_y + 0.08),
                (0.0, 3.45, base_y + 0.22),
                (0.0, 5.65, base_y + 0.20),
                (0.0, 7.95, base_y + 0.10),
            ],
            lambda t: (
                lerp(0.90, 0.075, t ** 0.86),
                lerp(1.08, 0.095, t ** 0.86),
            ),
            tubular_segs=22, radial_segs=14, mat=skin_mat,
        )
    )

    # 3) Thick muscular S-curved neck anchored deep in chest
    skin_parts.append(
        make_organic_tube_obj(
            "trex_neck",
            [
                (0.0, -1.45, base_y + 0.22),
                (0.0, -2.25, base_y + 0.58),
                (0.0, -2.85, base_y + 1.16),
                (0.0, -3.35, base_y + 1.44),
            ],
            lambda t: (lerp(0.88, 0.58, t), lerp(1.08, 0.70, t)),
            tubular_segs=16, radial_segs=14, mat=skin_mat,
        )
    )

    # 4) Sculpted deep crushing skull (broad rear temporal muscle arches -> rounded snout!)
    head_base = Vector((0.0, -3.28, base_y + 1.48))

    def trex_skull_cross(t, ang, rx, rz):
        c, s = math.cos(ang), math.sin(ang)
        # Flattened broad skull roof, tucked palate underside, pronounced cheek flare at t<0.35
        z_mod = rz * (0.92 if s > 0 else 0.76)
        x_mod = rx * (1.0 + 0.14 * (1.0 - smoothstep(0.0, 0.45, t)) * max(0, -s))
        return c * x_mod, s * z_mod

    skin_parts.append(
        make_organic_tube_obj(
            "trex_skull",
            [
                (0.0, head_base.y + 0.28, head_base.z + 0.04),
                (0.0, head_base.y - 0.50, head_base.z + 0.18),
                (0.0, head_base.y - 1.24, head_base.z + 0.12),
                (0.0, head_base.y - 1.86, head_base.z - 0.04),
            ],
            lambda t: (lerp(0.78, 0.34, t ** 0.85), lerp(0.68, 0.36, t ** 0.88)),
            tubular_segs=16, radial_segs=14, cross_mod_fn=trex_skull_cross, mat=skin_mat,
        )
    )

    # Sculpted curved lacrimal brow bosses & raised nasal crest ridge (fused into skin mesh!)
    for s in (-1, 1):
        skin_parts.append(
            make_organic_tube_obj(
                f"trex_brow_{s}",
                [
                    (s * 0.44, head_base.y - 0.06, head_base.z + 0.52),
                    (s * 0.46, head_base.y - 0.46, head_base.z + 0.56),
                    (s * 0.34, head_base.y - 0.86, head_base.z + 0.42),
                ],
                lambda t: (lerp(0.18, 0.11, t), lerp(0.15, 0.10, t)),
                tubular_segs=8, radial_segs=9, mat=skin_mat,
            )
        )
        # Cheekbone jugal boss
        skin_parts.append(
            make_sphere_blob(
                f"trex_cheek_{s}", (s * 0.62, head_base.y - 0.08, head_base.z - 0.12),
                (0.22, 0.36, 0.22), segs=10, rings=8, mat=skin_mat,
            )
        )
    skin_parts.append(
        make_organic_tube_obj(
            "trex_nasal_ridge",
            [
                (0.0, head_base.y - 0.66, head_base.z + 0.48),
                (0.0, head_base.y - 1.25, head_base.z + 0.42),
                (0.0, head_base.y - 1.72, head_base.z + 0.26),
            ],
            lambda t: (lerp(0.18, 0.12, t), lerp(0.12, 0.08, t)),
            tubular_segs=8, radial_segs=8, mat=skin_mat,
        )
    )

    # Dorsal osteoderm spine scutes (separate crisp accent mat)
    for i in range(13):
        t = i / 12.0
        sy = lerp(1.65, -1.65, t)
        sz = base_y + 1.22 - abs(t - 0.5) * 0.26
        scute = make_tooth_cone(
            f"trex_scute_{i}", (0.0, sy, sz), 0.11, 0.28 - abs(t - 0.5) * 0.12,
            (0.32, 0, 0), accent_mat,
        )
        scute.scale.x = 0.62
        accent_parts.append(scute)

    # Vestigial muscular 2-clawed forearms fused into chest cavity
    for s in (-1, 1):
        ax, ay, az = s * 0.64, -1.60, base_y - 0.24
        skin_parts.append(
            make_organic_tube_obj(
                f"trex_arm_{s}",
                [
                    (ax - s * 0.16, ay, az + 0.12),
                    (ax + s * 0.06, ay + 0.06, az - 0.34),
                    (ax + s * 0.04, ay - 0.28, az - 0.54),
                ],
                lambda t: (lerp(0.13, 0.075, t), lerp(0.14, 0.085, t)),
                tubular_segs=9, radial_segs=8, mat=skin_mat,
            )
        )
        for ci in (-0.045, 0.045):
            claw_parts.append(
                make_tooth_cone(
                    f"trex_armclaw_{s}_{ci}",
                    (ax + s * 0.04 + ci, ay - 0.36, az - 0.58),
                    0.028, 0.16, (-1.45, 0, 0), claw_mat,
                )
            )

    # 5) Powerful Digitigrade Z-bend Hind Legs (exact ground y=0!)
    leg_l_skin, leg_l_claws, joints_l = build_digitigrade_leg_parts(
        (0.62, 0.12, base_y - 0.18), 1.24, 0.72, 0.64, 1.16, -0.82, 0.39, 0.64, 0.32, 0.23,
        (0.94, 0.25, 1.08), 1, skin_mat, claw_mat, "trex_leg_L",
    )
    leg_r_skin, leg_r_claws, joints_r = build_digitigrade_leg_parts(
        (-0.62, 0.12, base_y - 0.18), 1.24, 0.72, 0.64, 1.16, -0.82, 0.39, 0.64, 0.32, 0.23,
        (0.94, 0.25, 1.08), -1, skin_mat, claw_mat, "trex_leg_R",
    )
    skin_parts.extend(leg_l_skin + leg_r_skin)
    claw_parts.extend(leg_l_claws + leg_r_claws)

    # Fuse entire unified body via Voxel Remesh!
    body_obj = join_and_remesh_organic(skin_parts, "trex_body", voxel_size=0.075, target_tris=6800, smooth_iters=8, mat=skin_mat)
    apply_box_uv(body_obj, scale=0.35)
    bake_anatomical_vertex_colors(
        body_obj,
        {"base": "#564a36", "dark": "#231c13", "belly": "#9e8e6f", "accent": "#8c693a", "highlight": "#b39f77"},
        pattern="bands", ao_radius=1.15, ao_strength=0.48,
    )

    # 6) Hinged Lower Jaw (separate clean sculpted mesh so roaring/biting has ZERO seam distortion!)
    jaw_pivot_pt = Vector((0.0, head_base.y - 0.12, head_base.z - 0.26))
    jaw_parts = [
        make_organic_tube_obj(
            "trex_jaw_core",
            [
                (0.0, jaw_pivot_pt.y + 0.12, jaw_pivot_pt.z + 0.02),
                (0.0, jaw_pivot_pt.y - 0.72, jaw_pivot_pt.z - 0.06),
                (0.0, jaw_pivot_pt.y - 1.56, jaw_pivot_pt.z - 0.08),
            ],
            lambda t: (lerp(0.56, 0.25, t), lerp(0.28, 0.15, t)),
            tubular_segs=12, radial_segs=12, mat=skin_mat,
        )
    ]
    jaw_obj = join_and_remesh_organic(jaw_parts, "trex_jaw", voxel_size=0.055, target_tris=900, smooth_iters=6, mat=skin_mat)
    apply_box_uv(jaw_obj, scale=0.42)
    bake_anatomical_vertex_colors(
        jaw_obj,
        {"base": "#665840", "dark": "#33281b", "belly": "#b2a17f", "accent": "#8c693a"},
        pattern="bands", ao_radius=0.65, ao_strength=0.35,
    )

    # Lower curved teeth + wet crimson tongue
    lower_teeth = []
    for i in range(6):
        for s in (-1, 1):
            lower_teeth.append(
                make_tooth_cone(
                    f"trex_lt_{s}_{i}",
                    (s * (0.31 - i * 0.024), jaw_pivot_pt.y - 0.42 - i * 0.20, jaw_pivot_pt.z + 0.13),
                    0.040, 0.16, (0.08, 0, 0), tooth_mat,
                )
            )
    tongue = make_organic_tube_obj(
        "trex_tongue",
        [
            (0.0, jaw_pivot_pt.y - 0.18, jaw_pivot_pt.z + 0.08),
            (0.0, jaw_pivot_pt.y - 0.68, jaw_pivot_pt.z + 0.12),
            (0.0, jaw_pivot_pt.y - 1.18, jaw_pivot_pt.z + 0.06),
        ],
        lambda t: (lerp(0.18, 0.09, t), lerp(0.09, 0.045, t)),
        tubular_segs=8, radial_segs=8, mat=mouth_mat,
    )
    mouth_parts.append(tongue)

    # Upper serrated curved teeth + nostrils + forward-facing binocular amber eyes
    for i in range(7):
        for s in (-1, 1):
            t_len = 0.26 - abs(i - 2) * 0.025
            tooth_parts.append(
                make_tooth_cone(
                    f"trex_ut_{s}_{i}",
                    (s * (0.39 - i * 0.026), head_base.y - 0.50 - i * 0.185, head_base.z - 0.30 + i * 0.01),
                    0.052, t_len, (math.pi + 0.12, 0, 0), tooth_mat,
                )
            )

    for s in (-1, 1):
        # Forward-facing binocular predator eyes tucked beneath sculpted brow bosses!
        eye_parts.extend(
            make_eye_assembly(
                f"trex_eye_{s}", (s * 0.50, head_base.y - 0.44, head_base.z + 0.32),
                0.105, "#e6a622", sock_mat, iris_mat, pupil_mat,
                yaw_angle=s * math.radians(52), slit=False,
            )
        )
        # Nostril recess
        eye_parts.append(
            make_sphere_blob(
                f"trex_nostril_{s}", (s * 0.22, head_base.y - 1.56, head_base.z + 0.22),
                (0.048, 0.095, 0.040), segs=8, rings=6, mat=sock_mat,
            )
        )

    # Join static accent groups cleanly
    def join_list(lst, jname):
        if not lst:
            return None
        bpy.ops.object.select_all(action='DESELECT')
        for o in lst:
            o.select_set(True)
        bpy.context.view_layer.objects.active = lst[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        if len(lst) > 1:
            bpy.ops.object.join()
        o = bpy.context.view_layer.objects.active
        o.name = jname
        return o

    # Split arm claws (bound to body) vs foot claws (bound to legs)
    arm_claws = [o for o in claw_parts if "armclaw" in o.name]
    foot_l_claws = [o for o in claw_parts if "leg_L" in o.name]
    foot_r_claws = [o for o in claw_parts if "leg_R" in o.name]

    accent_obj = join_list(accent_parts, "trex_scutes")
    arm_claws_obj = join_list(arm_claws, "trex_arm_claws")
    foot_l_claws_obj = join_list(foot_l_claws, "trex_foot_claws_L")
    foot_r_claws_obj = join_list(foot_r_claws, "trex_foot_claws_R")
    upper_teeth_obj = join_list(tooth_parts, "trex_upper_teeth")
    lower_teeth_obj = join_list(lower_teeth, "trex_lower_teeth")
    tongue_obj = join_list(mouth_parts, "trex_tongue")
    eyes_obj = join_list(eye_parts, "trex_eyes")

    all_meshes = [o for o in [body_obj, jaw_obj, accent_obj, arm_claws_obj, foot_l_claws_obj, foot_r_claws_obj, upper_teeth_obj, lower_teeth_obj, tongue_obj, eyes_obj] if o]
    min_z = compute_min_z([body_obj, foot_l_claws_obj, foot_r_claws_obj])

    bone_defs = [
        ("body", (0, 0.12, base_y), (0, -1.65, base_y + 0.30), None),
        ("tail", (0, 1.45, base_y + 0.08), (0, 4.4, base_y + 0.08), "body"),
        ("tail_mid", (0, 4.4, base_y + 0.08), (0, 7.6, base_y - 0.18), "tail"),
        ("neck", (0, -1.85, base_y + 0.36), (0, -3.28, base_y + 1.48), "body"),
        ("head", head_base, head_base + Vector((0, -1.75, 0.0)), "neck"),
        ("jaw", jaw_pivot_pt, jaw_pivot_pt + Vector((0, -1.45, -0.06)), "head"),
        ("thigh_L", joints_l["hip"], joints_l["knee"], "body"),
        ("shin_L", joints_l["knee"], joints_l["ankle"], "thigh_L"),
        ("ankle_L", joints_l["ankle"], joints_l["foot"], "shin_L"),
        ("foot_L", joints_l["foot"], joints_l["foot"] + Vector((0, -0.65, 0)), "ankle_L"),
        ("thigh_R", joints_r["hip"], joints_r["knee"], "body"),
        ("shin_R", joints_r["knee"], joints_r["ankle"], "thigh_R"),
        ("ankle_R", joints_r["ankle"], joints_r["foot"], "shin_R"),
        ("foot_R", joints_r["foot"], joints_r["foot"] + Vector((0, -0.65, 0)), "ankle_R"),
    ]

    # Bias side-isolation and hip-vs-torso separation so leg swings never warp the belly!
    def biped_bias(bn, p, d):
        if bn.endswith("_L") and p.x < -0.05:
            return d + 3.2
        if bn.endswith("_R") and p.x > 0.05:
            return d + 3.2
        if bn.startswith(("thigh_", "shin_", "ankle_", "foot_")) and p.z > base_y + 0.25:
            return d + 2.2
        if bn == "body" and p.z < base_y - 0.65:
            return d + 2.0
        return d

    weighted = [
        {
            "obj": body_obj, "mode": "smooth", "sigma": 0.56, "bias_fn": biped_bias,
            "bones": ["body", "tail", "tail_mid", "neck", "head", "thigh_L", "shin_L", "ankle_L", "foot_L", "thigh_R", "shin_R", "ankle_R", "foot_R"],
        },
        {"obj": jaw_obj, "mode": "rigid", "bone": "jaw"},
        {"obj": accent_obj, "mode": "smooth", "bones": ["body", "tail", "neck"], "sigma": 0.55},
        {"obj": arm_claws_obj, "mode": "rigid", "bone": "body"},
        {"obj": foot_l_claws_obj, "mode": "rigid", "bone": "foot_L"},
        {"obj": foot_r_claws_obj, "mode": "rigid", "bone": "foot_R"},
        {"obj": upper_teeth_obj, "mode": "rigid", "bone": "head"},
        {"obj": lower_teeth_obj, "mode": "rigid", "bone": "jaw"},
        {"obj": tongue_obj, "mode": "rigid", "bone": "jaw"},
        {"obj": eyes_obj, "mode": "rigid", "bone": "head"},
    ]
    arm = build_armature_and_bind("trex", bone_defs, weighted, ground_z_shift=min_z)
    export_species_glb("trex", arm, all_meshes)


# ---------------------------------------------------------------------------
# Species 2: VELOCIRAPTOR (Feathered Agile Pack Hunter, ~4.5m long, ~1.85m tall)
# ---------------------------------------------------------------------------

def build_velociraptor():
    clear_scene()
    base_y = 1.24

    skin_mat = make_material("DinoSkin", roughness=0.80, metalness=0.02, use_vertex_color=True)
    feather_mat = make_material("DinoFeather", base_hex="#b84d1d", roughness=0.82, metalness=0.02)
    feather_tip_mat = make_material("DinoFeatherDark", base_hex="#3a1c10", roughness=0.84, metalness=0.02)
    claw_mat = make_material("DinoHornClaw", base_hex="#d4c7ac", roughness=0.40, metalness=0.03)
    tooth_mat = make_material("DinoTooth", base_hex="#f0e7d6", roughness=0.28)
    sock_mat = make_material("DinoEyeSocket", base_hex="#1a120c", roughness=0.88)
    iris_mat = make_material("DinoEyeIris", base_hex="#ffaa1e", roughness=0.12, metalness=0.05, emission_hex="#f08c10", emission_strength=0.22)
    pupil_mat = make_material("DinoEyePupil", base_hex="#040404", roughness=0.08)

    skin_parts = []
    feathers = []
    claws = []
    teeth = []
    eyes = []

    skin_parts.append(
        make_organic_tube_obj(
            "raptor_torso",
            [(0, 0.90, base_y - 0.02), (0, 0.0, base_y + 0.10), (0, -0.90, base_y + 0.14)],
            lambda t: (0.28 + math.sin(t * math.pi) * 0.18, 0.32 + math.sin(t * math.pi) * 0.21),
            tubular_segs=16, radial_segs=12, mat=skin_mat,
        )
    )
    for s in (-1, 1):
        skin_parts.append(
            make_sphere_blob(f"raptor_haunch_{s}", (s * 0.22, 0.16, base_y + 0.04), (0.22, 0.42, 0.30), segs=10, rings=8, mat=skin_mat)
        )

    skin_parts.append(
        make_organic_tube_obj(
            "raptor_tail",
            [(0, 0.72, base_y + 0.06), (0, 2.35, base_y + 0.12), (0, 3.85, base_y + 0.04)],
            lambda t: (lerp(0.25, 0.036, t), lerp(0.27, 0.045, t)),
            tubular_segs=16, radial_segs=10, mat=skin_mat,
        )
    )

    skin_parts.append(
        make_organic_tube_obj(
            "raptor_neck",
            [(0, -0.68, base_y + 0.08), (0, -1.16, base_y + 0.46), (0, -1.52, base_y + 0.74)],
            lambda t: (lerp(0.27, 0.17, t), lerp(0.32, 0.20, t)),
            tubular_segs=12, radial_segs=10, mat=skin_mat,
        )
    )

    head_base = Vector((0.0, -1.48, base_y + 0.74))
    skin_parts.append(
        make_organic_tube_obj(
            "raptor_skull",
            [
                (0, head_base.y + 0.14, head_base.z + 0.01),
                (0, head_base.y - 0.44, head_base.z + 0.02),
                (0, head_base.y - 1.00, head_base.z + 0.04),
            ],
            lambda t: (lerp(0.24, 0.075, t), lerp(0.22, 0.080, t)),
            tubular_segs=12, radial_segs=10, mat=skin_mat,
        )
    )

    # Agile wing-arms
    for s in (-1, 1):
        ax, ay, az = s * 0.30, -0.64, base_y - 0.02
        skin_parts.append(
            make_organic_tube_obj(
                f"raptor_arm_{s}",
                [
                    (ax - s * 0.06, ay, az + 0.04),
                    (ax + s * 0.04, ay - 0.08, az - 0.28),
                    (ax + s * 0.05, ay + 0.08, az - 0.44),
                ],
                lambda t: (lerp(0.065, 0.036, t), lerp(0.075, 0.042, t)),
                tubular_segs=8, radial_segs=8, mat=skin_mat,
            )
        )
        # Layered swept-back avian wing-arm primary feathers hugging the folded forearm!
        for fi in range(7):
            fb = make_feather_blade(
                f"raptor_wfeather_{s}_{fi}",
                length=0.44 + fi * 0.045, width=0.115, thickness=0.026,
                bend_down=0.04, curve_side=s * 0.04,
                mat=(feather_mat if fi % 2 == 0 else feather_tip_mat),
            )
            fb.location = (ax + s * (0.04 + fi * 0.008), ay - 0.06 + fi * 0.055, az - 0.12 - fi * 0.028)
            fb.rotation_euler = (-0.08 - fi * 0.04, s * 0.18, s * math.radians(-16 - fi * 3))
            feathers.append(fb)

    # Lush sculpted tail feather fan (curved tapered blades radiating symmetrically!)
    for fi in range(9):
        t = fi / 8.0
        fy = 2.40 + t * 1.45
        span = 0.52 + math.sin(t * math.pi) * 0.34
        for s in (-1, 1):
            fb = make_feather_blade(
                f"raptor_tfeather_{s}_{fi}",
                length=span, width=0.16, thickness=0.03,
                bend_down=0.04, curve_side=s * 0.06,
                mat=(feather_mat if fi % 2 == 0 else feather_tip_mat),
            )
            fb.location = (s * 0.04, fy, base_y + 0.06 + (1.0 - t) * 0.04)
            fb.rotation_euler = (0.04, 0, s * math.radians(-58 + t * 16))
            feathers.append(fb)

    # Swept feathered head crest
    crest_feathers = []
    for i in range(6):
        fb = make_feather_blade(
            f"raptor_crest_{i}",
            length=0.38 - i * 0.035, width=0.075, thickness=0.024,
            bend_down=0.04, mat=(feather_mat if i % 2 == 0 else feather_tip_mat),
        )
        fb.location = (0, head_base.y - 0.02 - i * 0.08, head_base.z + 0.19 - i * 0.01)
        fb.rotation_euler = (0.32 + i * 0.06, 0, 0)
        crest_feathers.append(fb)

    # Digitigrade hind legs with iconic sickle claws!
    leg_l_skin, leg_l_claws, joints_l = build_digitigrade_leg_parts(
        (0.22, 0.08, base_y - 0.04), 0.44, 0.28, 0.24, 0.44, -0.34, 0.13, 0.32, 0.16, 0.08,
        (0.36, 0.095, 0.48), 1, skin_mat, claw_mat, "raptor_leg_L", sickle=True,
    )
    leg_r_skin, leg_r_claws, joints_r = build_digitigrade_leg_parts(
        (-0.22, 0.08, base_y - 0.04), 0.44, 0.28, 0.24, 0.44, -0.34, 0.13, 0.32, 0.16, 0.08,
        (0.36, 0.095, 0.48), -1, skin_mat, claw_mat, "raptor_leg_R", sickle=True,
    )
    skin_parts.extend(leg_l_skin + leg_r_skin)

    body_obj = join_and_remesh_organic(skin_parts, "raptor_body", voxel_size=0.032, target_tris=5600, smooth_iters=7, mat=skin_mat)
    apply_box_uv(body_obj, scale=0.65)
    bake_anatomical_vertex_colors(
        body_obj,
        {"base": "#86582a", "dark": "#26160b", "belly": "#cfb27e", "accent": "#cc6622", "highlight": "#dfc086"},
        pattern="raptor_stripes", ao_radius=0.55, ao_strength=0.42,
    )

    # Hinged lower jaw
    jaw_pivot_pt = Vector((0, head_base.y - 0.04, head_base.z - 0.08))
    jaw_parts = [
        make_organic_tube_obj(
            "raptor_jaw_core",
            [(0, jaw_pivot_pt.y, jaw_pivot_pt.z), (0, jaw_pivot_pt.y - 0.80, jaw_pivot_pt.z - 0.03)],
            lambda t: (lerp(0.15, 0.065, t), lerp(0.08, 0.045, t)),
            tubular_segs=9, radial_segs=9, mat=skin_mat,
        )
    ]
    jaw_obj = join_and_remesh_organic(jaw_parts, "raptor_jaw", voxel_size=0.025, target_tris=550, smooth_iters=5, mat=skin_mat)
    apply_box_uv(jaw_obj, scale=0.75)
    bake_anatomical_vertex_colors(jaw_obj, {"base": "#9a6c3c", "dark": "#331e0e", "belly": "#d8be90", "accent": "#c06224"}, pattern="raptor_stripes", ao_radius=0.35, ao_strength=0.3)

    for i in range(6):
        for s in (-1, 1):
            teeth.append(
                make_tooth_cone(
                    f"raptor_ut_{s}_{i}",
                    (s * (0.12 - i * 0.012), head_base.y - 0.28 - i * 0.11, head_base.z - 0.11),
                    0.019, 0.088, (math.pi, 0, 0), tooth_mat,
                )
            )
    for s in (-1, 1):
        eyes.extend(
            make_eye_assembly(
                f"raptor_eye_{s}", (s * 0.175, head_base.y - 0.20, head_base.z + 0.11),
                0.060, "#ffaa1e", sock_mat, iris_mat, pupil_mat,
                yaw_angle=s * math.radians(66), slit=True,
            )
        )

    def join_list(lst, jname):
        bpy.ops.object.select_all(action='DESELECT')
        for o in lst:
            o.select_set(True)
        bpy.context.view_layer.objects.active = lst[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        if len(lst) > 1:
            bpy.ops.object.join()
        o = bpy.context.view_layer.objects.active
        o.name = jname
        return o

    tail_feather_list = [f for f in feathers if "tfeather" in f.name]
    wing_feather_list = [f for f in feathers if "wfeather" in f.name]
    tail_feathers_obj = join_list(tail_feather_list, "raptor_tail_feathers")
    wing_feathers_obj = join_list(wing_feather_list, "raptor_wing_feathers")
    crest_obj = join_list(crest_feathers, "raptor_crest")
    foot_l_claws_obj = join_list(leg_l_claws, "raptor_foot_claws_L")
    foot_r_claws_obj = join_list(leg_r_claws, "raptor_foot_claws_R")
    teeth_obj = join_list(teeth, "raptor_teeth")
    eyes_obj = join_list(eyes, "raptor_eyes")

    all_meshes = [body_obj, jaw_obj, tail_feathers_obj, wing_feathers_obj, crest_obj, foot_l_claws_obj, foot_r_claws_obj, teeth_obj, eyes_obj]
    min_z = compute_min_z([body_obj, foot_l_claws_obj, foot_r_claws_obj])

    bone_defs = [
        ("body", (0, 0.08, base_y), (0, -0.78, base_y + 0.12), None),
        ("tail", (0, 0.80, base_y + 0.06), (0, 2.35, base_y + 0.10), "body"),
        ("tail_mid", (0, 2.35, base_y + 0.10), (0, 3.85, base_y + 0.04), "tail"),
        ("neck", (0, -0.76, base_y + 0.10), (0, -1.48, base_y + 0.74), "body"),
        ("head", head_base, head_base + Vector((0, -0.95, 0)), "neck"),
        ("jaw", jaw_pivot_pt, jaw_pivot_pt + Vector((0, -0.78, -0.02)), "head"),
        ("thigh_L", joints_l["hip"], joints_l["knee"], "body"),
        ("shin_L", joints_l["knee"], joints_l["ankle"], "thigh_L"),
        ("ankle_L", joints_l["ankle"], joints_l["foot"], "shin_L"),
        ("foot_L", joints_l["foot"], joints_l["foot"] + Vector((0, -0.35, 0)), "ankle_L"),
        ("thigh_R", joints_r["hip"], joints_r["knee"], "body"),
        ("shin_R", joints_r["knee"], joints_r["ankle"], "thigh_R"),
        ("ankle_R", joints_r["ankle"], joints_r["foot"], "shin_R"),
        ("foot_R", joints_r["foot"], joints_r["foot"] + Vector((0, -0.35, 0)), "ankle_R"),
    ]

    def biped_bias(bn, p, d):
        if bn.endswith("_L") and p.x < -0.03:
            return d + 2.2
        if bn.endswith("_R") and p.x > 0.03:
            return d + 2.2
        if bn.startswith(("thigh_", "shin_", "ankle_", "foot_")) and p.z > base_y + 0.10:
            return d + 1.4
        return d

    weighted = [
        {
            "obj": body_obj, "mode": "smooth", "sigma": 0.25, "bias_fn": biped_bias,
            "bones": ["body", "tail", "tail_mid", "neck", "head", "thigh_L", "shin_L", "ankle_L", "foot_L", "thigh_R", "shin_R", "ankle_R", "foot_R"],
        },
        {"obj": jaw_obj, "mode": "rigid", "bone": "jaw"},
        {"obj": tail_feathers_obj, "mode": "smooth", "bones": ["tail", "tail_mid"], "sigma": 0.42},
        {"obj": wing_feathers_obj, "mode": "rigid", "bone": "body"},
        {"obj": crest_obj, "mode": "rigid", "bone": "head"},
        {"obj": foot_l_claws_obj, "mode": "rigid", "bone": "foot_L"},
        {"obj": foot_r_claws_obj, "mode": "rigid", "bone": "foot_R"},
        {"obj": teeth_obj, "mode": "rigid", "bone": "head"},
        {"obj": eyes_obj, "mode": "rigid", "bone": "head"},
    ]
    arm = build_armature_and_bind("velociraptor", bone_defs, weighted, ground_z_shift=min_z)
    export_species_glb("velociraptor", arm, all_meshes)


# ---------------------------------------------------------------------------
# Species 3: TRICERATOPS (Horned Ceratopsian, ~7m long, ~3.3m tall)
# ---------------------------------------------------------------------------

def build_triceratops():
    clear_scene()
    base_y = 1.78

    skin_mat = make_material("DinoSkin", roughness=0.88, metalness=0.02, use_vertex_color=True)
    frill_mat = make_material("DinoAccent", roughness=0.80, metalness=0.02, use_vertex_color=True)
    horn_mat = make_material("DinoHornClaw", base_hex="#d4c6a8", roughness=0.42, metalness=0.03)
    beak_mat = make_material("DinoBeak", base_hex="#362e24", roughness=0.56, metalness=0.02)
    sock_mat = make_material("DinoEyeSocket", base_hex="#171410", roughness=0.88)
    iris_mat = make_material("DinoEyeIris", base_hex="#5c3e1a", roughness=0.18)
    pupil_mat = make_material("DinoEyePupil", base_hex="#080808", roughness=0.08)

    skin_parts = []
    horn_parts = []
    eyes = []

    skin_parts.append(
        make_organic_tube_obj(
            "trike_torso",
            [(0, 1.75, base_y + 0.04), (0, 0.15, base_y + 0.36), (0, -1.42, base_y + 0.28)],
            lambda t: (0.80 + math.sin(t * math.pi) * 0.65, 0.80 + math.sin(t * math.pi) * 0.56),
            tubular_segs=18, radial_segs=14, mat=skin_mat,
        )
    )
    for s in (-1, 1):
        skin_parts.append(make_sphere_blob(f"trike_shld_{s}", (s * 0.72, -0.96, base_y + 0.12), (0.50, 0.64, 0.66), segs=12, rings=9, mat=skin_mat))
        skin_parts.append(make_sphere_blob(f"trike_hip_{s}", (s * 0.70, 1.12, base_y + 0.14), (0.50, 0.68, 0.64), segs=12, rings=9, mat=skin_mat))

    skin_parts.append(
        make_organic_tube_obj(
            "trike_tail",
            [(0, 1.45, base_y + 0.08), (0, 3.05, base_y - 0.08), (0, 4.55, base_y - 0.26)],
            lambda t: (lerp(0.68, 0.095, t), lerp(0.70, 0.095, t)),
            tubular_segs=14, radial_segs=12, mat=skin_mat,
        )
    )

    head_base = Vector((0.0, -1.72, base_y + 0.26))
    # Thick neck collar fusing torso into massive skull
    skin_parts.append(
        make_organic_tube_obj(
            "trike_neck",
            [(0, -1.10, base_y + 0.24), (0, head_base.y + 0.05, head_base.z)],
            lambda t: (lerp(0.84, 0.74, t), lerp(0.80, 0.68, t)),
            tubular_segs=9, radial_segs=12, mat=skin_mat,
        )
    )

    # Massive ceratopsian wedge skull
    skull_part = make_organic_tube_obj(
        "trike_skull",
        [
            (0, head_base.y + 0.18, head_base.z + 0.02),
            (0, head_base.y - 0.78, head_base.z - 0.04),
            (0, head_base.y - 1.68, head_base.z - 0.28),
        ],
        lambda t: (lerp(0.75, 0.25, t), lerp(0.65, 0.30, t)),
        tubular_segs=14, radial_segs=12, mat=skin_mat,
    )
    skin_parts.append(skull_part)

    # Semi-columnar muscular forelimbs (mildly averted elbows, authentic ceratopsian stance) & hindlimbs
    fl_skin, fl_claws, fl_j = build_pillar_leg_parts(
        (0.72, -0.92, base_y - 0.08), 0.86, 0.84, 0.40, 0.29, 0.12, (0.66, 0.18, 0.70), 3, 1, True, skin_mat, horn_mat, "trike_FL",
    )
    fr_skin, fr_claws, fr_j = build_pillar_leg_parts(
        (-0.72, -0.92, base_y - 0.08), 0.86, 0.84, 0.40, 0.29, 0.12, (0.66, 0.18, 0.70), 3, -1, True, skin_mat, horn_mat, "trike_FR",
    )
    bl_skin, bl_claws, bl_j = build_pillar_leg_parts(
        (0.72, 1.08, base_y - 0.04), 0.92, 0.82, 0.48, 0.32, 0.06, (0.72, 0.20, 0.76), 3, 1, False, skin_mat, horn_mat, "trike_BL",
    )
    br_skin, br_claws, br_j = build_pillar_leg_parts(
        (-0.72, 1.08, base_y - 0.04), 0.92, 0.82, 0.48, 0.32, 0.06, (0.72, 0.20, 0.76), 3, -1, False, skin_mat, horn_mat, "trike_BR",
    )
    skin_parts.extend(fl_skin + fr_skin + bl_skin + br_skin)

    # Fuse body seamlessly!
    body_obj = join_and_remesh_organic(skin_parts, "trike_body", voxel_size=0.068, target_tris=6400, smooth_iters=8, mat=skin_mat)
    apply_box_uv(body_obj, scale=0.38)
    bake_anatomical_vertex_colors(
        body_obj,
        {"base": "#535f48", "dark": "#262d21", "belly": "#958a6f", "accent": "#a68e61", "highlight": "#a9a082"},
        pattern="mottled", ao_radius=0.95, ao_strength=0.45,
    )

    # Curved scalloped bone frill (painted with bold radial display patches!)
    frill_obj = make_curved_frill_obj("trike_frill", frill_mat)
    frill_obj.location = (0.0, head_base.y + 0.04, head_base.z + 0.08)
    frill_obj.rotation_euler = (0.22, 0, 0)
    bpy.ops.object.select_all(action='DESELECT')
    frill_obj.select_set(True)
    bpy.context.view_layer.objects.active = frill_obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    apply_box_uv(frill_obj, scale=0.45)
    bake_anatomical_vertex_colors(
        frill_obj,
        {"base": "#66583e", "dark": "#2f271a", "belly": "#9e8d6a", "accent": "#b86b35", "highlight": "#cab68c"},
        pattern="mottled", ao_radius=0.8, ao_strength=0.36,
    )

    # Epoccipital triangular rim knobs along curved scalloped frill edge
    for i in range(-4, 5):
        u = i / 4.0
        ang = u * math.pi * 0.46
        rx, ry = 1.48, 1.84
        kx = math.sin(ang) * rx
        kz = math.cos(ang * 0.75) * ry - 0.04 + head_base.z + 0.08
        ky = head_base.y + 0.84 - (u * u) * 0.36
        horn_parts.append(
            make_tooth_cone(
                f"trike_knob_{i}", (kx, ky, kz), 0.11, 0.28,
                (0.55, 0, ang * 0.90), horn_mat,
            )
        )

    # Two massive gracefully curved brow horns + cheek epijugals + stout nasal horn
    for s in (-1, 1):
        horn_parts.append(
            make_organic_tube_obj(
                f"trike_horn_{s}",
                [
                    (s * 0.44, head_base.y - 0.22, head_base.z + 0.44),
                    (s * 0.66, head_base.y - 1.05, head_base.z + 0.56),
                    (s * 0.68, head_base.y - 1.92, head_base.z + 0.88),
                    (s * 0.62, head_base.y - 2.40, head_base.z + 1.20),
                ],
                lambda t: (lerp(0.16, 0.022, t), lerp(0.16, 0.022, t)),
                tubular_segs=14, radial_segs=10, mat=horn_mat,
            )
        )
        horn_parts.append(
            make_tooth_cone(
                f"trike_jugal_{s}", (s * 0.70, head_base.y - 0.14, head_base.z - 0.18),
                0.125, 0.32, (0, -s * 1.18, 0), horn_mat,
            )
        )
        eyes.extend(
            make_eye_assembly(
                f"trike_eye_{s}", (s * 0.59, head_base.y - 0.36, head_base.z + 0.18),
                0.088, "#5c3e1a", sock_mat, iris_mat, pupil_mat,
                yaw_angle=s * math.radians(74), slit=False,
            )
        )

    horn_parts.append(
        make_organic_tube_obj(
            "trike_nose_horn",
            [
                (0, head_base.y - 1.32, head_base.z - 0.02),
                (0, head_base.y - 1.48, head_base.z + 0.30),
                (0, head_base.y - 1.56, head_base.z + 0.55),
            ],
            lambda t: (lerp(0.125, 0.025, t), lerp(0.145, 0.025, t)),
            tubular_segs=8, radial_segs=8, mat=horn_mat,
        )
    )

    beak_obj = make_organic_tube_obj(
        "trike_beak",
        [
            (0, head_base.y - 1.54, head_base.z - 0.18),
            (0, head_base.y - 1.88, head_base.z - 0.34),
            (0, head_base.y - 1.90, head_base.z - 0.60),
        ],
        lambda t: (lerp(0.25, 0.055, t), lerp(0.23, 0.065, t)),
        tubular_segs=9, radial_segs=9, mat=beak_mat,
    )

    def join_list(lst, jname):
        bpy.ops.object.select_all(action='DESELECT')
        for o in lst:
            o.select_set(True)
        bpy.context.view_layer.objects.active = lst[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        if len(lst) > 1:
            bpy.ops.object.join()
        o = bpy.context.view_layer.objects.active
        o.name = jname
        return o

    head_horns_obj = join_list(horn_parts, "trike_horns")
    fl_claws_obj = join_list(fl_claws, "trike_claws_FL")
    fr_claws_obj = join_list(fr_claws, "trike_claws_FR")
    bl_claws_obj = join_list(bl_claws, "trike_claws_BL")
    br_claws_obj = join_list(br_claws, "trike_claws_BR")
    eyes_obj = join_list(eyes, "trike_eyes")

    all_meshes = [body_obj, frill_obj, head_horns_obj, beak_obj, fl_claws_obj, fr_claws_obj, bl_claws_obj, br_claws_obj, eyes_obj]
    min_z = compute_min_z([body_obj, fl_claws_obj, fr_claws_obj, bl_claws_obj, br_claws_obj])

    bone_defs = [
        ("body", (0, 0.1, base_y), (0, -1.25, base_y + 0.20), None),
        ("tail", (0, 1.50, base_y + 0.04), (0, 3.1, base_y - 0.22), "body"),
        ("tail_mid", (0, 3.1, base_y - 0.22), (0, 4.55, base_y - 0.50), "tail"),
        ("neck", (0, -1.25, base_y + 0.20), head_base, "body"),
        ("head", head_base, head_base + Vector((0, -1.7, -0.2)), "neck"),
        ("front_thigh_L", fl_j["hip"], fl_j["knee"], "body"),
        ("front_shin_L", fl_j["knee"], fl_j["foot"], "front_thigh_L"),
        ("front_foot_L", fl_j["foot"], fl_j["foot"] + Vector((0, -0.4, 0)), "front_shin_L"),
        ("front_thigh_R", fr_j["hip"], fr_j["knee"], "body"),
        ("front_shin_R", fr_j["knee"], fr_j["foot"], "front_thigh_R"),
        ("front_foot_R", fr_j["foot"], fr_j["foot"] + Vector((0, -0.4, 0)), "front_shin_R"),
        ("rear_thigh_L", bl_j["hip"], bl_j["knee"], "body"),
        ("rear_shin_L", bl_j["knee"], bl_j["foot"], "rear_thigh_L"),
        ("rear_foot_L", bl_j["foot"], bl_j["foot"] + Vector((0, -0.4, 0)), "rear_shin_L"),
        ("rear_thigh_R", br_j["hip"], br_j["knee"], "body"),
        ("rear_shin_R", br_j["knee"], br_j["foot"], "rear_thigh_R"),
        ("rear_foot_R", br_j["foot"], br_j["foot"] + Vector((0, -0.4, 0)), "rear_shin_R"),
    ]

    def quad_bias(bn, p, d):
        if bn.endswith("_L") and p.x < -0.05:
            return d + 3.0
        if bn.endswith("_R") and p.x > 0.05:
            return d + 3.0
        if bn.startswith("front_") and p.y > 0.15:
            return d + 2.5
        if bn.startswith("rear_") and p.y < -0.15:
            return d + 2.5
        if bn.startswith(("front_", "rear_")) and p.z > base_y + 0.18:
            return d + 2.0
        return d

    weighted = [
        {
            "obj": body_obj, "mode": "smooth", "sigma": 0.48, "bias_fn": quad_bias,
            "bones": [b[0] for b in bone_defs],
        },
        {"obj": frill_obj, "mode": "rigid", "bone": "head"},
        {"obj": head_horns_obj, "mode": "rigid", "bone": "head"},
        {"obj": beak_obj, "mode": "rigid", "bone": "head"},
        {"obj": eyes_obj, "mode": "rigid", "bone": "head"},
        {"obj": fl_claws_obj, "mode": "rigid", "bone": "front_foot_L"},
        {"obj": fr_claws_obj, "mode": "rigid", "bone": "front_foot_R"},
        {"obj": bl_claws_obj, "mode": "rigid", "bone": "rear_foot_L"},
        {"obj": br_claws_obj, "mode": "rigid", "bone": "rear_foot_R"},
    ]
    arm = build_armature_and_bind("triceratops", bone_defs, weighted, ground_z_shift=min_z)
    export_species_glb("triceratops", arm, all_meshes)


# ---------------------------------------------------------------------------
# Species 4: BRACHIOSAURUS (Towering Sauropod, ~19m long, ~11.5m tall)
# ---------------------------------------------------------------------------

def build_brachiosaurus():
    clear_scene()
    base_y = 4.45

    skin_mat = make_material("DinoSkin", roughness=0.90, metalness=0.02, use_vertex_color=True)
    claw_mat = make_material("DinoHornClaw", base_hex="#c6b89a", roughness=0.52, metalness=0.03)
    sock_mat = make_material("DinoEyeSocket", base_hex="#181410", roughness=0.88)
    iris_mat = make_material("DinoEyeIris", base_hex="#332618", roughness=0.18)
    pupil_mat = make_material("DinoEyePupil", base_hex="#070707", roughness=0.08)

    skin_parts = []
    eyes = []

    skin_parts.append(
        make_organic_tube_obj(
            "brachio_torso",
            [(0, 2.60, base_y - 0.52), (0, 0.05, base_y + 0.50), (0, -2.35, base_y + 1.42)],
            lambda t: (1.34 + math.sin(t * math.pi) * 0.88, 1.42 + math.sin(t * math.pi) * 0.98),
            tubular_segs=20, radial_segs=14, mat=skin_mat,
        )
    )
    for s in (-1, 1):
        skin_parts.append(make_sphere_blob(f"brachio_shld_{s}", (s * 0.98, -1.65, base_y + 0.85), (0.84, 1.05, 1.15), segs=12, rings=9, mat=skin_mat))
        skin_parts.append(make_sphere_blob(f"brachio_hip_{s}", (s * 0.92, 1.75, base_y - 0.12), (0.82, 1.08, 1.02), segs=12, rings=9, mat=skin_mat))

    skin_parts.append(
        make_organic_tube_obj(
            "brachio_tail",
            [
                (0, 1.95, base_y - 0.34),
                (0, 5.15, base_y - 0.62),
                (0, 8.05, base_y - 0.96),
                (0, 10.45, base_y - 1.15),
            ],
            lambda t: (lerp(1.16, 0.14, t), lerp(1.18, 0.14, t)),
            tubular_segs=20, radial_segs=12, mat=skin_mat,
        )
    )

    skin_parts.append(
        make_organic_tube_obj(
            "brachio_neck",
            [
                (0, -1.05, base_y + 0.72),
                (0, -2.35, base_y + 1.92),
                (0, -3.55, base_y + 4.25),
                (0, -4.60, base_y + 6.95),
                (0, -5.45, base_y + 9.05),
            ],
            lambda t: (lerp(1.42, 0.44, t ** 0.8), lerp(1.62, 0.50, t ** 0.8)),
            tubular_segs=24, radial_segs=14, mat=skin_mat,
        )
    )

    head_base = Vector((0.0, -5.50, base_y + 9.18))
    skin_parts.append(
        make_organic_tube_obj(
            "brachio_skull",
            [
                (0, head_base.y + 0.25, head_base.z - 0.04),
                (0, head_base.y - 0.56, head_base.z + 0.12),
                (0, head_base.y - 1.40, head_base.z - 0.14),
            ],
            lambda t: (lerp(0.48, 0.26, t), lerp(0.56, 0.25, t)),
            tubular_segs=12, radial_segs=10, mat=skin_mat,
        )
    )
    # Iconic tall bulbous Brachiosaurus nasal crest dome fused seamlessly into skull!
    skin_parts.append(
        make_organic_tube_obj(
            "brachio_crest",
            [
                (0, head_base.y + 0.10, head_base.z + 0.16),
                (0, head_base.y - 0.22, head_base.z + 0.66),
                (0, head_base.y - 0.72, head_base.z + 0.36),
            ],
            lambda t: (lerp(0.28, 0.20, abs(t - 0.5) * 1.4), lerp(0.35, 0.22, abs(t - 0.5) * 1.4)),
            tubular_segs=10, radial_segs=10, mat=skin_mat,
        )
    )

    fl_skin, fl_claws, fl_j = build_pillar_leg_parts(
        (0.98, -1.58, base_y + 0.58), 2.60, 2.43, 0.74, 0.55, 0.04, (1.20, 0.34, 1.20), 1, 1, True, skin_mat, claw_mat, "brachio_FL",
    )
    fr_skin, fr_claws, fr_j = build_pillar_leg_parts(
        (-0.98, -1.58, base_y + 0.58), 2.60, 2.43, 0.74, 0.55, 0.04, (1.20, 0.34, 1.20), 1, -1, True, skin_mat, claw_mat, "brachio_FR",
    )
    bl_skin, bl_claws, bl_j = build_pillar_leg_parts(
        (0.94, 1.72, base_y - 0.38), 2.10, 1.97, 0.78, 0.55, 0.02, (1.16, 0.32, 1.22), 1, 1, False, skin_mat, claw_mat, "brachio_BL",
    )
    br_skin, br_claws, br_j = build_pillar_leg_parts(
        (-0.94, 1.72, base_y - 0.38), 2.10, 1.97, 0.78, 0.55, 0.02, (1.16, 0.32, 1.22), 1, -1, False, skin_mat, claw_mat, "brachio_BR",
    )
    skin_parts.extend(fl_skin + fr_skin + bl_skin + br_skin)

    body_obj = join_and_remesh_organic(skin_parts, "brachio_body", voxel_size=0.145, target_tris=7200, smooth_iters=8, mat=skin_mat)
    apply_box_uv(body_obj, scale=0.26)
    bake_anatomical_vertex_colors(
        body_obj,
        {"base": "#5b6950", "dark": "#262f21", "belly": "#a6a283", "accent": "#bfb48d", "highlight": "#c9c4a4"},
        pattern="speckled", ao_radius=2.2, ao_strength=0.52,
    )

    for s in (-1, 1):
        eyes.extend(
            make_eye_assembly(
                f"brachio_eye_{s}", (s * 0.40, head_base.y - 0.38, head_base.z + 0.22),
                0.088, "#332618", sock_mat, iris_mat, pupil_mat,
                yaw_angle=s * math.radians(74), slit=False,
            )
        )
        eyes.append(
            make_sphere_blob(
                f"brachio_nostril_{s}", (s * 0.16, head_base.y - 0.46, head_base.z + 0.58),
                (0.052, 0.072, 0.044), segs=8, rings=6, mat=sock_mat,
            )
        )

    def join_list(lst, jname):
        bpy.ops.object.select_all(action='DESELECT')
        for o in lst:
            o.select_set(True)
        bpy.context.view_layer.objects.active = lst[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        if len(lst) > 1:
            bpy.ops.object.join()
        o = bpy.context.view_layer.objects.active
        o.name = jname
        return o

    fl_claws_obj = join_list(fl_claws, "brachio_nails_FL")
    fr_claws_obj = join_list(fr_claws, "brachio_nails_FR")
    bl_claws_obj = join_list(bl_claws, "brachio_nails_BL")
    br_claws_obj = join_list(br_claws, "brachio_nails_BR")
    eyes_obj = join_list(eyes, "brachio_eyes")

    all_meshes = [body_obj, fl_claws_obj, fr_claws_obj, bl_claws_obj, br_claws_obj, eyes_obj]
    min_z = compute_min_z([body_obj, fl_claws_obj, fr_claws_obj, bl_claws_obj, br_claws_obj])

    bone_defs = [
        ("body", (0, 0.2, base_y), (0, -2.0, base_y + 1.25), None),
        ("tail", (0, 2.2, base_y - 0.40), (0, 6.2, base_y - 1.15), "body"),
        ("tail_mid", (0, 6.2, base_y - 1.15), (0, 11.1, base_y - 2.25), "tail"),
        ("neck", (0, -1.85, base_y + 1.18), (0, -3.75, base_y + 5.05), "body"),
        ("neck_mid", (0, -3.75, base_y + 5.05), head_base, "neck"),
        ("head", head_base, head_base + Vector((0, -1.4, 0.0)), "neck_mid"),
        ("front_thigh_L", fl_j["hip"], fl_j["knee"], "body"),
        ("front_shin_L", fl_j["knee"], fl_j["foot"], "front_thigh_L"),
        ("front_foot_L", fl_j["foot"], fl_j["foot"] + Vector((0, -0.8, 0)), "front_shin_L"),
        ("front_thigh_R", fr_j["hip"], fr_j["knee"], "body"),
        ("front_shin_R", fr_j["knee"], fr_j["foot"], "front_thigh_R"),
        ("front_foot_R", fr_j["foot"], fr_j["foot"] + Vector((0, -0.8, 0)), "front_shin_R"),
        ("rear_thigh_L", bl_j["hip"], bl_j["knee"], "body"),
        ("rear_shin_L", bl_j["knee"], bl_j["foot"], "rear_thigh_L"),
        ("rear_foot_L", bl_j["foot"], bl_j["foot"] + Vector((0, -0.8, 0)), "rear_shin_L"),
        ("rear_thigh_R", br_j["hip"], br_j["knee"], "body"),
        ("rear_shin_R", br_j["knee"], br_j["foot"], "rear_thigh_R"),
        ("rear_foot_R", br_j["foot"], br_j["foot"] + Vector((0, -0.8, 0)), "rear_shin_R"),
    ]

    def quad_bias(bn, p, d):
        if bn.endswith("_L") and p.x < -0.1:
            return d + 4.5
        if bn.endswith("_R") and p.x > 0.1:
            return d + 4.5
        if bn.startswith("front_") and p.y > 0.2:
            return d + 4.0
        if bn.startswith("rear_") and p.y < -0.2:
            return d + 4.0
        if bn.startswith(("front_", "rear_")) and p.z > base_y + 0.55:
            return d + 3.5
        if bn.startswith("neck") and p.z < base_y + 0.5:
            return d + 4.5
        return d

    weighted = [
        {
            "obj": body_obj, "mode": "smooth", "sigma": 0.92, "bias_fn": quad_bias,
            "bones": [b[0] for b in bone_defs],
        },
        {"obj": eyes_obj, "mode": "rigid", "bone": "head"},
        {"obj": fl_claws_obj, "mode": "rigid", "bone": "front_foot_L"},
        {"obj": fr_claws_obj, "mode": "rigid", "bone": "front_foot_R"},
        {"obj": bl_claws_obj, "mode": "rigid", "bone": "rear_foot_L"},
        {"obj": br_claws_obj, "mode": "rigid", "bone": "rear_foot_R"},
    ]
    arm = build_armature_and_bind("brachiosaurus", bone_defs, weighted, ground_z_shift=min_z)
    export_species_glb("brachiosaurus", arm, all_meshes)


# ---------------------------------------------------------------------------
# Species 5: PARASAUROLOPHUS (Crested Duck-Billed Hadrosaur, ~7m long, ~3.5m tall)
# ---------------------------------------------------------------------------

def build_parasaurolophus():
    clear_scene()
    base_y = 2.08

    skin_mat = make_material("DinoSkin", roughness=0.82, metalness=0.02, use_vertex_color=True)
    crest_mat = make_material("DinoAccent", roughness=0.72, metalness=0.02, use_vertex_color=True)
    claw_mat = make_material("DinoHornClaw", base_hex="#c8baa0", roughness=0.48, metalness=0.03)
    sock_mat = make_material("DinoEyeSocket", base_hex="#181410", roughness=0.88)
    iris_mat = make_material("DinoEyeIris", base_hex="#2c2015", roughness=0.16)
    pupil_mat = make_material("DinoEyePupil", base_hex="#070707", roughness=0.08)

    skin_parts = []
    eyes = []

    skin_parts.append(
        make_organic_tube_obj(
            "para_torso",
            [(0, 1.18, base_y + 0.04), (0, 0.05, base_y + 0.30), (0, -1.18, base_y + 0.24)],
            lambda t: (0.50 + math.sin(t * math.pi) * 0.36, 0.60 + math.sin(t * math.pi) * 0.40),
            tubular_segs=16, radial_segs=13, mat=skin_mat,
        )
    )
    for s in (-1, 1):
        skin_parts.append(make_sphere_blob(f"para_hip_{s}", (s * 0.40, 0.24, base_y + 0.14), (0.36, 0.66, 0.50), segs=12, rings=9, mat=skin_mat))

    # Tall vertically-compressed swimming/balancing tail
    skin_parts.append(
        make_organic_tube_obj(
            "para_tail",
            [(0, 0.90, base_y + 0.04), (0, 2.85, base_y - 0.04), (0, 4.78, base_y - 0.16)],
            lambda t: (lerp(0.40, 0.055, t), lerp(0.58, 0.095, t)),
            tubular_segs=16, radial_segs=11, mat=skin_mat,
        )
    )

    skin_parts.append(
        make_organic_tube_obj(
            "para_neck",
            [(0, -0.82, base_y + 0.14), (0, -1.44, base_y + 0.78), (0, -1.88, base_y + 1.38)],
            lambda t: (lerp(0.44, 0.28, t), lerp(0.50, 0.32, t)),
            tubular_segs=14, radial_segs=12, mat=skin_mat,
        )
    )

    head_base = Vector((0.0, -1.92, base_y + 1.44))
    skin_parts.append(
        make_organic_tube_obj(
            "para_bill",
            [
                (0, head_base.y + 0.14, head_base.z),
                (0, head_base.y - 0.58, head_base.z - 0.04),
                (0, head_base.y - 1.18, head_base.z - 0.16),
            ],
            lambda t: (lerp(0.32, 0.25, t) + (0.24 * (t - 0.7) if t > 0.7 else 0.0), lerp(0.29, 0.11, t)),
            tubular_segs=12, radial_segs=11, mat=skin_mat,
        )
    )

    # Signature graceful hollow cranial crest sweeping far behind skull
    crest_obj = make_organic_tube_obj(
        "para_crest",
        [
            (0, head_base.y - 0.46, head_base.z + 0.16),
            (0, head_base.y + 0.18, head_base.z + 0.44),
            (0, head_base.y + 0.84, head_base.z + 0.72),
            (0, head_base.y + 1.44, head_base.z + 0.88),
        ],
        lambda t: (lerp(0.145, 0.060, t), lerp(0.21, 0.11, t)),
        tubular_segs=16, radial_segs=10, mat=crest_mat,
    )
    apply_box_uv(crest_obj, scale=0.65)
    bake_anatomical_vertex_colors(
        crest_obj,
        {"base": "#8f6b2e", "dark": "#33544e", "belly": "#c9963e", "accent": "#df9e38", "highlight": "#e4ba64"},
        pattern="para_stripes", ao_radius=0.5, ao_strength=0.30,
    )

    # Natural tucked forelimbs bent forward gently at elbow/wrist
    for s in (-1, 1):
        ax, ay, az = s * 0.44, -0.84, base_y - 0.12
        skin_parts.append(
            make_organic_tube_obj(
                f"para_arm_{s}",
                [(ax - s * 0.14, ay + 0.08, az + 0.16), (ax + s * 0.04, ay - 0.12, az - 0.18), (ax - s * 0.01, ay - 0.34, az - 0.32)],
                lambda t: (lerp(0.12, 0.065, t), lerp(0.13, 0.075, t)),
                tubular_segs=9, radial_segs=8, mat=skin_mat,
            )
        )

    leg_l_skin, leg_l_claws, joints_l = build_digitigrade_leg_parts(
        (0.38, 0.12, base_y - 0.08), 0.78, 0.44, 0.35, 0.76, -0.50, 0.21, 0.46, 0.20, 0.13,
        (0.52, 0.155, 0.64), 1, skin_mat, claw_mat, "para_leg_L",
    )
    leg_r_skin, leg_r_claws, joints_r = build_digitigrade_leg_parts(
        (-0.38, 0.12, base_y - 0.08), 0.78, 0.44, 0.35, 0.76, -0.50, 0.21, 0.46, 0.20, 0.13,
        (0.52, 0.155, 0.64), -1, skin_mat, claw_mat, "para_leg_R",
    )
    skin_parts.extend(leg_l_skin + leg_r_skin)

    body_obj = join_and_remesh_organic(skin_parts, "para_body", voxel_size=0.056, target_tris=5800, smooth_iters=7, mat=skin_mat)
    apply_box_uv(body_obj, scale=0.42)
    bake_anatomical_vertex_colors(
        body_obj,
        {"base": "#3f6e67", "dark": "#1a3330", "belly": "#adb89a", "accent": "#df9e38", "highlight": "#c6d2b6"},
        pattern="para_stripes", ao_radius=0.85, ao_strength=0.42,
    )

    for s in (-1, 1):
        eyes.extend(
            make_eye_assembly(
                f"para_eye_{s}", (s * 0.27, head_base.y - 0.26, head_base.z + 0.12),
                0.072, "#2c2015", sock_mat, iris_mat, pupil_mat,
                yaw_angle=s * math.radians(74), slit=False,
            )
        )

    def join_list(lst, jname):
        bpy.ops.object.select_all(action='DESELECT')
        for o in lst:
            o.select_set(True)
        bpy.context.view_layer.objects.active = lst[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        if len(lst) > 1:
            bpy.ops.object.join()
        o = bpy.context.view_layer.objects.active
        o.name = jname
        return o

    foot_l_claws_obj = join_list(leg_l_claws, "para_claws_L")
    foot_r_claws_obj = join_list(leg_r_claws, "para_claws_R")
    eyes_obj = join_list(eyes, "para_eyes")

    all_meshes = [body_obj, crest_obj, foot_l_claws_obj, foot_r_claws_obj, eyes_obj]
    min_z = compute_min_z([body_obj, foot_l_claws_obj, foot_r_claws_obj])

    bone_defs = [
        ("body", (0, 0.12, base_y), (0, -1.0, base_y + 0.22), None),
        ("tail", (0, 1.04, base_y + 0.04), (0, 2.85, base_y - 0.04), "body"),
        ("tail_mid", (0, 2.85, base_y - 0.04), (0, 4.78, base_y - 0.16), "tail"),
        ("neck", (0, -1.02, base_y + 0.22), head_base, "body"),
        ("head", head_base, head_base + Vector((0, -1.12, -0.1)), "neck"),
        ("thigh_L", joints_l["hip"], joints_l["knee"], "body"),
        ("shin_L", joints_l["knee"], joints_l["ankle"], "thigh_L"),
        ("ankle_L", joints_l["ankle"], joints_l["foot"], "shin_L"),
        ("foot_L", joints_l["foot"], joints_l["foot"] + Vector((0, -0.45, 0)), "ankle_L"),
        ("thigh_R", joints_r["hip"], joints_r["knee"], "body"),
        ("shin_R", joints_r["knee"], joints_r["ankle"], "thigh_R"),
        ("ankle_R", joints_r["ankle"], joints_r["foot"], "shin_R"),
        ("foot_R", joints_r["foot"], joints_r["foot"] + Vector((0, -0.45, 0)), "ankle_R"),
    ]

    def biped_bias(bn, p, d):
        if bn.endswith("_L") and p.x < -0.04:
            return d + 2.8
        if bn.endswith("_R") and p.x > 0.04:
            return d + 2.8
        if bn.startswith(("thigh_", "shin_", "ankle_", "foot_")) and p.z > base_y + 0.20:
            return d + 1.8
        return d

    weighted = [
        {
            "obj": body_obj, "mode": "smooth", "sigma": 0.40, "bias_fn": biped_bias,
            "bones": [b[0] for b in bone_defs],
        },
        {"obj": crest_obj, "mode": "rigid", "bone": "head"},
        {"obj": eyes_obj, "mode": "rigid", "bone": "head"},
        {"obj": foot_l_claws_obj, "mode": "rigid", "bone": "foot_L"},
        {"obj": foot_r_claws_obj, "mode": "rigid", "bone": "foot_R"},
    ]
    arm = build_armature_and_bind("parasaurolophus", bone_defs, weighted, ground_z_shift=min_z)
    export_species_glb("parasaurolophus", arm, all_meshes)


def main():
    builders = [
        ("trex", build_trex),
        ("velociraptor", build_velociraptor),
        ("triceratops", build_triceratops),
        ("brachiosaurus", build_brachiosaurus),
        ("parasaurolophus", build_parasaurolophus),
    ]
    for species, fn in builders:
        print(f"=== Sculpting {species} in Blender 4.5.18 LTS ===")
        fn()
    print("=== ALL 5 DINOSAUR GLB MODELS BUILT SUCCESSFULLY ===")


if __name__ == "__main__":
    main()
