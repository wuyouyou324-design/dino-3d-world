import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { ProceduralTexturePack } from './textures';
import type { WeaponStance } from './types';

interface BoneRestState {
  bone: THREE.Bone;
  restLocalQuat: THREE.Quaternion;
  restRootQuatInv: THREE.Quaternion;
  restRootQuat: THREE.Quaternion;
  restLocalPos: THREE.Vector3;
}

export interface GlbHunterRig {
  kind: 'glb';
  root: THREE.Group;
  modelRoot: THREE.Object3D;
  hips: BoneRestState;
  spine: BoneRestState | null;
  chest: BoneRestState | null;
  head: BoneRestState | null;
  cape: BoneRestState | null;
  capeTip: BoneRestState | null;
  armL: BoneRestState | null;
  forearmL: BoneRestState | null;
  armR: BoneRestState | null;
  forearmR: BoneRestState | null;
  spear: BoneRestState | null;
  thighL: BoneRestState | null;
  shinL: BoneRestState | null;
  footL: BoneRestState | null;
  thighR: BoneRestState | null;
  shinR: BoneRestState | null;
  footR: BoneRestState | null;
  footTrackerL: THREE.Object3D;
  footTrackerR: THREE.Object3D;
  slashArc: THREE.Mesh;
  shadowDisc: THREE.Mesh;
  hitMats: THREE.MeshStandardMaterial[];
  baseEmissives: THREE.Color[];
  poseState: {
    hipsRotX: number;
    armRX: number;
    armRY: number;
    armRZ: number;
    spearRotX: number;
  };
  dispose: () => void;
}

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qDelta = new THREE.Quaternion();
const _qLocal = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();

function applyBoneRootDelta(state: BoneRestState, rx: number, ry: number, rz: number): void {
  _euler.set(rx, ry, rz, 'YXZ');
  _qDelta.setFromEuler(_euler);
  _qLocal.copy(state.restRootQuatInv).multiply(_qDelta).multiply(state.restRootQuat);
  state.bone.quaternion.copy(state.restLocalQuat).multiply(_qLocal);
}

