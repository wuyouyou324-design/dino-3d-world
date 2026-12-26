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
    damage: 34,
    walkSpeed: 2.3,
    runSpeed: 3.4,
    turnSpeed: 0.75,
    detectRange: 18,
    attackRange: 6.2,
    telegraphDuration: 0.95,
    attackDuration: 0.45,
    recoverDuration: 1.5,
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
    damage: 26,
    walkSpeed: 3.0,
    runSpeed: 10.8,
    turnSpeed: 1.4,
    detectRange: 17,
    attackRange: 11.5,
    telegraphDuration: 0.78,
    attackDuration: 0.85,
    recoverDuration: 1.25,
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
    damage: 10,
    walkSpeed: 3.8,
    runSpeed: 12.2,
    turnSpeed: 3.4,
    detectRange: 22,
    attackRange: 3.0,
    telegraphDuration: 0.4,
    attackDuration: 0.3,
    recoverDuration: 0.7,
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
    damage: 16,
    walkSpeed: 5.0,
    runSpeed: 11.4,
    turnSpeed: 5.2,
    detectRange: 29,
    attackRange: 6.4,
    telegraphDuration: 0.48,
    attackDuration: 0.42,
    recoverDuration: 0.72,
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
    damage: 32,
    walkSpeed: 4.0,
    runSpeed: 9.8,
    turnSpeed: 2.1,
    detectRange: 36,
    attackRange: 6.8,
    telegraphDuration: 0.65,
    attackDuration: 0.48,
    recoverDuration: 1.05,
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
