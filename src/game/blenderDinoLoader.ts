import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { ProceduralTexturePack } from './textures';
import type { AttackKind, DinoAIState, DinoSpecies } from './types';
import type { FootprintKind } from './mudSystem';

const MODEL_PATHS: Record<DinoSpecies, string> = {
  trex: '/models/trex.glb',
  velociraptor: '/models/velociraptor.glb',
  triceratops: '/models/triceratops.glb',
  brachiosaurus: '/models/brachiosaurus.glb',
  parasaurolophus: '/models/parasaurolophus.glb',
};

const FOOTPRINT_KINDS: Record<DinoSpecies, FootprintKind> = {
  trex: 'theropod',
  velociraptor: 'theropod',
  triceratops: 'quadruped',
  brachiosaurus: 'sauropod',
  parasaurolophus: 'hadrosaur',
};

const SHADOW_RADII: Record<DinoSpecies, number> = {
  trex: 3.85,
  velociraptor: 1.55,
  triceratops: 3.2,
  brachiosaurus: 5.1,
  parasaurolophus: 2.2,
};

const BUMP_SCALES: Record<DinoSpecies, number> = {
  trex: 0.18,
  velociraptor: 0.14,
  triceratops: 0.22,
  brachiosaurus: 0.20,
  parasaurolophus: 0.16,
};

export interface BoneRestState {
  bone: THREE.Bone;
  restLocalQuat: THREE.Quaternion;
  restRootQuatInv: THREE.Quaternion;
  restRootQuat: THREE.Quaternion;
  restLocalPos: THREE.Vector3;
}

export interface GlbLegRig {
  thigh: BoneRestState;
  shin: BoneRestState | null;
  ankle: BoneRestState | null;
  footTracker: THREE.Object3D;
  phaseOffset: number;
  side: -1 | 1;
  isFront: boolean;
  isDigitigrade: boolean;
  lastSinSign: number;
}

export interface GlbDinosaurRig {
  kind: 'glb';
  root: THREE.Group;
  modelRoot: THREE.Object3D;
  body: BoneRestState;
  neck: BoneRestState | null;
  neckMid: BoneRestState | null;
  head: BoneRestState | null;
  jaw: BoneRestState | null;
  tail: BoneRestState | null;
  tailMid: BoneRestState | null;
  legs: GlbLegRig[];
  shadowDisc: THREE.Mesh;
  hitMaterials: THREE.MeshStandardMaterial[];
  baseEmissives: THREE.Color[];
  footprintKind: FootprintKind;
  poseState: {
    bodyRotX: number;
    bodyRotZ: number;
    neckRotX: number;
    headRotX: number;
    jawRotX: number;
  };
  dispose: () => void;
}

// Pre-allocated scratch math helpers (zero GC inside render loop)
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qDelta = new THREE.Quaternion();
const _qLocal = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _vWorld = new THREE.Vector3();

/**
 * Applies a rotation delta (rx, ry, rz) defined in the dinosaur ROOT frame
 * cleanly into a Blender-exported bone's local rest frame.
 * Zero roll drift or axis mismatch regardless of Blender bone orientation.
 */
function applyBoneRootDelta(
  state: BoneRestState,
  rx: number,
  ry: number,
  rz: number
): void {
  _euler.set(rx, ry, rz, 'YXZ');
  _qDelta.setFromEuler(_euler);
  // q_local = q_restLocal * (q_restRoot^-1 * q_delta * q_restRoot)
  _qLocal.copy(state.restRootQuatInv).multiply(_qDelta).multiply(state.restRootQuat);
  state.bone.quaternion.copy(state.restLocalQuat).multiply(_qLocal);
}

export class BlenderDinoLibrary {
  private readonly loader = new GLTFLoader();
  private readonly templates = new Map<DinoSpecies, GLTF>();
  private readonly loadPromises = new Map<DinoSpecies, Promise<GLTF | null>>();

  public preloadAll(onSpeciesLoaded?: (species: DinoSpecies) => void): Promise<void> {
    const speciesList: DinoSpecies[] = [
      'trex',
      'velociraptor',
      'triceratops',
      'brachiosaurus',
      'parasaurolophus',
    ];
    return Promise.all(
      speciesList.map(async (species) => {
        const gltf = await this.loadSpecies(species);
        if (gltf && onSpeciesLoaded) onSpeciesLoaded(species);
      })
    ).then(() => undefined);
  }