export function loadBlenderHunterRig(
  textures: ProceduralTexturePack,
  onLoaded: (rig: GlbHunterRig) => void
): void {
  const loader = new GLTFLoader();
  loader.load(
    '/models/hunter.glb',
    (gltf) => {
      const root = new THREE.Group();
      const model = gltf.scene;
      root.add(model);

      root.updateMatrixWorld(true);
      const rootWorldQuat = new THREE.Quaternion();
      root.getWorldQuaternion(rootWorldQuat);
      const rootWorldQuatInv = rootWorldQuat.clone().invert();

      const boneMap = new Map<string, BoneRestState>();
      const materials = new Set<THREE.MeshStandardMaterial>();
      const hitMats: THREE.MeshStandardMaterial[] = [];
      const baseEmissives: THREE.Color[] = [];

      model.traverse((obj) => {
        if ((obj as THREE.Bone).isBone) {
          const bone = obj as THREE.Bone;
          bone.getWorldQuaternion(_qTmp);
          const restRootQuat = rootWorldQuatInv.clone().multiply(_qTmp);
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
          mesh.frustumCulled = false;

          const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const cloned = matList.map((m) => {
            if (!(m instanceof THREE.MeshStandardMaterial)) return m;
            const mat = m.clone();
            materials.add(mat);

            if (mat.name === 'HunterCape' || mat.name === 'HunterFeather') {
              mat.side = THREE.DoubleSide;
              mat.roughness = 0.86;
              mat.envMapIntensity = 0.22;
            } else if (mat.name === 'HunterPelt') {
              mat.roughness = 0.96;
              mat.envMapIntensity = 0.14;
            } else if (mat.name === 'HunterAmber') {
              mat.emissive.setHex(0xcf6910);
              mat.emissiveIntensity = 0.9;
              mat.envMapIntensity = 0.7;
            } else if (mat.name === 'HunterBone') {
              mat.roughness = 0.34;
              mat.envMapIntensity = 0.42;
            } else if (mat.name === 'HunterBody') {
              mat.roughness = 0.78;
              mat.envMapIntensity = 0.28;
            } else {
              mat.envMapIntensity = 0.26;
            }

            if (mesh.geometry.attributes.color) {
              mat.vertexColors = true;
              mat.color.setHex(0xffffff);
            }

            if (mat.name !== 'HunterAmber' && mat.name !== 'HunterEye') {
              hitMats.push(mat);
              baseEmissives.push(mat.emissive.clone());
            }
            mat.needsUpdate = true;
            return mat;
          });
          mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
        }
      });

      const hips = boneMap.get('hips');
      if (!hips) {
        materials.forEach((m) => m.dispose());
        return;
      }

      const attachFoot = (b: BoneRestState | undefined): THREE.Object3D => {
        const t = new THREE.Object3D();
        (b?.bone ?? hips.bone).add(t);
        return t;
      };

      // Sweeping melee slash arc ribbon
      const arcGeo = new THREE.RingGeometry(1.05, 2.45, 20, 1, -Math.PI * 0.45, Math.PI * 0.9);
      arcGeo.rotateX(-Math.PI / 2);
      const arcMat = new THREE.MeshBasicMaterial({
        color: 0xffd27a,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const slashArc = new THREE.Mesh(arcGeo, arcMat);
      slashArc.position.set(0, 1.15, 0.35);
      root.add(slashArc);

      // Soft contact shadow disc grounded just beneath boots
      const sGeo = new THREE.CircleGeometry(0.84, 18);
      sGeo.rotateX(-Math.PI / 2);
      const sMat = new THREE.MeshBasicMaterial({
        map: textures.contactShadow,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
      });
      const shadowDisc = new THREE.Mesh(sGeo, sMat);
      shadowDisc.position.y = 0.03;
      root.add(shadowDisc);

      onLoaded({
        kind: 'glb',
        root,
        modelRoot: model,
        hips,
        spine: boneMap.get('spine') ?? null,
        chest: boneMap.get('chest') ?? null,
        head: boneMap.get('head') ?? null,
        cape: boneMap.get('cape') ?? null,
        capeTip: boneMap.get('cape_tip') ?? null,
        armL: boneMap.get('arm_L') ?? null,
        forearmL: boneMap.get('forearm_L') ?? null,
        armR: boneMap.get('arm_R') ?? null,
        forearmR: boneMap.get('forearm_R') ?? null,
        spear: boneMap.get('spear') ?? null,
        thighL: boneMap.get('thigh_L') ?? null,
        shinL: boneMap.get('shin_L') ?? null,
        footL: boneMap.get('foot_L') ?? null,
        thighR: boneMap.get('thigh_R') ?? null,
        shinR: boneMap.get('shin_R') ?? null,
        footR: boneMap.get('foot_R') ?? null,
        footTrackerL: attachFoot(boneMap.get('foot_L')),
        footTrackerR: attachFoot(boneMap.get('foot_R')),
        slashArc,
        shadowDisc,
        hitMats,
        baseEmissives,
        poseState: {
          hipsRotX: 0,
          armRX: -0.15,
          armRY: 0,
          armRZ: 0,
          spearRotX: 0.12,
        },
        dispose: () => {
          materials.forEach((m) => m.dispose());
          arcGeo.dispose();
          arcMat.dispose();
          sGeo.dispose();
          sMat.dispose();
        },
      });
    },
    undefined,
    (err) => {
      console.warn('[BlenderHunterLoader] Could not load /models/hunter.glb, keeping procedural fallback:', err);
    }
  );
}

export function animateGlbHunterRig(
  rig: GlbHunterRig,
  speed: number,
  walkCycle: number,
  isGrounded: boolean,
  dodgeTimer: number,
  attackTimer: number,
  attackDuration: number,
  comboStep: number,
  isHeavy: boolean,
  stance: WeaponStance,
  time: number,
  hurtFlash: number,
  mudSink: number
): void {
  const moving = speed > 0.3;
  const speedRatio = Math.min(1.4, speed / 7.2);

  for (let i = 0; i < rig.hitMats.length; i++) {
    const m = rig.hitMats[i];
    if (hurtFlash > 0) {
      m.emissive.setHex(0xdd3322);
      m.emissiveIntensity = Math.min(0.85, hurtFlash * 9);
    } else {
      m.emissive.copy(rig.baseEmissives[i]);
      m.emissiveIntensity = 0;
    }
  }

  const arcMat = rig.slashArc.material as THREE.MeshBasicMaterial;
  const ps = rig.poseState;

  // Dodge roll forward tuck
  if (dodgeTimer > 0) {
    const p = 1 - dodgeTimer / 0.36;
    rig.modelRoot.rotation.x = p * Math.PI * 2;
    rig.modelRoot.position.y = 0.25 * Math.sin(p * Math.PI) - mudSink * 0.4;
    arcMat.opacity = 0;
    return;
  }

  rig.modelRoot.rotation.x = THREE.MathUtils.lerp(rig.modelRoot.rotation.x, 0, 0.25);
  const bob = moving && isGrounded
    ? Math.abs(Math.sin(walkCycle)) * 0.065 * speedRatio
    : Math.sin(time * 2.2) * 0.015;
  rig.modelRoot.position.y = -mudSink * 0.6 + bob;

  // Forward athletic lean during movement
  ps.hipsRotX = THREE.MathUtils.lerp(ps.hipsRotX, moving ? 0.14 * speedRatio : 0.02, 0.18);
  applyBoneRootDelta(rig.hips, ps.hipsRotX, 0, 0);

  if (rig.spine) {
    const twist = moving ? Math.sin(walkCycle) * 0.08 * speedRatio : 0;
    applyBoneRootDelta(rig.spine, moving ? 0.06 * speedRatio : 0, twist, 0);
  }
  if (rig.chest) {
    const breathe = Math.sin(time * 2.2) * 0.02;
    applyBoneRootDelta(rig.chest, breathe, moving ? -Math.sin(walkCycle) * 0.10 * speedRatio : 0, 0);
  }
  if (rig.head) {
    applyBoneRootDelta(rig.head, -ps.hipsRotX * 0.65 + Math.sin(time * 1.4) * 0.02, Math.sin(time * 0.8) * 0.05, 0);
  }

  // Dynamic cape billow (2-bone S-wave reacting to run speed & breeze!)
  const capeLift = 0.08 + speedRatio * 0.42 + Math.sin(time * 5.8) * (0.05 + speedRatio * 0.08);
  const capeLag = 0.06 + speedRatio * 0.28 + Math.sin(time * 5.8 - 0.9) * (0.08 + speedRatio * 0.12);
  if (rig.cape) applyBoneRootDelta(rig.cape, capeLift, Math.sin(time * 3.1) * 0.05, 0);
  if (rig.capeTip) applyBoneRootDelta(rig.capeTip, capeLag, Math.sin(time * 3.1 - 0.7) * 0.08, 0);

  // Legs with natural knee bend & boot pitch
  const swing = moving && isGrounded ? Math.sin(walkCycle) * 0.56 * Math.min(1.15, speedRatio) : 0;
  const kneeL = moving && isGrounded ? Math.max(0, -Math.cos(walkCycle)) * 0.72 * Math.min(1.1, speedRatio) : 0.05;
  const kneeR = moving && isGrounded ? Math.max(0, Math.cos(walkCycle)) * 0.72 * Math.min(1.1, speedRatio) : 0.05;

  if (rig.thighL) applyBoneRootDelta(rig.thighL, -swing, 0, 0);
  if (rig.shinL) applyBoneRootDelta(rig.shinL, kneeL, 0, 0);
  if (rig.footL) applyBoneRootDelta(rig.footL, -kneeL * 0.3, 0, 0);

  if (rig.thighR) applyBoneRootDelta(rig.thighR, swing, 0, 0);
  if (rig.shinR) applyBoneRootDelta(rig.shinR, kneeR, 0, 0);
  if (rig.footR) applyBoneRootDelta(rig.footR, -kneeR * 0.3, 0, 0);

  // Off-hand left arm counter-swing
  if (rig.armL) applyBoneRootDelta(rig.armL, swing * 0.62 - 0.08, 0, -0.06);
  if (rig.forearmL) applyBoneRootDelta(rig.forearmL, -0.28 - Math.max(0, -swing) * 0.32, 0, 0);

  // Right arm & bone spear combat choreography
  let targetRX = -0.18 - swing * 0.32;
  let targetRY = 0;
  let targetRZ = 0.06;
  let targetSpearX = 0.08;

  if (attackTimer > 0 && attackDuration > 0) {
    const p = 1 - attackTimer / attackDuration;
    const wave = Math.sin(p * Math.PI);
    if (stance === 'spear') {
      if (comboStep === 1) {
        // High-energy lunging spear thrust
        targetRX = -1.22 + (1 - wave) * 0.55;
        targetRY = -0.08;
        targetSpearX = -0.12 + wave * 0.25;
      } else {
        // Sweeping horizontal cleave
        const dir = comboStep === 2 ? -1 : 1;
        targetRX = -0.95;
        targetRY = dir * (p * 2.1 - 1.05);
        targetRZ = dir * 0.25;
        targetSpearX = 0.0;
      }
      arcMat.opacity = Math.max(0, wave * (isHeavy ? 0.85 : 0.60));
      arcMat.color.setHex(isHeavy ? 0xff922b : 0xffe099);
      rig.slashArc.rotation.y = (comboStep === 2 ? -1 : 1) * (p - 0.5) * 1.45;
      rig.slashArc.scale.setScalar(isHeavy ? 1.35 : 1.0);
    } else {
      // Overhand javelin throw release
      targetRX = -2.25 + p * 2.85;
      targetRZ = 0.10;
      targetSpearX = -0.22;
      arcMat.opacity = 0;
    }
  } else {
    if (stance === 'javelin') {
      targetRX = -1.65;
      targetRY = 0.12;
      targetRZ = 0.16;
      targetSpearX = -0.10;
    }
    arcMat.opacity = THREE.MathUtils.lerp(arcMat.opacity, 0, 0.25);
  }

  ps.armRX = THREE.MathUtils.lerp(ps.armRX, targetRX, 0.28);
  ps.armRY = THREE.MathUtils.lerp(ps.armRY, targetRY, 0.28);
  ps.armRZ = THREE.MathUtils.lerp(ps.armRZ, targetRZ, 0.28);
  ps.spearRotX = THREE.MathUtils.lerp(ps.spearRotX, targetSpearX, 0.28);

  if (rig.armR) applyBoneRootDelta(rig.armR, ps.armRX, ps.armRY, ps.armRZ);
  if (rig.forearmR) applyBoneRootDelta(rig.forearmR, stance === 'javelin' ? -0.35 : -0.45, 0, 0);
  if (rig.spear) applyBoneRootDelta(rig.spear, ps.spearRotX, 0, 0);
}
