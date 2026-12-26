import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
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

function normalizeForMerge(g: THREE.BufferGeometry, keepColor = false): THREE.BufferGeometry {
  const nonIdx = g.index ? g.toNonIndexed() : g.clone();
  if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
  for (const key of Object.keys(nonIdx.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv' && !(keepColor && key === 'color')) {
      nonIdx.deleteAttribute(key);
    }
  }
  if (!nonIdx.attributes.uv) {
    const count = nonIdx.attributes.position.count;
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return nonIdx;
}

/** Curved botanical foliage card preserving UVs for alpha-cutout leaf spray textures */
function createCurvedLeafCard(width: number, height: number, archDrop = 0.25): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(width, height, 2, 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = x / (width * 0.5);
    const ny = y / (height * 0.5);
    // Gentle dome/arch curvature catches sunlight naturally from every camera angle
    pos.setZ(i, -(nx * nx + ny * ny) * archDrop);
  }
  g.computeVertexNormals();
  return g;
}

/** Multi-angle intersecting cluster of matte alpha-cutout cards (ZERO glossy green glass balls!) */
function createFoliageCardCluster(
  center: THREE.Vector3,
  size: number,
  cardCount: number,
  rand: () => number,
  archDrop = 0.35
): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < cardCount; i++) {
    const card = createCurvedLeafCard(size * (0.85 + rand() * 0.3), size * (0.85 + rand() * 0.3), archDrop);
    // Mix horizontal umbrellas, tilted canopies, and vertical cross-cards for rich 3D volume
    const pitch = i < 2 ? -Math.PI * 0.42 + (rand() - 0.5) * 0.35 : (rand() - 0.5) * 1.15;
    const yaw = (i / cardCount) * Math.PI * 2 + rand() * 0.4;
    const roll = (rand() - 0.5) * 0.5;
    card.rotateX(pitch);
    card.rotateY(yaw);
    card.rotateZ(roll);
    card.translate(
      center.x + (rand() - 0.5) * size * 0.45,
      center.y + (rand() - 0.5) * size * 0.25,
      center.z + (rand() - 0.5) * size * 0.45
    );
    parts.push(normalizeForMerge(card));
    card.dispose();
  }
  return parts;
}

/** 1. Araucaria (Monkey-Puzzle Pine): curved trunk + real radial branch arms + spiky needle alpha cards */
function buildAraucariaGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const rand = seededRand(1122);
  const trunkParts: THREE.BufferGeometry[] = [];
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.35, 0),
    new THREE.Vector3(0.22, 4.4, 0.14),
    new THREE.Vector3(-0.16, 9.2, -0.18),
    new THREE.Vector3(0.06, 13.8, 0.04),
  ]);
  const stem = normalizeForMerge(new THREE.TubeGeometry(curve, 12, 0.34, 8, false));
  const tPos = stem.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    const t = THREE.MathUtils.clamp(y / 13.8, 0, 1);
    const center = curve.getPoint(t);
    const taper = THREE.MathUtils.lerp(1.48, 0.28, t);
    tPos.setX(i, center.x + (tPos.getX(i) - center.x) * taper);
    tPos.setZ(i, center.z + (tPos.getZ(i) - center.z) * taper);
  }
  stem.computeVertexNormals();
  trunkParts.push(stem);

  const foliageParts: THREE.BufferGeometry[] = [];
  const tiers = [
    { y: 7.4, rad: 3.3, n: 6, card: 2.5 },
    { y: 9.5, rad: 2.85, n: 6, card: 2.3 },
    { y: 11.4, rad: 2.25, n: 5, card: 2.0 },
    { y: 12.9, rad: 1.55, n: 4, card: 1.75 },
  ];

  for (const tier of tiers) {
    const stemPt = curve.getPoint(THREE.MathUtils.clamp(tier.y / 13.8, 0, 1));
    for (let j = 0; j < tier.n; j++) {
      const ang = (j / tier.n) * Math.PI * 2 + tier.y * 0.6;
      const tip = new THREE.Vector3(
        stemPt.x + Math.cos(ang) * tier.rad,
        tier.y + 0.55 + (rand() - 0.5) * 0.25,
        stemPt.z + Math.sin(ang) * tier.rad
      );
      const mid = new THREE.Vector3(
        stemPt.x + Math.cos(ang) * tier.rad * 0.55,
        tier.y - 0.28,
        stemPt.z + Math.sin(ang) * tier.rad * 0.55
      );
      const armCurve = new THREE.CatmullRomCurve3([stemPt.clone(), mid, tip]);
      trunkParts.push(normalizeForMerge(new THREE.TubeGeometry(armCurve, 5, 0.09, 5, false)));

      // Tip spiky alpha-cutout pine needle cluster
      foliageParts.push(...createFoliageCardCluster(tip, tier.card, 4, rand, 0.22));
      // Mid-branch needle cluster for natural fullness
      foliageParts.push(...createFoliageCardCluster(mid.clone().add(new THREE.Vector3(0, 0.22, 0)), tier.card * 0.72, 2, rand, 0.16));
    }
  }
  // Crown apex needle spray
  foliageParts.push(...createFoliageCardCluster(new THREE.Vector3(0.06, 13.9, 0.04), 2.5, 5, rand, 0.25));

  const trunk = mergeGeometries(trunkParts, false)!;
  const foliage = mergeGeometries(foliageParts, false)!;
  trunkParts.forEach((p) => p.dispose());
  foliageParts.forEach((p) => p.dispose());
  return { trunk, foliage };
}