  public hasSpecies(species: DinoSpecies): boolean {
    return this.templates.has(species);
  }

  public loadSpecies(species: DinoSpecies): Promise<GLTF | null> {
    const existing = this.templates.get(species);
    if (existing) return Promise.resolve(existing);

    const pending = this.loadPromises.get(species);
    if (pending) return pending;

    const promise = new Promise<GLTF | null>((resolve) => {
      this.loader.load(
        MODEL_PATHS[species],
        (gltf) => {
          this.templates.set(species, gltf);
          resolve(gltf);
        },
        undefined,
        (err) => {
          console.warn(`[BlenderDinoLibrary] Could not load ${MODEL_PATHS[species]}, using fallback rig:`, err);
          resolve(null);
        }
      );
    });
    this.loadPromises.set(species, promise);
    return promise;
  }

  public instantiate(species: DinoSpecies, textures: ProceduralTexturePack): GlbDinosaurRig | null {
    const template = this.templates.get(species);
    if (!template) return null;

    const root = new THREE.Group();
    const cloned = SkeletonUtils.clone(template.scene);
    root.add(cloned);

    // Ensure matrices are up to date at rest pose before capturing rest quaternions
    root.updateMatrixWorld(true);
    const rootWorldQuat = new THREE.Quaternion();
    root.getWorldQuaternion(rootWorldQuat);
    const rootWorldQuatInv = rootWorldQuat.clone().invert();

    const boneMap = new Map<string, BoneRestState>();
    const clonedMaterials = new Set<THREE.MeshStandardMaterial>();
    const hitMaterials: THREE.MeshStandardMaterial[] = [];
    const baseEmissives: THREE.Color[] = [];

    cloned.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        const bone = obj as THREE.Bone;
        bone.getWorldQuaternion(_qInv);
        const restRootQuat = rootWorldQuatInv.clone().multiply(_qInv);
        boneMap.set(bone.name, {
          bone,
          restLocalQuat: bone.quaternion.clone(),
          restRootQuat,
          restRootQuatInv: restRootQuat.clone().invert(),
          restLocalPos: bone.position.clone(),
        });
      }

