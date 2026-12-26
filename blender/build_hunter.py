"""
Primal Valley — Blender 4.5 Headless Prehistoric Hunter Sculpting & Rigging Pipeline.

Builds the player hunter protagonist (~1.82m tall) matching the sculpted quality
of the 5 Blender dinosaurs:
  - Cohesive voxel-remeshed anatomy (booted legs, laced tunic, sculpted arms, neck, head)
  - Layered shoulder fur pelt mantle, tattered terracotta cape/scarf, leather cross-harness
  - Quiver with 3 bone-tipped javelins across the back & glowing amber belt charm
  - Windswept dark hair with bone headband and twin ochre-crimson feathers
  - Articulated bone-tipped hunting spear with leather grip wraps & cloth tassel
  - Named humanoid armature grounded at exact z = 0.000, exported as glTF 2.0 (.glb)

Coordinate convention:
  - Built in Blender space: +Z UP, -Y FORWARD, +X LEFT
  - Exported with export_yup=True -> Three.js: +Y UP, +Z FORWARD, +X LEFT

Run:
  LD_LIBRARY_PATH=/tmp/blender_libs/usr/lib/x86_64-linux-gnu \
    /tmp/blender_dl/blender-4.5.18-linux-x64/blender -b --factory-startup \
    -P blender/build_hunter.py
"""

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix, bvhtree


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb_to_linear(c):
    c = max(0.0, min(1.0, c))
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    h = h.lstrip("#")
    return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)


def clamp01(v):
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def lerp(a, b, t):
    return a + (b - a) * t


def lerp_rgb(c1, c2, t):
    t = clamp01(t)
    return (lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t))


def smoothstep(e0, e1, x):
    t = clamp01((x - e0) / max(1e-6, e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def noise3(x, y, z):
    n = (
        math.sin(x * 7.3 + y * 4.1 + z * 5.7) * 0.45
        + math.sin(x * 13.7 - z * 11.1 + y * 8.3) * 0.30
        + math.cos(y * 17.5 + x * 9.2 - z * 14.3) * 0.25
    )
    return n * 0.5 + 0.5


def link_obj(obj):
    bpy.context.collection.objects.link(obj)
    return obj


def set_smooth(mesh):
    n = len(mesh.polygons)
    if n > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * n)
    mesh.update()


def make_mat(name, hex_col, roughness=0.80, metalness=0.02, use_vcol=False, em_hex=None, em_str=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metalness
    if use_vcol:
        vc = nt.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Col"
        nt.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        r, g, b = hex_rgb(hex_col)
        bsdf.inputs["Base Color"].default_value = (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), 1.0)
    if em_hex and em_str > 0.0 and "Emission Color" in bsdf.inputs:
        er, eg, eb = hex_rgb(em_hex)
        bsdf.inputs["Emission Color"].default_value = (srgb_to_linear(er), srgb_to_linear(eg), srgb_to_linear(eb), 1.0)
        bsdf.inputs["Emission Strength"].default_value = em_str
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def eval_cr(pts, t):
    n = len(pts)
    if n == 1:
        return pts[0].copy()
    t = clamp01(t)
    s = t * (n - 1)
    idx = min(int(s), n - 2)
    u = s - idx
    p0 = pts[max(0, idx - 1)]
    p1 = pts[idx]
    p2 = pts[idx + 1]
    p3 = pts[min(n - 1, idx + 2)]
    u2, u3 = u * u, u * u * u
    return 0.5 * (
        2.0 * p1
        + (-p0 + p2) * u
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
    )


def eval_tan(pts, t):
    e = 0.005
    d = eval_cr(pts, min(1.0, t + e)) - eval_cr(pts, max(0.0, t - e))
    return d.normalized() if d.length > 1e-6 else Vector((0, 0, 1))


def make_tube(name, points, radii_fn, t_segs=14, r_segs=12, mat=None, cap=True):
    pts = [Vector(p) for p in points]
    bm = bmesh.new()
    rings = []
    rx_ref = Vector((1, 0, 0))
    rz_ref = Vector((0, 1, 0))

    for i in range(t_segs + 1):
        t = i / t_segs
        p = eval_cr(pts, t)
        tan = eval_tan(pts, t)
        ref = rx_ref if abs(tan.dot(rx_ref)) < 0.90 else rz_ref
        fwd = ref.cross(tan).normalized()
        right = tan.cross(fwd).normalized()
        rx, ry = radii_fn(t)
        ring = []
        for j in range(r_segs):
            a = (j / r_segs) * math.tau
            ring.append(bm.verts.new(p + right * (math.cos(a) * rx) + fwd * (math.sin(a) * ry)))
        rings.append(ring)

    for i in range(t_segs):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(r_segs):
            jn = (j + 1) % r_segs
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))

    if cap:
        p0, t0 = eval_cr(pts, 0.0), eval_tan(pts, 0.0)
        rx0, ry0 = radii_fn(0.0)
        v0 = bm.verts.new(p0 - t0 * min(rx0, ry0) * 0.45)
        for j in range(r_segs):
            bm.faces.new((rings[0][(j + 1) % r_segs], rings[0][j], v0))

        p1, t1 = eval_cr(pts, 1.0), eval_tan(pts, 1.0)
        rx1, ry1 = radii_fn(1.0)
        v1 = bm.verts.new(p1 + t1 * min(rx1, ry1) * 0.45)
        for j in range(r_segs):
            bm.faces.new((rings[-1][j], rings[-1][(j + 1) % r_segs], v1))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    if mat:
        obj.data.materials.append(mat)
    return link_obj(obj)


