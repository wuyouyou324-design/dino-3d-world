import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  PLAYABLE_RADIUS,
  WATER_LEVEL,
  fbm2,
  getRiverFactor,
  getTerrainHeight,
  getTerrainSlope,
} from './terrainMath';
import type { ProceduralTexturePack } from './textures';

export interface HerbNode {
  id: number;
  x: number;
  y: number;
  z: number;
  collected: boolean;
  respawnTimer: number;
  mesh: THREE.Group;
}

export interface FloraObstacle {
  x: number;
  z: number;
  radius: number;
}

export interface FloraWorldHandles {
  group: THREE.Group;
  obstacles: FloraObstacle[];
  herbs: HerbNode[];
  windTimeUniforms: Array<{ value: number }>;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function normalizeForMerge(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = g.index ? g.toNonIndexed() : g.clone();
  if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
  // Remove extraneous attributes so mergeGeometries never fails
  for (const key of Object.keys(nonIdx.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      nonIdx.deleteAttribute(key);
    }
  }
  if (!nonIdx.attributes.uv) {
    const count = nonIdx.attributes.position.count;
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return nonIdx;
}

function addColor(g: THREE.BufferGeometry, r: number, gCol: number, b: number): THREE.BufferGeometry {
  const count = g.attributes.position.count;
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = r;
    cols[i * 3 + 1] = gCol;
    cols[i * 3 + 2] = b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

/** 1. Araucaria (Prehistoric Monkey-Puzzle Pine): curved trunk + tiered horizontal branch whorls */
function buildAraucariaGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.3, 0),
    new THREE.Vector3(0.25, 4.2, 0.15),
    new THREE.Vector3(-0.18, 9.0, -0.2),
    new THREE.Vector3(0.08, 13.6, 0.05),
  ]);
  const trunk = normalizeForMerge(new THREE.TubeGeometry(curve, 12, 0.36, 7, false));
  // Taper trunk upward
  const tPos = trunk.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    const center = curve.getPoint(THREE.MathUtils.clamp(y / 13.6, 0, 1));
    const taper = THREE.MathUtils.lerp(1.45, 0.34, THREE.MathUtils.clamp(y / 13.6, 0, 1));
    tPos.setX(i, center.x + (tPos.getX(i) - center.x) * taper);
    tPos.setZ(i, center.z + (tPos.getZ(i) - center.z) * taper);
  }
  trunk.computeVertexNormals();

  // Tiered umbrella-like needle clusters along the upper trunk
  const parts: THREE.BufferGeometry[] = [];
  const tiers = [
    { y: 7.4, rad: 3.1, n: 6, h: 0.72 },
    { y: 9.6, rad: 2.7, n: 6, h: 0.68 },
    { y: 11.4, rad: 2.25, n: 5, h: 0.62 },
    { y: 12.9, rad: 1.65, n: 5, h: 0.56 },
    { y: 13.9, rad: 1.25, n: 1, h: 0.9 },
  ];
  for (const tier of tiers) {
    for (let j = 0; j < tier.n; j++) {
      const ang = (j / tier.n) * Math.PI * 2 + tier.y * 0.45;
      const dist = tier.n === 1 ? 0 : tier.rad * 0.72;
      const tuft = new THREE.IcosahedronGeometry(tier.n === 1 ? tier.rad : 1.15, 0);
      tuft.scale(1.25, tier.h * 0.58, 1.0);
      tuft.rotateY(ang);
      tuft.rotateZ(tier.n === 1 ? 0 : 0.14);
      tuft.translate(Math.cos(ang) * dist, tier.y, Math.sin(ang) * dist);
      parts.push(normalizeForMerge(tuft));
      tuft.dispose();
    }
  }
  const foliage = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return { trunk, foliage };
}