/** 2. Ancient Ginkgo / Broadleaf Giant: buttressed forked limbs + layered fan-leaf alpha cards */
function buildBroadleafGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const rand = seededRand(2233);
  const trunkParts: THREE.BufferGeometry[] = [];
  const baseCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.35, 0),
    new THREE.Vector3(-0.22, 2.2, 0.18),
    new THREE.Vector3(0.14, 4.6, -0.1),
  ]);
  const mainStem = normalizeForMerge(new THREE.TubeGeometry(baseCurve, 8, 0.5, 8, false));
  trunkParts.push(mainStem);

  for (let r = 0; r < 5; r++) {
    const a = (r / 5) * Math.PI * 2 + 0.25;
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.cos(a) * 0.35, 1.85, Math.sin(a) * 0.35),
      new THREE.Vector3(Math.cos(a) * 0.92, 0.55, Math.sin(a) * 0.92),
      new THREE.Vector3(Math.cos(a) * 1.45, -0.4, Math.sin(a) * 1.45),
    ]);
    trunkParts.push(normalizeForMerge(new THREE.TubeGeometry(rootCurve, 5, 0.18, 5, false)));
  }

  const limbTargets = [
    new THREE.Vector3(3.1, 7.6, 1.8),
    new THREE.Vector3(-2.9, 8.2, 1.4),
    new THREE.Vector3(0.9, 8.9, -2.8),
    new THREE.Vector3(-1.4, 9.5, -0.4),
    new THREE.Vector3(1.6, 7.2, -1.8),
    new THREE.Vector3(-1.8, 6.8, -2.1),
  ];
  const foliageParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < limbTargets.length; i++) {
    const end = limbTargets[i];
    const mid = new THREE.Vector3(end.x * 0.5, 5.7 + i * 0.18, end.z * 0.5);
    const lCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(0.1, 4.3, -0.1), mid, end]);
    trunkParts.push(normalizeForMerge(new THREE.TubeGeometry(lCurve, 6, 0.19, 6, false)));

    // Sub-fork twigs radiating off each main limb
    const twig = end.clone().add(new THREE.Vector3((rand() - 0.5) * 2.2, 0.8 + rand() * 0.8, (rand() - 0.5) * 2.2));
    trunkParts.push(
      normalizeForMerge(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([mid, end, twig]), 4, 0.08, 5, false))
    );

    foliageParts.push(...createFoliageCardCluster(end, 3.25, 6, rand, 0.4));
    foliageParts.push(...createFoliageCardCluster(twig, 2.55, 4, rand, 0.3));
  }

  const trunk = mergeGeometries(trunkParts, false)!;
  const foliage = mergeGeometries(foliageParts, false)!;
  trunkParts.forEach((p) => p.dispose());
  foliageParts.forEach((p) => p.dispose());
  return { trunk, foliage };
}

