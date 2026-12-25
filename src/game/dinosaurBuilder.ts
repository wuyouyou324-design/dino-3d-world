import * as THREE from 'three';
import type { ProceduralTexturePack } from './textures';
import type { AttackKind, DinoAIState, DinoSpecies } from './types';
import type { FootprintKind } from './mudSystem';

export interface DinoLegRig {
  pivot: THREE.Group;
  knee: THREE.Group;
  footTracker: THREE.Object3D;
  phaseOffset: number;
  side: -1 | 1;
  isFront: boolean;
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

/** Tapered organic tube along a 3D spline with variable radius at each segment */
function createTaperedTube(
  points: THREE.Vector3[],
  radii: (t: number) => [number, number], // [rx, ry]
  tubularSegments = 16,
  radialSegments = 10
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const verts: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const p = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const refUp = new THREE.Vector3(0, 1, 0);
  const refFwd = new THREE.Vector3(0, 0, 1);

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, p);
    curve.getTangentAt(t, tangent).normalize();

    // Deterministic world-aligned frame: rx is ALWAYS lateral X width, ry is vertical/depth!
    const ref = Math.abs(tangent.dot(refUp)) > 0.92 ? refFwd : refUp;
    right.crossVectors(ref, tangent).normalize();
    up.crossVectors(tangent, right).normalize();

    const [rx, ry] = radii(t);

    for (let j = 0; j <= radialSegments; j++) {
      const ang = (j / radialSegments) * Math.PI * 2;
      const cx = Math.cos(ang) * rx;
      const sy = Math.sin(ang) * ry;
      const vx = p.x + cx * right.x + sy * up.x;
      const vy = p.y + cx * right.y + sy * up.y;
      const vz = p.z + cx * right.z + sy * up.z;
      verts.push(vx, vy, vz);
      uvs.push(t * 2.5, j / radialSegments);
    }
  }

  const row = radialSegments + 1;
  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * row + j;
      const bIdx = (i + 1) * row + j;
      const c = (i + 1) * row + (j + 1);
      const d = i * row + (j + 1);
      indices.push(a, bIdx, d);
      indices.push(bIdx, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeEye(
  radius: number,
  irisColor: number
): THREE.Group {
  const g = new THREE.Group();
  const socketMat = new THREE.MeshStandardMaterial({ color: 0x161410, roughness: 0.7 });
  const irisMat = new THREE.MeshStandardMaterial({
    color: irisColor,
    roughness: 0.14,
    metalness: 0.08,
    emissive: irisColor,
    emissiveIntensity: 0.18,
  });
  const pupilMat = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.1 });

  const eyeBall = new THREE.Mesh(new THREE.SphereGeometry(radius, 8, 8), irisMat);
  g.add(eyeBall);
  const pupil = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.56, 6, 6), pupilMat);
  pupil.position.z = radius * 0.55;
  g.add(pupil);
  const brow = new THREE.Mesh(new THREE.BoxGeometry(radius * 2.2, radius * 0.55, radius * 1.4), socketMat);
  brow.position.set(0, radius * 0.85, 0);
  g.add(brow);
  return g;
}

function makeContactShadowDisc(radius: number, textures: ProceduralTexturePack): THREE.Mesh {
  const geo = new THREE.CircleGeometry(radius, 18);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.03;
  return mesh;
}

