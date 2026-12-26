"""
Generate realistic Blender-authored environment assets for Primal Valley:
1. Seamless toroidal tileable PBR texture maps (saved to public/textures/):
   - water_normal_macro.png (512x512) : flowing river swell & directional cross-waves
   - water_normal_micro.png (512x512) : fine capillary ripples catching crisp sun glints
   - water_caustics.png     (512x512) : crisp Voronoi underwater light web
   - water_foam.png         (512x512) : lacy organic shoreline foam mask
   - meadow_albedo.png      (1024x1024): lush dense overlapping sunlit grass blades & moss
   - meadow_normal.png      (1024x1024): crisp micro-blade tangent-space normals
   - soil_albedo.png        (1024x1024): rich riverbank loam, grit, pebbles & organic flecks
   - soil_normal.png        (1024x1024): crisp pebble/soil clod tangent-space normals
   - grass_blade_atlas.png  (512x512) : botanical grass blade cluster RGBA atlas with veins
2. Sculpted 3D botanical GLB models (saved to public/models/):
   - grass_tuft.glb  : lush multi-arc tapered meadow grass dome with smooth upward normals
   - river_reed.glb  : tall arching riverside sedge & plume clump
   - fern_clump.glb  : prehistoric curved fern rosette with arched fronds

Run via:
  LD_LIBRARY_PATH=/tmp/blender_libs/usr/lib/x86_64-linux-gnu \
    /tmp/blender_dl/blender-4.5.18-linux-x64/blender --background --python blender/build_env_assets.py
"""

import math
import os
import random
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
TEX_OUT = os.path.join(PROJECT_ROOT, "public", "textures")
MODEL_OUT = os.path.join(PROJECT_ROOT, "public", "models")
os.makedirs(TEX_OUT, exist_ok=True)
os.makedirs(MODEL_OUT, exist_ok=True)


# ---------------------------------------------------------------------------
# Fast vectorized tileable periodic noise & normal utilities (seamless edges!)
# ---------------------------------------------------------------------------