/** 3. Prehistoric Cycad Palm: chunky fibrous curved trunk + serrated alpha-cutout fern frond rosette */
function buildCycadGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.25, 0),
    new THREE.Vector3(0.14, 1.1, 0.08),
    new THREE.Vector3(-0.08, 2.38, 0.02),
  ]);
  const trunk = normalizeForMerge(new THREE.TubeGeometry(curve, 8, 0.36, 8, false));

  const fronds: THREE.BufferGeometry[] = [];
  const frondCount = 13;
  for (let i = 0; i < frondCount; i++) {
    const yaw = (i / frondCount) * Math.PI * 2 + (i % 2) * 0.14;
    const pitch = i % 2 === 0 ? 0.36 : 0.72;
    const len = i % 2 === 0 ? 2.75 : 2.25;

    const fGeo = new THREE.PlaneGeometry(1.15, len, 2, 6);
    const pos = fGeo.attributes.position as THREE.BufferAttribute;
    const uv = fGeo.attributes.uv as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const px = pos.getX(v);
      const py = pos.getY(v) + len * 0.5;
      const t = py / len;
      const droop = -t * t * 1.18;
      const vFold = Math.abs(px) * 0.16;
      pos.setXYZ(v, px, droop + vFold + t * pitch * 1.85, py);
      // Map UV correctly so stem starts at base (v=0) and tip reaches top (v=1)
      uv.setY(v, t);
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

/** 4. Bald Cypress / Swamp Tree: fluted knees + layered horizontal limbs draped with feathery needle curtains */
function buildCypressGeos(): { trunk: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const rand = seededRand(3344);
  const parts: THREE.BufferGeometry[] = [];
  const stemCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.5, 0),
    new THREE.Vector3(0.18, 3.4, -0.15),
    new THREE.Vector3(-0.1, 7.6, 0.12),
    new THREE.Vector3(0.05, 11.4, -0.05),
  ]);
  const stem = normalizeForMerge(new THREE.TubeGeometry(stemCurve, 10, 0.4, 8, false));
  const sp = stem.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < sp.count; i++) {
    const y = sp.getY(i);
    const t = THREE.MathUtils.clamp((y + 0.5) / 11.9, 0, 1);
    const c = stemCurve.getPoint(t);
    const flare = t < 0.22 ? 1 + (0.22 - t) * 4.2 : THREE.MathUtils.lerp(1.0, 0.24, t);
    sp.setX(i, c.x + (sp.getX(i) - c.x) * flare);
    sp.setZ(i, c.z + (sp.getZ(i) - c.z) * flare);
  }
  stem.computeVertexNormals();
  parts.push(stem);

  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.5;
    const d = 1.25 + (k % 2) * 0.45;
    const knee = new THREE.ConeGeometry(0.15, 0.95 + (k % 3) * 0.22, 5);
    knee.translate(Math.cos(a) * d, 0.22, Math.sin(a) * d);
    parts.push(normalizeForMerge(knee));
    knee.dispose();
  }

  // Hanging feathery alpha-cutout needle curtains draped off real lateral limbs
  const fParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + i * 0.4;
    const h = 5.4 + i * 0.72;
    const stemPt = stemCurve.getPoint(THREE.MathUtils.clamp((h + 0.5) / 11.9, 0, 1));
    const reach = (1 - i / 11) * 3.1 + 0.85;
    const tip = new THREE.Vector3(stemPt.x + Math.cos(ang) * reach, h + 0.15, stemPt.z + Math.sin(ang) * reach);
    parts.push(
      normalizeForMerge(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([stemPt, tip]), 4, 0.1, 5, false))
    );

    // Pair of intersecting hanging weeping curtain cards along each branch
    for (let cIdx = 0; cIdx < 2; cIdx++) {
      const curtain = new THREE.PlaneGeometry(2.65, 2.35, 2, 2);
      curtain.translate(0, -1.05, 0);
      curtain.rotateY(ang + (cIdx === 0 ? 0.35 : -0.85) + (rand() - 0.5) * 0.3);
      curtain.translate(
        THREE.MathUtils.lerp(stemPt.x, tip.x, 0.65),
        h + 0.1,
        THREE.MathUtils.lerp(stemPt.z, tip.z, 0.65)
      );
      fParts.push(normalizeForMerge(curtain));
      curtain.dispose();
    }
  }

  const trunk = mergeGeometries(parts, false)!;
  const foliage = mergeGeometries(fParts, false)!;
  parts.forEach((p) => p.dispose());
  fParts.forEach((p) => p.dispose());
  return { trunk, foliage };
}

/** 5. Ground Fern Cluster with crisp serrated alpha-cutout pinnae */
function buildFernGeo(): THREE.BufferGeometry {
  const fronds: THREE.BufferGeometry[] = [];
  const n = 8;
  for (let i = 0; i < n; i++) {
    const yaw = (i / n) * Math.PI * 2 + (i % 2) * 0.18;
    const len = 1.45 + (i % 3) * 0.32;
    const g = new THREE.PlaneGeometry(0.95, len, 2, 5);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const px = pos.getX(v);
      const py = pos.getY(v) + len * 0.5;
      const t = py / len;
      const y = t * 0.92 - t * t * 0.72;
      pos.setXYZ(v, px, y + Math.abs(px) * 0.08, py);
      uv.setY(v, t);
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

/** 6. Lush curved multi-blade meadow grass clump with baked root-to-tip linear vertex color gradient */
function buildGrassTuftGeo(): THREE.BufferGeometry {
  const rand = seededRand(7741);
  const blades: THREE.BufferGeometry[] = [];
  const rootCol = new THREE.Color(0.24, 0.34, 0.11);
  const midCol = new THREE.Color(0.62, 0.78, 0.28);
  const tipCol = new THREE.Color(1.00, 1.00, 0.52);
  const cTmp = new THREE.Color();

  const bladeCount = 9;
  for (let i = 0; i < bladeCount; i++) {
    const h = 0.62 + rand() * 0.42;
    const w = 0.085 + rand() * 0.04;
    const g = new THREE.PlaneGeometry(w, h, 1, 3);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const lean = 0.18 + rand() * 0.34;
    const yaw = (i / bladeCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const ox = Math.cos(yaw) * (0.04 + rand() * 0.16);
    const oz = Math.sin(yaw) * (0.04 + rand() * 0.16);

    for (let v = 0; v < pos.count; v++) {
      const y = Math.max(0, pos.getY(v) + h * 0.5);
      const t = THREE.MathUtils.clamp(y / h, 0, 1);
      // Taper cleanly to a pointed curved blade tip (clamped so Math.pow never returns NaN!)
      const taper = 1.0 - Math.pow(t, 1.35) * 0.92;
      const px = pos.getX(v) * taper;
      const bendZ = t * t * lean;
      const bentY = y * (1.0 - t * 0.12);
      pos.setXYZ(v, px, bentY, bendZ);

      if (t < 0.5) {
        cTmp.copy(rootCol).lerp(midCol, t * 2.0);
      } else {
        cTmp.copy(midCol).lerp(tipCol, (t - 0.5) * 2.0);
      }
      colors[v * 3] = cTmp.r;
      colors[v * 3 + 1] = cTmp.g;
      colors[v * 3 + 2] = cTmp.b;
    }

    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.rotateY(yaw);
    g.translate(ox, 0, oz);
    g.computeVertexNormals();
    blades.push(normalizeForMerge(g, true));
    g.dispose();
  }
  const merged = mergeGeometries(blades, false)!;
  blades.forEach((b) => b.dispose());
  return merged;
}

/** 6b. Tall slender riverbank reed / sedge clump for natural shoreline silhouettes */
function buildReedClumpGeo(): THREE.BufferGeometry {
  const rand = seededRand(8831);
  const stalks: THREE.BufferGeometry[] = [];
  const rootCol = new THREE.Color(0.18, 0.24, 0.08);
  const midCol = new THREE.Color(0.46, 0.58, 0.20);
  const tipCol = new THREE.Color(0.92, 0.80, 0.36);
  const cTmp = new THREE.Color();

  for (let i = 0; i < 8; i++) {
    const h = 1.35 + rand() * 0.85;
    const w = 0.075 + rand() * 0.025;
    const g = new THREE.PlaneGeometry(w, h, 1, 4);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const yaw = (i / 8) * Math.PI * 2 + (rand() - 0.5) * 0.35;
    const arch = 0.25 + rand() * 0.45;
    const ox = (rand() - 0.5) * 0.36;
    const oz = (rand() - 0.5) * 0.36;

    for (let v = 0; v < pos.count; v++) {
      const y = pos.getY(v) + h * 0.5;
      const t = y / h;
      pos.setXYZ(v, pos.getX(v) * (1.0 - t * 0.9), y * (1.0 - t * 0.1), t * t * arch);
      if (t < 0.55) {
        cTmp.copy(rootCol).lerp(midCol, t / 0.55);
      } else {
        cTmp.copy(midCol).lerp(tipCol, (t - 0.55) / 0.45);
      }
      colors[v * 3] = cTmp.r;
      colors[v * 3 + 1] = cTmp.g;
      colors[v * 3 + 2] = cTmp.b;
    }

    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.rotateY(yaw);
    g.translate(ox, 0, oz);
    g.computeVertexNormals();
    stalks.push(normalizeForMerge(g, true));
    g.dispose();
  }
  const merged = mergeGeometries(stalks, false)!;
  stalks.forEach((s) => s.dispose());
  return merged;
}

/** 6c. Smooth water-worn rounded river pebble / cobble */
function buildPebbleGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.28, 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const n = fbm2(vx * 3.8 + seed, vz * 3.8 - vy * 2.1, 2);
    const s = 0.88 + n * 0.18;
    pos.setXYZ(i, vx * s * 1.28, vy * s * 0.44, vz * s * 0.96);
  }
  g.computeVertexNormals();
  return g;
}

/** 7. Stratified angular basalt boulder */
function buildBoulderGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.DodecahedronGeometry(1.0, 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const n = fbm2(vx * 2.1 + seed, vz * 2.1 - vy * 1.4, 3);
    const strata = Math.sin(vy * 5.0 + seed) * 0.08;
    const scale = 0.86 + n * 0.28 + strata;
    pos.setXYZ(i, vx * scale * 1.15, (vy > 0 ? vy * 0.78 : vy * 0.56) * scale, vz * scale);
  }
  g.computeVertexNormals();
  return g;
}

