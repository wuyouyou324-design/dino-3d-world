export type GamePhase = 'title' | 'playing' | 'paused' | 'victory' | 'gameover';

export type WeaponStance = 'spear' | 'javelin';

export type DinoSpecies =
  | 'brachiosaurus'
  | 'triceratops'
  | 'parasaurolophus'
  | 'velociraptor'
  | 'trex';

export type DinoTemperament = 'gentle' | 'defensive' | 'skittish' | 'pack_hunter' | 'apex';

export type DinoAIState =
  | 'idle'
  | 'graze'
  | 'patrol'
  | 'flee'
  | 'alert'
  | 'stalk'
  | 'orbit'
  | 'chase'
  | 'telegraph'
  | 'attack'
  | 'recover'
  | 'ko';

export type AttackKind =
  | 'none'
  | 'bite_lunge'
  | 'seismic_stomp'
  | 'horn_charge'
  | 'tail_sweep'
  | 'pounce';

export interface SpeciesSpec {
  id: DinoSpecies;
  nameZh: string;
  titleEn: string;
  temperament: DinoTemperament;
  temperamentLabelZh: string;
  behaviorHintZh: string;
  maxHp: number;
  damage: number;
  walkSpeed: number;
  runSpeed: number;
  turnSpeed: number;
  detectRange: number;
  attackRange: number;
  telegraphDuration: number;
  attackDuration: number;
  recoverDuration: number;
  bodyRadius: number;
  bodyHeight: number;
  footprintRadius: number;
  footprintDepth: number;
  scoreValue: number;
  mass: number;
  requiresToken: boolean;
}

export const SPECIES_SPECS: Record<DinoSpecies, SpeciesSpec> = {
  brachiosaurus: {
    id: 'brachiosaurus',
    nameZh: '腕龍',
    titleEn: 'Brachiosaurus',
    temperament: 'gentle',
    temperamentLabelZh: '溫和遲鈍',
    behaviorHintZh: '平時緩慢覓食，受攻擊才會踏地反擊',
    maxHp: 380,
    damage: 24,
    walkSpeed: 1.9,
    runSpeed: 2.6,
    turnSpeed: 0.55,
    detectRange: 14,
    attackRange: 6.2,
    telegraphDuration: 1.35,
    attackDuration: 0.45,
    recoverDuration: 2.2,
    bodyRadius: 3.2,
    bodyHeight: 11.5,
    footprintRadius: 1.35,
    footprintDepth: 1.0,
    scoreValue: 500,
    mass: 10.0,
    requiresToken: false,
  },
  triceratops: {
    id: 'triceratops',
    nameZh: '三角龍',
    titleEn: 'Triceratops',
    temperament: 'defensive',
    temperamentLabelZh: '沉穩防禦',
    behaviorHintZh: '領地意識強，靠近過久會低頭衝撞',
    maxHp: 210,
    damage: 18,
    walkSpeed: 2.2,
    runSpeed: 7.0,
    turnSpeed: 0.9,
    detectRange: 12,
    attackRange: 10.5,
    telegraphDuration: 1.25,
    attackDuration: 0.82,
    recoverDuration: 2.2,
    bodyRadius: 2.05,
    bodyHeight: 3.3,
    footprintRadius: 0.82,
    footprintDepth: 0.78,
    scoreValue: 260,
    mass: 4.5,
    requiresToken: true,
  },
  parasaurolophus: {
    id: 'parasaurolophus',
    nameZh: '副櫛龍',
    titleEn: 'Parasaurolophus',
    temperament: 'skittish',
    temperamentLabelZh: '警覺敏捷',
    behaviorHintZh: '聽覺敏銳，受驚後會鳴叫並高速奔逃',
    maxHp: 110,
    damage: 8,
    walkSpeed: 3.0,
    runSpeed: 9.4,
    turnSpeed: 2.6,
    detectRange: 16,
    attackRange: 3.0,
    telegraphDuration: 0.65,
    attackDuration: 0.3,
    recoverDuration: 1.1,
    bodyRadius: 1.35,
    bodyHeight: 3.5,
    footprintRadius: 0.56,
    footprintDepth: 0.55,
    scoreValue: 140,
    mass: 1.8,
    requiresToken: false,
  },
  velociraptor: {
    id: 'velociraptor',
    nameZh: '迅猛龍',
    titleEn: 'Velociraptor',
    temperament: 'pack_hunter',
    temperamentLabelZh: '狡猾群獵',
    behaviorHintZh: '高速繞側包夾，蹲伏蓄力後飛撲突襲',
    maxHp: 95,
    damage: 11,
    walkSpeed: 3.4,
    runSpeed: 7.6,
    turnSpeed: 2.4,
    detectRange: 16,
    attackRange: 5.8,
    telegraphDuration: 0.95,
    attackDuration: 0.42,
    recoverDuration: 1.65,
    bodyRadius: 0.85,
    bodyHeight: 1.85,
    footprintRadius: 0.44,
    footprintDepth: 0.52,
    scoreValue: 180,
    mass: 0.9,
    requiresToken: true,
  },
  trex: {
    id: 'trex',
    nameZh: '暴龍',
    titleEn: 'Tyrannosaurus Rex',
    temperament: 'apex',
    temperamentLabelZh: '頂級掠食者',
    behaviorHintZh: '主動搜尋並咆哮追擊，擅長撕咬與震地踐踏',
    maxHp: 460,
    damage: 22,
    walkSpeed: 2.8,
    runSpeed: 6.8,
    turnSpeed: 1.25,
    detectRange: 19,
    attackRange: 6.4,
    telegraphDuration: 1.15,
    attackDuration: 0.48,
    recoverDuration: 2.1,
    bodyRadius: 2.45,
    bodyHeight: 5.6,
    footprintRadius: 1.15,
    footprintDepth: 0.98,
    scoreValue: 800,
    mass: 6.5,
    requiresToken: true,
  },
};

