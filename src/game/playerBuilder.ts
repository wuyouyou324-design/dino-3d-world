import * as THREE from 'three';
import type { ProceduralTexturePack } from './textures';
import type { WeaponStance } from './types';

export interface PlayerRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headGroup: THREE.Group;
  capePivot: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  spearGroup: THREE.Group;
  slashArc: THREE.Mesh;
  footL: THREE.Object3D;
  footR: THREE.Object3D;
  shadowDisc: THREE.Mesh;
  hitMats: THREE.MeshStandardMaterial[];
  dispose: () => void;
}

export function buildPlayerRig(textures: ProceduralTexturePack): PlayerRig {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.92;
  root.add(bodyPivot);

  const leatherMat = new THREE.MeshStandardMaterial({ color: 0x5c3e26, roughness: 0.78, metalness: 0.05 });
  const tunicMat = new THREE.MeshStandardMaterial({ color: 0x3b4933, roughness: 0.88, metalness: 0.02 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xc2936d, roughness: 0.65, metalness: 0.0 });
  const peltMat = new THREE.MeshStandardMaterial({ color: 0x73634f, roughness: 0.94, metalness: 0.0 });
  const boneMat = new THREE.MeshStandardMaterial({ color: 0xeae0c8, roughness: 0.34, metalness: 0.06 });
  const amberMat = new THREE.MeshStandardMaterial({
    color: 0xf59e2d,
    emissive: 0xc7630a,
    emissiveIntensity: 0.65,
    roughness: 0.2,
    metalness: 0.15,
  });
  const capeMat = new THREE.MeshStandardMaterial({ color: 0x8f3321, roughness: 0.86, side: THREE.DoubleSide });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x4f351e, roughness: 0.75 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 0.82 });

  // Torso tunic + leather chest harness + amber charm belt
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.68, 8), tunicMat);
  torso.position.y = 0.26;
  torso.castShadow = true;
  bodyPivot.add(torso);

  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.275, 0.275, 0.11, 8), leatherMat);
  belt.position.y = -0.02;
  bodyPivot.add(belt);

  const charm = new THREE.Mesh(new THREE.OctahedronGeometry(0.07, 0), amberMat);
  charm.position.set(0.21, -0.02, 0.18);
  bodyPivot.add(charm);

  const pelt = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.18, 8), peltMat);
  pelt.position.set(0, 0.56, 0);
  pelt.castShadow = true;
  bodyPivot.add(pelt);

  // Flowing prehistoric hunter scarf/cape
  const capePivot = new THREE.Group();
  capePivot.position.set(0, 0.56, -0.2);
  const capeGeo = new THREE.PlaneGeometry(0.46, 0.88, 2, 4);
  capeGeo.translate(0, -0.44, 0);
  const cape = new THREE.Mesh(capeGeo, capeMat);
  cape.rotation.x = 0.22;
  cape.castShadow = true;
  capePivot.add(cape);
  bodyPivot.add(capePivot);

  // Head + hair + bone headband
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.78, 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 10), skinMat);
  head.scale.set(0.95, 1.05, 0.98);
  head.castShadow = true;
  headGroup.add(head);

  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.205, 9, 8, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
  hair.position.set(0, 0.03, -0.03);
  headGroup.add(hair);

  const band = new THREE.Mesh(new THREE.TorusGeometry(0.195, 0.024, 5, 14), capeMat);
  band.rotation.x = Math.PI * 0.5;
  band.position.y = 0.06;
  headGroup.add(band);
  bodyPivot.add(headGroup);

  // Articulated arms
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.34, 0.48, 0);
  const laMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.46, 4, 6), skinMat);
  laMesh.position.y = -0.24;
  laMesh.castShadow = true;
  leftArm.add(laMesh);
  bodyPivot.add(leftArm);

  const rightArm = new THREE.Group();
  rightArm.position.set(0.34, 0.48, 0);
  const raMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.46, 4, 6), skinMat);
  raMesh.position.y = -0.24;
  raMesh.castShadow = true;
  rightArm.add(raMesh);
  bodyPivot.add(rightArm);

  // Bone-tipped hunting spear held in right hand
  const spearGroup = new THREE.Group();
  spearGroup.position.set(0, -0.45, 0.14);
  spearGroup.rotation.x = Math.PI * 0.36;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 2.35, 6), woodMat);
  shaft.position.y = 0.5;
  shaft.castShadow = true;
  spearGroup.add(shaft);

  const wrap = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.18, 6), leatherMat);
  wrap.position.y = 1.48;
  spearGroup.add(wrap);

  const spearTip = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.46, 4), boneMat);
  spearTip.scale.set(1.0, 1.0, 0.42);
  spearTip.position.y = 1.82;
  spearTip.castShadow = true;
  spearGroup.add(spearTip);

  const tassel = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.22, 4), capeMat);
  tassel.position.set(0, 1.38, -0.06);
  tassel.rotation.x = Math.PI + 0.3;
  spearGroup.add(tassel);
  rightArm.add(spearGroup);

  // Dynamic sweeping slash arc mesh (shown briefly on combo strikes!)
  const arcGeo = new THREE.RingGeometry(1.05, 2.35, 16, 1, -Math.PI * 0.45, Math.PI * 0.9);
  arcGeo.rotateX(-Math.PI / 2);
  const arcMat = new THREE.MeshBasicMaterial({
    color: 0xffd27a,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const slashArc = new THREE.Mesh(arcGeo, arcMat);
  slashArc.position.set(0, 1.1, 0.4);
  root.add(slashArc);

  // Articulated legs + foot trackers for player boot prints in mud
  const leftLeg = new THREE.Group();
  leftLeg.position.set(-0.14, -0.08, 0);
  const llMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.56, 4, 6), leatherMat);
  llMesh.position.y = -0.38;
  llMesh.castShadow = true;
  leftLeg.add(llMesh);
  const footL = new THREE.Object3D();
  footL.position.set(0, -0.78, 0.08);
  leftLeg.add(footL);
  bodyPivot.add(leftLeg);

  const rightLeg = new THREE.Group();
  rightLeg.position.set(0.14, -0.08, 0);
  const rlMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.56, 4, 6), leatherMat);
  rlMesh.position.y = -0.38;
  rlMesh.castShadow = true;
  rightLeg.add(rlMesh);
  const footR = new THREE.Object3D();
  footR.position.set(0, -0.78, 0.08);
  rightLeg.add(footR);
  bodyPivot.add(rightLeg);

  // Contact shadow disc
  const shadowGeo = new THREE.CircleGeometry(0.82, 16);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
  });
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.position.y = 0.03;
  root.add(shadowDisc);

  const hitMats = [tunicMat, leatherMat, peltMat];

  return {
    root,
    bodyPivot,
    headGroup,
    capePivot,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    spearGroup,
    slashArc,
    footL,
    footR,
    shadowDisc,
    hitMats,
    dispose: () => {
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
      [leatherMat, tunicMat, skinMat, peltMat, boneMat, amberMat, capeMat, woodMat, hairMat, arcMat, shadowMat].forEach((m) =>
        m.dispose()
      );
    },
  };
}

