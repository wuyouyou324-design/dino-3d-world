import * as THREE from 'three';
import type { ProceduralTexturePack } from './textures';
import type { AttackKind, DinoAIState, DinoSpecies } from './types';
import type { FootprintKind } from './mudSystem';

export interface DinoLegRig {
  pivot: THREE.Group;
  knee: THREE.Group;
  ankle: THREE.Group | null;
  footTracker: THREE.Object3D;
  phaseOffset: number;
  side: -1 | 1;
  isFront: boolean;
  isDigitigrade: boolean;
  lastSinSign: number;
}

export interface DinosaurRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  neckPivot: THREE.Group;
  headPivot: THREE.Group;
  jawPivot: THREE.Group | null;
  tailPivot: THREE.Group;
  legs: DinoLegRig[];
  shadowDisc: THREE.Mesh;
  hitMaterials: THREE.MeshStandardMaterial[];
  baseEmissives: THREE.Color[];
  footprintKind: FootprintKind;
  dispose: () => void;
}

const BASE_BODY_Y: Record<DinoSpecies, number> = {
  trex: 3.22,
  velociraptor: 1.24,
  triceratops: 1.78,
  brachiosaurus: 4.45,
  parasaurolophus: 2.08,
};

/** Tapered organic tube along a 3D spline with deterministic world-aligned frame */
function createTaperedTube(
  points: THREE.Vector3[],
  radii: (t: number) => [number, number],
  tubularSegments = 18,
  radialSegments = 12,
  capEnds = true
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const verts: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const p = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const refRight = new THREE.Vector3(1, 0, 0);
  const refUp = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, p);
    curve.getTangentAt(t, tangent).normalize();

    // Parallel-free lateral X-axis reference: ZERO snap-twist anywhere on vertical necks or pillar legs!
    const ref = Math.abs(tangent.dot(refRight)) < 0.94 ? refRight : refUp;
    up.crossVectors(tangent, ref).normalize();
    right.crossVectors(up, tangent).normalize();

    const [rx, ry] = radii(t);

    for (let j = 0; j <= radialSegments; j++) {
      const ang = (j / radialSegments) * Math.PI * 2;
      const cx = Math.cos(ang) * rx;
      const sy = Math.sin(ang) * ry;
      verts.push(
        p.x + cx * right.x + sy * up.x,
        p.y + cx * right.y + sy * up.y,
        p.z + cx * right.z + sy * up.z
      );
      uvs.push(t * 2.5, j / radialSegments);
    }
  }

  const row = radialSegments + 1;
  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * row + j;
      const b = (i + 1) * row + j;
      const c = (i + 1) * row + (j + 1);
      const d = i * row + (j + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  if (capEnds) {
    // Rounded cap at start
    const pStart = curve.getPointAt(0);
    const startCenter = verts.length / 3;
    verts.push(pStart.x, pStart.y, pStart.z);
    uvs.push(0, 0.5);
    for (let j = 0; j < radialSegments; j++) {
      indices.push(startCenter, j + 1, j);
    }

    // Rounded cap at end
    const pEnd = curve.getPointAt(1);
    const endCenter = verts.length / 3;
    verts.push(pEnd.x, pEnd.y, pEnd.z);
    uvs.push(2.5, 0.5);
    const endRow = tubularSegments * row;
    for (let j = 0; j < radialSegments; j++) {
      indices.push(endCenter, endRow + j, endRow + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Curved scalloped bone frill for Triceratops (concave forward dish, convex back, thick rim) */
function createCurvedFrillGeometry(): THREE.BufferGeometry {
  const segU = 22;
  const segV = 12;
  const verts: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const evalPos = (u: number, v: number, backOffset: number): [number, number, number] => {
    // u in [-1, 1] across width, v in [0, 1] from skull base to scalloped rim
    const ang = u * Math.PI * 0.48;
    const scallop = 1.0 + Math.pow(v, 2.2) * Math.sin((u * 0.5 + 0.5) * Math.PI * 9) * 0.035;
    const rx = (0.34 + 1.06 * Math.pow(v, 0.78)) * scallop;
    const ry = (0.28 + 1.56 * v) * scallop;
    const x = Math.sin(ang) * rx;
    const y = Math.cos(ang * 0.76) * ry - 0.14;
    // Sweep backward gently & dish subtly forward at the edges
    const z = -v * 0.78 + (u * u) * v * 0.36 + backOffset;
    return [x, y, z];
  };

  // Front face
  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let iu = 0; iu <= segU; iu++) {
      const u = (iu / segU) * 2 - 1;
      const thick = (1 - v * 0.55) * 0.075;
      const [x, y, z] = evalPos(u, v, thick);
      verts.push(x, y, z);
      uvs.push(iu / segU, v);
    }
  }
  const row = segU + 1;
  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * row + iu;
      const b = (iv + 1) * row + iu;
      const c = (iv + 1) * row + iu + 1;
      const d = iv * row + iu + 1;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  // Back face
  const backStart = verts.length / 3;
  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let iu = 0; iu <= segU; iu++) {
      const u = (iu / segU) * 2 - 1;
      const thick = -(1 - v * 0.55) * 0.075;
      const [x, y, z] = evalPos(u, v, thick);
      verts.push(x, y, z);
      uvs.push(iu / segU, v);
    }
  }
  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = backStart + iv * row + iu;
      const b = backStart + (iv + 1) * row + iu;
      const c = backStart + (iv + 1) * row + iu + 1;
      const d = backStart + iv * row + iu + 1;
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  // Stitch outer rim
  for (let iu = 0; iu < segU; iu++) {
    const f1 = segV * row + iu;
    const f2 = f1 + 1;
    const b1 = backStart + segV * row + iu;
    const b2 = b1 + 1;
    indices.push(f1, f2, b1);
    indices.push(f2, b2, b1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeEye(radius: number, irisColor: number, slit = false): THREE.Group {
  const g = new THREE.Group();
  const socketMat = new THREE.MeshStandardMaterial({
    color: 0x171410,
    roughness: 0.85,
    envMapIntensity: 0.15,
  });
  const irisMat = new THREE.MeshStandardMaterial({
    color: irisColor,
    roughness: 0.18,
    metalness: 0.05,
    emissive: irisColor,
    emissiveIntensity: 0.14,
    envMapIntensity: 0.4,
  });
  const pupilMat = new THREE.MeshStandardMaterial({
    color: 0x050505,
    roughness: 0.08,
    envMapIntensity: 0.25,
  });

  const socket = new THREE.Mesh(new THREE.SphereGeometry(radius * 1.18, 8, 7), socketMat);
  socket.scale.set(1.05, 0.92, 0.65);
  socket.position.z = -radius * 0.18;
  g.add(socket);

  const eyeBall = new THREE.Mesh(new THREE.SphereGeometry(radius, 9, 8), irisMat);
  g.add(eyeBall);

  const pupilGeo = slit
    ? new THREE.SphereGeometry(radius * 0.56, 7, 7)
    : new THREE.SphereGeometry(radius * 0.52, 7, 7);
  const pupil = new THREE.Mesh(pupilGeo, pupilMat);
  if (slit) pupil.scale.set(0.32, 0.92, 0.6);
  pupil.position.z = radius * 0.54;
  g.add(pupil);

  return g;
}

function makeContactShadowDisc(radius: number, textures: ProceduralTexturePack): THREE.Mesh {
  const geo = new THREE.CircleGeometry(radius, 20);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.03;
  return mesh;
}

function makeSplayedFoot(
  toeCount: number,
  width: number,
  height: number,
  length: number,
  skinMat: THREE.MeshStandardMaterial,
  clawMat: THREE.MeshStandardMaterial,
  sickleInnerSide?: -1 | 1
): THREE.Group {
  const foot = new THREE.Group();

  // Fleshy heel pad seamlessly blending ankle bottom to toes
  const heel = new THREE.Mesh(new THREE.SphereGeometry(width * 0.42, 8, 6), skinMat);
  heel.scale.set(1.0, height / Math.max(0.01, width * 0.42) * 0.85, 0.95);
  heel.position.set(0, height * 0.46, 0.04);
  heel.castShadow = true;
  heel.receiveShadow = true;
  foot.add(heel);

  if (toeCount === 1) {
    // Columnar elephantine sauropod pad with 3 rounded front keratin nails
    const padGeo = new THREE.CylinderGeometry(width * 0.42, width * 0.48, height * 1.15, 10);
    const pad = new THREE.Mesh(padGeo, skinMat);
    pad.position.set(0, height * 0.56, length * 0.06);
    pad.castShadow = true;
    pad.receiveShadow = true;
    foot.add(pad);

    for (let i = -1; i <= 1; i++) {
      const nail = new THREE.Mesh(new THREE.SphereGeometry(width * 0.14, 6, 5), clawMat);
      nail.scale.set(0.85, 0.65, 1.1);
      nail.position.set(i * width * 0.24, height * 0.22, width * 0.42 + length * 0.04);
      foot.add(nail);
    }
    return foot;
  }

  // Individual articulated splayed toes + curved claws
  const spreadAngles = toeCount === 3 ? [-0.36, 0, 0.36] : [-0.4, -0.14, 0.14, 0.4];
  const toeLens = toeCount === 3 ? [length * 0.78, length * 1.0, length * 0.78] : [length * 0.72, length * 0.95, length * 0.95, length * 0.72];

  for (let i = 0; i < toeCount; i++) {
    const ang = spreadAngles[i];
    const tLen = toeLens[i];
    const isSickle = sickleInnerSide !== undefined && ((sickleInnerSide === 1 && i === 0) || (sickleInnerSide === -1 && i === toeCount - 1));

    const toeGroup = new THREE.Group();
    toeGroup.rotation.y = ang;

    const toeGeo = createTaperedTube(
      [
        new THREE.Vector3(0, height * 0.55, 0),
        new THREE.Vector3(0, height * (isSickle ? 0.85 : 0.36), tLen * 0.55),
        new THREE.Vector3(0, height * (isSickle ? 1.05 : 0.24), tLen),
      ],
      (t) => [
        THREE.MathUtils.lerp(width * 0.17, width * 0.1, t),
        THREE.MathUtils.lerp(height * 0.54, height * 0.34, t),
      ],
      6,
      7
    );
    const toe = new THREE.Mesh(toeGeo, skinMat);
    toe.castShadow = true;
    toeGroup.add(toe);

    if (isSickle) {
      // Iconic curved Velociraptor raptorial sickle claw!
      const sickleGeo = createTaperedTube(
        [
          new THREE.Vector3(0, height * 1.0, tLen * 0.85),
          new THREE.Vector3(0, height * 2.15, tLen * 1.25),
          new THREE.Vector3(0, height * 1.55, tLen * 1.72),
          new THREE.Vector3(0, height * 0.72, tLen * 1.82),
        ],
        (t) => [
          THREE.MathUtils.lerp(width * 0.065, width * 0.012, t),
          THREE.MathUtils.lerp(height * 0.42, width * 0.012, t),
        ],
        9,
        6
      );
      const sickle = new THREE.Mesh(sickleGeo, clawMat);
      sickle.castShadow = true;
      toeGroup.add(sickle);
    } else {
      const clawGeo = createTaperedTube(
        [
          new THREE.Vector3(0, height * 0.26, tLen * 0.92),
          new THREE.Vector3(0, height * 0.28, tLen * 1.18),
          new THREE.Vector3(0, height * 0.06, tLen * 1.38),
        ],
        (t) => [
          THREE.MathUtils.lerp(width * 0.09, width * 0.018, t),
          THREE.MathUtils.lerp(height * 0.28, width * 0.018, t),
        ],
        5,
        6
      );
      const claw = new THREE.Mesh(clawGeo, clawMat);
      toeGroup.add(claw);
    }

    foot.add(toeGroup);
  }

  return foot;
}

/** Digitigrade avian Z-bend hind leg (femur forward -> tibia backward -> metatarsus forward -> splayed toes at y=0) */
function makeDigitigradeLeg(params: {
  hipPos: THREE.Vector3;
  thighDy: number;
  thighDz: number;
  thighRad: number;
  shinDy: number;
  shinDz: number;
  shinRad: number;
  metaDy: number;
  metaDz: number;
  metaRad: number;
  footSize: [number, number, number];
  skinMat: THREE.MeshStandardMaterial;
  clawMat: THREE.MeshStandardMaterial;
  side: -1 | 1;
  phaseOffset: number;
  sickleClaw?: boolean;
}): DinoLegRig {
  const { hipPos, thighDy, thighDz, thighRad, shinDy, shinDz, shinRad, metaDy, metaDz, metaRad, footSize, skinMat, clawMat, side, phaseOffset, sickleClaw } = params;

  const pivot = new THREE.Group();
  pivot.position.copy(hipPos);

  // Muscular flared thigh embedded deep into torso flank (NO marble sphere cap!)
  const thighGeo = createTaperedTube(
    [
      new THREE.Vector3(-side * thighRad * 0.38, thighRad * 0.42, -thighDz * 0.14),
      new THREE.Vector3(0, -thighDy * 0.42, thighDz * 0.48),
      new THREE.Vector3(0, -thighDy, thighDz),
    ],
    (t) => [
      THREE.MathUtils.lerp(thighRad * 1.18, shinRad * 1.05, Math.pow(t, 0.72)),
      THREE.MathUtils.lerp(thighRad * 1.48, shinRad * 1.18, Math.pow(t, 0.72)),
    ],
    10,
    10
  );
  const thigh = new THREE.Mesh(thighGeo, skinMat);
  thigh.castShadow = true;
  thigh.receiveShadow = true;
  pivot.add(thigh);

  const knee = new THREE.Group();
  knee.position.set(0, -thighDy, thighDz);
  pivot.add(knee);

  // Backward-angled muscular calf/drumstick (tibia/fibula)
  const shinGeo = createTaperedTube(
    [
      new THREE.Vector3(0, shinRad * 0.45, shinRad * 0.18),
      new THREE.Vector3(0, -shinDy * 0.45, shinDz * 0.45),
      new THREE.Vector3(0, -shinDy, shinDz),
    ],
    (t) => [
      THREE.MathUtils.lerp(shinRad * 1.12, metaRad * 1.08, Math.pow(t, 0.75)),
      THREE.MathUtils.lerp(shinRad * 1.32, metaRad * 1.15, Math.pow(t, 0.75)),
    ],
    9,
    9
  );
  const shin = new THREE.Mesh(shinGeo, skinMat);
  shin.castShadow = true;
  shin.receiveShadow = true;
  knee.add(shin);

  const ankle = new THREE.Group();
  ankle.position.set(0, -shinDy, shinDz);
  knee.add(ankle);

  // Forward-angled slender metatarsus reaching exact ground y=0
  const metaGeo = createTaperedTube(
    [
      new THREE.Vector3(0, metaRad * 0.35, -metaRad * 0.12),
      new THREE.Vector3(0, -metaDy * 0.5, metaDz * 0.48),
      new THREE.Vector3(0, -metaDy + footSize[1] * 0.32, metaDz),
    ],
    (t) => [
      THREE.MathUtils.lerp(metaRad * 1.05, metaRad * 0.85, t),
      THREE.MathUtils.lerp(metaRad * 1.12, metaRad * 0.92, t),
    ],
    7,
    8
  );
  const meta = new THREE.Mesh(metaGeo, skinMat);
  meta.castShadow = true;
  meta.receiveShadow = true;
  ankle.add(meta);

  const footGroup = makeSplayedFoot(
    3,
    footSize[0],
    footSize[1],
    footSize[2],
    skinMat,
    clawMat,
    sickleClaw ? side : undefined
  );
  footGroup.position.set(0, -metaDy, metaDz);
  ankle.add(footGroup);

  const footTracker = new THREE.Object3D();
  footTracker.position.set(0, 0, footSize[2] * 0.25);
  footGroup.add(footTracker);

  return {
    pivot,
    knee,
    ankle,
    footTracker,
    phaseOffset,
    side,
    isFront: false,
    isDigitigrade: true,
    lastSinSign: 0,
  };
}

/** Heavy columnar / bowed quadruped pillar leg rooted cleanly into torso cavity */
function makePillarLeg(params: {
  hipPos: THREE.Vector3;
  thighDy: number;
  shinDy: number;
  thighRad: number;
  shinRad: number;
  bowOutX?: number;
  footSize: [number, number, number];
  toeCount: number;
  skinMat: THREE.MeshStandardMaterial;
  clawMat: THREE.MeshStandardMaterial;
  side: -1 | 1;
  phaseOffset: number;
  isFront: boolean;
}): DinoLegRig {
  const { hipPos, thighDy, shinDy, thighRad, shinRad, bowOutX = 0, footSize, toeCount, skinMat, clawMat, side, phaseOffset, isFront } = params;

  const pivot = new THREE.Group();
  pivot.position.copy(hipPos);

  const thighGeo = createTaperedTube(
    [
      new THREE.Vector3(-side * thighRad * 0.35, thighRad * 0.52, 0),
      new THREE.Vector3(side * bowOutX * 0.68, -thighDy * 0.45, isFront ? -0.05 : 0.08),
      new THREE.Vector3(side * bowOutX, -thighDy, isFront ? -0.08 : 0.04),
    ],
    (t) => [
      THREE.MathUtils.lerp(thighRad * 1.15, shinRad * 1.04, t),
      THREE.MathUtils.lerp(thighRad * 1.28, shinRad * 1.08, t),
    ],
    9,
    10
  );
  const thigh = new THREE.Mesh(thighGeo, skinMat);
  thigh.castShadow = true;
  thigh.receiveShadow = true;
  pivot.add(thigh);

  const knee = new THREE.Group();
  knee.position.set(side * bowOutX, -thighDy, isFront ? -0.08 : 0.04);
  pivot.add(knee);

  const shinGeo = createTaperedTube(
    [
      new THREE.Vector3(0, shinRad * 0.38, 0),
      new THREE.Vector3(-side * bowOutX * 0.32, -shinDy * 0.55, isFront ? 0.06 : -0.04),
      new THREE.Vector3(-side * bowOutX * 0.45, -shinDy + footSize[1] * 0.36, isFront ? 0.08 : 0.02),
    ],
    (t) => [
      THREE.MathUtils.lerp(shinRad * 1.02, shinRad * 0.86, t),
      THREE.MathUtils.lerp(shinRad * 1.08, shinRad * 0.9, t),
    ],
    8,
    10
  );
  const shin = new THREE.Mesh(shinGeo, skinMat);
  shin.castShadow = true;
  shin.receiveShadow = true;
  knee.add(shin);

  const footGroup = makeSplayedFoot(toeCount, footSize[0], footSize[1], footSize[2], skinMat, clawMat);
  footGroup.position.set(-side * bowOutX * 0.45, -shinDy, isFront ? 0.08 : 0.02);
  knee.add(footGroup);

  const footTracker = new THREE.Object3D();
  footTracker.position.set(0, 0, footSize[2] * 0.2);
  footGroup.add(footTracker);

  return {
    pivot,
    knee,
    ankle: null,
    footTracker,
    phaseOffset,
    side,
    isFront,
    isDigitigrade: false,
    lastSinSign: 0,
  };
}

export function buildDinosaurRig(
  species: DinoSpecies,
  textures: ProceduralTexturePack
): DinosaurRig {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const clawMat = new THREE.MeshStandardMaterial({
    color: 0xc8bba0,
    roughness: 0.52,
    metalness: 0.03,
    envMapIntensity: 0.26,
  });
  const beakMat = new THREE.MeshStandardMaterial({
    color: 0x3b3329,
    roughness: 0.62,
    metalness: 0.02,
    envMapIntensity: 0.2,
  });
  const toothMat = new THREE.MeshStandardMaterial({
    color: 0xe8dfd0,
    roughness: 0.34,
    metalness: 0.04,
    envMapIntensity: 0.35,
  });
  const mouthMat = new THREE.MeshStandardMaterial({
    color: 0x5c2420,
    roughness: 0.65,
    envMapIntensity: 0.16,
  });
  const nostrilMat = new THREE.MeshStandardMaterial({
    color: 0x16120e,
    roughness: 0.9,
    envMapIntensity: 0.08,
  });

  let skinTex = textures.skinTrex;
  let bumpScale = 0.11;
  let skinRough = 0.84;
  let envInt = 0.22;
  let footprintKind: FootprintKind = 'theropod';

  if (species === 'velociraptor') {
    skinTex = textures.skinRaptor;
    skinRough = 0.8;
    envInt = 0.24;
    footprintKind = 'theropod';
  } else if (species === 'triceratops') {
    skinTex = textures.skinTrike;
    skinRough = 0.88;
    bumpScale = 0.14;
    envInt = 0.2;
    footprintKind = 'quadruped';
  } else if (species === 'brachiosaurus') {
    skinTex = textures.skinBrachio;
    skinRough = 0.9;
    bumpScale = 0.13;
    envInt = 0.18;
    footprintKind = 'sauropod';
  } else if (species === 'parasaurolophus') {
    skinTex = textures.skinPara;
    skinRough = 0.82;
    envInt = 0.22;
    footprintKind = 'hadrosaur';
  }

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: skinTex,
    bumpMap: textures.dinoBump,
    bumpScale,
    roughness: skinRough,
    metalness: 0.02,
    envMapIntensity: envInt,
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color:
      species === 'trex'
        ? 0x2c2218
        : species === 'velociraptor'
          ? 0xb55320
          : species === 'triceratops'
            ? 0x5d523d
            : species === 'parasaurolophus'
              ? 0xc78428
              : 0x3a4332,
    roughness: species === 'velociraptor' ? 0.88 : 0.78,
    metalness: 0.02,
    envMapIntensity: 0.18,
  });

  const legs: DinoLegRig[] = [];
  const neckPivot = new THREE.Group();
  const headPivot = new THREE.Group();
  const tailPivot = new THREE.Group();
  let jawPivot: THREE.Group | null = null;
  let shadowRadius = 2.6;

  bodyPivot.position.y = BASE_BODY_Y[species];

  if (species === 'trex') {
    shadowRadius = 3.8;

    // Deep muscular wedge torso (broad ribcage, heavy pelvis, horizontal predator posture)
    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.04, -1.72),
          new THREE.Vector3(0, 0.16, -0.35),
          new THREE.Vector3(0, 0.34, 0.95),
          new THREE.Vector3(0, 0.32, 2.15),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.86, 0.8, Math.abs(t - 0.52)) + Math.sin(t * Math.PI) * 0.42,
          THREE.MathUtils.lerp(0.92, 0.88, Math.abs(t - 0.48)) + Math.sin(t * Math.PI) * 0.58,
        ],
        18,
        14
      ),
      skinMat
    );
    torso.castShadow = true;
    torso.receiveShadow = true;
    bodyPivot.add(torso);

    // Subtle dorsal osteoderm ridges along spine
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const scute = new THREE.Mesh(
        new THREE.ConeGeometry(0.11, 0.28 - Math.abs(t - 0.5) * 0.14, 5),
        accentMat
      );
      scute.scale.set(0.65, 1, 1.35);
      scute.position.set(0, 1.16 - Math.abs(t - 0.5) * 0.26, -1.5 + t * 3.15);
      scute.rotation.x = -0.35;
      bodyPivot.add(scute);
    }

    // Thick heavy counterbalancing tail
    tailPivot.position.set(0, 0.08, -1.45);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0.2),
          new THREE.Vector3(0, 0.1, -1.9),
          new THREE.Vector3(0, 0.02, -4.1),
          new THREE.Vector3(0, -0.18, -6.2),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.82, 0.08, Math.pow(t, 0.88)),
          THREE.MathUtils.lerp(0.98, 0.1, Math.pow(t, 0.88)),
        ],
        18,
        11
      ),
      skinMat
    );
    tail.castShadow = true;
    tail.receiveShadow = true;
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    // Thick muscular S-neck anchored deep inside chest
    neckPivot.position.set(0, 0.36, 1.85);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.12, -0.45),
          new THREE.Vector3(0, 0.22, 0.28),
          new THREE.Vector3(0, 0.78, 0.92),
          new THREE.Vector3(0, 1.05, 1.48),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.86, 0.58, t),
          THREE.MathUtils.lerp(1.06, 0.68, t),
        ],
        14,
        12
      ),
      skinMat
    );
    neck.castShadow = true;
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    // Broad rear skull tapering to thick rounded crushing snout
    headPivot.position.set(0, 1.12, 1.42);
    const skull = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.04, -0.25),
          new THREE.Vector3(0, 0.16, 0.48),
          new THREE.Vector3(0, 0.12, 1.18),
          new THREE.Vector3(0, -0.02, 1.78),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.76, 0.32, Math.pow(t, 0.85)),
          THREE.MathUtils.lerp(0.66, 0.34, Math.pow(t, 0.9)),
        ],
        12,
        10
      ),
      skinMat
    );
    skull.castShadow = true;
    headPivot.add(skull);

    // Sculpted lacrimal brow bosses & forward-facing binocular amber eyes
    for (const s of [-1, 1]) {
      const brow = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.68), accentMat);
      brow.position.set(s * 0.44, 0.52, 0.35);
      brow.rotation.set(0.08, s * 0.12, -s * 0.26);
      headPivot.add(brow);

      const eye = makeEye(0.105, 0xdca024, false);
      eye.position.set(s * 0.52, 0.31, 0.42);
      eye.rotation.y = s * Math.PI * 0.34;
      headPivot.add(eye);

      const nostril = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 5), nostrilMat);
      nostril.scale.set(0.7, 0.55, 1.35);
      nostril.position.set(s * 0.2, 0.19, 1.56);
      headPivot.add(nostril);
    }

    // Upper curved ivory teeth
    for (let i = 0; i < 7; i++) {
      for (const s of [-1, 1]) {
        const len = 0.24 - Math.abs(i - 2) * 0.025;
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.048, len, 5), toothMat);
        tooth.rotation.x = Math.PI - 0.12;
        tooth.position.set(s * (0.37 - i * 0.026), -0.34 + i * 0.008, 0.5 + i * 0.185);
        headPivot.add(tooth);
      }
    }

    // Hinged lower jaw with lower teeth & tongue
    jawPivot = new THREE.Group();
    jawPivot.position.set(0, -0.24, 0.12);
    const jaw = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, -0.08), new THREE.Vector3(0, -0.06, 0.85), new THREE.Vector3(0, -0.08, 1.55)],
        (t) => [THREE.MathUtils.lerp(0.52, 0.24, t), THREE.MathUtils.lerp(0.24, 0.13, t)],
        9,
        9
      ),
      skinMat
    );
    jaw.castShadow = true;
    jawPivot.add(jaw);

    for (let i = 0; i < 5; i++) {
      for (const s of [-1, 1]) {
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.14, 4), toothMat);
        tooth.position.set(s * (0.28 - i * 0.022), 0.11, 0.45 + i * 0.21);
        jawPivot.add(tooth);
      }
    }
    const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.1, 1.02), mouthMat);
    tongue.position.set(0, 0.07, 0.68);
    jawPivot.add(tongue);
    headPivot.add(jawPivot);
    neckPivot.add(headPivot);

    // Tiny articulated 2-clawed vestigial forearms
    for (const s of [-1, 1]) {
      const armGroup = new THREE.Group();
      armGroup.position.set(s * 0.64, -0.24, 1.58);
      armGroup.rotation.set(0.38, -s * 0.1, -s * 0.14);
      const upperArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.34, 4, 6), skinMat);
      upperArm.position.y = -0.18;
      armGroup.add(upperArm);
      const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.072, 0.28, 4, 6), skinMat);
      forearm.position.set(0, -0.44, 0.14);
      forearm.rotation.x = 0.85;
      armGroup.add(forearm);
      for (const ci of [-0.04, 0.04]) {
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.14, 4), clawMat);
        c.position.set(ci, -0.52, 0.34);
        c.rotation.x = Math.PI * 0.48;
        armGroup.add(c);
      }
      bodyPivot.add(armGroup);
    }

    // Authentic digitigrade Z-bend hind legs (sum dy = -3.04, hip y = 3.22 - 0.18 = 3.04 -> ground 0.00!)
    legs.push(
      makeDigitigradeLeg({
        hipPos: new THREE.Vector3(-0.62, -0.18, -0.12),
        thighDy: 1.24, thighDz: 0.72, thighRad: 0.62,
        shinDy: 1.16, shinDz: -0.82, shinRad: 0.38,
        metaDy: 0.64, metaDz: 0.32, metaRad: 0.22,
        footSize: [0.92, 0.24, 1.05],
        skinMat, clawMat, side: -1, phaseOffset: 0,
      }),
      makeDigitigradeLeg({
        hipPos: new THREE.Vector3(0.62, -0.18, -0.12),
        thighDy: 1.24, thighDz: 0.72, thighRad: 0.62,
        shinDy: 1.16, shinDz: -0.82, shinRad: 0.38,
        metaDy: 0.64, metaDz: 0.32, metaRad: 0.22,
        footSize: [0.92, 0.24, 1.05],
        skinMat, clawMat, side: 1, phaseOffset: Math.PI,
      })
    );
  } else if (species === 'velociraptor') {
    shadowRadius = 1.5;

    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.02, -0.86),
          new THREE.Vector3(0, 0.08, 0),
          new THREE.Vector3(0, 0.12, 0.88),
        ],
        (t) => [0.27 + Math.sin(t * Math.PI) * 0.16, 0.31 + Math.sin(t * Math.PI) * 0.19],
        12,
        10
      ),
      skinMat
    );
    torso.castShadow = true;
    bodyPivot.add(torso);

    // Stiff balancing tail with layered flat feathered fan
    tailPivot.position.set(0, 0.06, -0.78);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0.12), new THREE.Vector3(0, 0.05, -1.55), new THREE.Vector3(0, -0.02, -3.05)],
        (t) => [THREE.MathUtils.lerp(0.24, 0.035, t), THREE.MathUtils.lerp(0.26, 0.045, t)],
        12,
        8
      ),
      skinMat
    );
    tail.castShadow = true;
    tailPivot.add(tail);

    for (let i = 0; i < 6; i++) {
      const fLen = 0.72 - Math.abs(i - 2.5) * 0.08;
      const wScale = 0.34 + Math.sin((i / 5) * Math.PI) * 0.24;
      const fan = new THREE.Mesh(new THREE.BoxGeometry(wScale, 0.035, fLen), accentMat);
      fan.position.set(0, 0.03, -1.85 - i * 0.24);
      fan.rotation.x = 0.04;
      tailPivot.add(fan);
    }
    bodyPivot.add(tailPivot);

    neckPivot.position.set(0, 0.1, 0.76);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.04, -0.18),
          new THREE.Vector3(0, 0.34, 0.32),
          new THREE.Vector3(0, 0.6, 0.68),
        ],
        (t) => [THREE.MathUtils.lerp(0.26, 0.17, t), THREE.MathUtils.lerp(0.3, 0.2, t)],
        10,
        9
      ),
      skinMat
    );
    neck.castShadow = true;
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    headPivot.position.set(0, 0.62, 0.7);
    const snout = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, -0.08),
          new THREE.Vector3(0, 0.04, 0.44),
          new THREE.Vector3(0, -0.03, 0.96),
        ],
        (t) => [THREE.MathUtils.lerp(0.22, 0.085, t), THREE.MathUtils.lerp(0.21, 0.095, t)],
        9,
        8
      ),
      skinMat
    );
    snout.castShadow = true;
    headPivot.add(snout);

    // Swept feathered head crest
    for (let i = 0; i < 5; i++) {
      const f = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.34 - i * 0.03, 4), accentMat);
      f.scale.set(0.45, 1, 1);
      f.rotation.x = -1.18;
      f.position.set(0, 0.21, -0.06 + i * 0.11);
      headPivot.add(f);
    }

    for (const s of [-1, 1]) {
      const eye = makeEye(0.058, 0xffaa24, true);
      eye.position.set(s * 0.17, 0.12, 0.19);
      eye.rotation.y = s * Math.PI * 0.38;
      headPivot.add(eye);

      // Feathered grasping wing-arms (individual layered primaries)
      const armGroup = new THREE.Group();
      armGroup.position.set(s * 0.3, -0.04, 0.64);
      armGroup.rotation.set(0.62, s * 0.18, -s * 0.28);
      const limb = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.38, 4, 6), skinMat);
      limb.position.y = -0.18;
      armGroup.add(limb);
      for (let fi = 0; fi < 5; fi++) {
        const feather = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.32 + fi * 0.025, 0.11), accentMat);
        feather.position.set(s * 0.05, -0.22 - fi * 0.05, -0.08 - fi * 0.04);
        feather.rotation.x = -0.45;
        armGroup.add(feather);
      }
      bodyPivot.add(armGroup);
    }

    // Small sharp teeth
    for (let i = 0; i < 5; i++) {
      for (const s of [-1, 1]) {
        const t = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.085, 4), toothMat);
        t.rotation.x = Math.PI;
        t.position.set(s * (0.12 - i * 0.012), -0.11, 0.3 + i * 0.12);
        headPivot.add(t);
      }
    }

    jawPivot = new THREE.Group();
    jawPivot.position.set(0, -0.08, 0.04);
    const jaw = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.02, 0.82)],
        (t) => [THREE.MathUtils.lerp(0.14, 0.06, t), THREE.MathUtils.lerp(0.07, 0.04, t)],
        6,
        6
      ),
      skinMat
    );
    jawPivot.add(jaw);
    headPivot.add(jawPivot);
    neckPivot.add(headPivot);

    // Agile digitigrade hind legs with curved sickle claws (sum dy = -1.20 -> ground 0.00!)
    legs.push(
      makeDigitigradeLeg({
        hipPos: new THREE.Vector3(-0.22, -0.04, -0.08),
        thighDy: 0.44, thighDz: 0.28, thighRad: 0.23,
        shinDy: 0.44, shinDz: -0.34, shinRad: 0.125,
        metaDy: 0.32, metaDz: 0.16, metaRad: 0.075,
        footSize: [0.34, 0.09, 0.46],
        skinMat, clawMat, side: -1, phaseOffset: 0, sickleClaw: true,
      }),
      makeDigitigradeLeg({
        hipPos: new THREE.Vector3(0.22, -0.04, -0.08),
        thighDy: 0.44, thighDz: 0.28, thighRad: 0.23,
        shinDy: 0.44, shinDz: -0.34, shinRad: 0.125,
        metaDy: 0.32, metaDz: 0.16, metaRad: 0.075,
        footSize: [0.34, 0.09, 0.46],
        skinMat, clawMat, side: 1, phaseOffset: Math.PI, sickleClaw: true,
      })
    );
  } else if (species === 'triceratops') {
    shadowRadius = 3.15;

    // Wide low-slung D-shaped barrel torso
    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.04, -1.72),
          new THREE.Vector3(0, 0.34, -0.15),
          new THREE.Vector3(0, 0.28, 1.38),
        ],
        (t) => [0.78 + Math.sin(t * Math.PI) * 0.62, 0.78 + Math.sin(t * Math.PI) * 0.54],
        16,
        14
      ),
      skinMat
    );
    torso.castShadow = true;
    torso.receiveShadow = true;
    bodyPivot.add(torso);

    tailPivot.position.set(0, 0.02, -1.55);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0.15),
          new THREE.Vector3(0, -0.22, -1.55),
          new THREE.Vector3(0, -0.5, -3.0),
        ],
        (t) => [THREE.MathUtils.lerp(0.64, 0.09, t), THREE.MathUtils.lerp(0.66, 0.09, t)],
        12,
        10
      ),
      skinMat
    );
    tail.castShadow = true;
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    // Massive skull (~30% of body length!) with curved scalloped frill
    neckPivot.position.set(0, 0.2, 1.24);
    headPivot.position.set(0, 0.04, 0.42);

    const frillGeo = createCurvedFrillGeometry();
    const frill = new THREE.Mesh(frillGeo, accentMat);
    frill.position.set(0, 0.08, -0.05);
    frill.rotation.x = -0.22;
    frill.castShadow = true;
    frill.receiveShadow = true;
    headPivot.add(frill);

    // Epoccipital triangular rim ossicles along curved edge
    for (let i = -4; i <= 4; i++) {
      const u = i / 4;
      const ang = u * Math.PI * 0.46;
      const rx = 1.44;
      const ry = 1.84;
      const knob = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.28, 5), clawMat);
      knob.position.set(
        Math.sin(ang) * rx,
        Math.cos(ang * 0.76) * ry - 0.04,
        -0.82 + (u * u) * 0.36
      );
      knob.rotation.set(-0.55, 0, -ang * 0.92);
      headPivot.add(knob);
    }

    const skull = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.02, -0.18),
          new THREE.Vector3(0, -0.04, 0.78),
          new THREE.Vector3(0, -0.26, 1.68),
        ],
        (t) => [THREE.MathUtils.lerp(0.72, 0.24, t), THREE.MathUtils.lerp(0.62, 0.28, t)],
        10,
        10
      ),
      skinMat
    );
    skull.castShadow = true;
    headPivot.add(skull);

    // Hooked dark keratin parrot beak
    const beak = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.18, 1.56),
          new THREE.Vector3(0, -0.34, 1.86),
          new THREE.Vector3(0, -0.58, 1.88),
        ],
        (t) => [THREE.MathUtils.lerp(0.24, 0.05, t), THREE.MathUtils.lerp(0.22, 0.06, t)],
        6,
        7
      ),
      beakMat
    );
    headPivot.add(beak);

    // Two long gracefully curved brow horns + cheek epijugals + eyes
    for (const s of [-1, 1]) {
      const horn = new THREE.Mesh(
        createTaperedTube(
          [
            new THREE.Vector3(s * 0.44, 0.42, 0.24),
            new THREE.Vector3(s * 0.64, 0.56, 1.05),
            new THREE.Vector3(s * 0.66, 0.88, 1.92),
            new THREE.Vector3(s * 0.62, 1.18, 2.38),
          ],
          (t) => [THREE.MathUtils.lerp(0.155, 0.022, t), THREE.MathUtils.lerp(0.155, 0.022, t)],
          12,
          8
        ),
        clawMat
      );
      horn.castShadow = true;
      headPivot.add(horn);

      const jugal = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.3, 5), clawMat);
      jugal.position.set(s * 0.68, -0.18, 0.14);
      jugal.rotation.z = -s * 1.2;
      headPivot.add(jugal);

      const eye = makeEye(0.088, 0x3b2a14, false);
      eye.position.set(s * 0.58, 0.18, 0.36);
      eye.rotation.y = s * Math.PI * 0.42;
      headPivot.add(eye);
    }

    // Stout curved nasal horn
    const noseHorn = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, -0.02, 1.32), new THREE.Vector3(0, 0.28, 1.48), new THREE.Vector3(0, 0.52, 1.56)],
        (t) => [THREE.MathUtils.lerp(0.12, 0.025, t), THREE.MathUtils.lerp(0.14, 0.025, t)],
        6,
        7
      ),
      clawMat
    );
    noseHorn.castShadow = true;
    headPivot.add(noseHorn);

    neckPivot.add(headPivot);
    bodyPivot.add(neckPivot);

    // Bowed muscular forelimbs (< straighter taller hindlimbs)
    legs.push(
      makePillarLeg({
        hipPos: new THREE.Vector3(-0.74, -0.08, 0.92),
        thighDy: 0.86, shinDy: 0.84, thighRad: 0.38, shinRad: 0.28, bowOutX: 0.22,
        footSize: [0.64, 0.18, 0.68], toeCount: 3, skinMat, clawMat, side: -1, phaseOffset: 0, isFront: true,
      }),
      makePillarLeg({
        hipPos: new THREE.Vector3(0.74, -0.08, 0.92),
        thighDy: 0.86, shinDy: 0.84, thighRad: 0.38, shinRad: 0.28, bowOutX: 0.22,
        footSize: [0.64, 0.18, 0.68], toeCount: 3, skinMat, clawMat, side: 1, phaseOffset: Math.PI, isFront: true,
      }),
      makePillarLeg({
        hipPos: new THREE.Vector3(-0.74, -0.04, -1.08),
        thighDy: 0.92, shinDy: 0.82, thighRad: 0.46, shinRad: 0.31, bowOutX: 0.08,
        footSize: [0.7, 0.2, 0.74], toeCount: 3, skinMat, clawMat, side: -1, phaseOffset: Math.PI, isFront: false,
      }),
      makePillarLeg({
        hipPos: new THREE.Vector3(0.74, -0.04, -1.08),
        thighDy: 0.92, shinDy: 0.82, thighRad: 0.46, shinRad: 0.31, bowOutX: 0.08,
        footSize: [0.7, 0.2, 0.74], toeCount: 3, skinMat, clawMat, side: 1, phaseOffset: 0, isFront: false,
      })
    );
  } else if (species === 'brachiosaurus') {
    shadowRadius = 4.9;

    // Deep barrel torso sloping steeply downward from high broad shoulders to pelvis
    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.52, -2.55),
          new THREE.Vector3(0, 0.48, -0.05),
          new THREE.Vector3(0, 1.38, 2.3),
        ],
        (t) => [1.3 + Math.sin(t * Math.PI) * 0.85, 1.38 + Math.sin(t * Math.PI) * 0.96],
        18,
        14
      ),
      skinMat
    );
    torso.castShadow = true;
    torso.receiveShadow = true;
    bodyPivot.add(torso);

    // Sweeping giant tail tapering smoothly to a whip
    tailPivot.position.set(0, -0.4, -2.25);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0.35),
          new THREE.Vector3(0, -0.55, -3.1),
          new THREE.Vector3(0, -1.35, -6.2),
          new THREE.Vector3(0, -1.85, -8.8),
        ],
        (t) => [THREE.MathUtils.lerp(1.12, 0.14, t), THREE.MathUtils.lerp(1.14, 0.14, t)],
        16,
        11
      ),
      skinMat
    );
    tail.castShadow = true;
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    // Seamless soaring arched neck buried DEEP inside shoulder chest cavity (ZERO seam crack!)
    neckPivot.position.set(0, 1.15, 1.85);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.55, -0.95),
          new THREE.Vector3(0, 0.72, 0.48),
          new THREE.Vector3(0, 3.05, 1.65),
          new THREE.Vector3(0, 5.75, 2.7),
          new THREE.Vector3(0, 7.9, 3.55),
        ],
        (t) => [
          THREE.MathUtils.lerp(1.38, 0.42, Math.pow(t, 0.8)),
          THREE.MathUtils.lerp(1.56, 0.48, Math.pow(t, 0.8)),
        ],
        22,
        12
      ),
      skinMat
    );
    neck.castShadow = true;
    neck.receiveShadow = true;
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    // Tiny head (<1% body length) with signature tall bulbous nasal crest dome
    headPivot.position.set(0, 8.05, 3.65);
    const skull = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.04, -0.24),
          new THREE.Vector3(0, 0.12, 0.56),
          new THREE.Vector3(0, -0.14, 1.38),
        ],
        (t) => [THREE.MathUtils.lerp(0.46, 0.25, t), THREE.MathUtils.lerp(0.54, 0.24, t)],
        10,
        10
      ),
      skinMat
    );
    skull.castShadow = true;
    headPivot.add(skull);

    // Smooth curved nasal crest arch above eyes
    const crestArch = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0.16, -0.1), new THREE.Vector3(0, 0.62, 0.22), new THREE.Vector3(0, 0.34, 0.72)],
        (t) => [THREE.MathUtils.lerp(0.26, 0.18, Math.abs(t - 0.5) * 1.4), THREE.MathUtils.lerp(0.32, 0.2, Math.abs(t - 0.5) * 1.4)],
        9,
        9
      ),
      accentMat
    );
    headPivot.add(crestArch);

    for (const s of [-1, 1]) {
      const eye = makeEye(0.082, 0x2c2318, false);
      eye.position.set(s * 0.38, 0.22, 0.38);
      eye.rotation.y = s * Math.PI * 0.42;
      headPivot.add(eye);

      const nostril = new THREE.Mesh(new THREE.SphereGeometry(0.045, 5, 5), nostrilMat);
      nostril.position.set(s * 0.15, 0.55, 0.45);
      headPivot.add(nostril);
    }
    neckPivot.add(headPivot);

    // Tall front pillar legs (world hip 5.03 -> sum dy = -5.03), shorter rear legs (world hip 4.07 -> sum dy = -4.07)
    legs.push(
      makePillarLeg({
        hipPos: new THREE.Vector3(-0.98, 0.58, 1.58),
        thighDy: 2.6, shinDy: 2.43, thighRad: 0.72, shinRad: 0.54, bowOutX: 0.04,
        footSize: [1.18, 0.34, 1.18], toeCount: 1, skinMat, clawMat, side: -1, phaseOffset: 0, isFront: true,
      }),
      makePillarLeg({
        hipPos: new THREE.Vector3(0.98, 0.58, 1.58),
        thighDy: 2.6, shinDy: 2.43, thighRad: 0.72, shinRad: 0.54, bowOutX: 0.04,
        footSize: [1.18, 0.34, 1.18], toeCount: 1, skinMat, clawMat, side: 1, phaseOffset: Math.PI, isFront: true,
      }),
      makePillarLeg({
        hipPos: new THREE.Vector3(-0.94, -0.38, -1.72),
        thighDy: 2.1, shinDy: 1.97, thighRad: 0.76, shinRad: 0.54, bowOutX: 0.02,
        footSize: [1.14, 0.32, 1.2], toeCount: 1, skinMat, clawMat, side: -1, phaseOffset: Math.PI, isFront: false,
      }),
      makePillarLeg({
        hipPos: new THREE.Vector3(0.94, -0.38, -1.72),
        thighDy: 2.1, shinDy: 1.97, thighRad: 0.76, shinRad: 0.54, bowOutX: 0.02,
        footSize: [1.14, 0.32, 1.2], toeCount: 1, skinMat, clawMat, side: 1, phaseOffset: 0, isFront: false,
      })
    );
  } else {
    // Parasaurolophus: arched back, flared duck-bill, long curved hollow cranial crest, digitigrade runner
    shadowRadius = 2.15;

    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.04, -1.16),
          new THREE.Vector3(0, 0.28, -0.05),
          new THREE.Vector3(0, 0.24, 1.18),
        ],
        (t) => [0.48 + Math.sin(t * Math.PI) * 0.34, 0.58 + Math.sin(t * Math.PI) * 0.38],
        14,
        12
      ),
      skinMat
    );
    torso.castShadow = true;
    torso.receiveShadow = true;
    bodyPivot.add(torso);

    // Tall flat-sided swimming/balancing tail
    tailPivot.position.set(0, 0.04, -1.04);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0.14),
          new THREE.Vector3(0, -0.04, -1.85),
          new THREE.Vector3(0, -0.14, -3.75),
        ],
        (t) => [THREE.MathUtils.lerp(0.38, 0.055, t), THREE.MathUtils.lerp(0.54, 0.09, t)],
        14,
        9
      ),
      skinMat
    );
    tail.castShadow = true;
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    neckPivot.position.set(0, 0.2, 1.02);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.08, -0.22),
          new THREE.Vector3(0, 0.58, 0.42),
          new THREE.Vector3(0, 1.18, 0.86),
        ],
        (t) => [THREE.MathUtils.lerp(0.42, 0.27, t), THREE.MathUtils.lerp(0.48, 0.31, t)],
        12,
        10
      ),
      skinMat
    );
    neck.castShadow = true;
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    headPivot.position.set(0, 1.24, 0.9);
    const bill = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, -0.14),
          new THREE.Vector3(0, -0.04, 0.58),
          new THREE.Vector3(0, -0.16, 1.16),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.3, 0.24, t) + (t > 0.7 ? (t - 0.7) * 0.22 : 0), // flared duck-bill tip
          THREE.MathUtils.lerp(0.28, 0.1, t),
        ],
        10,
        9
      ),
      skinMat
    );
    bill.castShadow = true;
    headPivot.add(bill);

    // Signature long swept-back curved hollow crest
    const crest = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.14, 0.46),
          new THREE.Vector3(0, 0.42, -0.18),
          new THREE.Vector3(0, 0.72, -0.82),
          new THREE.Vector3(0, 0.92, -1.42),
        ],
        (t) => [THREE.MathUtils.lerp(0.14, 0.06, t), THREE.MathUtils.lerp(0.2, 0.11, t)],
        14,
        8
      ),
      accentMat
    );
    crest.castShadow = true;
    headPivot.add(crest);

    for (const s of [-1, 1]) {
      const eye = makeEye(0.068, 0x261d14, false);
      eye.position.set(s * 0.25, 0.12, 0.25);
      eye.rotation.y = s * Math.PI * 0.42;
      headPivot.add(eye);

      // Small chest-tucked forelimbs
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.52, 4, 6), skinMat);
      arm.position.set(s * 0.48, -0.22, 0.92);
      arm.rotation.set(0.55, 0, -s * 0.14);
      bodyPivot.add(arm);
    }
    neckPivot.add(headPivot);

    // Digitigrade hind legs (world hip 2.08 - 0.08 = 2.00 -> sum dy = -2.00!)
    legs.push(
      makeDigitigradeLeg({
        hipPos: new THREE.Vector3(-0.38, -0.08, -0.12),
        thighDy: 0.78, thighDz: 0.44, thighRad: 0.34,
        shinDy: 0.76, shinDz: -0.5, shinRad: 0.2,
        metaDy: 0.46, metaDz: 0.2, metaRad: 0.125,
        footSize: [0.5, 0.15, 0.62],
        skinMat, clawMat, side: -1, phaseOffset: 0,
      }),
      makeDigitigradeLeg({
        hipPos: new THREE.Vector3(0.38, -0.08, -0.12),
        thighDy: 0.78, thighDz: 0.44, thighRad: 0.34,
        shinDy: 0.76, shinDz: -0.5, shinRad: 0.2,
        metaDy: 0.46, metaDz: 0.2, metaRad: 0.125,
        footSize: [0.5, 0.15, 0.62],
        skinMat, clawMat, side: 1, phaseOffset: Math.PI,
      })
    );
  }

  for (const leg of legs) {
    bodyPivot.add(leg.pivot);
  }

  const shadowDisc = makeContactShadowDisc(shadowRadius, textures);
  root.add(shadowDisc);

  const hitMaterials = [skinMat, accentMat];
  const baseEmissives = hitMaterials.map((m) => m.emissive.clone());

  return {
    root,
    bodyPivot,
    neckPivot,
    headPivot,
    jawPivot,
    tailPivot,
    legs,
    shadowDisc,
    hitMaterials,
    baseEmissives,
    footprintKind,
    dispose: () => {
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
      skinMat.dispose();
      accentMat.dispose();
      clawMat.dispose();
      beakMat.dispose();
      toothMat.dispose();
      mouthMat.dispose();
      nostrilMat.dispose();
      (shadowDisc.material as THREE.Material).dispose();
    },
  };
}