function makeLeg(
  hipPos: THREE.Vector3,
  thighLen: number,
  shinLen: number,
  thighRad: number,
  shinRad: number,
  footSize: [number, number, number],
  toeCount: number,
  skinMat: THREE.MeshStandardMaterial,
  clawMat: THREE.MeshStandardMaterial,
  side: -1 | 1,
  phaseOffset: number,
  isFront: boolean
): DinoLegRig {
  const pivot = new THREE.Group();
  pivot.position.copy(hipPos);

  const thighGeo = createTaperedTube(
    [
      new THREE.Vector3(0, 0.22, 0),
      new THREE.Vector3(0, -thighLen * 0.45, 0.08),
      new THREE.Vector3(0, -thighLen, -0.05),
    ],
    (t) => [
      THREE.MathUtils.lerp(thighRad * 1.15, thighRad * 0.62, t),
      THREE.MathUtils.lerp(thighRad * 1.35, thighRad * 0.72, t),
    ],
    8,
    8
  );
  const thigh = new THREE.Mesh(thighGeo, skinMat);
  thigh.castShadow = true;
  thigh.receiveShadow = true;
  pivot.add(thigh);

  // Rounded muscular hip cap seamlessly bridging leg into torso flank
  const hipCap = new THREE.Mesh(new THREE.SphereGeometry(thighRad * 1.08, 8, 7), skinMat);
  hipCap.scale.set(0.95, 1.12, 1.2);
  hipCap.position.set(0, 0.08, 0);
  pivot.add(hipCap);

  const knee = new THREE.Group();
  knee.position.set(0, -thighLen, -0.04);
  pivot.add(knee);

  const shinGeo = createTaperedTube(
    [
      new THREE.Vector3(0, 0.05, 0),
      new THREE.Vector3(0, -shinLen * 0.55, -0.06),
      new THREE.Vector3(0, -shinLen, 0.04),
    ],
    (t) => [
      THREE.MathUtils.lerp(shinRad, shinRad * 0.72, t),
      THREE.MathUtils.lerp(shinRad * 1.1, shinRad * 0.78, t),
    ],
    7,
    8
  );
  const shin = new THREE.Mesh(shinGeo, skinMat);
  shin.castShadow = true;
  shin.receiveShadow = true;
  knee.add(shin);

  const footGroup = new THREE.Group();
  footGroup.position.set(0, -shinLen, 0.06);
  const pad = new THREE.Mesh(
    new THREE.BoxGeometry(footSize[0], footSize[1], footSize[2]),
    skinMat
  );
  pad.position.set(0, footSize[1] * 0.35, footSize[2] * 0.22);
  pad.castShadow = true;
  footGroup.add(pad);

  for (let i = 0; i < toeCount; i++) {
    const spread = toeCount === 1 ? 0 : (i / (toeCount - 1) - 0.5) * footSize[0] * 0.92;
    const claw = new THREE.Mesh(new THREE.ConeGeometry(footSize[0] * 0.14, footSize[2] * 0.45, 5), clawMat);
    claw.rotation.x = Math.PI * 0.48;
    claw.position.set(spread, footSize[1] * 0.22, footSize[2] * 0.72);
    footGroup.add(claw);
  }
  knee.add(footGroup);

  const footTracker = new THREE.Object3D();
  footTracker.position.set(0, 0, footSize[2] * 0.25);
  footGroup.add(footTracker);

  return {
    pivot,
    knee,
    footTracker,
    phaseOffset,
    side,
    isFront,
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

  const clawMat = new THREE.MeshStandardMaterial({ color: 0xdccfb4, roughness: 0.38, metalness: 0.04 });
  const toothMat = new THREE.MeshStandardMaterial({ color: 0xf2e9d8, roughness: 0.28, metalness: 0.05 });
  const mouthMat = new THREE.MeshStandardMaterial({ color: 0x612824, roughness: 0.45 });

  let skinTex = textures.skinTrex;
  let bumpScale = 0.09;
  let skinRough = 0.68;
  let footprintKind: FootprintKind = 'theropod';

  if (species === 'velociraptor') {
    skinTex = textures.skinRaptor;
    skinRough = 0.62;
    footprintKind = 'theropod';
  } else if (species === 'triceratops') {
    skinTex = textures.skinTrike;
    skinRough = 0.78;
    bumpScale = 0.12;
    footprintKind = 'quadruped';
  } else if (species === 'brachiosaurus') {
    skinTex = textures.skinBrachio;
    skinRough = 0.82;
    bumpScale = 0.11;
    footprintKind = 'sauropod';
  } else if (species === 'parasaurolophus') {
    skinTex = textures.skinPara;
    skinRough = 0.64;
    footprintKind = 'hadrosaur';
  }

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: skinTex,
    bumpMap: textures.dinoBump,
    bumpScale,
    roughness: skinRough,
    metalness: 0.03,
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color:
      species === 'trex'
        ? 0x2c2419
        : species === 'velociraptor'
          ? 0xc86428
          : species === 'triceratops'
            ? 0x6b6049
            : species === 'parasaurolophus'
              ? 0xd69634
              : 0x3b4434,
    roughness: 0.56,
    metalness: 0.04,
  });

  const legs: DinoLegRig[] = [];
  const neckPivot = new THREE.Group();
  const headPivot = new THREE.Group();
  const tailPivot = new THREE.Group();
  let jawPivot: THREE.Group | null = null;
  let shadowRadius = 2.6;

  if (species === 'trex') {
    shadowRadius = 3.6;
    bodyPivot.position.y = 3.05;

    // Massive barrel torso tapering toward hips & chest
    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.1, -1.55),
          new THREE.Vector3(0, 0.25, -0.2),
          new THREE.Vector3(0, 0.42, 1.15),
          new THREE.Vector3(0, 0.32, 2.05),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.85, 0.78, Math.abs(t - 0.45) * 1.4) + Math.sin(t * Math.PI) * 0.38,
          THREE.MathUtils.lerp(0.95, 0.86, Math.abs(t - 0.45) * 1.4) + Math.sin(t * Math.PI) * 0.52,
        ],
        14,
        10
      ),
      skinMat
    );
    torso.castShadow = true;
    torso.receiveShadow = true;
    bodyPivot.add(torso);

    // Dorsal ridges along spine
    for (let i = 0; i < 9; i++) {
      const sp = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.42 - Math.abs(i - 4) * 0.04, 4), accentMat);
      sp.position.set(0, 1.25 - Math.abs(i - 4) * 0.06, -1.3 + i * 0.38);
      sp.rotation.x = -0.35;
      bodyPivot.add(sp);
    }

    // Thick counterbalancing tail
    tailPivot.position.set(0, 0.15, -1.35);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0.12, -2.0),
          new THREE.Vector3(0, 0.02, -4.1),
          new THREE.Vector3(0, -0.18, -5.8),
        ],
        (t) => [
          THREE.MathUtils.lerp(0.76, 0.08, Math.pow(t, 0.85)),
          THREE.MathUtils.lerp(0.92, 0.1, Math.pow(t, 0.85)),
        ],
        14,
        9
      ),
      skinMat
    );
    tail.castShadow = true;
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    // Muscular S-curved neck
    neckPivot.position.set(0, 0.45, 1.85);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.1, 0),
          new THREE.Vector3(0, 0.62, 0.68),
          new THREE.Vector3(0, 1.05, 1.28),
        ],
        (t) => [THREE.MathUtils.lerp(0.72, 0.56, t), THREE.MathUtils.lerp(0.84, 0.62, t)],
        9,
        9
      ),
      skinMat
    );
    neck.castShadow = true;
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    // Iconic broad T-Rex skull + hinged jaw with serrated teeth
    headPivot.position.set(0, 1.15, 1.32);
    const skull = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.05, -0.15),
          new THREE.Vector3(0, 0.12, 0.72),
          new THREE.Vector3(0, 0.02, 1.68),
        ],
        (t) => [THREE.MathUtils.lerp(0.68, 0.34, t), THREE.MathUtils.lerp(0.56, 0.34, t)],
        9,
        8
      ),
      skinMat
    );
    skull.castShadow = true;
    headPivot.add(skull);

    // Brow crests
    for (const s of [-1, 1]) {
      const crest = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, 0.55), accentMat);
      crest.position.set(s * 0.42, 0.46, 0.35);
      crest.rotation.z = -s * 0.22;
      headPivot.add(crest);

      const eye = makeEye(0.1, 0xdba028);
      eye.position.set(s * 0.52, 0.28, 0.35);
      eye.rotation.y = s * Math.PI * 0.42;
      headPivot.add(eye);
    }

    // Upper teeth
    for (let i = 0; i < 6; i++) {
      for (const s of [-1, 1]) {
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.22, 4), toothMat);
        tooth.rotation.x = Math.PI;
        tooth.position.set(s * (0.34 - i * 0.025), -0.34, 0.45 + i * 0.2);
        headPivot.add(tooth);
      }
    }

    // Hinged lower jaw
    jawPivot = new THREE.Group();
    jawPivot.position.set(0, -0.22, 0.1);
    const jaw = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.08, 1.48)],
        (t) => [THREE.MathUtils.lerp(0.46, 0.24, t), THREE.MathUtils.lerp(0.22, 0.12, t)],
        6,
        7
      ),
      skinMat
    );
    jawPivot.add(jaw);
    const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 0.95), mouthMat);
    tongue.position.set(0, 0.06, 0.65);
    jawPivot.add(tongue);
    headPivot.add(jawPivot);
    neckPivot.add(headPivot);

    // Tiny articulated forelimbs
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.45, 4, 6), skinMat);
      arm.position.set(s * 0.65, -0.25, 1.6);
      arm.rotation.set(0.7, 0, -s * 0.15);
      bodyPivot.add(arm);
    }

    // Powerful bipedal legs tucked naturally into hips
    legs.push(
      makeLeg(new THREE.Vector3(-0.62, -0.22, -0.15), 1.55, 1.55, 0.56, 0.34, [0.85, 0.26, 1.12], 3, skinMat, clawMat, -1, 0, false),
      makeLeg(new THREE.Vector3(0.62, -0.22, -0.15), 1.55, 1.55, 0.56, 0.34, [0.85, 0.26, 1.12], 3, skinMat, clawMat, 1, Math.PI, false)
    );
  } else if (species === 'velociraptor') {
    shadowRadius = 1.45;
    bodyPivot.position.y = 1.25;

    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, -0.82),
          new THREE.Vector3(0, 0.08, 0),
          new THREE.Vector3(0, 0.12, 0.85),
        ],
        (t) => [0.28 + Math.sin(t * Math.PI) * 0.15, 0.32 + Math.sin(t * Math.PI) * 0.18],
        10,
        8
      ),
      skinMat
    );
    torso.castShadow = true;
    bodyPivot.add(torso);

    // Feathered stiff balancing tail with plume fan
    tailPivot.position.set(0, 0.08, -0.78);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.05, -1.55), new THREE.Vector3(0, -0.02, -2.9)],
        (t) => [THREE.MathUtils.lerp(0.24, 0.04, t), THREE.MathUtils.lerp(0.26, 0.05, t)],
        10,
        7
      ),
      skinMat
    );
    tailPivot.add(tail);
    const plume = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.15, 5), accentMat);
    plume.rotation.x = -Math.PI * 0.5;
    plume.scale.set(1.3, 1.0, 0.25);
    plume.position.set(0, 0.04, -2.6);
    tailPivot.add(plume);
    bodyPivot.add(tailPivot);

    neckPivot.position.set(0, 0.12, 0.78);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.38, 0.36), new THREE.Vector3(0, 0.62, 0.65)],
        (t) => [THREE.MathUtils.lerp(0.24, 0.17, t), THREE.MathUtils.lerp(0.28, 0.2, t)],
        7,
        7
      ),
      skinMat
    );
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    headPivot.position.set(0, 0.64, 0.68);
    const snout = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, -0.05), new THREE.Vector3(0, 0.02, 0.45), new THREE.Vector3(0, -0.04, 0.92)],
        (t) => [THREE.MathUtils.lerp(0.22, 0.09, t), THREE.MathUtils.lerp(0.2, 0.1, t)],
        7,
        7
      ),
      skinMat
    );
    headPivot.add(snout);

    // Feathered head crest!
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.32, 4), accentMat);
      f.rotation.x = -1.1;
      f.position.set(0, 0.22, -0.04 + i * 0.12);
      headPivot.add(f);
    }

    for (const s of [-1, 1]) {
      const eye = makeEye(0.06, 0xffaa2b);
      eye.position.set(s * 0.18, 0.12, 0.18);
      eye.rotation.y = s * Math.PI * 0.4;
      headPivot.add(eye);

      // Feathered grasping wing-arms
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.5, 0.22), accentMat);
      arm.position.set(s * 0.34, -0.06, 0.62);
      arm.rotation.set(0.65, 0, -s * 0.25);
      bodyPivot.add(arm);
    }

    jawPivot = new THREE.Group();
    jawPivot.position.set(0, -0.08, 0.05);
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.72), skinMat);
    jaw.position.z = 0.34;
    jawPivot.add(jaw);
    headPivot.add(jawPivot);
    neckPivot.add(headPivot);

    legs.push(
      makeLeg(new THREE.Vector3(-0.24, -0.06, -0.05), 0.62, 0.68, 0.22, 0.12, [0.34, 0.1, 0.52], 3, skinMat, clawMat, -1, 0, false),
      makeLeg(new THREE.Vector3(0.24, -0.06, -0.05), 0.62, 0.68, 0.22, 0.12, [0.34, 0.1, 0.52], 3, skinMat, clawMat, 1, Math.PI, false)
    );
  } else if (species === 'triceratops') {
    shadowRadius = 2.95;
    bodyPivot.position.y = 1.72;

    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.05, -1.65),
          new THREE.Vector3(0, 0.35, -0.15),
          new THREE.Vector3(0, 0.25, 1.35),
        ],
        (t) => [0.76 + Math.sin(t * Math.PI) * 0.56, 0.8 + Math.sin(t * Math.PI) * 0.5],
        12,
        10
      ),
      skinMat
    );
    torso.castShadow = true;
    bodyPivot.add(torso);

    tailPivot.position.set(0, 0.02, -1.52);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.25, -1.5), new THREE.Vector3(0, -0.52, -2.9)],
        (t) => [THREE.MathUtils.lerp(0.62, 0.09, t), THREE.MathUtils.lerp(0.62, 0.09, t)],
        10,
        8
      ),
      skinMat
    );
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    neckPivot.position.set(0, 0.18, 1.25);
    headPivot.position.set(0, 0.02, 0.45);

    // Iconic sculpted bone frill!
    const frillShape = new THREE.Shape();
    frillShape.moveTo(-1.15, -0.25);
    frillShape.quadraticCurveTo(-1.42, 1.05, -0.35, 1.55);
    frillShape.quadraticCurveTo(0, 1.72, 0.35, 1.55);
    frillShape.quadraticCurveTo(1.42, 1.05, 1.15, -0.25);
    frillShape.closePath();
    const frillGeo = new THREE.ExtrudeGeometry(frillShape, {
      depth: 0.18,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    const frill = new THREE.Mesh(frillGeo, accentMat);
    frill.position.set(0, 0.2, -0.18);
    frill.rotation.x = -0.38;
    frill.castShadow = true;
    headPivot.add(frill);

    // Frill rim ossicles
    for (let i = -3; i <= 3; i++) {
      const knob = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.26, 4), clawMat);
      const a = i * 0.32;
      knob.position.set(Math.sin(a) * 1.18, 0.85 + Math.cos(a) * 0.72, -0.45 - Math.cos(a) * 0.28);
      knob.rotation.set(-0.6, 0, -a * 0.9);
      headPivot.add(knob);
    }

    // Beaked head + 3 ivory horns
    const skull = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, -0.1), new THREE.Vector3(0, -0.05, 0.85), new THREE.Vector3(0, -0.28, 1.6)],
        (t) => [THREE.MathUtils.lerp(0.68, 0.26, t), THREE.MathUtils.lerp(0.58, 0.3, t)],
        8,
        8
      ),
      skinMat
    );
    headPivot.add(skull);

    // Two long curved brow horns
    for (const s of [-1, 1]) {
      const hCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.48, 0.42, 0.28),
        new THREE.Vector3(s * 0.65, 0.68, 1.15),
        new THREE.Vector3(s * 0.62, 0.98, 2.02),
      ]);
      const horn = new THREE.Mesh(
        createTaperedTube(hCurve.points, (t) => [THREE.MathUtils.lerp(0.14, 0.025, t), THREE.MathUtils.lerp(0.14, 0.025, t)], 9, 6),
        clawMat
      );
      horn.castShadow = true;
      headPivot.add(horn);

      const eye = makeEye(0.085, 0x3a2a14);
      eye.position.set(s * 0.56, 0.16, 0.35);
      eye.rotation.y = s * Math.PI * 0.45;
      headPivot.add(eye);
    }
    // Nasal horn
    const noseHorn = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.55, 6), clawMat);
    noseHorn.position.set(0, 0.18, 1.25);
    noseHorn.rotation.x = 0.25;
    headPivot.add(noseHorn);

    neckPivot.add(headPivot);
    bodyPivot.add(neckPivot);

    legs.push(
      makeLeg(new THREE.Vector3(-0.68, -0.12, 0.85), 0.78, 0.8, 0.36, 0.28, [0.58, 0.18, 0.62], 3, skinMat, clawMat, -1, 0, true),
      makeLeg(new THREE.Vector3(0.68, -0.12, 0.85), 0.78, 0.8, 0.36, 0.28, [0.58, 0.18, 0.62], 3, skinMat, clawMat, 1, Math.PI, true),
      makeLeg(new THREE.Vector3(-0.72, -0.1, -1.0), 0.88, 0.78, 0.44, 0.3, [0.64, 0.2, 0.7], 3, skinMat, clawMat, -1, Math.PI, false),
      makeLeg(new THREE.Vector3(0.72, -0.1, -1.0), 0.88, 0.78, 0.44, 0.3, [0.64, 0.2, 0.7], 3, skinMat, clawMat, 1, 0, false)
    );
  } else if (species === 'brachiosaurus') {
    shadowRadius = 4.6;
    bodyPivot.position.y = 4.25;

    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, -0.45, -2.5),
          new THREE.Vector3(0, 0.45, 0),
          new THREE.Vector3(0, 1.25, 2.2),
        ],
        (t) => [1.25 + Math.sin(t * Math.PI) * 0.88, 1.35 + Math.sin(t * Math.PI) * 0.92],
        14,
        10
      ),
      skinMat
    );
    torso.castShadow = true;
    bodyPivot.add(torso);

    // Sweeping giant tail
    tailPivot.position.set(0, -0.3, -2.35);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, -0.6, -3.2),
          new THREE.Vector3(0, -1.45, -6.2),
          new THREE.Vector3(0, -1.9, -8.5),
        ],
        (t) => [THREE.MathUtils.lerp(1.05, 0.14, t), THREE.MathUtils.lerp(1.05, 0.14, t)],
        14,
        8
      ),
      skinMat
    );
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    // Iconic towering arched neck!
    neckPivot.position.set(0, 1.15, 2.05);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 2.6, 1.35),
          new THREE.Vector3(0, 5.4, 2.45),
          new THREE.Vector3(0, 7.6, 3.35),
        ],
        (t) => [THREE.MathUtils.lerp(1.05, 0.44, t), THREE.MathUtils.lerp(1.22, 0.5, t)],
        16,
        9
      ),
      skinMat
    );
    neck.castShadow = true;
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    headPivot.position.set(0, 7.75, 3.45);
    const skull = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, -0.05, -0.2), new THREE.Vector3(0, 0.1, 0.65), new THREE.Vector3(0, -0.15, 1.35)],
        (t) => [THREE.MathUtils.lerp(0.45, 0.25, t), THREE.MathUtils.lerp(0.55, 0.26, t)],
        8,
        8
      ),
      skinMat
    );
    headPivot.add(skull);
    const crestDome = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), accentMat);
    crestDome.scale.set(0.75, 1.15, 1.25);
    crestDome.position.set(0, 0.45, 0.22);
    headPivot.add(crestDome);
    for (const s of [-1, 1]) {
      const eye = makeEye(0.08, 0x2c2318);
      eye.position.set(s * 0.36, 0.22, 0.38);
      eye.rotation.y = s * Math.PI * 0.42;
      headPivot.add(eye);
    }
    neckPivot.add(headPivot);

    // Tall front pillar legs, slightly shorter rear legs tucked under torso
    legs.push(
      makeLeg(new THREE.Vector3(-0.98, 0.52, 1.55), 2.35, 2.35, 0.68, 0.52, [1.15, 0.34, 1.15], 1, skinMat, clawMat, -1, 0, true),
      makeLeg(new THREE.Vector3(0.98, 0.52, 1.55), 2.35, 2.35, 0.68, 0.52, [1.15, 0.34, 1.15], 1, skinMat, clawMat, 1, Math.PI, true),
      makeLeg(new THREE.Vector3(-0.92, -0.32, -1.75), 1.95, 1.95, 0.72, 0.52, [1.12, 0.32, 1.18], 1, skinMat, clawMat, -1, Math.PI, false),
      makeLeg(new THREE.Vector3(0.92, -0.32, -1.75), 1.95, 1.95, 0.72, 0.52, [1.12, 0.32, 1.18], 1, skinMat, clawMat, 1, 0, false)
    );
  } else {
    // Parasaurolophus: sleek crest-headed herd runner
    shadowRadius = 2.05;
    bodyPivot.position.y = 2.05;

    const torso = new THREE.Mesh(
      createTaperedTube(
        [
          new THREE.Vector3(0, 0.05, -1.1),
          new THREE.Vector3(0, 0.25, 0),
          new THREE.Vector3(0, 0.22, 1.15),
        ],
        (t) => [0.46 + Math.sin(t * Math.PI) * 0.32, 0.56 + Math.sin(t * Math.PI) * 0.36],
        11,
        8
      ),
      skinMat
    );
    torso.castShadow = true;
    bodyPivot.add(torso);

    tailPivot.position.set(0, 0.05, -1.05);
    const tail = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.05, -1.9), new THREE.Vector3(0, -0.15, -3.6)],
        (t) => [THREE.MathUtils.lerp(0.4, 0.06, t), THREE.MathUtils.lerp(0.48, 0.08, t)],
        10,
        7
      ),
      skinMat
    );
    tailPivot.add(tail);
    bodyPivot.add(tailPivot);

    neckPivot.position.set(0, 0.22, 1.05);
    const neck = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.65, 0.45), new THREE.Vector3(0, 1.18, 0.8)],
        (t) => [THREE.MathUtils.lerp(0.38, 0.26, t), THREE.MathUtils.lerp(0.44, 0.3, t)],
        9,
        8
      ),
      skinMat
    );
    neckPivot.add(neck);
    bodyPivot.add(neckPivot);

    headPivot.position.set(0, 1.24, 0.86);
    const bill = new THREE.Mesh(
      createTaperedTube(
        [new THREE.Vector3(0, 0, -0.1), new THREE.Vector3(0, -0.05, 0.65), new THREE.Vector3(0, -0.15, 1.12)],
        (t) => [THREE.MathUtils.lerp(0.28, 0.16, t), THREE.MathUtils.lerp(0.26, 0.12, t)],
        7,
        7
      ),
      skinMat
    );
    headPivot.add(bill);

    // Signature long swept-back hollow crest!
    const crestCurve = [
      new THREE.Vector3(0, 0.15, 0.32),
      new THREE.Vector3(0, 0.52, -0.35),
      new THREE.Vector3(0, 0.82, -1.22),
    ];
    const crest = new THREE.Mesh(
      createTaperedTube(crestCurve, (t) => [THREE.MathUtils.lerp(0.14, 0.06, t), THREE.MathUtils.lerp(0.18, 0.1, t)], 9, 6),
      accentMat
    );
    crest.castShadow = true;
    headPivot.add(crest);

    for (const s of [-1, 1]) {
      const eye = makeEye(0.065, 0x261d14);
      eye.position.set(s * 0.24, 0.12, 0.24);
      eye.rotation.y = s * Math.PI * 0.42;
      headPivot.add(eye);
    }
    neckPivot.add(headPivot);

    legs.push(
      makeLeg(new THREE.Vector3(-0.38, -0.08, -0.12), 1.0, 0.98, 0.32, 0.19, [0.46, 0.16, 0.62], 3, skinMat, clawMat, -1, 0, false),
      makeLeg(new THREE.Vector3(0.38, -0.08, -0.12), 1.0, 0.98, 0.32, 0.19, [0.46, 0.16, 0.62], 3, skinMat, clawMat, 1, Math.PI, false)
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
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
        }
      });
      skinMat.dispose();
      accentMat.dispose();
      clawMat.dispose();
      toothMat.dispose();
      mouthMat.dispose();
      (shadowDisc.material as THREE.Material).dispose();
    },
  };
}