def save_rgba_png(path: str, rgba: np.ndarray, colorspace: str = "sRGB") -> None:
    """Save (H, W, 4) float32 array [0..1] via Blender image writer."""
    h, w, _ = rgba.shape
    img = bpy.data.images.new(os.path.basename(path), width=w, height=h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = colorspace
    # Flip vertically because Blender image pixels start bottom-left
    flipped = np.flipud(np.clip(rgba, 0.0, 1.0)).astype(np.float32)
    img.pixels.foreach_set(flipped.ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    kb = os.path.getsize(path) / 1024.0
    print(f"  [TEX] {os.path.basename(path):28s} {w}x{h}  ({kb:6.1f} KB)")


def height_to_normal_rgba(height: np.ndarray, strength: float = 3.0) -> np.ndarray:
    """Convert seamless periodic heightfield (H, W) into tangent-space OpenGL normal RGBA."""
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5 * strength
    # Note: image row+1 goes downward in UV; negate dy for OpenGL (+Y up)
    nx = -dx
    ny = dy
    nz = np.ones_like(height)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    out = np.zeros((height.shape[0], height.shape[1], 4), dtype=np.float32)
    out[..., 0] = nx * inv * 0.5 + 0.5
    out[..., 1] = ny * inv * 0.5 + 0.5
    out[..., 2] = nz * inv * 0.5 + 0.5
    out[..., 3] = 1.0
    return out


def periodic_value_noise(size: int, freq: int, seed: int) -> np.ndarray:
    """100% tileable smooth 2D value noise of integer period `freq`."""
    rng = np.random.default_rng(seed)
    grid = rng.random((freq, freq), dtype=np.float32)
    # Bilinear smoothstep upsampling with modulo wrap
    coords = np.linspace(0, freq, size, endpoint=False, dtype=np.float32)
    x0 = np.floor(coords).astype(np.int32) % freq
    x1 = (x0 + 1) % freq
    fx = coords - np.floor(coords)
    ux = fx * fx * (3.0 - 2.0 * fx)

    y0 = x0[:, None]
    y1 = x1[:, None]
    uy = ux[:, None]

    c00 = grid[y0, x0[None, :]]
    c10 = grid[y0, x1[None, :]]
    c01 = grid[y1, x0[None, :]]
    c11 = grid[y1, x1[None, :]]

    nx0 = c00 + (c10 - c00) * ux[None, :]
    nx1 = c01 + (c11 - c01) * ux[None, :]
    return nx0 + (nx1 - nx0) * uy


def periodic_fbm(size: int, base_freq: int, octaves: int, seed: int, persistence: float = 0.5) -> np.ndarray:
    val = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    total_amp = 0.0
    freq = base_freq
    for o in range(octaves):
        val += amp * periodic_value_noise(size, freq, seed + o * 101)
        total_amp += amp
        amp *= persistence
        freq *= 2
    return val / max(total_amp, 1e-6)


def periodic_voronoi(size: int, cells: int, seed: int) -> tuple[np.ndarray, np.ndarray]:
    """Tileable Worley/Voronoi returning (F1 distance, F2-F1 edge distance) normalized."""
    rng = np.random.default_rng(seed)
    pts_x = rng.random((cells, cells), dtype=np.float32)
    pts_y = rng.random((cells, cells), dtype=np.float32)

    u = np.linspace(0, cells, size, endpoint=False, dtype=np.float32)
    gx = np.floor(u).astype(np.int32)
    fx = u - gx
    gy = gx[:, None]
    fy = fx[:, None]
    gx = gx[None, :]
    fx = fx[None, :]

    f1 = np.full((size, size), 1e9, dtype=np.float32)
    f2 = np.full((size, size), 1e9, dtype=np.float32)
    for dy in (-1, 0, 1):
        cy = (gy + dy) % cells
        for dx in (-1, 0, 1):
            cx = (gx + dx) % cells
            px = dx + pts_x[cy, cx] - fx
            py = dy + pts_y[cy, cx] - fy
            d = np.sqrt(px * px + py * py)
            mask1 = d < f1
            f2 = np.where(mask1, f1, np.minimum(f2, d))
            f1 = np.where(mask1, d, f1)
    return np.clip(f1, 0.0, 1.4), np.clip(f2 - f1, 0.0, 1.4)


def tileable_sin_wave(size: int, kx: int, ky: int, phase: float, warp: np.ndarray, warp_amp: float) -> np.ndarray:
    u = np.linspace(0, 2.0 * math.pi, size, endpoint=False, dtype=np.float32)
    xx, yy = np.meshgrid(u, u)
    return np.sin(xx * kx + yy * ky + phase + warp * warp_amp)


# ---------------------------------------------------------------------------
# 1. Bake realistic seamless water maps
# ---------------------------------------------------------------------------

def build_water_textures() -> None:
    print("\n=== Generating Blender-authored seamless water PBR maps ===")
    sz = 512

    # Macro river swells (organic domain-warped fBM with subtle directional elongation)
    warp_a = periodic_fbm(sz, 4, 4, seed=11) * 2.0 - 1.0
    warp_b = periodic_fbm(sz, 8, 4, seed=29) * 2.0 - 1.0
    # Slight downstream shear along X by rolling columns with smooth periodic warp
    fbm_m1 = periodic_fbm(sz, 4, 5, seed=47, persistence=0.52)
    fbm_m2 = periodic_fbm(sz, 8, 4, seed=59, persistence=0.50)

    h_macro = (
        fbm_m1 * 0.56
        + fbm_m2 * 0.34
        + tileable_sin_wave(sz, 1, 3, 0.4, warp_a, 2.8) * 0.06
        + tileable_sin_wave(sz, -2, 4, 1.8, warp_b, 2.4) * 0.04
    )
    h_macro = (h_macro - h_macro.min()) / (h_macro.max() - h_macro.min() + 1e-8)
    save_rgba_png(
        os.path.join(TEX_OUT, "water_normal_macro.png"),
        height_to_normal_rgba(h_macro, strength=10.5),
        colorspace="Non-Color",
    )

    # Micro capillary wind ripples (purely organic multi-scale fBM + soft Voronoi bumps, zero cross-hatch!)
    f1_m, _ = periodic_voronoi(sz, 18, seed=83)
    f2_m, _ = periodic_voronoi(sz, 32, seed=89)
    h_micro = (
        periodic_fbm(sz, 12, 4, seed=97, persistence=0.54) * 0.58
        + periodic_fbm(sz, 24, 3, seed=103, persistence=0.52) * 0.28
        + (1.0 - f1_m) * 0.09
        + (1.0 - f2_m) * 0.05
    )
    h_micro = (h_micro - h_micro.min()) / (h_micro.max() - h_micro.min() + 1e-8)
    save_rgba_png(
        os.path.join(TEX_OUT, "water_normal_micro.png"),
        height_to_normal_rgba(h_micro, strength=9.5),
        colorspace="Non-Color",
    )

    # Crisp dual-scale Voronoi caustic light web
    _, e1 = periodic_voronoi(sz, 10, seed=131)
    _, e2 = periodic_voronoi(sz, 16, seed=149)
    c1 = np.power(np.clip(1.0 - e1 * 3.8, 0.0, 1.0), 2.8)
    c2 = np.power(np.clip(1.0 - e2 * 4.4, 0.0, 1.0), 3.0)
    caust = np.clip(c1 * 0.72 + c2 * 0.52, 0.0, 1.0)
    caust_rgba = np.zeros((sz, sz, 4), dtype=np.float32)
    caust_rgba[..., 0] = caust * 0.94
    caust_rgba[..., 1] = caust * 1.00
    caust_rgba[..., 2] = caust * 0.84
    caust_rgba[..., 3] = 1.0
    save_rgba_png(os.path.join(TEX_OUT, "water_caustics.png"), caust_rgba, colorspace="sRGB")

    # Organic lacy shoreline foam mask (multi-scale bubble web)
    f_edge1, _ = periodic_voronoi(sz, 14, seed=163)
    f_edge2, _ = periodic_voronoi(sz, 28, seed=179)
    f_noise = periodic_fbm(sz, 8, 4, seed=193)
    web = np.clip((f_edge1 * 0.65 + f_edge2 * 0.35) * 1.25 - 0.12, 0.0, 1.0)
    foam = np.clip(np.power(web, 1.8) * (0.55 + f_noise * 0.75), 0.0, 1.0)
    foam_rgba = np.zeros((sz, sz, 4), dtype=np.float32)
    foam_rgba[..., 0] = foam
    foam_rgba[..., 1] = foam
    foam_rgba[..., 2] = foam
    foam_rgba[..., 3] = 1.0
    save_rgba_png(os.path.join(TEX_OUT, "water_foam.png"), foam_rgba, colorspace="Non-Color")


# ---------------------------------------------------------------------------
# 2. Bake lush high-res 1024x1024 seamless meadow ground & soil/pebble PBR maps
# ---------------------------------------------------------------------------

def draw_periodic_blade(
    albedo_r: np.ndarray,
    albedo_g: np.ndarray,
    albedo_b: np.ndarray,
    height: np.ndarray,
    x0: float,
    y0: float,
    length: float,
    width: float,
    angle: float,
    curve: float,
    col_root: tuple[float, float, float],
    col_tip: tuple[float, float, float],
    h_base: float,
) -> None:
    """Paint one curved, tapered grass blade onto seamless periodic canvas arrays."""
    sz = height.shape[0]
    steps = max(14, int(length * 1.25))
    ca = math.cos(angle)
    sa = math.sin(angle)
    px = -sa
    py = ca

    for s in range(steps):
        t = s / max(1, steps - 1)
        taper = max(0.35, (1.0 - t ** 1.35) * width)
        cx = x0 + ca * (length * t) + px * (curve * t * t)
        cy = y0 + sa * (length * t) + py * (curve * t * t)
        half_w = max(0.7, taper * 0.5)
        span = int(math.ceil(half_w))

        rr = col_root[0] + (col_tip[0] - col_root[0]) * t
        gg = col_root[1] + (col_tip[1] - col_root[1]) * t
        bb = col_root[2] + (col_tip[2] - col_root[2]) * t
        h_val = h_base + t * 0.58

        for o in range(-span, span + 1):
            ix = int(round(cx + px * o)) % sz
            iy = int(round(cy + py * o)) % sz
            edge = 1.0 - min(1.0, abs(o) / (half_w + 0.6))
            # Subtle midrib highlight along center of blade
            vein = 0.90 + edge * 0.22
            if h_val >= height[iy, ix] - 0.04:
                height[iy, ix] = h_val + edge * 0.06
                albedo_r[iy, ix] = min(1.0, rr * vein)
                albedo_g[iy, ix] = min(1.0, gg * vein)
                albedo_b[iy, ix] = min(1.0, bb * vein)


def build_meadow_and_soil_textures() -> None:
    print("\n=== Generating seamless 1024x1024 meadow & soil PBR maps ===")
    sz = 1024
    rng = random.Random(202612)

    # --- A. Lush dense meadow turf (zero pixelation, real overlapping curved blades!) ---
    macro = periodic_fbm(sz, 4, 5, seed=307)
    fine = periodic_fbm(sz, 16, 4, seed=317)

    # Rich dark mossy humus base underneath the dense grass blades
    ar = np.clip(0.08 + macro * 0.07 + fine * 0.04, 0.0, 1.0).astype(np.float32)
    ag = np.clip(0.14 + macro * 0.11 + fine * 0.06, 0.0, 1.0).astype(np.float32)
    ab = np.clip(0.04 + macro * 0.03 + fine * 0.02, 0.0, 1.0).astype(np.float32)
    hh = (macro * 0.18 + fine * 0.12).astype(np.float32)

    # Paint 14,500 crisp layered blades across the 1024x1024 seamless tile
    blade_palettes = [
        ((0.09, 0.18, 0.04), (0.28, 0.44, 0.11)),  # deep cool meadow green
        ((0.12, 0.21, 0.05), (0.36, 0.50, 0.14)),  # rich emerald-olive
        ((0.14, 0.22, 0.06), (0.44, 0.54, 0.17)),  # sunlit warm chartreuse
        ((0.16, 0.19, 0.06), (0.48, 0.45, 0.18)),  # dry golden thatch accent
        ((0.07, 0.15, 0.04), (0.22, 0.37, 0.09)),  # shadowed clover/under-blade
    ]
    for i in range(14500):
        x0 = rng.uniform(0, sz)
        y0 = rng.uniform(0, sz)
        layer = i / 14500.0
        length = rng.uniform(22.0, 56.0) * (1.05 - layer * 0.25)
        width = rng.uniform(2.6, 5.2)
        angle = rng.uniform(0, math.tau)
        curve = rng.uniform(-11.0, 11.0)
        pal_idx = rng.choices([0, 1, 2, 3, 4], weights=[28, 30, 18, 9, 15])[0]
        c_root, c_tip = blade_palettes[pal_idx]
        jit = rng.uniform(0.86, 1.15)
        c_r = (c_root[0] * jit, c_root[1] * jit, c_root[2] * jit)
        c_t = (min(1.0, c_tip[0] * jit), min(1.0, c_tip[1] * jit), min(1.0, c_tip[2] * jit))
        draw_periodic_blade(ar, ag, ab, hh, x0, y0, length, width, angle, curve, c_r, c_t, layer * 0.42)

    meadow_rgba = np.stack([ar, ag, ab, np.ones_like(ar)], axis=-1)
    save_rgba_png(os.path.join(TEX_OUT, "meadow_albedo.png"), meadow_rgba, colorspace="sRGB")
    save_rgba_png(
        os.path.join(TEX_OUT, "meadow_normal.png"),
        height_to_normal_rgba(hh, strength=6.5),
        colorspace="Non-Color",
    )

    # --- B. Rich organic riverbank loam, natural grit & scattered irregular pebbles ---
    m_soil = periodic_fbm(sz, 4, 5, seed=401)
    f_soil = periodic_fbm(sz, 16, 4, seed=419)
    fine_grit = periodic_fbm(sz, 64, 3, seed=423)
    # Domain-warp Voronoi slightly so pebbles are organic irregular stones rather than bubble wrap!
    warp_x = (periodic_fbm(sz, 8, 3, seed=425) - 0.5) * 0.06
    warp_y = (periodic_fbm(sz, 8, 3, seed=427) - 0.5) * 0.06
    peb1, edge1 = periodic_voronoi(sz, 14, seed=431)
    peb2, _ = periodic_voronoi(sz, 28, seed=443)
    peb_cluster = np.clip((periodic_fbm(sz, 6, 3, seed=449) - 0.36) * 2.4, 0.0, 1.0)
    peb_bump1 = np.clip(1.0 - peb1 * 1.55, 0.0, 1.0)
    peb_bump2 = np.clip(1.0 - peb2 * 1.62, 0.0, 1.0)
    # Sparse natural gravel stones sitting embedded in damp soil
    peb_mask = np.clip((peb_bump1 - 0.30) * 3.4, 0.0, 1.0) * peb_cluster * (edge1 > 0.04)
    small_mask = np.clip((peb_bump2 - 0.36) * 3.8, 0.0, 1.0) * (0.35 + 0.65 * peb_cluster)

    # Rich damp earthy loam base (warm umber/olive brown, subtle moss patches)
    sr = 0.14 + m_soil * 0.11 + (f_soil - 0.5) * 0.09 + (fine_grit - 0.5) * 0.06
    sg = 0.105 + m_soil * 0.085 + (f_soil - 0.5) * 0.07 + (fine_grit - 0.5) * 0.05
    sb = 0.072 + m_soil * 0.055 + (f_soil - 0.5) * 0.045 + (fine_grit - 0.5) * 0.035

    # Scattered subtle damp pebbles (slate grey, ochre, warm river chert)
    stone_tone = periodic_fbm(sz, 12, 2, seed=467)
    st_r = 0.19 + stone_tone * 0.19 + warp_x * 0.8
    st_g = 0.175 + stone_tone * 0.165 + warp_y * 0.6
    st_b = 0.145 + stone_tone * 0.135

    comb_peb = np.clip(peb_mask * 0.72 + small_mask * 0.48, 0.0, 0.85)
    sr = sr * (1.0 - comb_peb) + st_r * comb_peb
    sg = sg * (1.0 - comb_peb) + st_g * comb_peb
    sb = sb * (1.0 - comb_peb) + st_b * comb_peb

    # True 1-pixel mineral sand & organic soil speckle (zero blocky squares!)
    rng_np = np.random.default_rng(479)
    micro_sand = rng_np.normal(0.0, 0.018, (sz, sz)).astype(np.float32)
    quartz_flecks = (rng_np.random((sz, sz)) > 0.992).astype(np.float32) * rng_np.uniform(0.08, 0.18, (sz, sz)).astype(np.float32)
    dark_pores = (rng_np.random((sz, sz)) > 0.975).astype(np.float32) * -0.045
    sr = np.clip(sr + micro_sand + quartz_flecks + dark_pores, 0.0, 1.0)
    sg = np.clip(sg + micro_sand * 0.9 + quartz_flecks * 0.93 + dark_pores, 0.0, 1.0)
    sb = np.clip(sb + micro_sand * 0.75 + quartz_flecks * 0.82 + dark_pores, 0.0, 1.0)

    h_soil = m_soil * 0.24 + f_soil * 0.22 + fine_grit * 0.18 + peb_mask * 0.24 + small_mask * 0.14 + micro_sand * 2.2
    soil_rgba = np.stack([sr, sg, sb, np.ones_like(sr)], axis=-1)
    save_rgba_png(os.path.join(TEX_OUT, "soil_albedo.png"), soil_rgba, colorspace="sRGB")
    save_rgba_png(
        os.path.join(TEX_OUT, "soil_normal.png"),
        height_to_normal_rgba(h_soil, strength=8.5),
        colorspace="Non-Color",
    )


# ---------------------------------------------------------------------------
# 3. Crisp botanical RGBA blade atlas (veins, natural tapering, sunlit tips)
# ---------------------------------------------------------------------------

def build_grass_blade_atlas() -> None:
    print("\n=== Generating botanical grass blade RGBA texture ===")
    w, h = 512, 512
    rgba = np.zeros((h, w, 4), dtype=np.float32)
    rng = random.Random(9001)

    # Paint 11 lush organic grass blades rising from bottom edge (v=0) to varied natural tips
    blades = [
        (0.08, 0.78, 0.055, -0.10, (0.10, 0.19, 0.04), (0.42, 0.58, 0.16)),
        (0.16, 0.92, 0.064, -0.05, (0.11, 0.21, 0.05), (0.48, 0.64, 0.18)),
        (0.26, 0.85, 0.060,  0.04, (0.09, 0.18, 0.04), (0.39, 0.55, 0.14)),
        (0.36, 0.97, 0.068, -0.07, (0.12, 0.22, 0.05), (0.54, 0.66, 0.20)),
        (0.47, 0.88, 0.058,  0.09, (0.13, 0.20, 0.06), (0.56, 0.53, 0.19)),  # slight golden blade
        (0.56, 0.95, 0.066, -0.02, (0.10, 0.20, 0.05), (0.44, 0.60, 0.17)),
        (0.66, 0.82, 0.056,  0.08, (0.08, 0.17, 0.04), (0.35, 0.52, 0.13)),
        (0.76, 0.94, 0.064, -0.06, (0.11, 0.22, 0.05), (0.49, 0.64, 0.19)),
        (0.86, 0.84, 0.058,  0.06, (0.14, 0.22, 0.06), (0.52, 0.58, 0.18)),
        (0.93, 0.72, 0.048,  0.11, (0.09, 0.18, 0.04), (0.40, 0.55, 0.15)),
        (0.42, 0.70, 0.046,  0.13, (0.07, 0.14, 0.03), (0.31, 0.45, 0.11)),
    ]

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / float(w)
    v = 1.0 - yy / float(h)  # v=0 at bottom, v=1 at top

    for bx, bh, bw, bend, c_root, c_tip in blades:
        t = np.clip(v / bh, 0.0, 1.0)
        inside_h = v <= bh
        center_x = bx + bend * (t * t)
        # Organic curved lanceolate profile: gently widens slightly near base, tapers sharply to tip
        width_profile = bw * (0.85 + 0.35 * np.sin(t * math.pi * 0.65)) * np.power(np.clip(1.0 - t, 0.0, 1.0), 0.78)
        dist = np.abs(u - center_x)
        alpha = np.clip(1.0 - (dist - width_profile * 0.46) / 0.005, 0.0, 1.0) * inside_h

        # Parallel lengthwise botanical leaf veins + bright central midrib!
        rel_x = np.where(width_profile > 1e-4, (u - center_x) / (width_profile * 0.5 + 1e-5), 0.0)
        vein = 0.88 + 0.12 * np.cos(rel_x * math.pi * 7.0)
        midrib = np.exp(-rel_x * rel_x * 16.0) * 0.12
        shade = (0.78 + 0.32 * t) * vein + midrib
        tip_warm = np.power(t, 3.0) * 0.18 * rng.uniform(0.6, 1.2)

        br = np.clip((c_root[0] + (c_tip[0] - c_root[0]) * t) * shade + tip_warm * 0.55, 0.0, 1.0)
        bg = np.clip((c_root[1] + (c_tip[1] - c_root[1]) * t) * shade + tip_warm * 0.35, 0.0, 1.0)
        bb = np.clip((c_root[2] + (c_tip[2] - c_root[2]) * t) * shade, 0.0, 1.0)

        mask = alpha > rgba[..., 3]
        rgba[..., 0] = np.where(mask, br, rgba[..., 0])
        rgba[..., 1] = np.where(mask, bg, rgba[..., 1])
        rgba[..., 2] = np.where(mask, bb, rgba[..., 2])
        rgba[..., 3] = np.maximum(rgba[..., 3], alpha)

    # Dilate RGB into transparent pixels to prevent black mipmap borders!
    solid = rgba[..., 3] > 0.15
    for _ in range(5):
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            s_nb = np.roll(solid, (dy, dx), axis=(0, 1))
            fill = (~solid) & s_nb
            for c in range(3):
                rgba[..., c] = np.where(fill, np.roll(rgba[..., c], (dy, dx), axis=(0, 1)), rgba[..., c])
            solid = solid | fill

    save_rgba_png(os.path.join(TEX_OUT, "grass_blade_atlas.png"), rgba, colorspace="sRGB")


# ---------------------------------------------------------------------------
# 4. Sculpted Blender 3D botanical GLBs (smooth dome normals + rich silhouettes)
# ---------------------------------------------------------------------------

def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_botanical_material(name: str, base_rgb: tuple[float, float, float], roughness: float = 0.72) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"
    nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    return mat


def add_curved_blade_bm(
    bm: bmesh.types.BMesh,
    uv_layer,
    col_layer,
    base_pos: Vector,
    yaw: float,
    height: float,
    width: float,
    arch: float,
    twist: float,
    segs: int,
    root_rgb: tuple[float, float, float],
    mid_rgb: tuple[float, float, float],
    tip_rgb: tuple[float, float, float],
    v_fold: float = 0.015,
) -> None:
    """Create a finely curved, V-creased, tapered 3D botanical grass blade."""
    rows = []
    rot = Matrix.Rotation(yaw, 3, "Z")

    for s in range(segs + 1):
        t = s / float(segs)
        # Lanceolate smooth taper ending at a crisp blade point
        taper = max(0.02, (1.0 - (t ** 1.38)) * (0.85 + 0.30 * math.sin(min(1.0, t * 1.4) * math.pi * 0.5)))
        hw = width * 0.5 * taper
        y_local = arch * (t * t * 0.92 + t * 0.08)
        z_local = height * (t - 0.14 * (t ** 3))
        tw = twist * t
        ct = math.cos(tw)
        st = math.sin(tw)

        if t < 0.5:
            k = t * 2.0
            c = (
                root_rgb[0] + (mid_rgb[0] - root_rgb[0]) * k,
                root_rgb[1] + (mid_rgb[1] - root_rgb[1]) * k,
                root_rgb[2] + (mid_rgb[2] - root_rgb[2]) * k,
                1.0,
            )
        else:
            k = (t - 0.5) * 2.0
            c = (
                mid_rgb[0] + (tip_rgb[0] - mid_rgb[0]) * k,
                mid_rgb[1] + (tip_rgb[1] - mid_rgb[1]) * k,
                mid_rgb[2] + (tip_rgb[2] - mid_rgb[2]) * k,
                1.0,
            )

        if s == segs:
            p = base_pos + rot @ Vector((0.0, y_local, z_local))
            v = bm.verts.new(p)
            rows.append(([v], [0.5], t, c))
        else:
            # 3-vertex cross section (left edge, central creased midrib, right edge) for rich light catch!
            pts_u = [(-hw, v_fold * taper, 0.0), (0.0, 0.0, 0.5), (hw, v_fold * taper, 1.0)]
            r_verts = []
            r_us = []
            for lx, ly_crease, u in pts_u:
                rx = lx * ct - ly_crease * st
                ry = lx * st + ly_crease * ct + y_local
                p = base_pos + rot @ Vector((rx, ry, z_local))
                r_verts.append(bm.verts.new(p))
                r_us.append(u)
            rows.append((r_verts, r_us, t, c))

    for s in range(segs):
        v_a, u_a, t_a, c_a = rows[s]
        v_b, u_b, t_b, c_b = rows[s + 1]
        if len(v_b) == 1:
            # Cap triangles to crisp pointed tip
            for j in (0, 1):
                try:
                    f = bm.faces.new((v_a[j], v_a[j + 1], v_b[0]))
                    f.smooth = True
                    uvs = [(u_a[j], t_a), (u_a[j + 1], t_a), (u_b[0], t_b)]
                    cols = [c_a, c_a, c_b]
                    for loop, uv, col in zip(f.loops, uvs, cols):
                        loop[uv_layer].uv = uv
                        loop[col_layer] = col
                except ValueError:
                    pass
        else:
            for j in (0, 1):
                try:
                    f = bm.faces.new((v_a[j], v_a[j + 1], v_b[j + 1], v_b[j]))
                    f.smooth = True
                    uvs = [(u_a[j], t_a), (u_a[j + 1], t_a), (u_b[j + 1], t_b), (u_b[j], t_b)]
                    cols = [c_a, c_a, c_b, c_b]
                    for loop, uv, col in zip(f.loops, uvs, cols):
                        loop[uv_layer].uv = uv
                        loop[col_layer] = col
                except ValueError:
                    pass


def apply_hemispherical_normals(obj: bpy.types.Object, up_bias: float = 0.78) -> None:
    """Blend vertex normals smoothly upward & radially outward for fluffy sunlit meadow shading."""
    mesh = obj.data
    custom_normals = []
    # Compute centroid in XY
    for v in mesh.vertices:
        radial = Vector((v.co.x, v.co.y, 0.0))
        if radial.length > 1e-4:
            radial.normalize()
        n = (radial * (1.0 - up_bias) + Vector((0.0, 0.0, up_bias))).normalized()
        custom_normals.append(n)
    mesh.normals_split_custom_set_from_vertices(custom_normals)


def export_glb(path: str) -> None:
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data.color_attributes:
            attrs = obj.data.color_attributes
            for a in list(attrs):
                if a.name != "Col":
                    attrs.remove(a)
            if "Col" in attrs:
                attrs.active_color = attrs["Col"]
                attrs.default_color_name = "Col"
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_attributes=True,
    )
    kb = os.path.getsize(path) / 1024.0
    print(f"  [GLB] {os.path.basename(path):24s} ({kb:6.1f} KB)")


def build_grass_tuft_glb() -> None:
    clear_scene()
    rng = random.Random(5101)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.float_color.new("Col")

    # 22 rich arched V-creased meadow grass blades in an organic multi-tier dome!
    palettes = [
        ((0.10, 0.20, 0.04), (0.30, 0.48, 0.12), (0.58, 0.72, 0.22)),
        ((0.12, 0.22, 0.05), (0.34, 0.52, 0.13), (0.64, 0.74, 0.26)),
        ((0.14, 0.21, 0.05), (0.40, 0.50, 0.15), (0.72, 0.68, 0.27)),  # golden-tipped sunlit blade
        ((0.08, 0.16, 0.04), (0.24, 0.40, 0.10), (0.48, 0.62, 0.18)),
    ]

    for i in range(22):
        ring_t = i / 22.0
        yaw = ring_t * math.tau + rng.uniform(-0.32, 0.32)
        dist = rng.uniform(0.02, 0.34)
        base = Vector((math.cos(yaw) * dist, math.sin(yaw) * dist, -0.02))
        height = rng.uniform(0.46, 0.96) * (1.0 - dist * 0.45)
        width = rng.uniform(0.052, 0.088)
        arch = rng.uniform(0.18, 0.46) * (0.65 + dist * 1.4)
        twist = rng.uniform(-0.55, 0.55)
        p = palettes[rng.choices([0, 1, 2, 3], weights=[35, 30, 18, 17])[0]]
        add_curved_blade_bm(bm, uv_layer, col_layer, base, yaw, height, width, arch, twist, 5, p[0], p[1], p[2], 0.014)

    mesh = bpy.data.meshes.new("GrassTuftMesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("GrassTuft", mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(make_botanical_material("MeadowGrass", (1.0, 1.0, 1.0), roughness=0.76))
    apply_hemispherical_normals(obj, up_bias=0.78)
    export_glb(os.path.join(MODEL_OUT, "grass_tuft.glb"))


def build_river_reed_glb() -> None:
    clear_scene()
    rng = random.Random(6202)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.float_color.new("Col")

    # 16 tall arching riverside sedge stalks with warm ochre seed tips
    for i in range(16):
        yaw = (i / 16.0) * math.tau + rng.uniform(-0.28, 0.28)
        dist = rng.uniform(0.02, 0.28)
        base = Vector((math.cos(yaw) * dist, math.sin(yaw) * dist, -0.08))
        height = rng.uniform(1.15, 2.05)
        width = rng.uniform(0.055, 0.085)
        arch = rng.uniform(0.28, 0.68)
        twist = rng.uniform(-0.45, 0.45)
        add_curved_blade_bm(
            bm, uv_layer, col_layer, base, yaw, height, width, arch, twist, 6,
            (0.08, 0.14, 0.04),
            (0.28, 0.42, 0.12),
            (0.72, 0.62, 0.28),
            0.018,
        )

    mesh = bpy.data.meshes.new("RiverReedMesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("RiverReed", mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(make_botanical_material("RiverReedMat", (1.0, 1.0, 1.0), roughness=0.74))
    apply_hemispherical_normals(obj, up_bias=0.72)
    export_glb(os.path.join(MODEL_OUT, "river_reed.glb"))


def build_fern_clump_glb() -> None:
    clear_scene()
    rng = random.Random(7303)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.float_color.new("Col")

    # 9 arching prehistoric sword-fern fronds with paired side pinnae leaflets!
    frond_count = 9
    for fi in range(frond_count):
        yaw = (fi / frond_count) * math.tau + rng.uniform(-0.18, 0.18)
        rot = Matrix.Rotation(yaw, 3, "Z")
        flen = rng.uniform(1.15, 1.65)
        arch = rng.uniform(0.45, 0.72)
        pitch = rng.uniform(0.55, 0.85)

        # Central slender stem / rachis spine
        add_curved_blade_bm(
            bm, uv_layer, col_layer,
            Vector((0.0, 0.0, -0.04)), yaw, flen * pitch, 0.036, flen * arch, 0.0, 6,
            (0.08, 0.14, 0.03), (0.18, 0.30, 0.08), (0.34, 0.48, 0.12), 0.008,
        )

        # 10 pairs of arching tapered pinnae leaflets radiating cleanly off the rachis
        pairs = 10
        for pi in range(1, pairs + 1):
            t = pi / float(pairs + 0.5)
            spine_y = (flen * arch) * (t * t * 0.92 + t * 0.08)
            spine_z = (flen * pitch) * (t - 0.14 * (t ** 3))
            env = math.sin(t * math.pi) ** 0.72
            pinna_len = (0.34 * env + 0.05) * (flen / 1.4)
            pinna_w = 0.068 * env + 0.025
            for side in (-1.0, 1.0):
                p_base = rot @ Vector((0.0, spine_y, spine_z))
                p_yaw = yaw + side * (1.18 - t * 0.25)
                add_curved_blade_bm(
                    bm, uv_layer, col_layer,
                    p_base, p_yaw, pinna_len * 0.26, pinna_w, pinna_len * 0.95, side * 0.12, 3,
                    (0.10, 0.20, 0.05), (0.26, 0.46, 0.12), (0.48, 0.64, 0.18), 0.007,
                )

    mesh = bpy.data.meshes.new("FernClumpMesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("FernClump", mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(make_botanical_material("FernMat", (1.0, 1.0, 1.0), roughness=0.72))
    apply_hemispherical_normals(obj, up_bias=0.80)
    export_glb(os.path.join(MODEL_OUT, "fern_clump.glb"))


def main() -> None:
    print("============================================================")
    print("  PRIMAL VALLEY — BLENDER ENVIRONMENT & BOTANICAL PIPELINE  ")
    print("============================================================")
    build_water_textures()
    build_meadow_and_soil_textures()
    build_grass_blade_atlas()
    build_grass_tuft_glb()
    build_river_reed_glb()
    build_fern_clump_glb()
    print("\nALL ENVIRONMENT ASSETS BUILT SUCCESSFULLY.")


if __name__ == "__main__":
    main()