def make_blob(name, center, radii, segs=14, rings=10, rot=(0, 0, 0), mat=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector(radii), verts=bm.verts)
    if any(abs(a) > 1e-5 for a in rot):
        bmesh.ops.rotate(bm, matrix=Matrix.Euler(rot, 'XYZ'), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    if mat:
        obj.data.materials.append(mat)
    return link_obj(obj)


def make_sheet_cape(name, width_top, width_bot, length, mat):
    """Sculpted curved double-thickness woven cape hanging off the hunter's shoulders (+Y back)."""
    bm = bmesh.new()
    nu, nv = 10, 14
    front_grid = []
    back_grid = []
    thickness = 0.016

    for iv in range(nv + 1):
        v = iv / nv
        w = lerp(width_top, width_bot, v ** 0.85)
        z = 1.44 - v * length
        # Drape back gently with natural soft cloth waves
        base_y = 0.145 + v * 0.16 + math.sin(v * math.pi) * 0.035
        frow, brow = [], []
        for iu in range(nu + 1):
            u = (iu / nu) * 2.0 - 1.0
            x = u * w * 0.5
            pleat = math.sin(u * math.pi * 2.5) * 0.022 * v
            arch = (1.0 - u * u) * 0.055 * (1.0 - v * 0.55)
            # Weathered jagged hem notch at bottom edge
            hem_drop = 0.0 if v < 0.88 else (math.sin(u * 9.0) * 0.035 - abs(u) * 0.04) * ((v - 0.88) / 0.12)
            pz = z + hem_drop
            py = base_y + arch + pleat
            frow.append(bm.verts.new(Vector((x, py - thickness * 0.5, pz))))
            brow.append(bm.verts.new(Vector((x, py + thickness * 0.5, pz))))
        front_grid.append(frow)
        back_grid.append(brow)

    for iv in range(nv):
        for iu in range(nu):
            bm.faces.new((front_grid[iv][iu], front_grid[iv][iu + 1], front_grid[iv + 1][iu + 1], front_grid[iv + 1][iu]))
            bm.faces.new((back_grid[iv][iu], back_grid[iv + 1][iu], back_grid[iv + 1][iu + 1], back_grid[iv][iu + 1]))

    for iu in range(nu):
        bm.faces.new((front_grid[nv][iu], front_grid[nv][iu + 1], back_grid[nv][iu + 1], back_grid[nv][iu]))
        bm.faces.new((back_grid[0][iu], back_grid[0][iu + 1], front_grid[0][iu + 1], front_grid[0][iu]))
    for iv in range(nv):
        bm.faces.new((front_grid[iv][0], front_grid[iv + 1][0], back_grid[iv + 1][0], back_grid[iv][0]))
        bm.faces.new((back_grid[iv][nu], back_grid[iv + 1][nu], front_grid[iv + 1][nu], front_grid[iv][nu]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    return link_obj(obj)


def make_feather(name, origin, dir_vec, length, width, mat):
    bm = bmesh.new()
    segs = 8
    d = Vector(dir_vec).normalized()
    side = d.cross(Vector((0, 1, 0)))
    if side.length < 0.1:
        side = d.cross(Vector((1, 0, 0)))
    side.normalize()
    norm = side.cross(d).normalized()
    rows = []
    for i in range(segs + 1):
        t = i / segs
        w = width * math.sin(max(0.0, t) * math.pi * 0.92 + 0.08) * (1.0 - t * 0.35)
        curve = norm * (t * t * length * 0.24)
        c = Vector(origin) + d * (t * length) + curve
        rows.append((bm.verts.new(c - side * w), bm.verts.new(c + side * w)))
    for i in range(segs):
        bm.faces.new((rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    return link_obj(obj)


def join_list(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(objs) > 1:
        bpy.ops.object.join()
    res = bpy.context.view_layer.objects.active
    res.name = name
    return res


def join_and_remesh(parts, name, voxel_size, target_tris, smooth_iters, mat):
    obj = join_list(parts, name)
    rem = obj.modifiers.new("VoxelRemesh", 'REMESH')
    rem.mode = 'VOXEL'
    rem.voxel_size = voxel_size
    rem.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=rem.name)

    sm = obj.modifiers.new("Smooth", 'SMOOTH')
    sm.factor = 0.50
    sm.iterations = smooth_iters
    bpy.ops.object.modifier_apply(modifier=sm.name)

    cur_tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)
    if cur_tris > target_tris:
        dec = obj.modifiers.new("Decimate", 'DECIMATE')
        dec.decimate_type = 'COLLAPSE'
        dec.ratio = clamp01(target_tris / float(cur_tris))
        bpy.ops.object.modifier_apply(modifier=dec.name)

    set_smooth(obj.data)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return obj


def apply_box_uv(obj, scale=1.5):
    mesh = obj.data
    uv = mesh.uv_layers.new(name="UVMap") if not mesh.uv_layers else mesh.uv_layers.active
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            v = mesh.vertices[mesh.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv.data[li].uv = (v.x * scale, v.y * scale)
            elif ax >= ay and ax >= az:
                uv.data[li].uv = (v.y * scale, v.z * scale)
            else:
                uv.data[li].uv = (v.x * scale, v.z * scale)


def bake_ao_and_color(obj, color_fn, ao_radius=0.38, ao_strength=0.45):
    mesh = obj.data
    while len(mesh.color_attributes) > 0:
        mesh.color_attributes.remove(mesh.color_attributes[0])
    cattr = mesh.color_attributes.new(name="Col", type='FLOAT_COLOR', domain='POINT')

    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    bvh = bvhtree.BVHTree.FromBMesh(bm)

    ao_dirs = []
    n_rays = 12
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(n_rays):
        z = (i + 0.5) / n_rays
        r = math.sqrt(max(0.0, 1.0 - z * z))
        th = i * golden
        ao_dirs.append(Vector((math.cos(th) * r, math.sin(th) * r, z)))

    for v in bm.verts:
        p = v.co
        n = v.normal.normalized() if v.normal.length > 1e-6 else Vector((0, 0, 1))
        col = color_fn(p, n)

        t = Vector((1, 0, 0)) if abs(n.x) < 0.8 else Vector((0, 1, 0))
        b = n.cross(t).normalized()
        t = b.cross(n).normalized()
        hits = 0.0
        origin = p + n * (ao_radius * 0.04)
        for d in ao_dirs:
            wd = (t * d.x + b * d.y + n * d.z).normalized()
            loc, _, _, dist = bvh.ray_cast(origin, wd, ao_radius)
            if loc is not None:
                hits += 1.0 - clamp01(dist / ao_radius)
        ao = max(0.42, min(1.0, 1.0 - (hits / n_rays) * ao_strength))
        cattr.data[v.index].color = (
            srgb_to_linear(col[0] * ao),
            srgb_to_linear(col[1] * ao),
            srgb_to_linear(col[2] * ao),
            1.0,
        )
    bm.free()


def pt_seg_dist(p, a, b):
    ab = b - a
    l2 = ab.length_squared
    if l2 < 1e-8:
        return (p - a).length
    t = clamp01((p - a).dot(ab) / l2)
    return (p - (a + ab * t)).length


def build_hunter():
    clear_scene()

    # Materials
    body_mat = make_mat("HunterBody", "#ffffff", roughness=0.78, metalness=0.02, use_vcol=True)
    leather_mat = make_mat("HunterLeather", "#4b321d", roughness=0.68, metalness=0.04)
    pelt_mat = make_mat("HunterPelt", "#6a5a46", roughness=0.95, metalness=0.0, use_vcol=True)
    cape_mat = make_mat("HunterCape", "#9c3020", roughness=0.86, metalness=0.0, use_vcol=True)
    hair_mat = make_mat("HunterHair", "#1f1610", roughness=0.80, metalness=0.0)
    bone_mat = make_mat("HunterBone", "#ece2c8", roughness=0.34, metalness=0.05)
    amber_mat = make_mat("HunterAmber", "#f5a028", roughness=0.18, metalness=0.15, em_hex="#cf6910", em_str=0.85)
    wood_mat = make_mat("HunterWood", "#543720", roughness=0.76, metalness=0.0)
    feather_mat = make_mat("HunterFeather", "#e6b85c", roughness=0.78, metalness=0.0)
    eye_mat = make_mat("HunterEye", "#181310", roughness=0.12, metalness=0.05)

    # 1. Unified sculpted humanoid body (torso, flared tunic skirt, shoulders, muscular arms, legs, boots, head)
    body_parts = [
        # Torso & broad athletic chest
        make_tube(
            "torso",
            [(0, 0.0, 0.86), (0, -0.01, 1.08), (0, 0.01, 1.32), (0, 0.02, 1.46)],
            lambda t: (lerp(0.165, 0.215, math.sin(t * math.pi * 0.65)) * (1.0 - max(0, t - 0.82) * 1.4),
                       lerp(0.115, 0.138, math.sin(t * math.pi * 0.68))),
            t_segs=14, r_segs=14, mat=body_mat,
        ),
        # Flared layered hide tunic skirt over hips/thighs
        make_tube(
            "skirt",
            [(0, 0.0, 0.68), (0, 0.0, 0.82), (0, 0.0, 0.96)],
            lambda t: (lerp(0.245, 0.175, t), lerp(0.195, 0.125, t)),
            t_segs=8, r_segs=14, mat=body_mat,
        ),
        # Neck & sculpted heroic head
        make_tube(
            "neck",
            [(0, 0.01, 1.40), (0, 0.0, 1.50), (0, -0.01, 1.56)],
            lambda t: (lerp(0.088, 0.068, t), lerp(0.082, 0.066, t)),
            t_segs=6, r_segs=12, mat=body_mat,
        ),
        make_blob("head", (0, -0.01, 1.66), (0.112, 0.122, 0.134), segs=16, rings=12, mat=body_mat),
        make_blob("jaw", (0, -0.055, 1.585), (0.078, 0.072, 0.058), segs=12, rings=8, mat=body_mat),
        make_blob("nose", (0, -0.13, 1.65), (0.018, 0.028, 0.026), segs=8, rings=6, mat=body_mat),
        make_blob("brow", (0, -0.105, 1.695), (0.072, 0.026, 0.020), segs=10, rings=6, mat=body_mat),
    ]

    # Left & Right arms (slightly angled outward in natural ready A-pose)
    for s in (-1, 1):
        side = "L" if s == 1 else "R"
        body_parts.append(
            make_blob(f"deltoid_{side}", (s * 0.22, 0.01, 1.40), (0.078, 0.074, 0.076), segs=12, rings=8, mat=body_mat)
        )
        body_parts.append(
            make_tube(
                f"arm_{side}",
                [(s * 0.21, 0.01, 1.39), (s * 0.285, 0.01, 1.18), (s * 0.325, -0.05, 0.96)],
                lambda t: (lerp(0.062, 0.044, t), lerp(0.060, 0.043, t)),
                t_segs=10, r_segs=10, mat=body_mat,
            )
        )
        # Sculpted clenched hand / fist
        body_parts.append(
            make_blob(f"hand_{side}", (s * 0.33, -0.065, 0.915), (0.044, 0.048, 0.052), segs=10, rings=8, mat=body_mat)
        )
        # Legs + sturdy fur-cuffed boots grounded flat at z = 0.00
        body_parts.append(
            make_tube(
                f"leg_{side}",
                [(s * 0.115, 0.0, 0.88), (s * 0.125, -0.015, 0.50), (s * 0.128, 0.015, 0.09)],
                lambda t: (lerp(0.098, 0.066, t), lerp(0.096, 0.068, t)),
                t_segs=12, r_segs=12, mat=body_mat,
            )
        )
        # Boot foot sole (-Y forward)
        body_parts.append(
            make_tube(
                f"boot_{side}",
                [(s * 0.128, 0.045, 0.055), (s * 0.128, -0.06, 0.052), (s * 0.128, -0.165, 0.046)],
                lambda t: (lerp(0.068, 0.052, t), lerp(0.058, 0.042, t)),
                t_segs=6, r_segs=10, mat=body_mat,
            )
        )

    body_obj = join_and_remesh(body_parts, "hunter_body", voxel_size=0.016, target_tris=5200, smooth_iters=6, mat=body_mat)
    apply_box_uv(body_obj, scale=2.2)

    skin_c = hex_rgb("#c5936b")
    skin_dark = hex_rgb("#946442")
    tunic_c = hex_rgb("#3e4d33")
    tunic_dark = hex_rgb("#242f1c")
    boot_c = hex_rgb("#48311d")
    boot_trim = hex_rgb("#6e5334")
    bracer_c = hex_rgb("#523721")

    def hunter_body_color(p, n):
        ax = abs(p.x)
        nval = noise3(p.x, p.y, p.z)
        # Boots (below knee z=0.40)
        if p.z < 0.36:
            c = lerp_rgb(boot_c, boot_trim, smoothstep(0.28, 0.35, p.z) * 0.65 + (nval - 0.5) * 0.25)
            return c
        # Exposed lower thighs / knees slightly darker skin
        if p.z < 0.69 and ax < 0.22:
            return lerp_rgb(skin_c, skin_dark, 0.25 + (1.0 - smoothstep(0.36, 0.65, p.z)) * 0.2)
        # Hide tunic (skirt & torso)
        if p.z < 1.46 and ax < 0.215:
            c = lerp_rgb(tunic_dark, tunic_c, smoothstep(0.68, 1.32, p.z) * 0.8 + nval * 0.25)
            # Decorative ochre hem stitching near bottom of skirt
            hem = 1.0 - smoothstep(0.70, 0.76, p.z)
            c = lerp_rgb(c, hex_rgb("#a8834d"), hem * 0.48)
            return c
        # Arms: skin upper arm, leather hunting bracer on forearms
        if ax >= 0.215 and p.z < 1.42:
            if 0.96 < p.z < 1.15:
                return lerp_rgb(bracer_c, boot_trim, nval * 0.25)
            return lerp_rgb(skin_dark, skin_c, 0.65 + n.z * 0.25)
        # Neck & face skin
        return lerp_rgb(skin_dark, skin_c, 0.72 + n.z * 0.2 + (0.08 if p.y < -0.04 else 0.0))

    bake_ao_and_color(body_obj, hunter_body_color, ao_radius=0.32, ao_strength=0.42)

    # 2. Rugged Shoulder Fur Pelt Mantle (gives iconic prehistoric silhouette!)
    pelt_parts = [
        make_tube(
            "pelt_collar",
            [(-0.24, 0.04, 1.36), (-0.17, 0.09, 1.46), (0, 0.11, 1.48), (0.17, 0.09, 1.46), (0.24, 0.04, 1.36)],
            lambda t: (0.085 + math.sin(t * math.pi) * 0.028, 0.068 + math.sin(t * math.pi) * 0.022),
            t_segs=14, r_segs=10, mat=pelt_mat,
        ),
        make_tube(
            "pelt_front_L",
            [(0.19, 0.02, 1.40), (0.15, -0.08, 1.38), (0.09, -0.115, 1.34)],
            lambda t: (lerp(0.068, 0.042, t), lerp(0.052, 0.036, t)),
            t_segs=8, r_segs=8, mat=pelt_mat,
        ),
        make_tube(
            "pelt_front_R",
            [(-0.19, 0.02, 1.40), (-0.15, -0.08, 1.38), (-0.09, -0.115, 1.34)],
            lambda t: (lerp(0.068, 0.042, t), lerp(0.052, 0.036, t)),
            t_segs=8, r_segs=8, mat=pelt_mat,
        ),
        make_blob("pelt_back", (0, 0.135, 1.39), (0.23, 0.075, 0.11), segs=12, rings=8, mat=pelt_mat),
    ]
    pelt_obj = join_and_remesh(pelt_parts, "hunter_pelt", voxel_size=0.015, target_tris=1200, smooth_iters=3, mat=pelt_mat)
    # Add sculpted fur tuft roughness via vertex colors
    def pelt_color(p, n):
        f = noise3(p.x * 3.5, p.y * 3.5, p.z * 3.5)
        return lerp_rgb(hex_rgb("#3e3326"), hex_rgb("#9a8569"), f * 0.72 + max(0.0, n.z) * 0.35)
    bake_ao_and_color(pelt_obj, pelt_color, ao_radius=0.22, ao_strength=0.45)

    # 3. Flowing Terracotta Woven Cape / Scarf
    cape_obj = make_sheet_cape("hunter_cape", 0.38, 0.56, 0.86, cape_mat)
    def cape_color(p, n):
        t = clamp01((1.44 - p.z) / 0.86)
        w = noise3(p.x * 2.5, p.y * 2.5, p.z * 2.5)
        c = lerp_rgb(hex_rgb("#9e3322"), hex_rgb("#681d13"), t * 0.65 + (w - 0.5) * 0.22)
        # Pale tribal border band near lower hem
        stripe = math.exp(-((t - 0.82) / 0.045) ** 2)
        return lerp_rgb(c, hex_rgb("#e0c286"), stripe * 0.72)
    bake_ao_and_color(cape_obj, cape_color, ao_radius=0.22, ao_strength=0.35)

    # 4. Leather Belt, Chest Cross-Strap & Glowing Amber Charm
    belt_parts = [
        make_tube(
            "belt",
            [(-0.18, -0.02, 0.96), (-0.12, -0.125, 0.96), (0.0, -0.145, 0.955), (0.12, -0.125, 0.96),
             (0.18, -0.02, 0.96), (0.13, 0.125, 0.96), (0.0, 0.145, 0.96), (-0.13, 0.125, 0.96), (-0.18, -0.02, 0.96)],
            lambda t: (0.036, 0.024),
            t_segs=20, r_segs=8, mat=leather_mat, cap=False,
        ),
        # Diagonal chest harness strap
        make_tube(
            "strap_front",
            [(0.14, 0.04, 1.40), (0.09, -0.135, 1.24), (-0.02, -0.148, 1.12), (-0.15, -0.095, 0.98)],
            lambda t: (0.024, 0.015),
            t_segs=10, r_segs=6, mat=leather_mat,
        ),
        make_tube(
            "strap_back",
            [(0.14, 0.04, 1.40), (0.07, 0.145, 1.24), (-0.05, 0.152, 1.10), (-0.15, 0.105, 0.98)],
            lambda t: (0.024, 0.015),
            t_segs=10, r_segs=6, mat=leather_mat,
        ),
        # Side leather pouch
        make_blob("pouch", (-0.19, -0.02, 0.89), (0.055, 0.072, 0.072), segs=10, rings=8, mat=leather_mat),
    ]
    leather_obj = join_list(belt_parts, "hunter_leather")

    amber_obj = make_blob("hunter_amber", (0.15, -0.145, 0.955), (0.038, 0.032, 0.046), segs=8, rings=6, mat=amber_mat)

    # 5. Back Quiver + 3 Bone-Tipped Javelin Shafts (mounted cleanly across cape/back)
    quiver_parts = [
        make_tube(
            "quiver_body",
            [(-0.08, 0.195, 0.98), (0.04, 0.215, 1.22), (0.13, 0.22, 1.44)],
            lambda t: (lerp(0.055, 0.068, t), lerp(0.050, 0.060, t)),
            t_segs=8, r_segs=10, mat=wood_mat,
        ),
    ]
    bone_javelins = []
    for idx, (ox, oz) in enumerate([(-0.025, 0.02), (0.022, 0.04), (0.0, -0.02)]):
        p0 = Vector((0.10 + ox, 0.22 + oz, 1.38))
        p1 = Vector((0.20 + ox * 1.4, 0.24 + oz, 1.68 + idx * 0.025))
        quiver_parts.append(make_tube(f"jav_shaft_{idx}", [p0, p1], lambda t: (0.011, 0.011), t_segs=4, r_segs=6, mat=wood_mat))
        bone_javelins.append(
            make_tube(
                f"jav_tip_{idx}",
                [p1, p1 + (p1 - p0).normalized() * 0.13],
                lambda t: (lerp(0.024, 0.004, t), lerp(0.011, 0.003, t)),
                t_segs=4, r_segs=6, mat=bone_mat,
            )
        )
    quiver_obj = join_list(quiver_parts, "hunter_quiver")

    # 6. Hair, Bone Headband, Eyes, Clasp & Feathers
    hair_parts = [
        make_blob("hair_cap", (0, 0.015, 1.695), (0.118, 0.128, 0.112), segs=14, rings=10, mat=hair_mat),
        make_tube(
            "hair_tail",
            [(0, 0.115, 1.66), (0, 0.185, 1.59), (0, 0.215, 1.48)],
            lambda t: (lerp(0.048, 0.018, t), lerp(0.042, 0.016, t)),
            t_segs=8, r_segs=8, mat=hair_mat,
        ),
    ]
    hair_obj = join_list(hair_parts, "hunter_hair")

    eye_parts = [
        make_blob("eye_L", (0.042, -0.112, 1.662), (0.015, 0.012, 0.014), segs=8, rings=6, mat=eye_mat),
        make_blob("eye_R", (-0.042, -0.112, 1.662), (0.015, 0.012, 0.014), segs=8, rings=6, mat=eye_mat),
    ]
    eyes_obj = join_list(eye_parts, "hunter_eyes")

    # Crimson headband + bone beads + shoulder tusk clasp
    band_obj = make_tube(
        "hunter_headband",
        [(-0.112, 0.0, 1.692), (-0.075, -0.102, 1.698), (0.0, -0.122, 1.70), (0.075, -0.102, 1.698),
         (0.112, 0.0, 1.692), (0.078, 0.108, 1.688), (0.0, 0.124, 1.685), (-0.078, 0.108, 1.688), (-0.112, 0.0, 1.692)],
        lambda t: (0.016, 0.014),
        t_segs=18, r_segs=6, mat=cape_mat, cap=False,
    )
    def band_col(p, n):
        return hex_rgb("#9e3020")
    bake_ao_and_color(band_obj, band_col, ao_radius=0.1, ao_strength=0.2)

    feather_parts = [
        make_feather("feather_1", (-0.105, 0.04, 1.70), (-0.38, 0.52, 0.72), 0.24, 0.028, feather_mat),
        make_feather("feather_2", (-0.105, 0.06, 1.695), (-0.44, 0.65, 0.48), 0.19, 0.024, feather_mat),
    ]
    feathers_obj = join_list(feather_parts, "hunter_feathers")

    # 7. Bone-Tipped Hunting Spear held in Right Hand (x=-0.33, y=-0.065, z=0.915)
    # Aligned straight forward (-Y) along the hand grip for clean combat swings!
    hand_r = Vector((-0.33, -0.065, 0.915))
    spear_shaft_obj = make_tube(
        "hunter_spear_shaft",
        [hand_r + Vector((0, 0.68, 0.0)), hand_r + Vector((0, 0.0, 0.0)), hand_r + Vector((0, -1.25, 0.0))],
        lambda t: (lerp(0.022, 0.019, t), lerp(0.022, 0.019, t)),
        t_segs=10, r_segs=8, mat=wood_mat,
    )
    spear_wrap = make_tube(
        "spear_wrap",
        [hand_r + Vector((0, -1.14, 0)), hand_r + Vector((0, -1.28, 0))],
        lambda t: (0.028, 0.028),
        t_segs=4, r_segs=8, mat=leather_mat,
    )
    spear_tassel = make_feather("spear_tassel", hand_r + Vector((0, -1.15, -0.02)), (0.0, 0.18, -0.95), 0.20, 0.032, cape_mat)
    bake_ao_and_color(spear_tassel, band_col, ao_radius=0.1, ao_strength=0.2)

    spear_tip = make_tube(
        "spear_tip",
        [hand_r + Vector((0, -1.26, 0)), hand_r + Vector((0, -1.44, 0)), hand_r + Vector((0, -1.66, 0))],
        lambda t: (lerp(0.048, 0.004, t ** 0.85), lerp(0.018, 0.003, t)),
        t_segs=6, r_segs=8, mat=bone_mat,
    )
    shoulder_clasp = make_blob("shoulder_clasp", (0.0, -0.125, 1.375), (0.042, 0.022, 0.026), segs=8, rings=6, mat=bone_mat)
    head_beads = [
        make_blob(f"bead_{i}", (s * 0.055, -0.115, 1.70), (0.012, 0.010, 0.012), segs=6, rings=5, mat=bone_mat)
        for i, s in enumerate([-1, 0, 1])
    ]
    chest_bones_obj = join_list([shoulder_clasp] + head_beads + bone_javelins, "hunter_chest_bones")
    spear_wrap_obj = join_list([spear_shaft_obj, spear_wrap], "hunter_spear_wood")
    spear_tip_obj = spear_tip

    # Exact grounding shift so lowest boot vertex rests at z = 0.000
    min_z = min((body_obj.matrix_world @ v.co).z for v in body_obj.data.vertices)
    shift = Vector((0, 0, -min_z))

    # Build humanoid armature (clean bone hierarchy, zero roll)
    bone_defs = [
        ("hips", (0, 0, 0.90), (0, 0, 1.08), None),
        ("spine", (0, 0, 1.08), (0, 0, 1.28), "hips"),
        ("chest", (0, 0, 1.28), (0, 0, 1.48), "spine"),
        ("neck", (0, 0, 1.48), (0, 0, 1.56), "chest"),
        ("head", (0, 0, 1.56), (0, 0, 1.78), "neck"),
        ("cape", (0, 0.145, 1.43), (0, 0.22, 1.00), "chest"),
        ("cape_tip", (0, 0.22, 1.00), (0, 0.30, 0.58), "cape"),
        ("arm_L", (0.21, 0.01, 1.39), (0.285, 0.01, 1.18), "chest"),
        ("forearm_L", (0.285, 0.01, 1.18), (0.33, -0.065, 0.915), "arm_L"),
        ("arm_R", (-0.21, 0.01, 1.39), (-0.285, 0.01, 1.18), "chest"),
        ("forearm_R", (-0.285, 0.01, 1.18), (-0.33, -0.065, 0.915), "arm_R"),
        ("spear", (-0.33, -0.065, 0.915), (-0.33, -1.25, 0.915), "forearm_R"),
        ("thigh_L", (0.115, 0, 0.88), (0.125, -0.015, 0.50), "hips"),
        ("shin_L", (0.125, -0.015, 0.50), (0.128, 0.015, 0.09), "thigh_L"),
        ("foot_L", (0.128, 0.015, 0.09), (0.128, -0.16, 0.05), "shin_L"),
        ("thigh_R", (-0.115, 0, 0.88), (-0.125, -0.015, 0.50), "hips"),
        ("shin_R", (-0.125, -0.015, 0.50), (-0.128, 0.015, 0.09), "thigh_R"),
        ("foot_R", (-0.128, 0.015, 0.09), (-0.128, -0.16, 0.05), "shin_R"),
    ]

    arm_data = bpy.data.armatures.new("Hunter_ArmatureData")
    arm_obj = bpy.data.objects.new("Hunter_Armature", arm_data)
    link_obj(arm_obj)
    bpy.ops.object.select_all(action='DESELECT')
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')

    edit_bones = {}
    bone_segs = {}
    for bname, hd, tl, parent in bone_defs:
        eb = arm_data.edit_bones.new(bname)
        bh = Vector(hd) + shift
        bt = Vector(tl) + shift
        eb.head, eb.tail, eb.roll, eb.use_connect = bh, bt, 0.0, False
        if parent and parent in edit_bones:
            eb.parent = edit_bones[parent]
        edit_bones[bname] = eb
        bone_segs[bname] = (bh.copy(), bt.copy())
    bpy.ops.object.mode_set(mode='OBJECT')

    weighted = [
        {"obj": body_obj, "mode": "human_smooth", "sigma": 0.16},
        {"obj": pelt_obj, "mode": "rigid", "bone": "chest"},
        {"obj": leather_obj, "mode": "rigid", "bone": "hips"},
        {"obj": amber_obj, "mode": "rigid", "bone": "hips"},
        {"obj": quiver_obj, "mode": "rigid", "bone": "chest"},
        {"obj": chest_bones_obj, "mode": "rigid", "bone": "head"},
        {"obj": hair_obj, "mode": "rigid", "bone": "head"},
        {"obj": eyes_obj, "mode": "rigid", "bone": "head"},
        {"obj": band_obj, "mode": "rigid", "bone": "head"},
        {"obj": feathers_obj, "mode": "rigid", "bone": "head"},
        {"obj": cape_obj, "mode": "cape_smooth"},
        {"obj": spear_wrap_obj, "mode": "rigid", "bone": "spear"},
        {"obj": spear_tip_obj, "mode": "rigid", "bone": "spear"},
        {"obj": spear_tassel, "mode": "rigid", "bone": "spear"},
    ]

    # Ground chest_bones_obj properly? Wait: shoulder_clasp belongs to chest, javelins to chest, beads to head!
    # Keep chest/head items clean by re-weighting chest_bones_obj per vertex height!
    body_bone_names = [
        "hips", "spine", "chest", "neck", "head",
        "arm_L", "forearm_L", "arm_R", "forearm_R",
        "thigh_L", "shin_L", "foot_L", "thigh_R", "shin_R", "foot_R",
    ]

    all_objs = [g["obj"] for g in weighted]
    for obj in all_objs:
        obj.location.z -= min_z
        bpy.ops.object.select_all(action='DESELECT')
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    for g in weighted:
        obj = g["obj"]
        mesh = obj.data
        obj.vertex_groups.clear()
        mode = g["mode"]

        if mode == "rigid":
            if obj is chest_bones_obj:
                vg_h = obj.vertex_groups.new(name="head")
                vg_c = obj.vertex_groups.new(name="chest")
                for v in mesh.vertices:
                    # Head beads sit above z=1.66 in shifted coords; javelins sit behind y>0.12; clasp sits below 1.48
                    if v.co.y < 0.0 and v.co.z > 1.56:
                        vg_h.add([v.index], 1.0, 'REPLACE')
                    else:
                        vg_c.add([v.index], 1.0, 'REPLACE')
            else:
                vg = obj.vertex_groups.new(name=g["bone"])
                idx = [v.index for v in mesh.vertices]
                if idx:
                    vg.add(idx, 1.0, 'REPLACE')
        elif mode == "cape_smooth":
            vg1 = obj.vertex_groups.new(name="cape")
            vg2 = obj.vertex_groups.new(name="cape_tip")
            for v in mesh.vertices:
                t = clamp01((1.44 + shift.z - v.co.z) / 0.86)
                w2 = smoothstep(0.32, 0.78, t)
                vg1.add([v.index], max(0.01, 1.0 - w2), 'REPLACE')
                if w2 > 0.01:
                    vg2.add([v.index], w2, 'REPLACE')
        else:
            sigma = g["sigma"]
            inv_2s2 = 1.0 / (2.0 * sigma * sigma)
            vgs = {bn: obj.vertex_groups.new(name=bn) for bn in body_bone_names}
            for v in mesh.vertices:
                p = v.co
                ws = []
                for bn in body_bone_names:
                    a, b = bone_segs[bn]
                    d = pt_seg_dist(p, a, b)
                    # Strong side bias so arms/legs NEVER pull across the opposite limb or skirt!
                    if bn.endswith("_L") and p.x < -0.02:
                        d += 0.65
                    if bn.endswith("_R") and p.x > 0.02:
                        d += 0.65
                    if bn.startswith(("arm_", "forearm_")) and abs(p.x) < 0.195 and p.z < 1.32:
                        d += 0.35
                    if bn.startswith(("thigh_", "shin_", "foot_")) and p.z > 0.94:
                        d += 0.45
                    if bn == "hips" and p.z < 0.72:
                        d += 0.25
                    ws.append((bn, math.exp(-d * d * inv_2s2)))
                ws.sort(key=lambda x: x[1], reverse=True)
                top = ws[:3]
                tot = sum(w for _, w in top)
                if tot < 1e-8:
                    vgs["hips"].add([v.index], 1.0, 'REPLACE')
                else:
                    for bn, w in top:
                        nw = w / tot
                        if nw > 0.02:
                            vgs[bn].add([v.index], nw, 'REPLACE')

        obj.parent = arm_obj
        mod = obj.modifiers.new("Armature", 'ARMATURE')
        mod.object = arm_obj

    # Export hunter.glb
    bpy.ops.object.select_all(action='DESELECT')
    arm_obj.select_set(True)
    for o in all_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj

    out_path = os.path.join(OUT_DIR, "hunter.glb")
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
    tris = sum(sum(max(1, len(p.vertices) - 2) for p in o.data.polygons) for o in all_objs)
    kb = os.path.getsize(out_path) / 1024.0
    print(f"[EXPORTED] hunter.glb | tris={tris} | size={kb:.1f} KB")


if __name__ == "__main__":
    build_hunter()