export interface DinoAnimCallbacks {
  onFootstep: (footX: number, footZ: number, side: -1 | 1) => void;
}

/** Update articulated dinosaur gait, digitigrade ankle swing, telegraphs, strikes, and KO topple */
export function animateDinosaurRig(
  rig: DinosaurRig,
  species: DinoSpecies,
  state: DinoAIState,
  attackKind: AttackKind,
  moveSpeed: number,
  walkCycle: number,
  stateTimer: number,
  time: number,
  hitFlashTimer: number,
  koProgress: number,
  cb: DinoAnimCallbacks,
  tempWorld: THREE.Vector3
): void {
  const isMoving = moveSpeed > 0.35;
  const speedNorm = Math.min(
    1.4,
    moveSpeed / (species === 'brachiosaurus' ? 2.5 : species === 'velociraptor' ? 8.5 : 6.0)
  );
  const strideAmp = isMoving
    ? (species === 'brachiosaurus' ? 0.28 : species === 'triceratops' ? 0.38 : 0.56) *
      Math.min(1, speedNorm + 0.25)
    : 0;

  for (let i = 0; i < rig.hitMaterials.length; i++) {
    const m = rig.hitMaterials[i];
    if (hitFlashTimer > 0) {
      m.emissive.setHex(0xffe1b8);
      m.emissiveIntensity = Math.min(1.0, hitFlashTimer * 14);
    } else if (state === 'telegraph') {
      const pulse = 0.25 + 0.25 * Math.sin(time * 24);
      m.emissive.setHex(0xd94826);
      m.emissiveIntensity = pulse;
    } else {
      m.emissive.copy(rig.baseEmissives[i]);
      m.emissiveIntensity = 0;
    }
  }

  if (state === 'ko') {
    const ease = 1 - Math.pow(1 - Math.min(1, koProgress), 3);
    rig.bodyPivot.rotation.z = ease * (Math.PI * 0.46);
    rig.bodyPivot.position.y = Math.max(0.45, rig.bodyPivot.position.y - ease * 0.04);
    if (rig.jawPivot) rig.jawPivot.rotation.x = ease * 0.4;
    return;
  }

  rig.bodyPivot.rotation.z = THREE.MathUtils.lerp(rig.bodyPivot.rotation.z, 0, 0.14);

  for (const leg of rig.legs) {
    const phase = walkCycle + leg.phaseOffset;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    leg.pivot.rotation.x = s * strideAmp;
    if (leg.isDigitigrade && leg.ankle) {
      leg.knee.rotation.x = isMoving ? Math.max(0, -c) * strideAmp * 0.58 - s * strideAmp * 0.18 : 0;
      leg.ankle.rotation.x = isMoving ? Math.max(0, c) * strideAmp * 0.45 - leg.pivot.rotation.x * 0.35 : 0;
    } else {
      leg.knee.rotation.x = isMoving ? Math.max(0, -c) * strideAmp * 0.65 : 0;
    }

    if (isMoving && leg.lastSinSign > 0 && s <= 0) {
      leg.footTracker.getWorldPosition(tempWorld);
      cb.onFootstep(tempWorld.x, tempWorld.z, leg.side);
    }
    leg.lastSinSign = s;
  }

  const baseBodyY = BASE_BODY_Y[species];
  const breath = Math.sin(time * (species === 'brachiosaurus' ? 1.1 : 2.1)) * 0.045;
  const gaitBob = isMoving ? Math.abs(Math.sin(walkCycle)) * (species === 'brachiosaurus' ? 0.08 : 0.15) * speedNorm : 0;
  rig.bodyPivot.position.y = baseBodyY + breath + gaitBob;

  rig.tailPivot.rotation.y = Math.sin(time * 2.2 + walkCycle * 0.5) * (isMoving ? 0.15 : 0.065);
  rig.tailPivot.rotation.x = Math.cos(time * 1.4) * 0.035;

  if (state === 'graze') {
    rig.neckPivot.rotation.x = THREE.MathUtils.lerp(
      rig.neckPivot.rotation.x,
      species === 'brachiosaurus' ? -0.14 : 0.38,
      0.08
    );
    rig.headPivot.rotation.x = Math.sin(time * 2.5) * 0.11;
    rig.headPivot.rotation.y = Math.sin(time * 0.9) * 0.2;
    if (rig.jawPivot) rig.jawPivot.rotation.x = 0.04;
    rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, 0, 0.1);
  } else if (state === 'telegraph') {
    const t = Math.min(1, stateTimer * 1.6);
    if (species === 'trex') {
      rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, -0.35, 0.18);
      rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, -0.12, 0.18);
      if (rig.jawPivot) rig.jawPivot.rotation.x = 0.58 * t;
    } else if (species === 'triceratops') {
      rig.headPivot.rotation.x = THREE.MathUtils.lerp(rig.headPivot.rotation.x, 0.42, 0.18);
      rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, 0.14, 0.15);
    } else if (species === 'velociraptor') {
      rig.bodyPivot.position.y = baseBodyY - 0.32;
      rig.neckPivot.rotation.x = 0.26;
      if (rig.jawPivot) rig.jawPivot.rotation.x = 0.38;
    } else if (species === 'brachiosaurus') {
      rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, -0.22, 0.12);
      rig.bodyPivot.position.y = baseBodyY + Math.sin(t * Math.PI * 0.5) * 0.65;
    }
  } else if (state === 'attack') {
    if (attackKind === 'bite_lunge' || attackKind === 'pounce') {
      rig.bodyPivot.rotation.x = 0.24;
      rig.neckPivot.rotation.x = 0.42;
      if (rig.jawPivot) rig.jawPivot.rotation.x = 0.65 * Math.max(0, 1 - stateTimer * 3);
    } else if (attackKind === 'horn_charge') {
      rig.headPivot.rotation.x = 0.36;
      rig.bodyPivot.rotation.x = 0.12;
    } else if (attackKind === 'seismic_stomp') {
      rig.bodyPivot.position.y = baseBodyY - Math.sin(Math.min(1, stateTimer * 4) * Math.PI) * 0.46;
      rig.neckPivot.rotation.x = 0.14;
    }
  } else {
    rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, isMoving ? 0.05 : 0, 0.1);
    rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, Math.sin(time * 1.3) * 0.055, 0.1);
    rig.headPivot.rotation.x = THREE.MathUtils.lerp(rig.headPivot.rotation.x, 0, 0.1);
    rig.headPivot.rotation.y = Math.sin(time * 1.1) * 0.11;
    if (rig.jawPivot) rig.jawPivot.rotation.x = THREE.MathUtils.lerp(rig.jawPivot.rotation.x, 0.04, 0.14);
  }
}