/** 2. Ancient Broadleaf / Ginkgo Giant: buttressed forked boughs + irregular sunlit canopy domes */
function buildBroadleafGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const trunkParts: THREE.BufferGeometry[] = [];
  const baseCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.35, 0),
    new THREE.Vector3(-0.22, 2.2, 0.18),
    new THREE.Vector3(0.15, 4.6, -0.1),
  ]);
  const mainStem = normalizeForMerge(new THREE.TubeGeometry(baseCurve, 8, 0.52, 7, false));
  trunkParts.push(mainStem);

  // Flared buttress roots
  for (let r = 0; r < 4; r++) {
    const a = (r / 4) * Math.PI * 2 + 0.3;
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.cos(a) * 0.35, 1.7, Math.sin(a) * 0.35),
      new THREE.Vector3(Math.cos(a) * 0.9, 0.5, Math.sin(a) * 0.9),
      new THREE.Vector3(Math.cos(a) * 1.4, -0.4, Math.sin(a) * 1.4),
    ]);
    trunkParts.push(normalizeForMerge(new THREE.TubeGeometry(rootCurve, 5, 0.2, 5, false)));
  }

  // Asymmetric forked limbs
  const limbTargets = [
    new THREE.Vector3(2.8, 7.6, 1.6),
    new THREE.Vector3(-2.6, 8.2, 1.3),
    new THREE.Vector3(0.6, 8.9, -2.5),
    new THREE.Vector3(-1.1, 9.4, -0.4),
  ];
  const foliageParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < limbTargets.length; i++) {
    const end = limbTargets[i];
    const mid = new THREE.Vector3(end.x * 0.45, 5.8 + i * 0.25, end.z * 0.45);
    const lCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(0.1, 4.2, -0.1), mid, end]);
    trunkParts.push(normalizeForMerge(new THREE.TubeGeometry(lCurve, 6, 0.22, 6, false)));

    const crown = new THREE.IcosahedronGeometry(2.1 + (i % 2) * 0.4, 1);
    crown.scale(1.25, 0.66, 1.15);
    crown.translate(end.x, end.y + 0.5, end.z);
    foliageParts.push(normalizeForMerge(crown));
    crown.dispose();

    const subCrown = new THREE.IcosahedronGeometry(1.45, 0);
    subCrown.scale(1.15, 0.62, 1.1);
    subCrown.translate(end.x * 0.78 + (i % 2 === 0 ? 1.1 : -0.9), end.y - 0.35, end.z * 0.8 + 0.6);
    foliageParts.push(normalizeForMerge(subCrown));
    subCrown.dispose();
  }

  const trunk = mergeGeometries(trunkParts, false)!;
  const foliage = mergeGeometries(foliageParts, false)!;
  trunkParts.forEach((p) => p.dispose());
  foliageParts.forEach((p) => p.dispose());
  return { trunk, foliage };
}

/** 3. Prehistoric Cycad Palm: chunky fibrous curved trunk + arching serrated frond rosette */
function buildCycadGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.25, 0),
    new THREE.Vector3(0.15, 1.1, 0.1),
    new THREE.Vector3(-0.08, 2.35, 0.02),
  ]);
  const trunk = normalizeForMerge(new THREE.TubeGeometry(curve, 8, 0.38, 8, false));

  // Build individual arching palm fronds using extruded/curved tapered ribbons
  const fronds: THREE.BufferGeometry[] = [];
  const frondCount = 11;
  for (let i = 0; i < frondCount; i++) {
    const yaw = (i / frondCount) * Math.PI * 2 + (i % 2) * 0.14;
    const pitch = i % 2 === 0 ? 0.36 : 0.72;
    const len = i % 2 === 0 ? 2.55 : 2.15;

    const fGeo = new THREE.PlaneGeometry(0.68, len, 2, 6);
    const pos = fGeo.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const px = pos.getX(v);
      const py = pos.getY(v) + len * 0.5; // 0..len
      const t = py / len;
      const widthScale = Math.sin(t * Math.PI * 0.96) * (1 - t * 0.18);
      const droop = -t * t * 1.15;
      const curl = Math.abs(px) * 0.22; // V-shaped leaflet ridge
      pos.setXYZ(v, px * widthScale, droop + curl + t * pitch * 1.9, py);
    }
    fGeo.rotateY(yaw);
    fGeo.translate(-0.08, 2.32, 0.02);
    fGeo.computeVertexNormals();
    fronds.push(normalizeForMerge(fGeo));
    fGeo.dispose();
  }
  const foliage = mergeGeometries(fronds, false)!;
  fronds.forEach((f) => f.dispose());
  return { trunk, foliage };
}