export function animatePlayerRig(
  rig: PlayerRig,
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
  const speedRatio = Math.min(1.4, speed / 7.5);

  // Hurt flash tint
  for (const m of rig.hitMats) {
    if (hurtFlash > 0) {
      m.emissive.setHex(0xdd3322);
      m.emissiveIntensity = Math.min(0.9, hurtFlash * 10);
    } else {
      m.emissive.setHex(0x000000);
      m.emissiveIntensity = 0;
    }
  }

  // Dodge roll forward tuck
  if (dodgeTimer > 0) {
    const p = 1 - dodgeTimer / 0.36;
    rig.bodyPivot.rotation.x = p * Math.PI * 2;
    rig.bodyPivot.position.y = 0.62 - mudSink * 0.5;
    (rig.slashArc.material as THREE.MeshBasicMaterial).opacity = 0;
    return;
  }

  rig.bodyPivot.rotation.x = THREE.MathUtils.lerp(rig.bodyPivot.rotation.x, moving ? 0.1 * speedRatio : 0, 0.2);
  rig.bodyPivot.position.y = 0.92 - mudSink * 0.65 + (moving && isGrounded ? Math.abs(Math.sin(walkCycle)) * 0.08 * speedRatio : Math.sin(time * 2.3) * 0.02);

  const swing = moving && isGrounded ? Math.sin(walkCycle) * 0.68 * Math.min(1.15, speedRatio) : 0;
  rig.leftLeg.rotation.x = swing;
  rig.rightLeg.rotation.x = -swing;
  rig.leftArm.rotation.x = -swing * 0.72;

  // Dynamic cape sway behind hunter
  rig.capePivot.rotation.x = 0.18 + speedRatio * 0.42 + Math.sin(time * 6.5) * (0.06 + speedRatio * 0.09);

  // Spear / Javelin stance & attack curve
  const arcMat = rig.slashArc.material as THREE.MeshBasicMaterial;
  if (attackTimer > 0 && attackDuration > 0) {
    const p = 1 - attackTimer / attackDuration; // 0..1
    const slashWave = Math.sin(p * Math.PI);
    if (stance === 'spear') {
      if (comboStep === 1) {
        // Forward thrust
        rig.rightArm.rotation.set(-1.35 + (1 - slashWave) * 0.6, 0, -0.15);
        rig.spearGroup.position.z = 0.14 + slashWave * 0.72;
      } else {
        // Wide sweeping cleave
        const dir = comboStep === 2 ? -1 : 1;
        rig.rightArm.rotation.set(-0.95, dir * (p * 2.2 - 1.1), -0.35);
        rig.spearGroup.position.z = 0.14;
      }
      arcMat.opacity = Math.max(0, Math.sin(p * Math.PI) * (isHeavy ? 0.85 : 0.58));
      arcMat.color.setHex(isHeavy ? 0xff922b : 0xffe099);
      rig.slashArc.rotation.y = (comboStep === 2 ? -1 : 1) * (p - 0.5) * 1.4;
      rig.slashArc.scale.setScalar(isHeavy ? 1.32 : 1.0);
    } else {
      // Overhand javelin throw follow-through
      rig.rightArm.rotation.set(-2.2 + p * 2.8, 0, 0.08);
      arcMat.opacity = 0;
    }
  } else {
    rig.spearGroup.position.z = THREE.MathUtils.lerp(rig.spearGroup.position.z, 0.14, 0.2);
    if (stance === 'javelin') {
      // Ready raised throwing stance
      rig.rightArm.rotation.set(-1.85, 0.15, 0.2);
      rig.spearGroup.rotation.x = Math.PI * 0.45;
    } else {
      rig.rightArm.rotation.set(swing * 0.35 - 0.25, 0, 0);
      rig.spearGroup.rotation.x = Math.PI * 0.36;
    }
    arcMat.opacity = THREE.MathUtils.lerp(arcMat.opacity, 0, 0.25);
  }
}