      if ((obj as THREE.Mesh).isMesh || (obj as THREE.SkinnedMesh).isSkinnedMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Prevent animated SkinnedMeshes from popping out of frustum on head/tail swings
        mesh.frustumCulled = false;

        const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const nextMats = matList.map((m) => {
          if (!(m instanceof THREE.MeshStandardMaterial)) return m;
          const mat = m.clone();
          clonedMaterials.add(mat);

          if (mat.name === 'DinoSkin' || mat.name === 'DinoAccent') {
            mat.map = textures.dinoDetail;
            mat.bumpMap = textures.dinoBump;
            mat.bumpScale = BUMP_SCALES[species];
            mat.roughness = species === 'velociraptor' ? 0.78 : 0.84;
            mat.envMapIntensity = 0.26;
            // Blender baked vertex colors -> keep base color pure white so colors stay rich
            if (mesh.geometry.attributes.color) {
              mat.vertexColors = true;
              mat.color.setHex(0xffffff);
            }
            hitMaterials.push(mat);
            baseEmissives.push(mat.emissive.clone());
          } else if (mat.name === 'DinoFeather' || mat.name === 'DinoFeatherDark') {
            mat.side = THREE.DoubleSide;
            mat.envMapIntensity = 0.2;
            hitMaterials.push(mat);
            baseEmissives.push(mat.emissive.clone());
          } else if (mat.name === 'DinoEyeIris') {
            mat.envMapIntensity = 0.65;
            mat.roughness = 0.14;
          } else if (mat.name === 'DinoEyePupil') {
            mat.envMapIntensity = 0.45;
            mat.roughness = 0.06;
          } else if (mat.name === 'DinoHornClaw' || mat.name === 'DinoTooth') {
            mat.envMapIntensity = 0.36;
          }
          mat.needsUpdate = true;
          return mat;
        });

        mesh.material = Array.isArray(mesh.material) ? nextMats : nextMats[0];
      }
    });

    const body = boneMap.get('body');
    if (!body) {
      clonedMaterials.forEach((m) => m.dispose());
      return null;
    }

    const getFootTracker = (boneState: BoneRestState | undefined, fallback: BoneRestState): THREE.Object3D => {
      const target = boneState?.bone ?? fallback.bone;
      const tracker = new THREE.Object3D();
      target.add(tracker);
      return tracker;
    };

    const legs: GlbLegRig[] = [];
    const isQuad = species === 'triceratops' || species === 'brachiosaurus';
    if (isQuad) {
      // Heavy 4-beat diagonal-sequence lateral walk (authentic sauropod & ceratopsian gait)
      const specs: Array<{ prefix: string; side: -1 | 1; isFront: boolean; phase: number }> = [
        { prefix: 'rear', side: 1, isFront: false, phase: 0 },
        { prefix: 'front', side: 1, isFront: true, phase: Math.PI * 0.72 },
        { prefix: 'rear', side: -1, isFront: false, phase: Math.PI },
        { prefix: 'front', side: -1, isFront: true, phase: Math.PI * 1.72 },
      ];
      for (const ls of specs) {
        const suffix = ls.side === 1 ? 'L' : 'R';
        const thigh = boneMap.get(`${ls.prefix}_thigh_${suffix}`);
        const shin = boneMap.get(`${ls.prefix}_shin_${suffix}`) ?? null;
        const foot = boneMap.get(`${ls.prefix}_foot_${suffix}`);
        if (thigh) {
          legs.push({
            thigh,
            shin,
            ankle: null,
            footTracker: getFootTracker(foot, shin ?? thigh),
            phaseOffset: ls.phase,
            side: ls.side,
            isFront: ls.isFront,
            isDigitigrade: false,
            lastSinSign: 0,
          });
        }
      }
    } else {
      for (const side of [-1, 1] as const) {
        const suffix = side === 1 ? 'L' : 'R';
        const thigh = boneMap.get(`thigh_${suffix}`);
        const shin = boneMap.get(`shin_${suffix}`) ?? null;
        const ankle = boneMap.get(`ankle_${suffix}`) ?? null;
        const foot = boneMap.get(`foot_${suffix}`);
        if (thigh) {
          legs.push({
            thigh,
            shin,
            ankle,
            footTracker: getFootTracker(foot, ankle ?? shin ?? thigh),
            phaseOffset: side === -1 ? 0 : Math.PI,
            side,
            isFront: false,
            isDigitigrade: true,
            lastSinSign: 0,
          });
        }
      }
    }

    // Contact shadow disc grounded just above terrain
    const geo = new THREE.CircleGeometry(SHADOW_RADII[species], 24);
    geo.rotateX(-Math.PI / 2);
    const sMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });
    const shadowDisc = new THREE.Mesh(geo, sMat);
    shadowDisc.position.y = 0.03;
    root.add(shadowDisc);

    return {
      kind: 'glb',
      root,
      modelRoot: cloned,
      body,
      neck: boneMap.get('neck') ?? null,
      neckMid: boneMap.get('neck_mid') ?? null,
      head: boneMap.get('head') ?? null,
      jaw: boneMap.get('jaw') ?? null,
      tail: boneMap.get('tail') ?? null,
      tailMid: boneMap.get('tail_mid') ?? null,
      legs,
      shadowDisc,
      hitMaterials,
      baseEmissives,
      footprintKind: FOOTPRINT_KINDS[species],
      poseState: {
        bodyRotX: 0,
        bodyRotZ: 0,
        neckRotX: 0,
        headRotX: 0,
        jawRotX: 0,
      },
      dispose: () => {
        // Dispose per-instance cloned materials & shadow disc (shared template geometries remain cached)
        clonedMaterials.forEach((m) => m.dispose());
        shadowDisc.geometry.dispose();
        sMat.dispose();
      },
    };
  }
}