/** 4. Bald Cypress / Swamp Tree: flared fluted swamp base + wispy layered horizontal boughs */
function buildCypressGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const parts: THREE.BufferGeometry[] = [];
  const stemCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.5, 0),
    new THREE.Vector3(0.18, 3.4, -0.15),
    new THREE.Vector3(-0.1, 7.6, 0.12),
    new THREE.Vector3(0.05, 11.2, -0.05),
  ]);
  const stem = normalizeForMerge(new THREE.TubeGeometry(stemCurve, 10, 0.42, 8, false));
  const sp = stem.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < sp.count; i++) {
    const y = sp.getY(i);
    const t = THREE.MathUtils.clamp((y + 0.5) / 11.7, 0, 1);
    const c = stemCurve.getPoint(t);
    const flare = t < 0.22 ? 1 + (0.22 - t) * 4.5 : THREE.MathUtils.lerp(1.0, 0.26, t);
    sp.setX(i, c.x + (sp.getX(i) - c.x) * flare);
    sp.setZ(i, c.z + (sp.getZ(i) - c.z) * flare);
  }
  stem.computeVertexNormals();
  parts.push(stem);

  // Cypress knees poking out around flooded base
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.5;
    const d = 1.25 + (k % 2) * 0.45;
    const knee = new THREE.ConeGeometry(0.16, 1.05 + (k % 3) * 0.25, 5);
    knee.translate(Math.cos(a) * d, 0.25, Math.sin(a) * d);
    parts.push(normalizeForMerge(knee));
    knee.dispose();
  }
  const trunk = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());

  // Organic irregular drooping canopy clusters
  const fParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const ang = (i / 9) * Math.PI * 2 + i * 0.5;
    const h = 6.0 + (i % 4) * 1.15 + Math.floor(i / 4) * 0.8;
    const pad = new THREE.IcosahedronGeometry(1.15 + (i % 3) * 0.38, 1);
    const pp = pad.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pp.count; v++) {
      const vx = pp.getX(v), vy = pp.getY(v), vz = pp.getZ(v);
      const j = 0.82 + fbm2(vx * 1.7 + i * 3.1, vz * 1.7 + vy * 1.1, 2) * 0.35;
      pp.setXYZ(v, vx * 1.38 * j, vy * 0.52 * j, vz * 1.25 * j);
    }
    pad.computeVertexNormals();
    pad.translate(Math.cos(ang) * (i === 8 ? 0 : 1.05 + (i % 2) * 0.55), h, Math.sin(ang) * (i === 8 ? 0 : 1.05 + (i % 2) * 0.55));
    fParts.push(normalizeForMerge(pad));
    pad.dispose();
  }
  const foliage = mergeGeometries(fParts, false)!;
  fParts.forEach((p) => p.dispose());
  return { trunk, foliage };
}

/** 5. Ground Fern Cluster */
function buildFernGeo(): THREE.BufferGeometry {
  const fronds: THREE.BufferGeometry[] = [];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const yaw = (i / n) * Math.PI * 2 + (i % 2) * 0.2;
    const len = 1.25 + (i % 3) * 0.28;
    const g = new THREE.PlaneGeometry(0.55, len, 2, 5);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const px = pos.getX(v);
      const py = pos.getY(v) + len * 0.5;
      const t = py / len;
      const w = Math.sin(t * Math.PI * 0.98) * (1 - t * 0.25);
      const y = t * 0.85 - t * t * 0.68;
      pos.setXYZ(v, px * w, y + Math.abs(px) * 0.1, py);
    }
    g.rotateY(yaw);
    g.computeVertexNormals();
    fronds.push(normalizeForMerge(g));
    g.dispose();
  }
  const merged = mergeGeometries(fronds, false)!;
  fronds.forEach((f) => f.dispose());
  return merged;
}

/** 6. Wind-swaying grass tuft (crossed curved blades) */
function buildGrassTuftGeo(): THREE.BufferGeometry {
  const blades: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) {
    const g = new THREE.PlaneGeometry(0.18, 0.85, 1, 3);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const y = pos.getY(v) + 0.425;
      const t = y / 0.85;
      pos.setX(v, pos.getX(v) * (1 - t * 0.82) + t * t * 0.08);
      pos.setY(v, y);
    }
    g.rotateY((i / 4) * Math.PI + (i % 2) * 0.35);
    g.translate((i - 1.5) * 0.12, 0, ((i % 2) - 0.5) * 0.18);
    g.computeVertexNormals();
    blades.push(normalizeForMerge(g));
    g.dispose();
  }
  const merged = mergeGeometries(blades, false)!;
  blades.forEach((b) => b.dispose());
  return merged;
}

