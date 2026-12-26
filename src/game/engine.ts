import * as THREE from 'three';
import { PrimalAudio } from './audio';
import { AtmosphereEffectsSystem } from './atmosphereEffects';
import {
  animateGlbHunterRig,
  loadBlenderHunterRig,
  type GlbHunterRig,
} from './blenderHunterLoader';
import {
  AttackTokenPool,
  applyIncomingDamage,
  calculatePlayerDamage,
  calculateScore,
  checkVictoryCondition,
  evaluateDinoAI,
  getWeakSpotOffset,
  selectNextLockTarget,
} from './combatRules';
import {
  BlenderDinoLibrary,
  animateGlbDinosaurRig,
  type GlbDinosaurRig,
} from './blenderDinoLoader';
import { animateDinosaurRig, buildDinosaurRig, type DinosaurRig } from './dinosaurBuilder';
import { buildPrehistoricFlora, type FloraWorldHandles } from './floraBuilder';
import { MudDeformationSystem } from './mudSystem';
import { animatePlayerRig, buildPlayerRig, type PlayerRig } from './playerBuilder';
import {
  FOG_DENSITY,
  SKY_HORIZON_HEX,
  buildPrehistoricTerrain,
  createOutdoorEnvironmentTexture,
  type WorldTerrainHandles,
} from './terrainBuilder';
import {
  WATER_LEVEL,
  clampToPlayableBounds,
  getMudSoftness,
  getTerrainHeight,
} from './terrainMath';
import { createProceduralTexturePack, type ProceduralTexturePack } from './textures';
import {
  SPECIES_SPECS,
  type AttackKind,
  type DamagePopup,
  type DinoAIState,
  type DinoSpecies,
  type GamePhase,
  type HudSnapshot,
  type RadarEntity,
  type RunSummary,
  type WeaponStance,
} from './types';

type AnyDinoRig = DinosaurRig | GlbDinosaurRig;

function isGlbRig(rig: AnyDinoRig): rig is GlbDinosaurRig {
  return (rig as GlbDinosaurRig).kind === 'glb';
}

interface DinoActor {
  id: number;
  species: DinoSpecies;
  rig: AnyDinoRig;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  homeX: number;
  homeZ: number;
  patrolX: number;
  patrolZ: number;
  hp: number;
  maxHp: number;
  state: DinoAIState;
  attackKind: AttackKind;
  stateTimer: number;
  walkCycle: number;
  aggro: boolean;
  hitFlash: number;
  didHitThisAttack: boolean;
  koProgress: number;
  orbitDir: 1 | -1;
  callCooldown: number;
  wakeCooldown: number;
  lastHitByAttackId: number;
}

interface JavelinProjectile {
  mesh: THREE.Group;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  active: boolean;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  scale: number;
  life: number;
  maxLife: number;
  color: THREE.Color;
  gravity: number;
}

interface WorldPopup {
  id: number;
  wx: number;
  wy: number;
  wz: number;
  value: number;
  crit: boolean;
  isWeakSpot?: boolean;
  isHeal?: boolean;
  isPlayerHurt?: boolean;
  life: number;
}

const PARTICLE_CAP = 180;
const BEST_SCORE_KEY = 'primal_valley_best_score_v1';

// Pre-allocated scratch math objects (zero GC in render loop)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _proj = new THREE.Vector3();
const _dummy = new THREE.Object3D();

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onPhaseChange: (phase: GamePhase, summary: RunSummary | null) => void;
}