function applyWindSway(
  mat: THREE.MeshStandardMaterial,
  strength: number,
  heightScale: number,
  windUniforms: Array<{ value: number }>,
  cacheKey: string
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
  mat.customProgramCacheKey = () => cacheKey;
}

function makeAlphaFoliageMat(
  map: THREE.CanvasTexture,
  strength: number,
  heightScale: number,
  windUniforms: Array<{ value: number }>,
  cacheKey: string
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.12, // Eliminates any glossy glass-ball reflections!
  });
  applyWindSway(mat, strength, heightScale, windUniforms, cacheKey);
  return mat;
}

function applyGrassShader(
  mat: THREE.MeshStandardMaterial,
  strength: number,
  heightScale: number,
  sunDir: THREE.Vector3,
  windUniforms: Array<{ value: number }>,
  cacheKey: string
): void {
  const uTime = { value: 0 };
  windUniforms.push(uTime);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uTime;
    shader.uniforms.uSunDir = { value: sunDir.clone().normalize() };
    shader.vertexShader =
      `uniform float uWindTime;\nvarying float vBladeH;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float hMask = clamp(transformed.y / ${heightScale.toFixed(2)}, 0.0, 1.0);
        vBladeH = hMask;
        float phase = uWindTime * 1.45 + transformed.x * 0.5 + transformed.z * 0.35;
        #ifdef USE_INSTANCING
          phase += instanceMatrix[3][0] * 0.19 + instanceMatrix[3][2] * 0.25;
        #endif
        transformed.x += sin(phase) * ${strength.toFixed(3)} * hMask * hMask;
        transformed.z += cos(phase * 0.78) * ${(strength * 0.65).toFixed(3)} * hMask * hMask;
        `
      );
    shader.fragmentShader =
      `uniform vec3 uSunDir;\nvarying float vBladeH;\n` +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
        // Grounded root AO + warm sunlit chlorophyll translucency in linear HDR space
        float baseAO = mix(0.68, 1.08, vBladeH);
        outgoingLight *= baseAO;
        vec3 vDir = normalize(vViewPosition);
        vec3 sunView = normalize(mat3(viewMatrix) * uSunDir);
        float trans = pow(clamp(dot(vDir, -sunView), 0.0, 1.0), 2.2) * vBladeH;
        outgoingLight += vec3(0.28, 0.36, 0.06) * trans * 0.65;
        #include <opaque_fragment>
        `
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
}

export function buildPrehistoricFlora(
  textures: ProceduralTexturePack,
  sunDirection?: THREE.Vector3
): FloraWorldHandles {
  const sunDir = sunDirection ? sunDirection.clone().normalize() : new THREE.Vector3(0.85, 0.48, 0.15).normalize();
  const group = new THREE.Group();
  const obstacles: FloraObstacle[] = [];
  const herbs: HerbNode[] = [];
  const windTimeUniforms: Array<{ value: number }> = [];
  const rand = seededRand(202612);

  const barkMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.22,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.14,
  });

  const araucariaLeafMat = makeAlphaFoliageMat(textures.leafAraucaria, 0.12, 14.0, windTimeUniforms, 'primal-leaf-ara-v2');
  const broadleafLeafMat = makeAlphaFoliageMat(textures.leafBroadleaf, 0.16, 10.0, windTimeUniforms, 'primal-leaf-broad-v2');
  const cypressLeafMat = makeAlphaFoliageMat(textures.leafCypress, 0.18, 11.0, windTimeUniforms, 'primal-leaf-cyp-v2');
  const fernLeafMat = makeAlphaFoliageMat(textures.leafFern, 0.16, 2.2, windTimeUniforms, 'primal-leaf-fern-v2');

  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.0,
    envMapIntensity: 0.26,
    side: THREE.DoubleSide,
  });
  applyGrassShader(grassMat, 0.16, 0.85, sunDir, windTimeUniforms, 'primal-grass-v4');

  const reedMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.76,
    metalness: 0.0,
    envMapIntensity: 0.26,
    side: THREE.DoubleSide,
  });
  applyGrassShader(reedMat, 0.26, 1.85, sunDir, windTimeUniforms, 'primal-reed-v2');

  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x746b5e,
    bumpMap: textures.rockBump,
    bumpScale: 0.34,
    roughness: 0.92,
    metalness: 0.02,
    envMapIntensity: 0.24,
  });

  const pebbleMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    bumpMap: textures.rockBump,
    bumpScale: 0.16,
    roughness: 0.52,
    metalness: 0.02,
    envMapIntensity: 0.34,
  });

  const araGeos = buildAraucariaGeos();
  const broadGeos = buildBroadleafGeos();
  const cycadGeos = buildCycadGeos();
  const cypGeos = buildCypressGeos();
  const fernGeo = buildFernGeo();
  const grassGeo = buildGrassTuftGeo();
  const reedGeo = buildReedClumpGeo();
  const pebbleGeo = buildPebbleGeo(3.2);
  const boulderGeoA = buildBoulderGeo(1.7);
  const boulderGeoB = buildBoulderGeo(9.4);

  const araMats: THREE.Matrix4[] = [];
  const broadMats: THREE.Matrix4[] = [];
  const cycadMats: THREE.Matrix4[] = [];
  const cypMats: THREE.Matrix4[] = [];
  const fernMats: THREE.Matrix4[] = [];
  const grassMats: THREE.Matrix4[] = [];
  const reedMats: THREE.Matrix4[] = [];
  const pebbleMats: THREE.Matrix4[] = [];
  const rockAMats: THREE.Matrix4[] = [];
  const rockBMats: THREE.Matrix4[] = [];

  const dummy = new THREE.Object3D();

  const isClearSightline = (x: number, z: number): boolean => {
    if (Math.hypot(x - 0, z - 16) < 15.5) return true;
    if (Math.abs(x) < 17 && z > -10 && z < 20) return true;
    return false;
  };

  for (let i = 0; i < 400; i++) {
    const angle = rand() * Math.PI * 2;
    const rad = 10 + Math.pow(rand(), 0.72) * (PLAYABLE_RADIUS + 20);
    const x = Math.cos(angle) * rad;
    const z = Math.sin(angle) * rad;
    if (isClearSightline(x, z)) continue;

    const y = getTerrainHeight(x, z);
    const slope = getTerrainSlope(x, z);
    const river = getRiverFactor(x, z);
    if (slope > 0.27) continue;

    const grove = fbm2(x * 0.045, z * 0.045, 2);
    if (grove < -0.32 && rad < PLAYABLE_RADIUS - 8) continue;
    if (obstacles.some((o) => Math.hypot(o.x - x, o.z - z) < o.radius + 3.4)) continue;

    const yaw = rand() * Math.PI * 2;
    const leanX = (rand() - 0.5) * 0.08;
    const leanZ = (rand() - 0.5) * 0.08;
    const scale = 0.8 + rand() * 0.58;

    dummy.position.set(x, y - 0.14, z);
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

  for (let i = 0; i < 420; i++) {
    const a = rand() * Math.PI * 2;
    const r = 4 + Math.pow(rand(), 0.78) * (PLAYABLE_RADIUS - 4);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.12 || getTerrainSlope(x, z) > 0.28) continue;
    if (getRiverFactor(x, z) > 0.55 && rand() < 0.72) continue;

    const s = 0.72 + rand() * 1.1;
    dummy.position.set(x, y - 0.05, z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    dummy.scale.set(s, s * (0.8 + rand() * 0.4), s);
    dummy.updateMatrix();
    fernMats.push(dummy.matrix.clone());
  }

  // Lush clustered meadow grass tufts covering hillsides and softening clearing margins
  for (let i = 0; i < 5400; i++) {
    const a = rand() * Math.PI * 2;
    const r = 2 + Math.pow(rand(), 0.72) * (PLAYABLE_RADIUS - 6);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.14 || getTerrainSlope(x, z) > 0.25) continue;

    // Keep the immediate spawn/center camera lane readable while letting tufts creep naturally onto its edges
    const clearingDist = Math.hypot(x, z - 14);
    const patch = fbm2(x * 0.085 + 3.1, z * 0.085 - 5.2, 2);
    if (clearingDist < 5.5 && rand() < 0.72) continue;
    if (clearingDist < 9.0 && patch < 0.15 && rand() < 0.55) continue;
    if (getRiverFactor(x, z) > 0.62 && y < WATER_LEVEL + 0.35 && rand() < 0.65) continue;

    const clumpBoost = patch > 0.08 ? 1.15 : 0.84;
    const s = (0.74 + rand() * 0.78) * clumpBoost;
    dummy.position.set(x, y - 0.05, z);
    dummy.rotation.set((rand() - 0.5) * 0.08, rand() * Math.PI * 2, (rand() - 0.5) * 0.08);
    dummy.scale.set(s * (0.95 + rand() * 0.28), s * (0.54 + rand() * 0.42), s * (0.95 + rand() * 0.28));
    dummy.updateMatrix();
    grassMats.push(dummy.matrix.clone());
  }

  // Tall riverbank sedge / reed clumps hugging the shoreline & shallow mudbars
  for (let i = 0; i < 900; i++) {
    const x = (rand() - 0.5) * (PLAYABLE_RADIUS * 1.65);
    const z = (rand() - 0.5) * 65 - 2;
    const y = getTerrainHeight(x, z);
    const relY = y - WATER_LEVEL;
    if (relY < -0.18 || relY > 0.45 || getTerrainSlope(x, z) > 0.24) continue;
    if (getRiverFactor(x, z) < 0.28) continue;
    if (Math.abs(x) < 6 && z > 6 && z < 15 && rand() < 0.75) continue;

    const s = 0.75 + rand() * 0.78;
    dummy.position.set(x, y - 0.08, z);
    dummy.rotation.set((rand() - 0.5) * 0.15, rand() * Math.PI * 2, (rand() - 0.5) * 0.15);
    dummy.scale.set(s, s * (0.8 + rand() * 0.5), s);
    dummy.updateMatrix();
    reedMats.push(dummy.matrix.clone());
    if (reedMats.length >= 240) break;
  }

  // Water-worn rounded river pebbles & cobbles clustered naturally along shorelines
  for (let i = 0; i < 2400; i++) {
    const x = (rand() - 0.5) * (PLAYABLE_RADIUS * 1.65);
    const z = (rand() - 0.5) * 68 - 2;
    const y = getTerrainHeight(x, z);
    const relY = y - WATER_LEVEL;
    if (relY < -0.45 || relY > 0.62 || getTerrainSlope(x, z) > 0.28) continue;
    if (getRiverFactor(x, z) < 0.32 && relY > 0.28) continue;

    const s = 0.32 + Math.pow(rand(), 1.9) * 0.85;
    dummy.position.set(x, y - s * 0.05, z);
    dummy.rotation.set((rand() - 0.5) * 0.3, rand() * Math.PI * 2, (rand() - 0.5) * 0.3);
    dummy.scale.set(s * (0.85 + rand() * 0.45), s * (0.55 + rand() * 0.40), s * (0.85 + rand() * 0.45));
    dummy.updateMatrix();
    pebbleMats.push(dummy.matrix.clone());
    if (pebbleMats.length >= 620) break;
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
  addInstanced(araGeos.foliage, araucariaLeafMat, araMats, [0xffffff, 0xd8e8d4, 0xc4d8be, 0xeef5e2], true);

  addInstanced(broadGeos.trunk, barkMat, broadMats, [0xffffff, 0xd8cdb8, 0xcab89d], true);
  addInstanced(broadGeos.foliage, broadleafLeafMat, broadMats, [0xffffff, 0xe6e0a8, 0xcde0b4, 0xf2df9e, 0xd4e2be], true);

  addInstanced(cycadGeos.trunk, barkMat, cycadMats, [0xd4c0a4, 0xc4aa89, 0xb89f80], true);
  addInstanced(cycadGeos.foliage, fernLeafMat, cycadMats, [0xffffff, 0xd6e8b8, 0xbfdaa8], true);

  addInstanced(cypGeos.trunk, barkMat, cypMats, [0xd1c7b8, 0xbfb4a3], true);
  addInstanced(cypGeos.foliage, cypressLeafMat, cypMats, [0xffffff, 0xe8d9a8, 0xcfdba8, 0xdec896], true);

  const fernInstanced: THREE.InstancedMesh[] = [];
  const grassInstanced: THREE.InstancedMesh[] = [];
  const reedInstanced: THREE.InstancedMesh[] = [];
  const glbDisposables: THREE.BufferGeometry[] = [];

  const captureInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    palette: number[],
    bucket: THREE.InstancedMesh[]
  ) => {
    const before = allInstanced.length;
    addInstanced(geo, mat, mats, palette, false);
    if (allInstanced.length > before) {
      bucket.push(allInstanced[allInstanced.length - 1]);
    }
  };

  addInstanced(logGeo, barkMat, logMats, [0x9e8c72, 0x84765e, 0x736c52], true);
  captureInstanced(fernGeo, fernLeafMat, fernMats, [0xffffff, 0xeef5cc, 0xdbe8ba, 0xf2f4c6], fernInstanced);
  captureInstanced(grassGeo, grassMat, grassMats, [0xffffff, 0xf2f7d4, 0xdceec0, 0xfff0c2, 0xe4f2c8], grassInstanced);
  captureInstanced(reedGeo, reedMat, reedMats, [0xffffff, 0xf5ebca, 0xe2e8b8, 0xeee4be], reedInstanced);
  addInstanced(pebbleGeo, pebbleMat, pebbleMats, [0x4c473f, 0x3b3834, 0x61533f, 0x2f2f2b, 0x6e624d], false);

  addInstanced(boulderGeoA, rockMat, rockAMats, [0xffffff, 0xe0d8cb, 0xc5bfb5], true);
  addInstanced(boulderGeoB, rockMat, rockBMats, [0xd4cbc0, 0xbcb5a8, 0xe6ddd0], true);

  // Seamless upgrade to sculpted Blender 3D botanical GLBs (smooth dome normals, zero pixelation!)
  const gltfLoader = new GLTFLoader();
  let blenderEnvLoaded = 0;
  document.body.dataset.blenderEnv = '0';

  const upgradeGlbFlora = (
    url: string,
    targets: THREE.InstancedMesh[],
    nextMat: THREE.Material
  ) => {
    gltfLoader.load(
      url,
      (gltf) => {
        let foundGeo: THREE.BufferGeometry | null = null;
        gltf.scene.traverse((obj) => {
          if (!foundGeo && (obj as THREE.Mesh).isMesh) {
            foundGeo = (obj as THREE.Mesh).geometry;
          }
        });
        if (!foundGeo) return;
        const geo = foundGeo as THREE.BufferGeometry;
        // Defensive fix: if a glTF contains a second color attribute (COLOR_1), promote it cleanly to `color`
        const altColor = geo.attributes._color_1 || geo.attributes.color_1;
        if (altColor) {
          geo.setAttribute('color', altColor);
          geo.deleteAttribute('_color_1');
          geo.deleteAttribute('color_1');
        }
        glbDisposables.push(geo);
        for (const inst of targets) {
          inst.geometry = geo;
          inst.material = nextMat;
          inst.computeBoundingSphere();
        }
        blenderEnvLoaded += 1;
        document.body.dataset.blenderEnv = String(blenderEnvLoaded);
      },
      undefined,
      (err) => console.warn(`[Flora] Failed to load Blender GLB ${url}:`, err)
    );
  };

  const fernGlbMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.0,
    envMapIntensity: 0.24,
    side: THREE.DoubleSide,
  });
  applyGrassShader(fernGlbMat, 0.16, 1.35, sunDir, windTimeUniforms, 'primal-fern-glb-v2');

  upgradeGlbFlora('/models/grass_tuft.glb', grassInstanced, grassMat);
  upgradeGlbFlora('/models/river_reed.glb', reedInstanced, reedMat);
  upgradeGlbFlora('/models/fern_clump.glb', fernInstanced, fernGlbMat);

  // Harvestable glowing amber-berry healing herbs
  const herbStemMat = new THREE.MeshStandardMaterial({ color: 0x2f5e2c, roughness: 0.85, envMapIntensity: 0.15 });
  const herbGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffa63d,
    emissive: 0xe66a17,
    emissiveIntensity: 1.45,
    roughness: 0.28,
    metalness: 0.1,
  });
  const herbLeafGeo = new THREE.ConeGeometry(0.18, 0.72, 5);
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

  // Dramatic eroded volcanic basalt stone arch with flared piers, angular strata & world-space rock shader
  const archGroup = new THREE.Group();
  const archZ = -66;
  const archY = getTerrainHeight(0, archZ);
  const archCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-24.5, -10, 1.5),
    new THREE.Vector3(-19.5, 4, 2.2),
    new THREE.Vector3(-14.5, 13.5, 1.2),
    new THREE.Vector3(-5.5, 18.8, -0.4),
    new THREE.Vector3(3.5, 19.6, -1.2),
    new THREE.Vector3(13, 16.5, -1.8),
    new THREE.Vector3(20, 7.0, 0.4),
    new THREE.Vector3(25.5, -10, 2.4),
  ]);
  const archGeo = new THREE.TubeGeometry(archCurve, 56, 4.3, 18, false);
  const aPos = archGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < aPos.count; i++) {
    const ax = aPos.getX(i), ay = aPos.getY(i), az = aPos.getZ(i);
    const hNorm = THREE.MathUtils.clamp((ay + 6) / 26, 0, 1);
    const closest = archCurve.getPoint(THREE.MathUtils.clamp((ax + 25) / 50.5, 0, 1));
    const flare = THREE.MathUtils.lerp(1.48, 0.84, Math.sin(hNorm * Math.PI * 0.5));
    const n1 = fbm2(ax * 0.16 + ay * 0.13, az * 0.19 + ay * 0.10, 3);
    const n2 = fbm2(ax * 0.42 - ay * 0.28, az * 0.36, 3);
    const ridge = (1.0 - Math.abs(n1)) * 2.5 - 1.25;
    const strata = Math.sin(ay * 1.45 + n1 * 3.0) * 0.85;
    const dx = (ax - closest.x) * (flare - 1.0);
    const dz = (az - closest.z) * (flare - 1.0);
    aPos.setXYZ(
      i,
      ax + dx + ridge * 1.55 + strata * 0.72,
      ay + n1 * 1.45 + n2 * 0.92,
      az + dz + ridge * 1.85 + n2 * 1.05
    );
  }
  archGeo.computeVertexNormals();

  // World-space triplanar volcanic basalt strata shader (eliminates stretched TubeGeometry UVs & playdough look!)
  const archMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.02,
    envMapIntensity: 0.24,
  });
  archMat.onBeforeCompile = (shader) => {
    shader.vertexShader =
      `varying vec3 vArchWorld;\nvarying vec3 vArchNormal;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        vArchWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vArchNormal = normalize(mat3(modelMatrix) * objectNormal);
        `
      );
    shader.fragmentShader =
      `
      varying vec3 vArchWorld;
      varying vec3 vArchNormal;
      float arHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float arNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(arHash(i), arHash(i + vec2(1.0, 0.0)), u.x),
          mix(arHash(i + vec2(0.0, 1.0)), arHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float arFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += a * arNoise(p);
          p = r * p * 2.05 + vec2(9.1, 4.7);
          a *= 0.5;
        }
        return v;
      }
      float arRockH(vec3 p) {
        float warp = arFbm(p.xz * 0.14 + p.y * 0.08);
        float strata = sin(p.y * 1.65 + warp * 4.2) * 0.5 + 0.5;
        float fineStrata = sin(p.y * 5.2 + arNoise(p.xz * 0.65) * 3.0) * 0.5 + 0.5;
        float cracks = abs(arNoise(vec2(p.x * 0.55 + p.z * 0.45, p.y * 0.18)) * 2.0 - 1.0);
        float grain = arFbm(p.xy * 0.85 + p.z * 0.45);
        return strata * 0.45 + fineStrata * 0.25 + cracks * 0.22 + grain * 0.35;
      }
      ` +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `
          vec3 p = vArchWorld;
          float nMacro = arFbm(p.xz * 0.11 + p.y * 0.09);
          float nFine = arFbm(p.xy * 0.9 + p.z * 0.5);
          float strata = sin(p.y * 1.65 + nMacro * 4.5) * 0.5 + 0.5;
          float crack = 1.0 - smoothstep(0.02, 0.18, abs(arNoise(vec2(p.x * 0.55 + p.z * 0.45, p.y * 0.16)) * 2.0 - 1.0));
          // Deep weathered volcanic basalt with warm iron sandstone ledges & dark fissures
          vec3 darkBasalt = vec3(0.032, 0.030, 0.028);
          vec3 slateStone = vec3(0.072, 0.066, 0.058);
          vec3 warmOchre = vec3(0.142, 0.104, 0.068);
          vec3 rCol = mix(darkBasalt, slateStone, smoothstep(0.2, 0.8, nMacro));
          rCol = mix(rCol, warmOchre, smoothstep(0.42, 0.86, strata) * 0.65);
          rCol *= 0.62 + nFine * 0.68;
          rCol *= 1.0 - crack * 0.62;
          // Velvety olive-green moss capping upward ledges
          float topMoss = smoothstep(0.48, 0.82, vArchNormal.y) * smoothstep(0.28, 0.72, nMacro);
          rCol = mix(rCol, vec3(0.042, 0.088, 0.020) * (0.7 + nFine * 0.5), topMoss * 0.82);
          diffuseColor.rgb = rCol;
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          #include <normal_fragment_maps>
          float ae = 0.16;
          float ah0 = arRockH(vArchWorld);
          float ahx = arRockH(vArchWorld + vec3(ae, 0.0, 0.0));
          float ahy = arRockH(vArchWorld + vec3(0.0, ae, 0.0));
          float ahz = arRockH(vArchWorld + vec3(0.0, 0.0, ae));
          vec3 aBump = vec3(ah0 - ahx, ah0 - ahy, ah0 - ahz) * 2.85;
          normal = normalize(normal + mat3(viewMatrix) * aBump);
          `
        );
  };
  archMat.customProgramCacheKey = () => 'primal-basalt-arch-v2';

  const archMesh = new THREE.Mesh(archGeo, archMat);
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
      reedGeo.dispose();
      pebbleGeo.dispose();
      boulderGeoA.dispose();
      boulderGeoB.dispose();
      archGeo.dispose();
      herbLeafGeo.dispose();
      herbBerryGeo.dispose();
      barkMat.dispose();
      araucariaLeafMat.dispose();
      broadleafLeafMat.dispose();
      cypressLeafMat.dispose();
      fernLeafMat.dispose();
      grassMat.dispose();
      reedMat.dispose();
      rockMat.dispose();
      pebbleMat.dispose();
      archMat.dispose();
      herbStemMat.dispose();
      herbGlowMat.dispose();
      fernGlbMat.dispose();
      glbDisposables.forEach((g) => g.dispose());
      allInstanced.forEach((m) => m.dispose());
    },
  };
}