export interface DinoAnimCallbacks {
  onFootstep: (footX: number, footZ: number, side: -1 | 1) => void;
}

/** Update articulated dinosaur gait, head/tail sway, telegraph poses, attack strikes, and KO topple */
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
  const speedNorm = Math.min(1.4, moveSpeed / (species === 'brachiosaurus' ? 2.5 : species === 'velociraptor' ? 8.5 : 6.0));
  const strideAmp = isMoving ? (species === 'brachiosaurus' ? 0.34 : species === 'triceratops' ? 0.44 : 0.62) * Math.min(1, speedNorm + 0.25) : 0;

  // Hit-flash emissive highlight
  for (let i = 0; i < rig.hitMaterials.length; i++) {
    const m = rig.hitMaterials[i];
    if (hitFlashTimer > 0) {
      m.emissive.setHex(0xffe1b8);
      m.emissiveIntensity = Math.min(1.0, hitFlashTimer * 14);
    } else if (state === 'telegraph') {
      // Subtle amber-crimson warning rim tint during telegraph windup
      const pulse = 0.25 + 0.25 * Math.sin(time * 24);
      m.emissive.setHex(0xd94826);
      m.emissiveIntensity = pulse;
    } else {
      m.emissive.copy(rig.baseEmissives[i]);
      m.emissiveIntensity = 0;
    }
  }

  // KO topple transition
  if (state === 'ko') {
    const ease = 1 - Math.pow(1 - Math.min(1, koProgress), 3);
    rig.bodyPivot.rotation.z = ease * (Math.PI * 0.46);
    rig.bodyPivot.position.y = Math.max(0.45, rig.bodyPivot.position.y - ease * 0.04);
    if (rig.jawPivot) rig.jawPivot.rotation.x = ease * 0.4;
    return;
  }

  // Reset z-roll smoothly
  rig.bodyPivot.rotation.z = THREE.MathUtils.lerp(rig.bodyPivot.rotation.z, 0, 0.14);

  // Leg swing & exact world-space footfall detection for dynamic mud footprints!
  for (const leg of rig.legs) {
    const phase = walkCycle + leg.phaseOffset;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    leg.pivot.rotation.x = s * strideAmp;
    leg.knee.rotation.x = isMoving ? Math.max(0, -c) * strideAmp * 0.72 : 0;

    // Trigger footprint stamp when foot sweeps down through neutral ground contact
    if (isMoving && leg.lastSinSign > 0 && s <= 0) {
      leg.footTracker.getWorldPosition(tempWorld);
      cb.onFootstep(tempWorld.x, tempWorld.z, leg.side);
    }
    leg.lastSinSign = s;
  }

  // Subtle vertical body bob synced to gait
  const breath = Math.sin(time * (species === 'brachiosaurus' ? 1.1 : 2.1)) * 0.05;
  const gaitBob = isMoving ? Math.abs(Math.sin(walkCycle)) * (species === 'brachiosaurus' ? 0.1 : 0.16) * speedNorm : 0;
  rig.bodyPivot.position.y += (0) * 0; // preserve base
  const baseBodyY =
    species === 'trex'
      ? 3.05
      : species === 'velociraptor'
        ? 1.25
        : species === 'triceratops'
          ? 1.72
          : species === 'brachiosaurus'
            ? 4.25
            : 2.05;
  rig.bodyPivot.position.y = baseBodyY + breath + gaitBob;

  // Tail natural counter-sway
  rig.tailPivot.rotation.y = Math.sin(time * 2.2 + walkCycle * 0.5) * (isMoving ? 0.16 : 0.07);
  rig.tailPivot.rotation.x = Math.cos(time * 1.4) * 0.04;

  // Expressive state-driven poses
  if (state === 'graze') {
    rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, species === 'brachiosaurus' ? -0.15 : 0.42, 0.08);
    rig.headPivot.rotation.x = Math.sin(time * 2.5) * 0.12;
    rig.headPivot.rotation.y = Math.sin(time * 0.9) * 0.22;
    if (rig.jawPivot) rig.jawPivot.rotation.x = 0.05;
    rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, 0, 0.1);
  } else if (state === 'telegraph') {
    // Unmistakable telegraph windup per species!
    const t = Math.min(1, stateTimer * 1.6);
    if (species === 'trex') {
      rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, -0.35, 0.18);
      rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, -0.14, 0.18);
      if (rig.jawPivot) rig.jawPivot.rotation.x = 0.58 * t;
    } else if (species === 'triceratops') {
      rig.headPivot.rotation.x = THREE.MathUtils.lerp(rig.headPivot.rotation.x, 0.42, 0.18);
      rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, 0.15, 0.15);
    } else if (species === 'velociraptor') {
      rig.bodyPivot.position.y = baseBodyY - 0.34;
      rig.neckPivot.rotation.x = 0.28;
      if (rig.jawPivot) rig.jawPivot.rotation.x = 0.38;
    } else if (species === 'brachiosaurus') {
      rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, -0.25, 0.12);
      rig.bodyPivot.position.y = baseBodyY + Math.sin(t * Math.PI * 0.5) * 0.7;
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
      rig.bodyPivot.position.y = baseBodyY - Math.sin(Math.min(1, stateTimer * 4) * Math.PI) * 0.48;
      rig.neckPivot.rotation.x = 0.15;
    }
  } else {
    rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, isMoving ? 0.06 : 0, 0.1);
    rig.neckPivot.rotation.x = THREE.MathUtils.lerp(rig.neckPivot.rotation.x, Math.sin(time * 1.3) * 0.06, 0.1);
    rig.headPivot.rotation.x = THREE.MathUtils.lerp(rig.headPivot.rotation.x, 0, 0.1);
    rig.headPivot.rotation.y = Math.sin(time * 1.1) * 0.12;
    if (rig.jawPivot) rig.jawPivot.rotation.x = THREE.MathUtils.lerp(rig.jawPivot.rotation.x, 0.04, 0.14);
  }
}