function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function shortestAngleDiff(current: number, target: number): number {
  let diff = (target - current + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff - Math.PI;
}

export class PrimalValleyEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: EngineCallbacks;
  private readonly isSoftwareGl: boolean;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly audio: PrimalAudio;
  private readonly textures: ProceduralTexturePack;
  private readonly dinoLibrary = new BlenderDinoLibrary();
  private readonly mudSystem: MudDeformationSystem;
  private readonly atmosphere: AtmosphereEffectsSystem;
  private readonly terrain: WorldTerrainHandles;
  private readonly flora: FloraWorldHandles;
  private readonly playerRig: PlayerRig;
  private glbHunterRig: GlbHunterRig | null = null;
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particles: Particle[] = [];
  private particleCursor = 0;

  private readonly dinos: DinoActor[] = [];
  private readonly javelins: JavelinProjectile[] = [];
  private readonly popups: WorldPopup[] = [];
  private readonly tokenPool = new AttackTokenPool(1);
  private readonly telegraphRing: THREE.Mesh;

  // Game state
  private phase: GamePhase = 'title';
  private simTime = 0;
  private runElapsed = 0;
  private hitstopTimer = 0;
  private trauma = 0;
  private bestScore = 0;
  private huntedBySpecies: Partial<Record<DinoSpecies, number>> = {};
  private huntedCount = 0;
  private damageTaken = 0;
  private apexTotal = 0;
  private bannerText: string | null = null;
  private bannerTimer = 0;
  private hasMoved = false;
  private popupSeq = 1;
  private attackIdSeq = 1;

  // Player state
  private px = 0;
  private py = 0;
  private pz = 16;
  private pvx = 0;
  private pvy = 0;
  private pvz = 0;
  private pYaw = Math.PI; // facing north toward the riverbank vista & arch landmark!
  private pWalkCycle = 0;
  private lastPlayerFootSign = 0;
  private isGrounded = true;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private hp = 120;
  private readonly maxHp = 120;
  private stamina = 100;
  private readonly maxStamina = 100;
  private tonics = 3;
  private readonly maxTonics = 4;
  private javelinsLeft = 3;
  private readonly maxJavelins = 3;
  private javelinRecharge = 0;
  private stance: WeaponStance = 'spear';
  private invulnTimer = 0;
  private hurtFlash = 0;
  private dodgeTimer = 0;
  private dodgeCooldown = 0;
  private attackTimer = 0;
  private attackDuration = 0;
  private attackCooldown = 0;
  private attackIsHeavy = false;
  private attackId = 0;
  private comboStep = 0;
  private comboResetTimer = 0;
  private currentTargetId: number | null = null;
  private lockedTargetId: number | null = null;
  private mudDepthUnderPlayer = 0;

  // Camera state
  private camYaw = Math.PI; // behind player looking north
  private camPitch = 0.14;
  private camMode: 'close' | 'wide' = 'wide';
  private camPos = new THREE.Vector3(0, 4.6, 25);
  private camLook = new THREE.Vector3(0, 4.2, -4);
  private isPointerDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Input state
  private keys = new Set<string>();
  private virtualMoveX = 0;
  private virtualMoveZ = 0;

  // Loop & lifecycle
  private frameId = 0;
  private isDisposed = false;
  private lastFrameMs = 0;
  private hudEmitAccum = 0;
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: EngineCallbacks, autoStart = false) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.audio = new PrimalAudio();

    try {
      const saved = Number(localStorage.getItem(BEST_SCORE_KEY) || '0');
      if (Number.isFinite(saved) && saved > 0) this.bestScore = saved;
    } catch {
      // ignore storage errors
    }

    // Modern WebGLRenderer with ACES tone mapping & software-WebGL guard
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'game-canvas');
    container.appendChild(this.renderer.domElement);

    const w = Math.max(1, container.clientWidth || window.innerWidth);
    const h = Math.max(1, container.clientHeight || window.innerHeight);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(SKY_HORIZON_HEX);
    this.scene.fog = new THREE.FogExp2(SKY_HORIZON_HEX, FOG_DENSITY);

    this.camera = new THREE.PerspectiveCamera(58, w / h, 0.2, 600);
    this.renderer.setSize(w, h);

    // Textures & dynamic mud heightmap system
    this.textures = createProceduralTexturePack(this.renderer);
    this.mudSystem = new MudDeformationSystem();

    // Terrain, sunlit sky dome with drifting clouds & depth-aware river water
    this.terrain = buildPrehistoricTerrain(this.mudSystem);
    this.terrain.waterMaterial.uniforms.uFogColor.value.set(SKY_HORIZON_HEX);
    this.terrain.waterMaterial.uniforms.uFogDensity.value = FOG_DENSITY;
    this.scene.add(this.terrain.group);

    // Procedural outdoor sky/sun/ground PMREM environment reflections
    this.scene.environment = createOutdoorEnvironmentTexture(this.renderer, this.terrain.sunDirection);
    this.scene.environmentIntensity = 0.62;

    // Crisp 3/4 golden afternoon cross-light rig
    const hemi = new THREE.HemisphereLight('#8cc6fa', '#524326', 0.80);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight('#ffe0ae', 2.85);
    this.sunLight.position.copy(this.terrain.sunDirection).multiplyScalar(75);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.width = 1024;
    this.sunLight.shadow.mapSize.height = 1024;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 175;
    const sd = 44;
    this.sunLight.shadow.camera.left = -sd;
    this.sunLight.shadow.camera.right = sd;
    this.sunLight.shadow.camera.top = sd;
    this.sunLight.shadow.camera.bottom = -sd;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Cool sky rim light from opposite side to sculpt shaded silhouettes cleanly
    const rimLight = new THREE.DirectionalLight('#9bc8f5', 0.56);
    rimLight.position.set(-52, 26, -38);
    this.scene.add(rimLight);

    // Diverse prehistoric flora, lush meadow grass, shoreline pebbles & craggy basalt arch
    this.flora = buildPrehistoricFlora(this.textures, this.terrain.sunDirection);
    this.scene.add(this.flora.group);

    // Living river wakes, sunlit golden pollen motes & drifting low valley mist
    this.atmosphere = new AtmosphereEffectsSystem();
    this.scene.add(this.atmosphere.group);

    // Ground telegraph ring mesh (reused for incoming heavy stomp/charge attacks)
    const tRingGeo = new THREE.RingGeometry(0.65, 1.0, 28);
    tRingGeo.rotateX(-Math.PI / 2);
    const tRingMat = new THREE.MeshBasicMaterial({
      color: 0xe64928,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.telegraphRing = new THREE.Mesh(tRingGeo, tRingMat);
    this.telegraphRing.position.y = 0.08;
    this.scene.add(this.telegraphRing);

    // Zero-GC pooled particle ring buffer (mud clods, dust, sparks, heal motes)
    const pGeo = new THREE.DodecahedronGeometry(0.14, 0);
    const pMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, PARTICLE_CAP);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    for (let i = 0; i < PARTICLE_CAP; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        scale: 0,
        life: 0,
        maxLife: 1,
        color: new THREE.Color(0x3a2a1a),
        gravity: 16,
      });
      _dummy.position.set(0, -999, 0);
      _dummy.scale.setScalar(0);
      _dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, _dummy.matrix);
      this.particleMesh.setColorAt(i, new THREE.Color(0x3a2a1a));
    }
    this.scene.add(this.particleMesh);

    // Player hunter rig
    this.playerRig = buildPlayerRig(this.textures);
    this.scene.add(this.playerRig.root);

    // Pre-allocate thrown javelin pool
    for (let i = 0; i < 6; i++) {
      const jg = new THREE.Group();
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.03, 1.9, 6),
        new THREE.MeshStandardMaterial({ color: 0x4f351e, roughness: 0.7 })
      );
      shaft.rotation.x = Math.PI * 0.5;
      jg.add(shaft);
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.09, 0.42, 4),
        new THREE.MeshStandardMaterial({ color: 0xf4e8ce, emissive: 0xd98a2b, emissiveIntensity: 0.35, roughness: 0.3 })
      );
      tip.rotation.x = Math.PI * 0.5;
      tip.position.z = 1.08;
      jg.add(tip);
      jg.visible = false;
      this.scene.add(jg);
      this.javelins.push({ mesh: jg, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, active: false });
    }

    // Spawn living prehistoric ecosystem immediately (instant frame 0)
    this.resetWorldState(false);

    // Preload Blender-sculpted GLB hunter & seamlessly swap over procedural fallback
    document.body.dataset.blenderHunter = '0';
    loadBlenderHunterRig(this.textures, (rig) => {
      if (this.isDisposed) {
        rig.dispose();
        return;
      }
      this.playerRig.root.visible = false;
      rig.root.position.set(this.px, this.py, this.pz);
      rig.root.rotation.y = this.pYaw;
      this.scene.add(rig.root);
      this.glbHunterRig = rig;
      document.body.dataset.blenderHunter = '1';
    });

    // Preload Blender-sculpted GLB dinosaurs & seamlessly upgrade active actors on arrival
    document.body.dataset.blenderDinos = '0';
    let loadedSpeciesCount = 0;
    void this.dinoLibrary.preloadAll((species) => {
      if (this.isDisposed) return;
      loadedSpeciesCount += 1;
      document.body.dataset.blenderDinos = String(loadedSpeciesCount);
      this.upgradeDinosForSpecies(species);
    });

    // Pre-warm shaders on GPU
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Bind listeners
    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    if (autoStart) {
      this.startGame(false);
    } else {
      document.body.dataset.state = 'title';
      this.emitHud();
    }

    this.lastFrameMs = performance.now();
    this.scheduleNextFrame();
  }

  private clearDinos(): void {
    for (const d of this.dinos) {
      this.scene.remove(d.rig.root);
      d.rig.dispose();
    }
    this.dinos.length = 0;
  }

  private upgradeDinosForSpecies(species: DinoSpecies): void {
    for (const d of this.dinos) {
      if (d.species !== species || isGlbRig(d.rig)) continue;
      const nextRig = this.dinoLibrary.instantiate(species, this.textures);
      if (!nextRig) continue;
      this.scene.remove(d.rig.root);
      d.rig.dispose();
      nextRig.root.position.set(d.x, d.y, d.z);
      nextRig.root.rotation.y = d.yaw;
      this.scene.add(nextRig.root);
      d.rig = nextRig;
    }
  }

  private spawnDino(id: number, species: DinoSpecies, x: number, z: number, yaw: number): void {
    const spec = SPECIES_SPECS[species];
    const rig: AnyDinoRig =
      this.dinoLibrary.instantiate(species, this.textures) ??
      buildDinosaurRig(species, this.textures);
    const y = getTerrainHeight(x, z);
    rig.root.position.set(x, y, z);
    rig.root.rotation.y = yaw;
    this.scene.add(rig.root);

    this.dinos.push({
      id,
      species,
      rig,
      x,
      y,
      z,
      vx: 0,
      vz: 0,
      yaw,
      homeX: x,
      homeZ: z,
      patrolX: x,
      patrolZ: z,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      state: species === 'trex' || species === 'velociraptor' ? 'patrol' : 'graze',
      attackKind: 'none',
      stateTimer: Math.random() * 4,
      walkCycle: Math.random() * Math.PI * 2,
      aggro: false,
      hitFlash: 0,
      didHitThisAttack: false,
      koProgress: 0,
      orbitDir: id % 2 === 0 ? 1 : -1,
      callCooldown: 3 + Math.random() * 6,
      wakeCooldown: Math.random() * 0.9,
      lastHitByAttackId: -1,
    });
  }

  private resetWorldState(clearMud: boolean): void {
    this.clearDinos();
    this.tokenPool.clear();
    this.popups.length = 0;
    this.huntedBySpecies = {};
    this.huntedCount = 0;
    this.damageTaken = 0;
    this.runElapsed = 0;
    this.hitstopTimer = 0;
    this.trauma = 0;
    this.currentTargetId = null;
    this.lockedTargetId = null;
    this.atmosphere.reset();

    if (clearMud) {
      this.mudSystem.reset();
    }

    // Respawn healing amber herbs
    for (const h of this.flora.herbs) {
      h.collected = false;
      h.respawnTimer = 0;
      h.mesh.visible = true;
    }

    // Reset javelins
    for (const j of this.javelins) {
      j.active = false;
      j.mesh.visible = false;
    }

    // Reset player in sunlit open riverbank clearing overlooking the giant Brachiosaurus & stone arch!
    this.px = 0;
    this.pz = 16;
    this.py = getTerrainHeight(this.px, this.pz);
    this.pvx = 0;
    this.pvy = 0;
    this.pvz = 0;
    this.pYaw = Math.PI;
    this.camYaw = Math.PI;
    this.camPitch = 0.14;
    this.hp = this.maxHp;
    this.stamina = this.maxStamina;
    this.tonics = 3;
    this.javelinsLeft = this.maxJavelins;
    this.javelinRecharge = 0;
    this.stance = 'spear';
    this.invulnTimer = 0;
    this.hurtFlash = 0;
    this.dodgeTimer = 0;
    this.dodgeCooldown = 0;
    this.attackTimer = 0;
    this.attackCooldown = 0;
    this.comboStep = 0;
    this.isGrounded = true;
    this.playerRig.root.position.set(this.px, this.py, this.pz);
    this.playerRig.root.rotation.y = this.pYaw;
    if (this.glbHunterRig) {
      this.glbHunterRig.root.position.set(this.px, this.py, this.pz);
      this.glbHunterRig.root.rotation.y = this.pYaw;
    }

    // Spread living ecosystem across distinct distant territories so dinosaurs never swarm the player
    let id = 1;
    // Gentle giant Brachiosaurus framing the spawn vista across the mudflat!
    this.spawnDino(id++, 'brachiosaurus', -11, -3, 1.35);
    this.spawnDino(id++, 'brachiosaurus', 44, -18, -2.1);

    // Defensive Triceratops spread wide across outer meadows
    this.spawnDino(id++, 'triceratops', -42, 10, 1.05);
    this.spawnDino(id++, 'triceratops', -48, -28, 2.2);
    this.spawnDino(id++, 'triceratops', 46, 30, -1.2);

    // Skittish Parasaurolophus scattered along riverbank & western glade
    this.spawnDino(id++, 'parasaurolophus', 18, 3, -1.35);
    this.spawnDino(id++, 'parasaurolophus', 29, -8, -1.65);
    this.spawnDino(id++, 'parasaurolophus', -26, -34, 0.4);

    // Solo scattered Velociraptor scouts (no tight pack clustering)
    this.spawnDino(id++, 'velociraptor', 38, -26, 2.4);
    this.spawnDino(id++, 'velociraptor', 52, 8, 2.1);
    this.spawnDino(id++, 'velociraptor', -52, 32, 0.9);
    this.spawnDino(id++, 'velociraptor', -18, -58, 1.1);

    // 2 Apex T-Rex bosses far apart (northern stone arch & far northwest canyon)
    this.spawnDino(id++, 'trex', 6, -42, 0.85);
    this.spawnDino(id++, 'trex', -46, -54, 0.65);
    this.apexTotal = 2;
  }

  public startGame(unlockAudio = true): void {
    if (unlockAudio) this.audio.unlock();
    this.keys.clear();
    if (this.phase === 'gameover' || this.phase === 'victory') {
      this.resetWorldState(true);
    }
    this.phase = 'playing';
    document.body.dataset.state = 'playing';
    this.showBanner('獵殺兩頭霸王龍，或自由探索整座原谷', 4.5);
    // Cut smoothly toward behind-player chase camera
    this.camPos.set(this.px, this.py + 5.2, this.pz + 11.2);
    this.camLook.set(this.px, this.py + 2.0, this.pz - 6);
    this.callbacks.onPhaseChange('playing', null);
    this.emitHud();
  }

  public restartGame(): void {
    this.audio.unlock();
    this.keys.clear();
    this.resetWorldState(true);
    this.phase = 'playing';
    document.body.dataset.state = 'playing';
    this.showBanner('全新狩獵開始', 3.0);
    this.callbacks.onPhaseChange('playing', null);
    this.emitHud();
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      document.body.dataset.state = 'paused';
      document.exitPointerLock?.();
      this.keys.clear();
      this.callbacks.onPhaseChange('paused', null);
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      document.body.dataset.state = 'playing';
      this.callbacks.onPhaseChange('playing', null);
      this.emitHud();
    }
  }

  public returnToTitle(): void {
    document.exitPointerLock?.();
    this.keys.clear();
    this.phase = 'title';
    document.body.dataset.state = 'title';
    this.callbacks.onPhaseChange('title', null);
    this.emitHud();
  }

  public toggleMute(): void {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.isMuted());
    this.emitHud();
  }

  public setStance(stance: WeaponStance): void {
    this.stance = stance;
    this.emitHud();
  }

  public setVirtualMove(x: number, z: number): void {
    this.virtualMoveX = x;
    this.virtualMoveZ = z;
    if (Math.abs(x) > 0.1 || Math.abs(z) > 0.1) this.hasMoved = true;
  }

  public triggerPrimaryAction(): void {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    if (this.stance === 'spear') this.tryPlayerAttack(false);
    else this.tryThrowJavelin();
  }

  public triggerHeavyAction(): void {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    if (this.stance === 'spear') this.tryPlayerAttack(true);
    else this.tryThrowJavelin();
  }

  public triggerDodge(): void {
    if (this.phase !== 'playing') return;
    this.tryDodge();
  }

  public triggerHeal(): void {
    if (this.phase !== 'playing') return;
    this.tryHeal();
  }

  public toggleLockOn(cycle = true): void {
    if (this.phase !== 'playing') return;
    if (!cycle && this.lockedTargetId !== null) {
      this.lockedTargetId = null;
      this.currentTargetId = null;
      this.showBanner('解除鎖定', 1.2);
      this.emitHud();
      return;
    }
    const candidates = this.dinos
      .filter((d) => d.state !== 'ko')
      .map((d) => ({
        id: d.id,
        x: d.x,
        z: d.z,
        isBoss: d.species === 'trex',
        hostile: d.aggro || d.species === 'trex' || d.species === 'velociraptor',
      }));
    const nextId = selectNextLockTarget(candidates, this.lockedTargetId, this.px, this.pz, 48);
    if (nextId === null) {
      this.lockedTargetId = null;
      this.currentTargetId = null;
      this.showBanner('附近沒有可鎖定的目標', 1.5);
    } else if (!cycle && nextId === this.lockedTargetId) {
      this.lockedTargetId = null;
      this.currentTargetId = null;
      this.showBanner('解除鎖定', 1.2);
    } else {
      this.lockedTargetId = nextId;
      this.currentTargetId = nextId;
      const target = this.dinos.find((d) => d.id === nextId);
      if (target) {
        const spec = SPECIES_SPECS[target.species];
        this.showBanner(`已鎖定 ${spec.nameZh}`, 1.4);
      }
    }
    this.emitHud();
  }

  /** Live world-space weak-spot anchor using animated Blender head bone when available */
  private getWeakSpotWorldPos(d: DinoActor, out: THREE.Vector3): THREE.Vector3 {
    const off = getWeakSpotOffset(d.species);
    if (isGlbRig(d.rig) && d.rig.head) {
      d.rig.head.bone.getWorldPosition(out);
      const lift =
        d.species === 'parasaurolophus'
          ? 0.42
          : d.species === 'triceratops'
            ? 0.25
            : d.species === 'brachiosaurus'
              ? 0.15
              : 0.22;
      out.y += lift;
      return out;
    }
    out.set(
      d.x + Math.sin(d.yaw) * off.forward,
      d.y + off.up,
      d.z + Math.cos(d.yaw) * off.forward
    );
    return out;
  }

  private showBanner(text: string, duration = 3.2): void {
    this.bannerText = text;
    this.bannerTimer = duration;
  }

  private spawnParticles(
    x: number,
    y: number,
    z: number,
    count: number,
    colorHex: number,
    speed: number,
    size = 0.14,
    gravity = 16
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % PARTICLE_CAP;
      const a = Math.random() * Math.PI * 2;
      const sp = (0.35 + Math.random() * 0.85) * speed;
      p.active = true;
      p.x = x + (Math.random() - 0.5) * 0.3;
      p.y = y + Math.random() * 0.18;
      p.z = z + (Math.random() - 0.5) * 0.3;
      p.vx = Math.cos(a) * sp;
      p.vy = (0.45 + Math.random() * 0.9) * speed * 0.72;
      p.vz = Math.sin(a) * sp;
      p.scale = size * (0.7 + Math.random() * 0.75);
      p.maxLife = 0.38 + Math.random() * 0.42;
      p.life = p.maxLife;
      p.color.setHex(colorHex);
      p.gravity = gravity;
    }
  }

  private pushPopup(
    wx: number,
    wy: number,
    wz: number,
    value: number,
    crit: boolean,
    opts?: { isHeal?: boolean; isPlayerHurt?: boolean; isWeakSpot?: boolean }
  ): void {
    this.popups.push({
      id: this.popupSeq++,
      wx: wx + (Math.random() - 0.5) * 0.5,
      wy,
      wz: wz + (Math.random() - 0.5) * 0.5,
      value,
      crit,
      isWeakSpot: opts?.isWeakSpot,
      isHeal: opts?.isHeal,
      isPlayerHurt: opts?.isPlayerHurt,
      life: 0.95,
    });
    if (this.popups.length > 18) this.popups.shift();
  }

  private tryDodge(): void {
    if (this.dodgeTimer > 0 || this.dodgeCooldown > 0 || this.stamina < 20) return;
    this.stamina -= 20;
    this.dodgeTimer = 0.36;
    this.dodgeCooldown = 0.52;
    this.invulnTimer = 0.34;
    this.audio.playDodge();

    // Roll in input direction or facing direction
    const len = Math.hypot(this.pvx, this.pvz);
    if (len > 0.5) {
      this.pYaw = Math.atan2(this.pvx, this.pvz);
    }
    this.spawnParticles(this.px, this.py + 0.12, this.pz, 10, 0x4b3824, 3.8, 0.15, 14);
  }

  private tryHeal(): void {
    if (this.tonics <= 0 || this.hp >= this.maxHp) return;
    this.tonics -= 1;
    const heal = 48;
    this.hp = Math.min(this.maxHp, this.hp + heal);
    this.audio.playHeal();
    this.pushPopup(this.px, this.py + 2.1, this.pz, heal, false, { isHeal: true });
    this.spawnParticles(this.px, this.py + 0.9, this.pz, 14, 0x62d96c, 2.8, 0.13, -3);
    this.emitHud();
  }

  private tryPlayerAttack(heavy: boolean): void {
    if (this.attackTimer > 0 || this.attackCooldown > 0 || this.dodgeTimer > 0) return;
    const staminaCost = heavy ? 22 : 11;
    if (this.stamina < staminaCost) return;

    this.stamina -= staminaCost;
    this.attackIsHeavy = heavy;
    this.attackDuration = heavy ? 0.44 : 0.28;
    this.attackTimer = this.attackDuration;
    this.attackCooldown = heavy ? 0.26 : 0.08;
    this.attackId = this.attackIdSeq++;
    this.comboResetTimer = 0.95;

    // Slight forward lunge along facing
    const fwdX = Math.sin(this.pYaw);
    const fwdZ = Math.cos(this.pYaw);
    this.pvx += fwdX * (heavy ? 7.5 : 4.2);
    this.pvz += fwdZ * (heavy ? 7.5 : 4.2);

    this.audio.playSpearSwing(heavy);
  }

  private tryThrowJavelin(): void {
    if (this.javelinsLeft <= 0 || this.attackTimer > 0) return;
    const slot = this.javelins.find((j) => !j.active);
    if (!slot) return;

    this.javelinsLeft -= 1;
    this.attackDuration = 0.3;
    this.attackTimer = 0.3;
    this.attackIsHeavy = false;
    this.audio.playSpearSwing(true);

    // Throw toward locked target weak-spot if locked, otherwise along camera aim
    const spd = 34;
    const startX = this.px + Math.sin(this.camYaw) * 0.7;
    const startY = this.py + 1.55;
    const startZ = this.pz + Math.cos(this.camYaw) * 0.7;
    let dirX = Math.sin(this.camYaw) * Math.cos(this.camPitch * 0.65);
    let dirY = Math.max(-0.15, Math.min(0.42, -this.camPitch * 0.55 + 0.14));
    let dirZ = Math.cos(this.camYaw) * Math.cos(this.camPitch * 0.65);

    const locked = this.lockedTargetId !== null
      ? this.dinos.find((d) => d.id === this.lockedTargetId && d.state !== 'ko')
      : undefined;
    if (locked) {
      this.getWeakSpotWorldPos(locked, _v1);
      const dx = _v1.x - startX;
      const dz = _v1.z - startZ;
      const horiz = Math.hypot(dx, dz);
      if (horiz > 1 && horiz < 50) {
        const flightT = horiz / spd;
        const dy = (_v1.y - startY) + 0.5 * 14.5 * flightT * flightT * 0.88;
        const len = Math.hypot(dx, dy, dz) || 1;
        dirX = dx / len;
        dirY = dy / len;
        dirZ = dz / len;
        this.camYaw = Math.atan2(dx, dz);
      }
    }

    slot.active = true;
    slot.life = 2.6;
    slot.x = startX;
    slot.y = startY;
    slot.z = startZ;
    slot.vx = dirX * spd;
    slot.vy = dirY * spd;
    slot.vz = dirZ * spd;
    slot.mesh.visible = true;
    slot.mesh.position.set(slot.x, slot.y, slot.z);

    this.pYaw = this.camYaw;
    this.emitHud();
  }

  private applyDamageToDino(
    d: DinoActor,
    damage: number,
    crit: boolean,
    knockX: number,
    knockZ: number,
    isWeakSpot = false
  ): void {
    if (d.state === 'ko') return;
    const spec = SPECIES_SPECS[d.species];
    d.hp = Math.max(0, d.hp - damage);
    d.hitFlash = 0.14;
    d.aggro = true;
    this.currentTargetId = d.id;

    // Alert nearby packmates / herd!
    if (d.species === 'velociraptor' || d.species === 'parasaurolophus') {
      for (const other of this.dinos) {
        if (other.id !== d.id && other.species === d.species && other.state !== 'ko') {
          if (Math.hypot(other.x - d.x, other.z - d.z) < 20) {
            other.aggro = true;
          }
        }
      }
    }

    const kbScale = 1 / Math.sqrt(spec.mass);
    d.vx += knockX * 7.0 * kbScale;
    d.vz += knockZ * 7.0 * kbScale;

    this.audio.playHitImpact(crit);
    this.getWeakSpotWorldPos(d, _v2);
    this.pushPopup(
      isWeakSpot ? _v2.x : d.x,
      isWeakSpot ? _v2.y + 0.5 : d.y + spec.bodyHeight * 0.72,
      isWeakSpot ? _v2.z : d.z,
      damage,
      crit,
      { isWeakSpot }
    );
    this.spawnParticles(
      isWeakSpot ? _v2.x : d.x,
      isWeakSpot ? _v2.y : d.y + spec.bodyHeight * 0.45,
      isWeakSpot ? _v2.z : d.z,
      isWeakSpot ? 24 : crit ? 18 : 10,
      isWeakSpot ? 0xffdd57 : crit ? 0xffae42 : 0xd94b2b,
      isWeakSpot ? 6.8 : crit ? 5.8 : 4.0,
      isWeakSpot ? 0.15 : 0.13,
      14
    );
    if (isWeakSpot) {
      this.showBanner('弱點命中！', 1.15);
    }
    this.trauma = Math.min(1, this.trauma + (isWeakSpot ? 0.42 : crit ? 0.34 : 0.18));
    this.hitstopTimer = Math.max(this.hitstopTimer, isWeakSpot ? 0.068 : crit ? 0.055 : 0.025);

    if (d.hp <= 0) {
      d.state = 'ko';
      d.stateTimer = 0;
      if (this.lockedTargetId === d.id) this.lockedTargetId = null;
      this.tokenPool.release(d.id);
      this.huntedBySpecies[d.species] = (this.huntedBySpecies[d.species] || 0) + 1;
      this.huntedCount += 1;
      this.audio.playDinoCall(d.species, 4);
      this.hitstopTimer = 0.08;
      this.trauma = Math.min(1, this.trauma + 0.48);

      const apexRemaining = this.countApexAlive();
      if (d.species === 'trex') {
        this.showBanner(apexRemaining > 0 ? `已擊倒霸王龍！剩餘 ${apexRemaining} 頭` : '雙王討伐成功！', 3.8);
      } else {
        this.showBanner(`已狩獵 ${spec.nameZh} +${spec.scoreValue}`, 2.4);
      }

      if (checkVictoryCondition(apexRemaining)) {
        this.finishRun('victory');
      }
    } else if (d.state === 'graze' || d.state === 'patrol' || d.state === 'idle') {
      this.audio.playDinoCall(d.species, Math.hypot(d.x - this.px, d.z - this.pz));
      d.state = d.species === 'parasaurolophus' ? 'flee' : 'chase';
      d.stateTimer = 0;
    }
  }

  private countApexAlive(): number {
    let c = 0;
    for (const d of this.dinos) {
      if (d.species === 'trex' && d.state !== 'ko') c++;
    }
    return c;
  }

  private finishRun(outcome: 'victory' | 'gameover'): void {
    const score = calculateScore(this.huntedBySpecies);
    if (score > this.bestScore) {
      this.bestScore = score;
      try {
        localStorage.setItem(BEST_SCORE_KEY, String(this.bestScore));
      } catch {
        // ignore
      }
    }
    this.phase = outcome;
    document.body.dataset.state = 'gameover';
    document.exitPointerLock?.();
    if (outcome === 'victory') this.audio.playVictory();
    else this.audio.playPlayerHurt();

    const summary: RunSummary = {
      outcome,
      score,
      bestScore: this.bestScore,
      huntedCount: this.huntedCount,
      apexDefeated: this.apexTotal - this.countApexAlive(),
      apexTotal: this.apexTotal,
      damageTaken: Math.round(this.damageTaken),
      clearTime: this.runElapsed,
    };
    this.callbacks.onPhaseChange(outcome, summary);
    this.emitHud();
  }

  private stepSimulation(dt: number): void {
    this.simTime += dt;

    // Animate wind-swaying prehistoric foliage & river water ripples continuously
    for (const u of this.flora.windTimeUniforms) {
      u.value = this.simTime;
    }
    this.terrain.waterMaterial.uniforms.uTime.value = this.simTime;
    this.terrain.skyMaterial.uniforms.uTime.value = this.simTime;
    this.atmosphere.update(dt, this.simTime);

    // Banner decay
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerText = null;
    }

    // Update particles even during hitstop for punchy feel
    this.updateParticles(dt);

    // Floating popups decay
    for (let i = this.popups.length - 1; i >= 0; i--) {
      this.popups[i].life -= dt;
      this.popups[i].wy += dt * 1.45;
      if (this.popups[i].life <= 0) this.popups.splice(i, 1);
    }

    // Slow camera shake decay
    this.trauma = Math.max(0, this.trauma - dt * 1.85);

    if (this.phase === 'paused') return;

    // Sim-level hitstop freezes physics briefly while flashes & camera shake continue
    if (this.hitstopTimer > 0) {
      this.hitstopTimer -= dt;
      this.updateCamera(dt);
      return;
    }

    if (this.phase === 'title') {
      // Living world title flyover: dinosaurs walk & stamp real mud footprints!
      this.updateDinosaurs(dt, true);
      this.mudSystem.update(dt);
      this.updateTitleCamera(dt);
      return;
    }

    if (this.phase === 'victory' || this.phase === 'gameover') {
      this.updateDinosaurs(dt, true);
      this.mudSystem.update(dt);
      this.updateCamera(dt);
      return;
    }

    // Active gameplay step
    this.runElapsed += dt;
    this.updatePlayer(dt);
    this.updateJavelins(dt);
    this.updateHerbs(dt);
    this.updateDinosaurs(dt, false);
    this.mudSystem.update(dt);
    this.updateCamera(dt);

    // Move tight shadow frustum to track player so shadows stay razor-sharp across the open world
    this.sunLight.position.copy(this.terrain.sunDirection).multiplyScalar(68).add(_v1.set(this.px, this.py, this.pz));
    this.sunLight.target.position.set(this.px, this.py, this.pz);
  }

  private updatePlayer(dt: number): void {
    // Camera orbit fallback via Q/E keys (smooth for keyboard-only players!)
    const yawTurn = (this.keys.has('KeyQ') ? 1 : 0) - (this.keys.has('KeyE') ? 1 : 0);
    if (yawTurn !== 0) {
      this.camYaw += yawTurn * 2.15 * dt;
    } else if (this.lockedTargetId !== null && !this.isPointerDragging) {
      const locked = this.dinos.find((d) => d.id === this.lockedTargetId && d.state !== 'ko');
      if (!locked || Math.hypot(locked.x - this.px, locked.z - this.pz) > 52) {
        this.lockedTargetId = null;
      } else {
        const desiredYaw = Math.atan2(locked.x - this.px, locked.z - this.pz);
        this.camYaw += shortestAngleDiff(this.camYaw, desiredYaw) * Math.min(1, dt * 6.5);
      }
    }

    // Timers
    if (this.invulnTimer > 0) this.invulnTimer -= dt;
    if (this.hurtFlash > 0) this.hurtFlash -= dt;
    if (this.dodgeCooldown > 0) this.dodgeCooldown -= dt;
    if (this.attackCooldown > 0) this.attackCooldown -= dt;
    if (this.jumpBufferTimer > 0) this.jumpBufferTimer -= dt;
    if (this.comboResetTimer > 0) {
      this.comboResetTimer -= dt;
      if (this.comboResetTimer <= 0) this.comboStep = 0;
    }

    // Javelin regeneration
    if (this.javelinsLeft < this.maxJavelins) {
      this.javelinRecharge += dt;
      if (this.javelinRecharge >= 3.2) {
        this.javelinRecharge = 0;
        this.javelinsLeft += 1;
      }
    }

    // Gather camera-relative move input
    let inX = this.virtualMoveX;
    let inZ = this.virtualMoveZ;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inZ += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inZ -= 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inX += 1;

    const inLen = Math.hypot(inX, inZ);
    if (inLen > 1) {
      inX /= inLen;
      inZ /= inLen;
    }
    if (inLen > 0.08) this.hasMoved = true;

    const fwdX = Math.sin(this.camYaw);
    const fwdZ = Math.cos(this.camYaw);
    const rightX = -Math.cos(this.camYaw);
    const rightZ = Math.sin(this.camYaw);

    const wishX = fwdX * inZ + rightX * inX;
    const wishZ = fwdZ * inZ + rightZ * inX;

    const wantSprint = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) && inLen > 0.1 && this.stamina > 3;
    const mudSoft = getMudSoftness(this.px, this.pz);
    const mudSlow = 1 - mudSoft * 0.14; // subtle heavy-earth drag in deep mud

    if (this.dodgeTimer > 0) {
      this.dodgeTimer -= dt;
      const rollSpd = 14.5 * mudSlow;
      this.pvx = Math.sin(this.pYaw) * rollSpd;
      this.pvz = Math.cos(this.pYaw) * rollSpd;
    } else {
      const targetSpd = (wantSprint ? 10.6 : 6.6) * mudSlow * (this.attackTimer > 0 ? 0.45 : 1);
      const accel = this.isGrounded ? 13 : 5;
      this.pvx = THREE.MathUtils.lerp(this.pvx, wishX * targetSpd, 1 - Math.exp(-accel * dt));
      this.pvz = THREE.MathUtils.lerp(this.pvz, wishZ * targetSpd, 1 - Math.exp(-accel * dt));

      if (inLen > 0.08 && this.attackTimer <= 0) {
        const targetYaw = Math.atan2(wishX, wishZ);
        this.pYaw += shortestAngleDiff(this.pYaw, targetYaw) * Math.min(1, dt * 12);
      }

      if (wantSprint) {
        this.stamina = Math.max(0, this.stamina - 16 * dt);
      } else {
        this.stamina = Math.min(this.maxStamina, this.stamina + 20 * dt);
      }
    }

    // Horizontal motion + obstacle & caldera containment
    this.px += this.pvx * dt;
    this.pz += this.pvz * dt;

    for (const o of this.flora.obstacles) {
      const dx = this.px - o.x;
      const dz = this.pz - o.z;
      const minD = o.radius + 0.55;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        const push = (minD - d) / d;
        this.px += dx * push;
        this.pz += dz * push;
      }
    }

    const bounds = clampToPlayableBounds(this.px, this.pz, 2.5);
    this.px = bounds.x;
    this.pz = bounds.z;

    // Ground height + jump with coyote time & input buffer
    const groundY = Math.max(WATER_LEVEL - 0.15, getTerrainHeight(this.px, this.pz));
    if (this.isGrounded) this.coyoteTimer = 0.11;
    else this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);

    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
      this.pvy = 9.2;
      this.isGrounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.spawnParticles(this.px, this.py + 0.08, this.pz, 6, 0x5c4730, 2.8, 0.12, 14);
    }

    this.pvy -= 24 * dt;
    this.py += this.pvy * dt;
    if (this.py <= groundY) {
      this.py = groundY;
      this.pvy = 0;
      this.isGrounded = true;
    }

    // Attack active hit window (melee bone spear)
    if (this.attackTimer > 0) {
      const prevT = this.attackTimer;
      this.attackTimer -= dt;
      const p = 1 - this.attackTimer / Math.max(0.01, this.attackDuration);
      if (this.stance === 'spear' && p >= 0.2 && p <= 0.72) {
        const fwdX2 = Math.sin(this.pYaw);
        const fwdZ2 = Math.cos(this.pYaw);
        const reach = this.attackIsHeavy ? 4.35 : 3.65;
        const hitX = this.px + fwdX2 * (reach * 0.62);
        const hitZ = this.pz + fwdZ2 * (reach * 0.62);

        for (const d of this.dinos) {
          if (d.state === 'ko' || d.lastHitByAttackId === this.attackId) continue;
          const spec = SPECIES_SPECS[d.species];
          const dist = Math.hypot(d.x - hitX, d.z - hitZ);
          if (dist < spec.bodyRadius + (this.attackIsHeavy ? 1.85 : 1.45)) {
            d.lastHitByAttackId = this.attackId;
            const off = getWeakSpotOffset(d.species);
            this.getWeakSpotWorldPos(d, _v2);
            const weakSpot =
              Math.hypot(hitX - _v2.x, this.py + 1.4 - _v2.y, hitZ - _v2.z) <=
              off.radius + (this.attackIsHeavy ? 0.95 : 0.65);
            const { damage, crit } = calculatePlayerDamage({
              baseDamage: 26,
              comboStep: this.comboStep,
              isHeavy: this.attackIsHeavy,
              isJavelin: false,
              isWeakSpot: weakSpot,
            });
            const nx = (d.x - this.px) / (Math.hypot(d.x - this.px, d.z - this.pz) || 1);
            const nz = (d.z - this.pz) / (Math.hypot(d.x - this.px, d.z - this.pz) || 1);
            this.applyDamageToDino(d, damage, crit, nx, nz, weakSpot);
          }
        }
      }
      if (prevT > 0 && this.attackTimer <= 0 && this.stance === 'spear') {
        this.comboStep = (this.comboStep + 1) % 3;
      }
    }

    // Distance-synced walk cycle, boot mud footprints & river wake rings!
    const hSpeed = Math.hypot(this.pvx, this.pvz);
    if (hSpeed > 0.3 && this.isGrounded) {
      this.pWalkCycle += hSpeed * dt * 1.45;
      const sinVal = Math.sin(this.pWalkCycle);
      const triggerFoot = (tracker: THREE.Object3D) => {
        tracker.getWorldPosition(_v1);
        const footGroundY = getTerrainHeight(_v1.x, _v1.z);
        if (footGroundY < WATER_LEVEL + 0.08) {
          this.atmosphere.spawnWakeRing(_v1.x, _v1.z, 0.35, 1.85, 1.25, 0.55);
          this.spawnParticles(_v1.x, WATER_LEVEL + 0.08, _v1.z, 6, 0xdbeeff, 3.0, 0.1, 14);
          this.audio.playFootstep(0.65, 0.85, 0);
        } else {
          const depth = this.mudSystem.stampFootprint(_v1.x, _v1.z, this.pYaw, 0.42, 0.58, 'boot');
          if (depth > 0.15) {
            this.spawnParticles(_v1.x, groundY + 0.08, _v1.z, 3, 0x3b2919, 1.9, 0.09, 14);
            this.audio.playFootstep(0.65, mudSoft, 0);
          }
        }
      };
      if (this.lastPlayerFootSign >= 0 && sinVal < 0) {
        triggerFoot(this.glbHunterRig ? this.glbHunterRig.footTrackerL : this.playerRig.footL);
      } else if (this.lastPlayerFootSign <= 0 && sinVal > 0) {
        triggerFoot(this.glbHunterRig ? this.glbHunterRig.footTrackerR : this.playerRig.footR);
      }
      this.lastPlayerFootSign = sinVal;
    }

    // Player sinks slightly when standing inside deep dinosaur tracks
    this.mudDepthUnderPlayer = this.mudSystem.getDepressionAt(this.px, this.pz);
    this.playerRig.root.position.set(this.px, this.py, this.pz);
    this.playerRig.root.rotation.y = this.pYaw;

    if (this.glbHunterRig) {
      this.glbHunterRig.root.position.set(this.px, this.py, this.pz);
      this.glbHunterRig.root.rotation.y = this.pYaw;
      animateGlbHunterRig(
        this.glbHunterRig,
        hSpeed,
        this.pWalkCycle,
        this.isGrounded,
        this.dodgeTimer,
        this.attackTimer,
        this.attackDuration,
        this.comboStep,
        this.attackIsHeavy,
        this.stance,
        this.simTime,
        this.hurtFlash,
        this.mudDepthUnderPlayer * 0.25
      );
    } else {
      animatePlayerRig(
        this.playerRig,
        hSpeed,
        this.pWalkCycle,
        this.isGrounded,
        this.dodgeTimer,
        this.attackTimer,
        this.attackDuration,
        this.comboStep,
        this.attackIsHeavy,
        this.stance,
        this.simTime,
        this.hurtFlash,
        this.mudDepthUnderPlayer * 0.25
      );
    }
  }

  private updateJavelins(dt: number): void {
    for (const j of this.javelins) {
      if (!j.active) continue;
      j.life -= dt;
      j.vy -= 14.5 * dt;
      j.x += j.vx * dt;
      j.y += j.vy * dt;
      j.z += j.vz * dt;
      j.mesh.position.set(j.x, j.y, j.z);
      _v1.set(j.x + j.vx, j.y + j.vy, j.z + j.vz);
      j.mesh.lookAt(_v1);

      // Hit dinosaur check
      let hit = false;
      for (const d of this.dinos) {
        if (d.state === 'ko') continue;
        const spec = SPECIES_SPECS[d.species];
        const horiz = Math.hypot(j.x - d.x, j.z - d.z);
        if (horiz < spec.bodyRadius + 0.65 && j.y >= d.y - 0.2 && j.y <= d.y + spec.bodyHeight + 0.4) {
          const off = getWeakSpotOffset(d.species);
          this.getWeakSpotWorldPos(d, _v2);
          const weakSpot = Math.hypot(j.x - _v2.x, j.y - _v2.y, j.z - _v2.z) <= off.radius + 0.65;
          const { damage, crit } = calculatePlayerDamage({
            baseDamage: 28,
            comboStep: 0,
            isHeavy: false,
            isJavelin: true,
            isWeakSpot: weakSpot,
          });
          const len = Math.hypot(j.vx, j.vz) || 1;
          this.applyDamageToDino(d, damage, crit, j.vx / len, j.vz / len, weakSpot);
          hit = true;
          break;
        }
      }

      if (hit || j.y <= getTerrainHeight(j.x, j.z) || j.life <= 0) {
        if (!hit && j.life > 0) {
          this.spawnParticles(j.x, j.y, j.z, 6, 0x5c4730, 2.8, 0.11, 14);
        }
        j.active = false;
        j.mesh.visible = false;
      }
    }
  }

  private updateHerbs(dt: number): void {
    for (const h of this.flora.herbs) {
      if (h.collected) {
        h.respawnTimer -= dt;
        if (h.respawnTimer <= 0) {
          h.collected = false;
          h.mesh.visible = true;
        }
        continue;
      }
      // Subtle amber berry bobbing
      const berry = h.mesh.children[h.mesh.children.length - 1];
      if (berry) {
        berry.position.y = 0.72 + Math.sin(this.simTime * 2.8 + h.id) * 0.08;
        berry.rotation.y += dt * 1.4;
      }
      // Gather when player walks close
      if (Math.hypot(this.px - h.x, this.pz - h.z) < 2.2) {
        h.collected = true;
        h.respawnTimer = 40;
        h.mesh.visible = false;
        if (this.tonics < this.maxTonics) {
          this.tonics += 1;
          this.showBanner('採集到琥珀療癒草（回復藥 +1）', 2.2);
        } else {
          this.hp = Math.min(this.maxHp, this.hp + 20);
          this.pushPopup(this.px, this.py + 2.0, this.pz, 20, false, { isHeal: true });
        }
        this.audio.playHeal();
        this.spawnParticles(h.x, h.y + 0.6, h.z, 10, 0xffaa33, 2.6, 0.1, -2);
      }
    }
  }

  private updateDinosaurs(dt: number, ambientOnly: boolean): void {
    const playerSprinting = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) && Math.hypot(this.pvx, this.pvz) > 7.5;
    let telegraphRingVisible = false;

    for (const d of this.dinos) {
      const spec = SPECIES_SPECS[d.species];
      d.stateTimer += dt;
      if (d.hitFlash > 0) d.hitFlash -= dt;
      if (d.callCooldown > 0) d.callCooldown -= dt;

      if (d.state === 'ko') {
        d.koProgress = Math.min(1, d.koProgress + dt * 1.65);
        if (isGlbRig(d.rig)) {
          animateGlbDinosaurRig(
            d.rig, d.species, 'ko', 'none', 0, d.walkCycle, d.stateTimer, this.simTime,
            d.hitFlash, d.koProgress, () => {}
          );
        } else {
          animateDinosaurRig(
            d.rig, d.species, 'ko', 'none', 0, d.walkCycle, d.stateTimer, this.simTime,
            d.hitFlash, d.koProgress, { onFootstep: () => {} }, _v2
          );
        }
        continue;
      }

      const dxToP = this.px - d.x;
      const dzToP = this.pz - d.z;
      const distToP = Math.hypot(dxToP, dzToP);

      // Token management: only 1 dinosaur attacks at a time so player never gets gang-tackled
      if (spec.requiresToken && d.state !== 'telegraph' && d.state !== 'attack') {
        if (distToP <= spec.attackRange * 1.05 && (d.aggro || distToP <= spec.detectRange)) {
          this.tokenPool.tryAcquire(d.id);
        }
      }

      const decision = ambientOnly
        ? { nextState: d.state === 'chase' || d.state === 'telegraph' || d.state === 'attack' ? 'patrol' : d.state, attackKind: 'none' as AttackKind, releaseToken: true }
        : evaluateDinoAI({
            species: d.species,
            state: d.state,
            distToPlayer: distToP,
            hpRatio: d.hp / d.maxHp,
            aggro: d.aggro,
            hasToken: !spec.requiresToken || this.tokenPool.has(d.id),
            playerSprinting,
            stateTimer: d.stateTimer,
          });

      if (decision.releaseToken) this.tokenPool.release(d.id);

      if (decision.nextState !== d.state) {
        d.state = decision.nextState;
        d.stateTimer = 0;
        d.didHitThisAttack = false;
        if (decision.attackKind !== 'none') d.attackKind = decision.attackKind;

        if (d.state === 'patrol' || d.state === 'graze') {
          if (distToP > spec.detectRange * 1.45) {
            d.aggro = false;
          }
        }
        if (d.state === 'patrol') {
          const distHome = Math.hypot(d.homeX - d.x, d.homeZ - d.z);
          let ang: number;
          if (distHome > 24) {
            ang = Math.atan2(d.homeX - d.x, d.homeZ - d.z) + (Math.random() - 0.5) * 0.9;
          } else {
            // Bias next waypoint forward along a graceful arc so dinosaurs don't abruptly U-turn
            ang = d.yaw + (Math.random() - 0.5) * 1.9;
          }
          const r = 10 + Math.random() * 14;
          d.patrolX = THREE.MathUtils.clamp(d.x + Math.sin(ang) * r, -76, 76);
          d.patrolZ = THREE.MathUtils.clamp(d.z + Math.cos(ang) * r, -76, 76);
        }
        if (d.state === 'telegraph' && d.callCooldown <= 0) {
          this.audio.playDinoCall(d.species, distToP);
          d.callCooldown = 2.8;
        }
        if (d.state === 'flee' && d.callCooldown <= 0) {
          this.audio.playDinoCall(d.species, distToP);
          d.callCooldown = 4.2;
        }
        if (d.state === 'chase' && d.species === 'trex' && d.callCooldown <= 0 && !ambientOnly) {
          this.audio.playDinoCall('trex', distToP);
          d.callCooldown = 5.5;
        }
      }

      // Compute steering velocity per AI state
      let desiredVX = 0;
      let desiredVZ = 0;
      let targetYaw = d.yaw;

      if (d.state === 'patrol') {
        const pdx = d.patrolX - d.x;
        const pdz = d.patrolZ - d.z;
        const pd = Math.hypot(pdx, pdz);
        if (pd > 2.2) {
          desiredVX = (pdx / pd) * spec.walkSpeed;
          desiredVZ = (pdz / pd) * spec.walkSpeed;
          targetYaw = Math.atan2(pdx, pdz);
        } else {
          d.stateTimer = 99; // trigger new waypoint
        }
      } else if (d.state === 'graze' || d.state === 'idle') {
        desiredVX = 0;
        desiredVZ = 0;
      } else if (d.state === 'alert') {
        targetYaw = Math.atan2(dxToP, dzToP);
        if (d.stateTimer > 4.0 && distToP < 9.5) d.aggro = true;
      } else if (d.state === 'flee') {
        const fx = -dxToP / (distToP || 1);
        const fz = -dzToP / (distToP || 1);
        desiredVX = fx * spec.runSpeed;
        desiredVZ = fz * spec.runSpeed;
        targetYaw = Math.atan2(fx, fz);
      } else if (d.state === 'chase') {
        const cx = dxToP / (distToP || 1);
        const cz = dzToP / (distToP || 1);
        desiredVX = cx * spec.runSpeed;
        desiredVZ = cz * spec.runSpeed;
        targetYaw = Math.atan2(cx, cz);
      } else if (d.state === 'orbit') {
        // Slower, clumsier circling so player can easily read and react
        const nx = dxToP / (distToP || 1);
        const nz = dzToP / (distToP || 1);
        const tanX = -nz * d.orbitDir;
        const tanZ = nx * d.orbitDir;
        const pull = distToP > 8.5 ? 0.45 : distToP < 5.5 ? -0.45 : 0.05;
        desiredVX = (tanX + nx * pull) * (spec.runSpeed * 0.68);
        desiredVZ = (tanZ + nz * pull) * (spec.runSpeed * 0.68);
        targetYaw = Math.atan2(dxToP, dzToP);
      } else if (d.state === 'telegraph') {
        // Lock attack aim early (first 35% of wind-up) so players can sidestep easily
        if (d.stateTimer < spec.telegraphDuration * 0.35) {
          targetYaw = Math.atan2(dxToP, dzToP);
        }
        // Show clear crimson warning ring beneath player/impact zone
        if (!telegraphRingVisible && distToP < 24) {
          telegraphRingVisible = true;
          const ringR = d.attackKind === 'seismic_stomp' ? spec.attackRange * 0.92 : spec.bodyRadius * 1.15;
          const ringX = d.attackKind === 'seismic_stomp' ? d.x : d.x + Math.sin(d.yaw) * (spec.bodyRadius * 1.6);
          const ringZ = d.attackKind === 'seismic_stomp' ? d.z : d.z + Math.cos(d.yaw) * (spec.bodyRadius * 1.6);
          this.telegraphRing.position.set(ringX, getTerrainHeight(ringX, ringZ) + 0.12, ringZ);
          this.telegraphRing.scale.setScalar(ringR);
          (this.telegraphRing.material as THREE.MeshBasicMaterial).opacity =
            0.35 + 0.35 * Math.sin(this.simTime * 22);
        }
      } else if (d.state === 'attack') {
        const fwdX = Math.sin(d.yaw);
        const fwdZ = Math.cos(d.yaw);
        if (d.attackKind === 'horn_charge') {
          desiredVX = fwdX * spec.runSpeed * 1.12;
          desiredVZ = fwdZ * spec.runSpeed * 1.12;
        } else if (d.attackKind === 'pounce') {
          desiredVX = fwdX * spec.runSpeed * 1.15;
          desiredVZ = fwdZ * spec.runSpeed * 1.15;
        } else if (d.attackKind === 'bite_lunge') {
          desiredVX = fwdX * spec.runSpeed * 0.72;
          desiredVZ = fwdZ * spec.runSpeed * 0.72;
        }

        // Hit detection during attack window
        if (!d.didHitThisAttack && !ambientOnly) {
          const hitRange = d.attackKind === 'seismic_stomp' ? spec.attackRange : spec.bodyRadius + 2.25;
          const hitOriginX = d.attackKind === 'seismic_stomp' ? d.x : d.x + fwdX * (spec.bodyRadius * 0.95);
          const hitOriginZ = d.attackKind === 'seismic_stomp' ? d.z : d.z + fwdZ * (spec.bodyRadius * 0.95);
          if (Math.hypot(this.px - hitOriginX, this.pz - hitOriginZ) < hitRange) {
            d.didHitThisAttack = true;
            const res = applyIncomingDamage(this.hp, spec.damage, this.dodgeTimer > 0, this.invulnTimer);
            if (!res.blocked && res.tookDamage > 0) {
              this.hp = res.nextHp;
              this.damageTaken += res.tookDamage;
              this.hurtFlash = 0.25;
              this.invulnTimer = 0.55;
              this.trauma = Math.min(1, this.trauma + 0.55);
              this.hitstopTimer = 0.045;
              this.audio.playPlayerHurt();
              this.pushPopup(this.px, this.py + 2.0, this.pz, res.tookDamage, true, { isPlayerHurt: true });
              const kx = (this.px - d.x) / (distToP || 1);
              const kz = (this.pz - d.z) / (distToP || 1);
              this.pvx += kx * 10;
              this.pvz += kz * 10;
              if (this.hp <= 0) {
                this.finishRun('gameover');
              }
            } else if (res.blocked) {
              this.showBanner('閃避成功！', 1.0);
            }
          }
          if (d.attackKind === 'seismic_stomp' && d.stateTimer < 0.08) {
            this.trauma = Math.min(1, this.trauma + 0.42);
            const stompGroundY = getTerrainHeight(d.x, d.z);
            if (stompGroundY < WATER_LEVEL + 0.14) {
              this.atmosphere.spawnWakeRing(d.x, d.z, 1.1, 7.6, 1.75, 0.72);
              this.spawnParticles(d.x, WATER_LEVEL + 0.25, d.z, 24, 0xdbeeff, 7.5, 0.24, 15);
            } else {
              this.spawnParticles(d.x, d.y + 0.2, d.z, 22, 0x4b3520, 7.5, 0.24, 15);
            }
            this.mudSystem.stampFootprint(d.x, d.z, d.yaw, spec.footprintRadius * 1.45, 1.0, d.rig.footprintKind);
          }
        }
      }

      // Natural forward-facing steering: turn smoothly and propel along body heading (zero crab-walking!)
      const desiredSpeed = Math.hypot(desiredVX, desiredVZ);
      const angleErr = shortestAngleDiff(d.yaw, targetYaw);
      const turnRateMult = d.state === 'flee' ? 1.45 : d.state === 'chase' ? 1.2 : 1.0;
      d.yaw += angleErr * Math.min(1, dt * spec.turnSpeed * turnRateMult);

      let fwdVX = 0;
      let fwdVZ = 0;
      if (desiredSpeed > 0.05) {
        if (d.state === 'orbit') {
          // Orbit circles laterally around the player while facing inward
          fwdVX = desiredVX;
          fwdVZ = desiredVZ;
        } else {
          // Slow gracefully on tight turns, accelerate once nose aligns with heading!
          const absErr = Math.abs(angleErr);
          const alignFactor = absErr > Math.PI * 0.65 ? 0.14 : Math.max(0.18, Math.cos(absErr * 0.72));
          const fwdSpeed = desiredSpeed * alignFactor;
          fwdVX = Math.sin(d.yaw) * fwdSpeed;
          fwdVZ = Math.cos(d.yaw) * fwdSpeed;
        }
      }

      const blend = 1 - Math.exp(-5.0 * dt);
      d.vx = THREE.MathUtils.lerp(d.vx, fwdVX, blend);
      d.vz = THREE.MathUtils.lerp(d.vz, fwdVZ, blend);

      d.x += d.vx * dt;
      d.z += d.vz * dt;

      // Keep dinos well separated so they never cluster together or overlap
      for (const other of this.dinos) {
        if (other.id <= d.id || other.state === 'ko') continue;
        const ox = d.x - other.x;
        const oz = d.z - other.z;
        const minSep = (spec.bodyRadius + SPECIES_SPECS[other.species].bodyRadius) * 1.4 + 4.0;
        const od = Math.hypot(ox, oz);
        if (od < minSep && od > 0.001) {
          const push = ((minSep - od) / od) * 0.5;
          d.x += ox * push;
          d.z += oz * push;
          other.x -= ox * push;
          other.z -= oz * push;
        }
      }

      const b = clampToPlayableBounds(d.x, d.z, spec.bodyRadius + 4);
      d.x = b.x;
      d.z = b.z;
      if (b.clamped && d.state === 'patrol') {
        d.patrolX = d.homeX;
        d.patrolZ = d.homeZ;
      }

      // Biomechanical stride cadence matched to each species' leg length (minimal foot slip!)
      const moveSpd = Math.hypot(d.vx, d.vz);
      const radPerMeter =
        d.species === 'brachiosaurus'
          ? 0.72
          : d.species === 'trex'
            ? 0.94
            : d.species === 'triceratops'
              ? 1.38
              : d.species === 'parasaurolophus'
                ? 1.28
                : 1.88;
      d.walkCycle += moveSpd * dt * radPerMeter;

      // Terrain grounding (feet slightly sink inside existing mud depressions!)
      const rawGroundY = Math.max(WATER_LEVEL - 0.55, getTerrainHeight(d.x, d.z));
      const existingMud = this.mudSystem.getDepressionAt(d.x, d.z);
      d.y = rawGroundY - existingMud * 0.18;

      // Subtle terrain slope pitch so dinosaurs walk cleanly up/down riverbanks without clipping nose/tail
      const probeDist = Math.max(1.4, spec.bodyRadius * 0.85);
      const yFront = Math.max(WATER_LEVEL - 0.55, getTerrainHeight(d.x + Math.sin(d.yaw) * probeDist, d.z + Math.cos(d.yaw) * probeDist));
      const yBack = Math.max(WATER_LEVEL - 0.55, getTerrainHeight(d.x - Math.sin(d.yaw) * probeDist, d.z - Math.cos(d.yaw) * probeDist));
      const targetSlopePitch = THREE.MathUtils.clamp(-Math.atan2(yFront - yBack, probeDist * 2) * 0.65, -0.20, 0.20);

      // Ambient concentric ripples around dinosaurs standing/wading in the river
      if (getTerrainHeight(d.x, d.z) < WATER_LEVEL - 0.04) {
        d.wakeCooldown -= dt;
        if (d.wakeCooldown <= 0) {
          const isGiant = d.species === 'brachiosaurus' || d.species === 'trex';
          d.wakeCooldown = isGiant ? 1.15 : 0.95;
          this.atmosphere.spawnWakeRing(
            d.x + (Math.random() - 0.5) * 1.2,
            d.z + (Math.random() - 0.5) * 1.2,
            isGiant ? 0.95 : 0.45,
            isGiant ? 4.4 : 2.3,
            isGiant ? 2.1 : 1.5,
            isGiant ? 0.65 : 0.48
          );
        }
      }

      d.rig.root.position.set(d.x, d.y, d.z);
      d.rig.root.rotation.order = 'YXZ';
      d.rig.root.rotation.y = d.yaw;
      d.rig.root.rotation.x = THREE.MathUtils.lerp(d.rig.root.rotation.x, targetSlopePitch, 1 - Math.exp(-5.0 * dt));

      // Animate & stamp real mud footprints or river wake rings where each dinosaur foot lands
      const handleFootstep = (fx: number, fz: number) => {
        const fy = getTerrainHeight(fx, fz);
        const distToPlayer = Math.hypot(fx - this.px, fz - this.pz);
        if (fy < WATER_LEVEL + 0.12) {
          const isGiant = d.species === 'brachiosaurus' || d.species === 'trex';
          this.atmosphere.spawnWakeRing(
            fx,
            fz,
            isGiant ? 0.85 : 0.45,
            isGiant ? 5.2 : 2.6,
            isGiant ? 1.8 : 1.3,
            isGiant ? 0.62 : 0.48
          );
          this.spawnParticles(fx, WATER_LEVEL + 0.1, fz, isGiant ? 12 : 6, 0xdbeeff, isGiant ? 4.8 : 3.2, isGiant ? 0.16 : 0.11, 15);
          if (distToPlayer < 26 && isGiant) {
            this.trauma = Math.min(1, this.trauma + Math.max(0.04, (1 - distToPlayer / 26) * 0.12));
          }
        } else {
          const printed = this.mudSystem.stampFootprint(
            fx,
            fz,
            d.yaw,
            spec.footprintRadius,
            spec.footprintDepth,
            d.rig.footprintKind
          );
          if (printed > 0.14) {
            // Splash mud clods & wet soil upward on heavy footfalls!
            const clods = d.species === 'brachiosaurus' || d.species === 'trex' ? 10 : 5;
            this.spawnParticles(fx, fy + 0.08, fz, clods, 0x382616, d.species === 'brachiosaurus' ? 4.4 : 3.2, 0.14, 16);
            if (distToPlayer < 26 && (d.species === 'brachiosaurus' || d.species === 'trex')) {
              this.trauma = Math.min(1, this.trauma + Math.max(0.05, (1 - distToPlayer / 26) * 0.14));
            }
          }
        }
        if (!ambientOnly) {
          this.audio.playFootstep(spec.mass, getMudSoftness(fx, fz), distToPlayer);
        }
      };

      if (isGlbRig(d.rig)) {
        animateGlbDinosaurRig(
          d.rig,
          d.species,
          d.state,
          d.attackKind,
          moveSpd,
          d.walkCycle,
          d.stateTimer,
          this.simTime,
          d.hitFlash,
          d.koProgress,
          handleFootstep
        );
      } else {
        animateDinosaurRig(
          d.rig,
          d.species,
          d.state,
          d.attackKind,
          moveSpd,
          d.walkCycle,
          d.stateTimer,
          this.simTime,
          d.hitFlash,
          d.koProgress,
          { onFootstep: handleFootstep },
          _v2
        );
      }
    }

    if (!telegraphRingVisible) {
      (this.telegraphRing.material as THREE.MeshBasicMaterial).opacity = 0;
    }
  }

  private updateParticles(dt: number): void {
    let anyActive = false;
    for (let i = 0; i < PARTICLE_CAP; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyActive = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        _dummy.position.set(0, -999, 0);
        _dummy.scale.setScalar(0);
        _dummy.updateMatrix();
        this.particleMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.life / p.maxLife;
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.scale.setScalar(p.scale * (0.4 + 0.8 * t));
      _dummy.rotation.set(this.simTime * 5 + i, this.simTime * 3, 0);
      _dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, _dummy.matrix);
      this.particleMesh.setColorAt(i, p.color);
    }
    if (anyActive) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateTitleCamera(dt: number): void {
    // Sweeping sunlit valley orbit showcasing sky clouds, full arch, Brachiosaurus & crystal river
    const t = this.simTime * 0.12;
    const targetPosX = Math.sin(t) * 26 + 8;
    const targetPosZ = 24 + Math.cos(t * 0.8) * 8;
    const targetPosY = Math.max(getTerrainHeight(targetPosX, targetPosZ) + 4.2, 5.4);
    this.camPos.lerp(_v1.set(targetPosX, targetPosY, targetPosZ), 1 - Math.exp(-1.5 * dt));
    this.camLook.lerp(_v2.set(-2, 7.6, -18), 1 - Math.exp(-1.8 * dt));
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
  }

  private updateCamera(dt: number): void {
    const dist = this.camMode === 'close' ? 6.6 : 10.6;
    const heightOff = this.camMode === 'close' ? 2.25 : 2.95;

    const backX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const backZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    const upY = Math.sin(this.camPitch) * dist + heightOff;

    let desiredX = this.px + backX * dist;
    let desiredZ = this.pz + backZ * dist;
    let desiredY = this.py + upY;

    // Terrain clearance so camera never clips underground
    const camGround = getTerrainHeight(desiredX, desiredZ) + 1.15;
    if (desiredY < camGround) desiredY = camGround;

    const k = 1 - Math.exp(-9.5 * dt);
    this.camPos.lerp(_v1.set(desiredX, desiredY, desiredZ), k);

    const lookOffset = this.stance === 'javelin' ? 8.5 : 5.5;
    const lookX = this.px + Math.sin(this.camYaw) * lookOffset;
    const lookY = this.py + (this.camMode === 'close' ? 2.15 : 3.25) - this.camPitch * 2.1;
    const lookZ = this.pz + Math.cos(this.camYaw) * lookOffset;
    this.camLook.lerp(_v2.set(lookX, lookY, lookZ), k);

    // Decaying trauma² shake
    const shake = this.trauma * this.trauma;
    const sx = shake * (Math.random() - 0.5) * 0.55;
    const sy = shake * (Math.random() - 0.5) * 0.55;

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camLook);
  }

  private emitHud(): void {
    const radar: RadarEntity[] = [];
    let bestTarget: DinoActor | null = null;
    let bestTargetDist = Infinity;

    for (const d of this.dinos) {
      if (d.state === 'ko') continue;
      const dist = Math.hypot(d.x - this.px, d.z - this.pz);
      radar.push({
        id: d.id,
        x: d.x,
        z: d.z,
        species: d.species,
        hostile: d.aggro || d.species === 'trex' || d.species === 'velociraptor',
        isBoss: d.species === 'trex',
      });

      if (this.lockedTargetId !== null && d.id === this.lockedTargetId && dist < 52) {
        bestTarget = d;
        bestTargetDist = dist;
      } else if (this.lockedTargetId === null && d.id === this.currentTargetId && dist < 44) {
        bestTarget = d;
        bestTargetDist = dist;
      } else if (this.lockedTargetId === null && !bestTarget && dist < 24 && (d.aggro || d.species === 'trex' || d.species === 'velociraptor')) {
        if (dist < bestTargetDist) {
          bestTarget = d;
          bestTargetDist = dist;
        }
      }
    }

    // Project 3D damage popups cleanly to screen coordinates (with front-of-camera guard)
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const projectedPopups: DamagePopup[] = [];
    for (const p of this.popups) {
      _proj.set(p.wx, p.wy, p.wz).project(this.camera);
      if (_proj.z >= -1 && _proj.z <= 1) {
        projectedPopups.push({
          id: p.id,
          x: (_proj.x * 0.5 + 0.5) * w,
          y: (-_proj.y * 0.5 + 0.5) * h,
          value: p.value,
          crit: p.crit,
          isWeakSpot: p.isWeakSpot,
          isHeal: p.isHeal,
          isPlayerHurt: p.isPlayerHurt,
        });
      }
    }

    // Project weak-spot reticle directly onto animated head bone world position
    let weakSpotReticle: HudSnapshot['weakSpotReticle'] = null;
    if (bestTarget && this.lockedTargetId === bestTarget.id) {
      const off = getWeakSpotOffset(bestTarget.species);
      this.getWeakSpotWorldPos(bestTarget, _v1);
      _proj.copy(_v1).project(this.camera);
      if (_proj.z >= -1 && _proj.z <= 1) {
        weakSpotReticle = {
          x: (_proj.x * 0.5 + 0.5) * w,
          y: (-_proj.y * 0.5 + 0.5) * h,
          labelZh: off.labelZh,
          distance: Math.round(bestTargetDist),
        };
      }
    }

    const score = calculateScore(this.huntedBySpecies);
    const spec = bestTarget ? SPECIES_SPECS[bestTarget.species] : null;

    this.callbacks.onHudUpdate({
      phase: this.phase,
      hp: Math.round(this.hp),
      maxHp: this.maxHp,
      stamina: Math.round(this.stamina),
      maxStamina: this.maxStamina,
      tonics: this.tonics,
      maxTonics: this.maxTonics,
      javelins: this.javelinsLeft,
      maxJavelins: this.maxJavelins,
      javelinRecharge: this.javelinRecharge,
      stance: this.stance,
      score,
      bestScore: Math.max(this.bestScore, score),
      huntedCount: this.huntedCount,
      apexRemaining: this.countApexAlive(),
      apexTotal: this.apexTotal,
      totalDinosAlive: radar.length,
      damageTaken: Math.round(this.damageTaken),
      elapsedTime: this.runElapsed,
      muted: this.audio.isMuted(),
      cameraMode: this.camMode,
      mudDepthUnderPlayer: this.mudDepthUnderPlayer,
      playerX: this.px,
      playerZ: this.pz,
      playerYaw: this.camYaw,
      target: bestTarget && spec
        ? {
            id: bestTarget.id,
            species: bestTarget.species,
            nameZh: spec.nameZh,
            temperamentLabelZh: spec.temperamentLabelZh,
            hp: Math.round(bestTarget.hp),
            maxHp: bestTarget.maxHp,
            state: bestTarget.state,
            distance: Math.round(bestTargetDist),
          }
        : null,
      lockedTargetId: this.lockedTargetId,
      weakSpotReticle,
      radar,
      popups: projectedPopups,
      bannerText: this.bannerText,
      hasMoved: this.hasMoved,
      isLowHp: this.hp > 0 && this.hp <= this.maxHp * 0.3,
      isAttacking: this.attackTimer > 0,
      comboStep: this.comboStep,
    });
  }

  private scheduleNextFrame(): void {
    if (this.isDisposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(() => this.tick());
    } else {
      this.frameId = requestAnimationFrame(() => this.tick());
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.isDisposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 6);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 6);
  }

  private tick(): void {
    if (this.isDisposed) return;
    const now = performance.now();
    const rawDt = (now - this.lastFrameMs) / 1000;
    this.lastFrameMs = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));

    this.stepSimulation(dt);
    this.terrain.updateWaterReflection(this.renderer, this.scene, this.camera);
    this.renderer.render(this.scene, this.camera);

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.1) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }

    this.scheduleNextFrame();
  }

  private handleResize(): void {
    if (this.isDisposed) return;
    const w = Math.max(1, this.container.clientWidth || window.innerWidth);
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(e.code)) {
      e.preventDefault();
    }

    if (this.phase === 'title' && (e.code === 'Enter' || e.code === 'Space')) {
      this.startGame();
      return;
    }

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (this.phase === 'playing' || this.phase === 'paused') {
        this.togglePause();
        return;
      }
    }

    if (e.code === 'KeyM') {
      this.toggleMute();
      return;
    }

    if (this.phase !== 'playing') return;

    const firstPress = !this.keys.has(e.code);
    this.keys.add(e.code);

    if (!firstPress) return;

    if (e.code === 'Space') {
      this.jumpBufferTimer = 0.12;
      this.hasMoved = true;
    } else if (e.code === 'KeyC' || e.code === 'ControlLeft') {
      this.tryDodge();
    } else if (e.code === 'KeyJ' || e.code === 'KeyF') {
      this.triggerPrimaryAction();
    } else if (e.code === 'KeyK') {
      this.triggerHeavyAction();
    } else if (e.code === 'KeyR') {
      this.tryHeal();
    } else if (e.code === 'Digit1') {
      this.setStance('spear');
    } else if (e.code === 'Digit2') {
      this.setStance('javelin');
    } else if (e.code === 'Tab') {
      this.toggleLockOn(true);
    } else if (e.code === 'KeyX') {
      this.toggleLockOn(false);
    } else if (e.code === 'KeyV') {
      this.camMode = this.camMode === 'wide' ? 'close' : 'wide';
      this.emitHud();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onWindowBlur = (): void => {
    // Clear stuck keys without auto-opening pause modal
    this.keys.clear();
    this.isPointerDragging = false;
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.phase !== 'playing') return;
    if ((e.target as HTMLElement)?.closest('button')) return;
    this.audio.unlock();
    if (e.button === 0) {
      this.isPointerDragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.triggerPrimaryAction();
    } else if (e.button === 2) {
      this.triggerHeavyAction();
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.phase !== 'playing') return;
    if (document.pointerLockElement === this.renderer.domElement) {
      this.camYaw -= e.movementX * 0.0032;
      this.camPitch = THREE.MathUtils.clamp(this.camPitch + e.movementY * 0.0028, -0.05, 0.72);
    } else if (this.isPointerDragging) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.camYaw -= dx * 0.0055;
      this.camPitch = THREE.MathUtils.clamp(this.camPitch + dy * 0.004, -0.05, 0.72);
    }
  };

  private onPointerUp = (): void => {
    this.isPointerDragging = false;
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('contextmenu', this.onContextMenu);
  }

  public dispose(): void {
    this.isDisposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('contextmenu', this.onContextMenu);

    this.clearDinos();
    this.glbHunterRig?.dispose();
    this.playerRig.dispose();
    this.atmosphere.dispose();
    this.flora.dispose();
    this.terrain.dispose();
    this.mudSystem.dispose();
    this.textures.dispose();
    this.audio.dispose();
    this.particleMesh.geometry.dispose();
    (this.particleMesh.material as THREE.Material).dispose();
    this.telegraphRing.geometry.dispose();
    (this.telegraphRing.material as THREE.Material).dispose();
    this.javelins.forEach((j) => {
      j.mesh.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const m = o as THREE.Mesh;
          m.geometry.dispose();
          (m.material as THREE.Material).dispose();
        }
      });
    });
    this.renderer.dispose();
    el.remove();
  }
}