export interface RadarEntity {
  id: number;
  x: number;
  z: number;
  species: DinoSpecies;
  hostile: boolean;
  isBoss: boolean;
}

export interface DamagePopup {
  id: number;
  x: number;
  y: number;
  value: number;
  crit: boolean;
  isWeakSpot?: boolean;
  isHeal?: boolean;
  isPlayerHurt?: boolean;
}

export interface ActiveTargetHud {
  id: number;
  species: DinoSpecies;
  nameZh: string;
  temperamentLabelZh: string;
  hp: number;
  maxHp: number;
  state: DinoAIState;
  distance: number;
}

export interface HudSnapshot {
  phase: GamePhase;
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  tonics: number;
  maxTonics: number;
  javelins: number;
  maxJavelins: number;
  javelinRecharge: number;
  stance: WeaponStance;
  score: number;
  bestScore: number;
  huntedCount: number;
  apexRemaining: number;
  apexTotal: number;
  totalDinosAlive: number;
  damageTaken: number;
  elapsedTime: number;
  muted: boolean;
  cameraMode: 'close' | 'wide';
  mudDepthUnderPlayer: number;
  playerX: number;
  playerZ: number;
  playerYaw: number;
  target: ActiveTargetHud | null;
  lockedTargetId: number | null;
  weakSpotReticle: { x: number; y: number; labelZh: string; distance: number } | null;
  radar: RadarEntity[];
  popups: DamagePopup[];
  bannerText: string | null;
  hasMoved: boolean;
  isLowHp: boolean;
  isAttacking: boolean;
  comboStep: number;
}

export interface RunSummary {
  outcome: 'victory' | 'gameover';
  score: number;
  bestScore: number;
  huntedCount: number;
  apexDefeated: number;
  apexTotal: number;
  damageTaken: number;
  clearTime: number;
}