export function animateGlbDinosaurRig(
  rig: GlbDinosaurRig,
  species: DinoSpecies,
  state: DinoAIState,
  attackKind: AttackKind,
  moveSpeed: number,
  walkCycle: number,
  stateTimer: number,
  time: number,
  hitFlashTimer: number,
  koProgress: number,
  onFootstep: (footX: number, footZ: number, side: -1 | 1) => void
): void {
  const isMoving = moveSpeed > 0.35;
  const speedNorm = Math.min(
    1.4,
    moveSpeed / (species === 'brachiosaurus' ? 2.5 : species === 'velociraptor' ? 8.5 : 6.0)
  );
  const strideAmp = isMoving
    ? (species === 'brachiosaurus' ? 0.24 : species === 'triceratops' ? 0.34 : 0.48) *
      Math.min(1, speedNorm + 0.25)
    : 0;

  // Hit flash & telegraph crimson glow across skin, accent & feathers
  for (let i = 0; i < rig.hitMaterials.length; i++) {
    const m = rig.hitMaterials[i];
    if (hitFlashTimer > 0) {
      m.emissive.setHex(0xffe1b8);
      m.emissiveIntensity = Math.min(0.95, hitFlashTimer * 12);
    } else if (state === 'telegraph') {
      const pulse = 0.2 + 0.22 * Math.sin(time * 24);
      m.emissive.setHex(0xd94826);
      m.emissiveIntensity = pulse;
    } else {
      m.emissive.copy(rig.baseEmissives[i]);
      m.emissiveIntensity = 0;
    }
  }

  const ps = rig.poseState;

  if (state === 'ko') {
    const ease = 1 - Math.pow(1 - Math.min(1, koProgress), 3);
    ps.bodyRotZ = ease * (Math.PI * 0.44);
    applyBoneRootDelta(rig.body, 0, 0, ps.bodyRotZ);
    rig.modelRoot.position.y = -ease * (species === 'brachiosaurus' ? 2.4 : species === 'trex' ? 1.55 : 0.75);
    if (rig.jaw) applyBoneRootDelta(rig.jaw, ease * 0.42, 0, 0);
    return;
  }

  rig.modelRoot.position.y = THREE.MathUtils.lerp(rig.modelRoot.position.y, 0, 0.14);
  ps.bodyRotZ = THREE.MathUtils.lerp(ps.bodyRotZ, 0, 0.14);

  // True inverted-pendulum gait bob (highest at mid-stance vertical leg, lowest at wide stride contact)
  const isQuad = species === 'triceratops' || species === 'brachiosaurus';
  const breath = Math.sin(time * (species === 'brachiosaurus' ? 1.05 : 2.0)) * 0.035;
  const bobAmp = species === 'brachiosaurus' ? 0.05 : species === 'trex' ? 0.11 : species === 'triceratops' ? 0.055 : 0.085;
  const spreadDrop = isMoving && !isQuad
    ? Math.sin(walkCycle) * Math.sin(walkCycle) * strideAmp * 0.22 * speedNorm
    : 0;
  const gaitBob = isMoving
    ? (Math.cos(walkCycle * 2) * 0.5 + 0.5) * bobAmp * speedNorm - spreadDrop
    : 0;
  rig.modelRoot.position.y = breath + gaitBob;

  // Anatomically accurate right-handed (+X left, +Y up, +Z forward) leg swing/stance kinematics:
  //   hipSwing < 0 swings leg FORWARD (+Z), hipSwing > 0 pulls leg BACKWARD (-Z, stance propulsion!)
  for (const leg of rig.legs) {
    const phase = walkCycle + leg.phaseOffset;
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    const hipSwing = -s * strideAmp;
    applyBoneRootDelta(leg.thigh, hipSwing, 0, 0);

    // Swing recovery peaks when c > 0 (foot lifting & sweeping forward); straightens smoothly before plant
    const swingLift = Math.max(0, c);
    const stanceFlex = Math.max(0, -s) * 0.14;
    if (leg.shin) {
      const kneeBend = isMoving
        ? leg.isDigitigrade
          ? swingLift * strideAmp * 0.90 + stanceFlex * strideAmp
          : swingLift * strideAmp * 0.68
        : 0;
      applyBoneRootDelta(leg.shin, kneeBend, 0, 0);
    }
    if (leg.ankle) {
      // Avian/theropod intertarsal ankle bends forward (negative X) to clear toes during swing
      const ankleBend = isMoving
        ? -swingLift * strideAmp * 0.78 + Math.max(0, s) * strideAmp * 0.22
        : 0;
      applyBoneRootDelta(leg.ankle, ankleBend, 0, 0);
    }

    // Footstep contact trigger at exact forward landing (phase crossing +PI/2 where cos flips + -> -)
    if (isMoving && leg.lastSinSign > 0 && c <= 0) {
      leg.footTracker.getWorldPosition(_vWorld);
      onFootstep(_vWorld.x, _vWorld.z, leg.side);
    }
    leg.lastSinSign = c;
  }

  // Two-bone organic S-wave tail undulation counter-balancing stride
  const tailAmp = isMoving ? (species === 'brachiosaurus' ? 0.09 : 0.15) : 0.055;
  const tailPhase = walkCycle * 0.5 + time * 0.6;
  const tailWave1 = Math.sin(tailPhase) * tailAmp;
  const tailWave2 = Math.sin(tailPhase - 0.85) * (tailAmp * 1.15);
  if (rig.tail) applyBoneRootDelta(rig.tail, Math.cos(time * 1.3) * 0.025, tailWave1, 0);
  if (rig.tailMid) applyBoneRootDelta(rig.tailMid, Math.cos(time * 1.3 - 0.6) * 0.02, tailWave2, 0);

  // Target poses per AI state (exact same sign convention as procedural rig!)
  let tBodyX = isMoving ? 0.04 : 0;
  let tNeckX = Math.sin(time * 1.3) * 0.045;
  let tHeadX = 0;
  let tHeadY = Math.sin(time * 1.05) * 0.11;
  let tJawX = 0.04;

  if (state === 'graze') {
    tNeckX = species === 'brachiosaurus' ? -0.10 : 0.32;
    tHeadX = Math.sin(time * 2.4) * 0.1;
    tHeadY = Math.sin(time * 0.85) * 0.18;
    tJawX = 0.05;
    tBodyX = 0;
  } else if (state === 'telegraph') {
    const t = Math.min(1, stateTimer * 1.6);
    if (species === 'trex') {
      tNeckX = -0.32;
      tBodyX = -0.10;
      tJawX = 0.56 * t;
    } else if (species === 'triceratops') {
      tHeadX = 0.38;
      tBodyX = 0.12;
    } else if (species === 'velociraptor') {
      rig.modelRoot.position.y -= 0.28;
      tNeckX = 0.22;
      tJawX = 0.36;
    } else if (species === 'brachiosaurus') {
      tNeckX = -0.18;
      rig.modelRoot.position.y += Math.sin(t * Math.PI * 0.5) * 0.55;
    }
  } else if (state === 'attack') {
    if (attackKind === 'bite_lunge' || attackKind === 'pounce') {
      tBodyX = 0.20;
      tNeckX = 0.36;
      tJawX = 0.62 * Math.max(0, 1 - stateTimer * 3);
    } else if (attackKind === 'horn_charge') {
      tHeadX = 0.32;
      tBodyX = 0.10;
    } else if (attackKind === 'seismic_stomp') {
      rig.modelRoot.position.y -= Math.sin(Math.min(1, stateTimer * 4) * Math.PI) * 0.42;
      tNeckX = 0.12;
    }
  }

  ps.bodyRotX = THREE.MathUtils.lerp(ps.bodyRotX, tBodyX, 0.12);
  ps.neckRotX = THREE.MathUtils.lerp(ps.neckRotX, tNeckX, 0.12);
  ps.headRotX = THREE.MathUtils.lerp(ps.headRotX, tHeadX, 0.14);
  ps.jawRotX = THREE.MathUtils.lerp(ps.jawRotX, tJawX, 0.16);

  applyBoneRootDelta(rig.body, ps.bodyRotX, 0, ps.bodyRotZ);
  if (rig.neck) {
    applyBoneRootDelta(rig.neck, ps.neckRotX * (rig.neckMid ? 0.55 : 1.0), 0, 0);
  }
  if (rig.neckMid) {
    applyBoneRootDelta(rig.neckMid, ps.neckRotX * 0.5 + Math.sin(time * 0.9) * 0.035, Math.sin(time * 0.7) * 0.06, 0);
  }
  if (rig.head) {
    applyBoneRootDelta(rig.head, ps.headRotX, tHeadY, 0);
  }
  if (rig.jaw) {
    applyBoneRootDelta(rig.jaw, ps.jawRotX, 0, 0);
  }
}