/** 7. Stratified angular basalt boulder */
function buildBoulderGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.DodecahedronGeometry(1.0, 1);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const n = fbm2(vx * 2.1 + seed, vz * 2.1 - vy * 1.4, 2);
    const scale = 0.86 + n * 0.28;
    // Slightly flatten bottom & stratify top
    pos.setXYZ(i, vx * scale * 1.15, (vy > 0 ? vy * 0.78 : vy * 0.58) * scale, vz * scale);
  }
  g.computeVertexNormals();
  return g;
}

/** Add smooth wind sway vertex shader to foliage & grass materials while keeping full PBR shadows */
function applyWindSway(
  mat: THREE.MeshStandardMaterial,
  strength: number,
  heightScale: number,
  windUniforms: Array<{ value: number }>
): void {
  const uTime = { value: 0 };
  windUniforms.push(uTime);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uTime;
    shader.vertexShader =
      `uniform float uWindTime;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float hMask = clamp(transformed.y / ${heightScale.toFixed(2)}, 0.0, 1.0);
        float phase = uWindTime * 1.35 + transformed.x * 0.4 + transformed.z * 0.3;
        #ifdef USE_INSTANCING
          phase += instanceMatrix[3][0] * 0.17 + instanceMatrix[3][2] * 0.23;
        #endif
        transformed.x += sin(phase) * ${strength.toFixed(3)} * hMask * hMask;
        transformed.z += cos(phase * 0.82) * ${(strength * 0.6).toFixed(3)} * hMask * hMask;
        `
      );
  };
  mat.customProgramCacheKey = () => `primal-wind-${strength}-${heightScale}`;
}

