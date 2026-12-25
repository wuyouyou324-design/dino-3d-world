export const WORLD_HALF_SIZE = 140; // 280m x 280m continuous terrain
export const PLAYABLE_RADIUS = 104; // Natural cliffs enclose outside this radius
export const MUD_GRID_WORLD_SIZE = 180; // -90..+90 high-res dynamic mud heightmap
export const MUD_GRID_RES = 256;
export const WATER_LEVEL = -0.35;

/** Deterministic hash 0..1 */
export function hash2(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Smooth 2D value noise in -1..1 */
export function valueNoise2(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fz = fade(z - iz);

  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);

  const v = a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  return v * 2 - 1;
}

/** Rotated multi-octave fBM to avoid axis-aligned repetition */
export function fbm2(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  let rx = x;
  let rz = z;
  // 37 deg rotation matrix per octave eliminates grid artifacts
  const cosR = 0.7986355;
  const sinR = 0.601815;

  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2(rx * freq, rz * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
    const nx = rx * cosR - rz * sinR;
    const nz = rx * sinR + rz * cosR;
    rx = nx + 17.3;
    rz = nz - 11.9;
  }
  return value / norm;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Centerline Z coordinate of the meandering prehistoric river */
export function getRiverCenterZ(x: number): number {
  return (
    8 * Math.sin(x * 0.032 + 0.4) +
    5.5 * Math.cos(x * 0.017 - 0.6) -
    4
  );
}

/** Returns 0..1 indicating proximity to the river channel */
export function getRiverFactor(x: number, z: number): number {
  const rz = getRiverCenterZ(x);
  const width = 10.5 + 3.2 * Math.sin(x * 0.048 + 1.2);
  const dist = Math.abs(z - rz);
  return 1 - smoothstep(width * 0.45, width * 1.45, dist);
}

/** Natural basin heightfield without repeating grid patterns */
export function getTerrainHeight(x: number, z: number): number {
  const distFromCenter = Math.hypot(x, z);

  // Rolling meadow & valley ridges
  const macro = fbm2(x * 0.012, z * 0.012, 4) * 5.2;
  const mid = fbm2(x * 0.038 + 31.2, z * 0.038 - 19.7, 3) * 1.6;
  const micro = fbm2(x * 0.12 - 9.4, z * 0.12 + 44.1, 2) * 0.25;

  let h = 1.65 + macro + mid + micro;

  // Carve wide soft prehistoric river & mudflat basin across the valley
  const river = getRiverFactor(x, z);
  const bankNoise = fbm2(x * 0.06, z * 0.06, 2) * 0.45;
  const riverBed = -1.15 + bankNoise * 0.35;
  h = h * (1 - river * 0.88) + riverBed * (river * 0.88);

  // Flatten a broad scenic mudflat crossing & player spawn clearing near (0, 22)
  const clearingDist = Math.hypot(x - 0, z - 16);
  const clearingBlend = 1 - smoothstep(10, 28, clearingDist);
  h = h * (1 - clearingBlend * 0.72) + 0.55 * (clearingBlend * 0.72);

  // Add a dramatic northern volcanic plateau overlook & rocky spires
  const northRidge = smoothstep(-28, -78, z);
  h += northRidge * 9.5 + northRidge * Math.max(0, fbm2(x * 0.04, z * 0.04, 3)) * 5.5;

  // Natural volcanic caldera rim enclosing the playable valley (no boxy walls!)
  const rimStart = PLAYABLE_RADIUS - 12;
  const rimMask = smoothstep(rimStart, PLAYABLE_RADIUS + 30, distFromCenter);
  const rimNoise = 0.75 + 0.55 * (fbm2(x * 0.025 + 7.1, z * 0.025 - 3.3, 3) * 0.5 + 0.5);
  h += rimMask * rimMask * 26.0 * rimNoise;

  return h;
}

/** Approximate terrain surface normal via central finite differences */
export function getTerrainNormal(x: number, z: number): { nx: number; ny: number; nz: number } {
  const eps = 0.55;
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { nx: nx / len, ny: ny / len, nz: nz / len };
}

export function getTerrainSlope(x: number, z: number): number {
  const { ny } = getTerrainNormal(x, z);
  return 1 - clamp01(ny);
}

/** Returns 0..1 softness of mud/soil where footprints sink deepest */
export function getMudSoftness(x: number, z: number): number {
  const h = getTerrainHeight(x, z);
  const slope = getTerrainSlope(x, z);
  if (slope > 0.28) return 0; // rocky cliff slopes don't take deep mud prints

  const river = getRiverFactor(x, z);
  // Broad mudflat patches along riverbanks and in low damp forest hollows
  const dampPatch = smoothstep(-0.15, 0.38, fbm2(x * 0.045 + 14.2, z * 0.045 - 8.7, 3));
  const lowElevation = 1 - smoothstep(0.6, 5.2, h);

  // Even upland forest soil keeps slight softness so dinosaur tracks read everywhere in the valley
  const riverMud = clamp01(river * 1.15);
  const soilMud = dampPatch * 0.55 + lowElevation * 0.48 + 0.22;
  const softness = Math.max(riverMud, soilMud) * (1 - smoothstep(0.16, 0.28, slope));
  return clamp01(softness);
}

export interface BiomeWeights {
  mud: number;
  grass: number;
  moss: number;
  rock: number;
}

export function getBiomeWeights(x: number, z: number): BiomeWeights {
  const h = getTerrainHeight(x, z);
  const slope = getTerrainSlope(x, z);
  const river = getRiverFactor(x, z);
  const patch = fbm2(x * 0.032 + 5.7, z * 0.032 + 12.1, 3) * 0.5 + 0.5;

  const rock = smoothstep(0.16, 0.36, slope) + smoothstep(10.5, 18.0, h) * 0.7;
  const mud = Math.max(river * 0.95, smoothstep(0.55, 0.85, 1 - smoothstep(-0.2, 2.2, h)) * (0.4 + 0.6 * patch));
  const moss = smoothstep(0.38, 0.72, patch) * (1 - rock) * (1 - mud * 0.6);
  const grass = Math.max(0, 1 - rock - mud * 0.7 - moss * 0.45);

  const sum = mud + grass + moss + rock || 1;
  return {
    mud: mud / sum,
    grass: grass / sum,
    moss: moss / sum,
    rock: rock / sum,
  };
}

/** Keeps actors inside the natural caldera rim */
export function clampToPlayableBounds(x: number, z: number, margin = 2): { x: number; z: number; clamped: boolean } {
  const maxR = PLAYABLE_RADIUS - margin;
  const dist = Math.hypot(x, z);
  if (dist <= maxR) {
    return { x, z, clamped: false };
  }
  const scale = maxR / (dist || 1);
  return { x: x * scale, z: z * scale, clamped: true };
}

/** Convert world X/Z into mud heightmap UV [0..1] */
export function worldToMudUV(x: number, z: number): { u: number; v: number; inBounds: boolean } {
  const half = MUD_GRID_WORLD_SIZE * 0.5;
  const u = (x + half) / MUD_GRID_WORLD_SIZE;
  const v = (z + half) / MUD_GRID_WORLD_SIZE;
  return { u, v, inBounds: u >= 0.01 && u <= 0.99 && v >= 0.01 && v <= 0.99 };
}

/** Pure footprint kernel returning depression depth [0..1] and raised rim [0..1] */
export function sampleFootprintKernel(
  lx: number,
  lz: number,
  kind: 'theropod' | 'sauropod' | 'quadruped' | 'hadrosaur' | 'boot'
): { depth: number; rim: number } {
  // Coordinates normalized to radius 1; +Z is forward along heading
  const r2 = lx * lx + lz * lz;
  if (r2 > 2.15) return { depth: 0, rim: 0 };

  if (kind === 'sauropod') {
    const r = Math.sqrt(r2);
    const depth = Math.max(0, 1 - smoothstep(0.45, 0.92, r));
    const rim = Math.exp(-Math.pow((r - 1.02) / 0.24, 2)) * 0.85;
    return { depth, rim };
  }

  if (kind === 'boot') {
    const rx = lx / 0.58;
    const rz = lz / 0.95;
    const d = Math.hypot(rx, rz);
    const depth = Math.max(0, 1 - smoothstep(0.55, 0.96, d));
    const rim = Math.exp(-Math.pow((d - 1.02) / 0.22, 2)) * 0.5;
    return { depth, rim };
  }

  if (kind === 'quadruped') {
    // Broad round pad + 3 blunt front toe indentations
    const heel = Math.max(0, 1 - smoothstep(0.32, 0.72, Math.hypot(lx * 1.15, (lz + 0.12) * 1.18)));
    const toeC = Math.max(0, 1 - smoothstep(0.14, 0.34, Math.hypot(lx, lz - 0.62)));
    const toeL = Math.max(0, 1 - smoothstep(0.14, 0.34, Math.hypot(lx + 0.48, lz - 0.42)));
    const toeR = Math.max(0, 1 - smoothstep(0.14, 0.34, Math.hypot(lx - 0.48, lz - 0.42)));
    const depth = Math.min(1, Math.max(heel, toeC * 0.9, toeL * 0.85, toeR * 0.85));
    const outerR = Math.hypot(lx, lz);
    const rim = Math.exp(-Math.pow((outerR - 0.92) / 0.23, 2)) * 0.72;
    return { depth, rim };
  }

  // Theropod & Hadrosaur: iconic 3-toed splayed dinosaur footprint!
  const heelSpread = kind === 'hadrosaur' ? 0.38 : 0.28;
  const toeWidth = kind === 'hadrosaur' ? 0.26 : 0.19;
  const toeLen = kind === 'hadrosaur' ? 0.82 : 1.05;

  const heel = Math.max(0, 1 - smoothstep(0.16, heelSpread + 0.16, Math.hypot(lx, lz + 0.28)));

  // Distance to a tapered line segment for each splayed toe
  const toeDist = (angle: number, len: number): number => {
    const sx = Math.sin(angle);
    const sz = Math.cos(angle);
    const px = lx;
    const pz = lz + 0.1;
    const proj = Math.max(0, Math.min(len, px * sx + pz * sz));
    const dx = px - sx * proj;
    const dz = pz - sz * proj;
    const taper = 1 - (proj / len) * 0.48;
    return Math.hypot(dx, dz) / (toeWidth * taper);
  };

  const dC = 1 - smoothstep(0.55, 1.05, toeDist(0, toeLen));
  const dL = 1 - smoothstep(0.55, 1.05, toeDist(-0.56, toeLen * 0.84));
  const dR = 1 - smoothstep(0.55, 1.05, toeDist(0.56, toeLen * 0.84));

  const depth = Math.min(1, Math.max(heel * 0.88, dC, dL * 0.94, dR * 0.94));
  const r = Math.hypot(lx * 0.95, lz * 0.88);
  const rim = Math.max(0, Math.exp(-Math.pow((r - 0.96) / 0.26, 2)) * 0.68 - depth * 0.45);
  return { depth, rim };
}