export function buildPrehistoricFlora(textures: ProceduralTexturePack): FloraWorldHandles {
  const group = new THREE.Group();
  const obstacles: FloraObstacle[] = [];
  const herbs: HerbNode[] = [];
  const windTimeUniforms: Array<{ value: number }> = [];
  const rand = seededRand(202612);

  const barkMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.18,
    roughness: 0.92,
    metalness: 0.0,
  });

  const araucariaLeafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.02,
    flatShading: true,
  });
  applyWindSway(araucariaLeafMat, 0.14, 14.0, windTimeUniforms);

  const broadleafLeafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.74,
    metalness: 0.02,
    flatShading: true,
  });
  applyWindSway(broadleafLeafMat, 0.18, 10.0, windTimeUniforms);

  const cycadLeafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.65,
    metalness: 0.03,
    side: THREE.DoubleSide,
  });
  applyWindSway(cycadLeafMat, 0.16, 3.0, windTimeUniforms);

  const cypressLeafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.82,
    metalness: 0.02,
    flatShading: true,
  });
  applyWindSway(cypressLeafMat, 0.16, 11.0, windTimeUniforms);

  const fernMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.68,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  applyWindSway(fernMat, 0.18, 1.2, windTimeUniforms);

  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyWindSway(grassMat, 0.22, 0.85, windTimeUniforms);

  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x6f685c,
    bumpMap: textures.rockBump,
    bumpScale: 0.25,
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true,
  });

  const araGeos = buildAraucariaGeos();
  const broadGeos = buildBroadleafGeos();
  const cycadGeos = buildCycadGeos();
  const cypGeos = buildCypressGeos();
  const fernGeo = buildFernGeo();
  const grassGeo = buildGrassTuftGeo();
  const boulderGeoA = buildBoulderGeo(1.7);
  const boulderGeoB = buildBoulderGeo(9.4);

  const araMats: THREE.Matrix4[] = [];
  const broadMats: THREE.Matrix4[] = [];
  const cycadMats: THREE.Matrix4[] = [];
  const cypMats: THREE.Matrix4[] = [];
  const fernMats: THREE.Matrix4[] = [];
  const grassMats: THREE.Matrix4[] = [];
  const rockAMats: THREE.Matrix4[] = [];
  const rockBMats: THREE.Matrix4[] = [];

  const dummy = new THREE.Object3D();

  // Keep player spawn clearing (0, 16) and wide dramatic sightline across riverbank clear!
  const isClearSightline = (x: number, z: number): boolean => {
    if (Math.hypot(x - 0, z - 16) < 15.5) return true;
    if (Math.abs(x) < 17 && z > -10 && z < 20) return true;
    return false;
  };

  // Scatter diverse trees organically by biome (cypress near river, araucaria on ridges, broadleaf in groves)
  for (let i = 0; i < 420; i++) {
    const angle = rand() * Math.PI * 2;
    const rad = 10 + Math.pow(rand(), 0.72) * (PLAYABLE_RADIUS + 20);
    const x = Math.cos(angle) * rad;
    const z = Math.sin(angle) * rad;
    if (isClearSightline(x, z)) continue;

    const y = getTerrainHeight(x, z);
    const slope = getTerrainSlope(x, z);
    const river = getRiverFactor(x, z);
    if (slope > 0.27) continue;

    // Grove clumping via fBM
    const grove = fbm2(x * 0.045, z * 0.045, 2);
    if (grove < -0.32 && rad < PLAYABLE_RADIUS - 8) continue;

    // Prevent dense trunk overlap
    if (obstacles.some((o) => Math.hypot(o.x - x, o.z - z) < o.radius + 3.2)) continue;

    const yaw = rand() * Math.PI * 2;
    const leanX = (rand() - 0.5) * 0.1;
    const leanZ = (rand() - 0.5) * 0.1;
    const scale = 0.8 + rand() * 0.58;

    dummy.position.set(x, y - 0.12, z);
    dummy.rotation.set(leanX, yaw, leanZ);
    dummy.scale.set(scale * (0.92 + rand() * 0.16), scale * (0.88 + rand() * 0.24), scale * (0.92 + rand() * 0.16));
    dummy.updateMatrix();

    if (river > 0.38 && y > WATER_LEVEL - 0.55) {
      cypMats.push(dummy.matrix.clone());
      obstacles.push({ x, z, radius: 0.75 * scale });
    } else if (y < WATER_LEVEL + 0.15) {
      continue;
    } else if (y > 4.2 || grove > 0.25) {
      if (rand() < 0.62) {
        araMats.push(dummy.matrix.clone());
        obstacles.push({ x, z, radius: 0.65 * scale });
      } else {
        broadMats.push(dummy.matrix.clone());
        obstacles.push({ x, z, radius: 0.9 * scale });
      }
    } else {
      const rPick = rand();
      if (rPick < 0.38) {
        cycadMats.push(dummy.matrix.clone());
        obstacles.push({ x, z, radius: 0.55 * scale });
      } else if (rPick < 0.72) {
        broadMats.push(dummy.matrix.clone());
        obstacles.push({ x, z, radius: 0.9 * scale });
      } else {
        araMats.push(dummy.matrix.clone());
        obstacles.push({ x, z, radius: 0.65 * scale });
      }
    }
  }

  // Stratified boulders & dramatic rock outcrops framing the caldera
  for (let i = 0; i < 110; i++) {
    const angle = rand() * Math.PI * 2;
    const rad = i < 45 ? 16 + rand() * (PLAYABLE_RADIUS - 20) : PLAYABLE_RADIUS - 6 + rand() * 24;
    const x = Math.cos(angle) * rad;
    const z = Math.sin(angle) * rad;
    if (isClearSightline(x, z)) continue;

    const y = getTerrainHeight(x, z);
    const s = i < 45 ? 0.9 + rand() * 1.9 : 2.6 + rand() * 4.4;
    dummy.position.set(x, y - s * 0.25, z);
    dummy.rotation.set((rand() - 0.5) * 0.4, rand() * Math.PI * 2, (rand() - 0.5) * 0.4);
    dummy.scale.set(s * (0.85 + rand() * 0.45), s * (0.7 + rand() * 0.55), s * (0.85 + rand() * 0.45));
    dummy.updateMatrix();
    if (rand() < 0.5) rockAMats.push(dummy.matrix.clone());
    else rockBMats.push(dummy.matrix.clone());
    if (rad < PLAYABLE_RADIUS - 4) {
      obstacles.push({ x, z, radius: s * 0.95 });
    }
  }

  // Fallen mossy logs for rich ground storytelling
  const logGeo = new THREE.CylinderGeometry(0.32, 0.42, 6.2, 8);
  logGeo.rotateZ(Math.PI / 2);
  const logMats: THREE.Matrix4[] = [];
  for (let i = 0; i < 18; i++) {
    const a = rand() * Math.PI * 2;
    const r = 18 + rand() * (PLAYABLE_RADIUS - 32);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (isClearSightline(x, z) || getRiverFactor(x, z) > 0.6) continue;
    const y = getTerrainHeight(x, z);
    dummy.position.set(x, y + 0.14, z);
    dummy.rotation.set((rand() - 0.5) * 0.1, rand() * Math.PI, (rand() - 0.5) * 0.15);
    const s = 0.85 + rand() * 0.55;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    logMats.push(dummy.matrix.clone());
  }

  // Lush ground ferns near trees and riverbanks
  for (let i = 0; i < 420; i++) {
    const a = rand() * Math.PI * 2;
    const r = 4 + Math.pow(rand(), 0.78) * (PLAYABLE_RADIUS - 4);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.12 || getTerrainSlope(x, z) > 0.28) continue;
    // Slight thinning right inside soft mudflat so footprints stay super clear!
    if (getRiverFactor(x, z) > 0.55 && rand() < 0.72) continue;

    const s = 0.7 + rand() * 1.15;
    dummy.position.set(x, y - 0.06, z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    dummy.scale.set(s, s * (0.8 + rand() * 0.4), s);
    dummy.updateMatrix();
    fernMats.push(dummy.matrix.clone());
  }

  // Wind-swaying prehistoric grass tufts across meadows
  for (let i = 0; i < 1100; i++) {
    const a = rand() * Math.PI * 2;
    const r = 3 + Math.pow(rand(), 0.75) * (PLAYABLE_RADIUS - 6);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.35 || getTerrainSlope(x, z) > 0.22) continue;
    // Leave bare mudflat banks exposed so footprints shine dramatically!
    if (getRiverFactor(x, z) > 0.35) continue;

    const s = 0.8 + rand() * 0.9;
    dummy.position.set(x, y - 0.05, z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    dummy.scale.set(s, s * (0.75 + rand() * 0.55), s);
    dummy.updateMatrix();
    grassMats.push(dummy.matrix.clone());
  }

  const allInstanced: THREE.InstancedMesh[] = [];
  const addInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    palette: number[],
    castShadow: boolean,
    receiveShadow = true
  ) => {
    if (mats.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, mats.length);
    const col = new THREE.Color();
    for (let i = 0; i < mats.length; i++) {
      mesh.setMatrixAt(i, mats[i]);
      const baseHex = palette[Math.floor(rand() * palette.length)];
      col.setHex(baseHex);
      // Organic ±12% lightness variation so nothing looks cloned
      const jitter = 0.88 + rand() * 0.24;
      col.multiplyScalar(jitter);
      mesh.setColorAt(i, col);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.computeBoundingSphere();
    group.add(mesh);
    allInstanced.push(mesh);
  };

  addInstanced(araGeos.trunk, barkMat, araMats, [0xffffff, 0xded3c1, 0xc9b9a3], true);
  addInstanced(araGeos.foliage, araucariaLeafMat, araMats, [0x26442f, 0x2f4f32, 0x1f3a29, 0x355736], true);

  addInstanced(broadGeos.trunk, barkMat, broadMats, [0xffffff, 0xd8cdb8, 0xcab89d], true);
  addInstanced(broadGeos.foliage, broadleafLeafMat, broadMats, [0x4c6829, 0x627428, 0x3e5c2b, 0x7a7d2b, 0x526b32], true);

  addInstanced(cycadGeos.trunk, barkMat, cycadMats, [0xd4c0a4, 0xc4aa89, 0xb89f80], true);
  addInstanced(cycadGeos.foliage, cycadLeafMat, cycadMats, [0x3c6b2d, 0x4c7c32, 0x2e5b27, 0x588235], true);

  addInstanced(cypGeos.trunk, barkMat, cypMats, [0xd1c7b8, 0xbfb4a3], true);
  addInstanced(cypGeos.foliage, cypressLeafMat, cypMats, [0x5d6e35, 0x7a652d, 0x4b5f31, 0x8b6c30], true);

  addInstanced(logGeo, barkMat, logMats, [0x9e8c72, 0x84765e, 0x736c52], true);
  addInstanced(fernGeo, fernMat, fernMats, [0x3c6f2e, 0x4e8433, 0x2d5e26, 0x668e32], false);
  addInstanced(grassGeo, grassMat, grassMats, [0x597329, 0x6d7f2c, 0x476326, 0x858435], false);

  addInstanced(boulderGeoA, rockMat, rockAMats, [0xffffff, 0xe0d8cb, 0xc5bfb5], true);
  addInstanced(boulderGeoB, rockMat, rockBMats, [0xd4cbc0, 0xbcb5a8, 0xe6ddd0], true);

  // Harvestable glowing amber-berry healing herbs across the valley
  const herbStemMat = new THREE.MeshStandardMaterial({ color: 0x2f5e2c, roughness: 0.72 });
  const herbGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffa63d,
    emissive: 0xe66a17,
    emissiveIntensity: 1.45,
    roughness: 0.25,
    metalness: 0.1,
  });
  const herbLeafGeo = addColor(normalizeForMerge(new THREE.ConeGeometry(0.18, 0.72, 5)), 1, 1, 1);
  const herbBerryGeo = new THREE.OctahedronGeometry(0.24, 1);

  const herbSpots: Array<[number, number]> = [
    [-9, 14], [14, 18], [-26, 4], [28, -4], [-18, -24],
    [16, -28], [0, -18], [-38, 22], [36, 20], [4, -46],
    [-46, -16], [46, -24],
  ];
  herbSpots.forEach(([hx, hz], idx) => {
    const hy = getTerrainHeight(hx, hz);
    const hg = new THREE.Group();
    hg.position.set(hx, hy, hz);

    for (let l = 0; l < 4; l++) {
      const leaf = new THREE.Mesh(herbLeafGeo, herbStemMat);
      const a = (l / 4) * Math.PI * 2;
      leaf.position.set(Math.cos(a) * 0.22, 0.22, Math.sin(a) * 0.22);
      leaf.rotation.set(Math.sin(a) * 0.65, a, -Math.cos(a) * 0.65);
      hg.add(leaf);
    }

    const berry = new THREE.Mesh(herbBerryGeo, herbGlowMat);
    berry.position.y = 0.72;
    hg.add(berry);

    group.add(hg);
    herbs.push({ id: idx, x: hx, y: hy, z: hz, collected: false, respawnTimer: 0, mesh: hg });
  });

  // Dramatic prehistoric volcanic stone arch landmark framing the northern horizon vista!
  const archGroup = new THREE.Group();
  const archZ = -58;
  const archY = getTerrainHeight(0, archZ);
  const archCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-23, -5, 1),
    new THREE.Vector3(-18, 9, 2.5),
    new THREE.Vector3(-11, 18, 0.5),
    new THREE.Vector3(1, 21.5, -1.0),
    new THREE.Vector3(12, 18.5, -2.0),
    new THREE.Vector3(19, 8.5, 0.5),
    new THREE.Vector3(24, -5, 2.2),
  ]);
  const archGeo = new THREE.TubeGeometry(archCurve, 34, 4.2, 10, false);
  const aPos = archGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < aPos.count; i++) {
    const ax = aPos.getX(i), ay = aPos.getY(i), az = aPos.getZ(i);
    const n1 = fbm2(ax * 0.14 + ay * 0.11, az * 0.18 + ay * 0.09, 3);
    const n2 = fbm2(ax * 0.32 - ay * 0.2, az * 0.28, 2);
    const strata = Math.sin(ay * 0.9 + n1 * 3.0) * 0.65;
    aPos.setXYZ(
      i,
      ax + n1 * 2.4 + strata * 0.6,
      ay + n1 * 1.8 + n2 * 0.9,
      az + n1 * 2.8 + n2 * 1.1
    );
  }
  archGeo.computeVertexNormals();
  const archMesh = new THREE.Mesh(archGeo, rockMat);
  archMesh.position.set(0, archY, archZ);
  archMesh.castShadow = true;
  archMesh.receiveShadow = true;
  archGroup.add(archMesh);
  group.add(archGroup);

  return {
    group,
    obstacles,
    herbs,
    windTimeUniforms,
    dispose: () => {
      araGeos.trunk.dispose();
      araGeos.foliage.dispose();
      broadGeos.trunk.dispose();
      broadGeos.foliage.dispose();
      cycadGeos.trunk.dispose();
      cycadGeos.foliage.dispose();
      cypGeos.trunk.dispose();
      cypGeos.foliage.dispose();
      logGeo.dispose();
      fernGeo.dispose();
      grassGeo.dispose();
      boulderGeoA.dispose();
      boulderGeoB.dispose();
      archGeo.dispose();
      herbLeafGeo.dispose();
      herbBerryGeo.dispose();
      barkMat.dispose();
      araucariaLeafMat.dispose();
      broadleafLeafMat.dispose();
      cycadLeafMat.dispose();
      cypressLeafMat.dispose();
      fernMat.dispose();
      grassMat.dispose();
      rockMat.dispose();
      herbStemMat.dispose();
      herbGlowMat.dispose();
      allInstanced.forEach((m) => m.dispose());
    },
  };
}
