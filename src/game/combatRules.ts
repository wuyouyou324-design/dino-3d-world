import { SPECIES_SPECS, type AttackKind, type DinoAIState, type DinoSpecies } from './types';

export interface PlayerCombatInput {
  baseDamage: number;
  comboStep: number; // 0, 1, 2
  isHeavy: boolean;
  isJavelin: boolean;
  isWeakSpot?: boolean;
}

export interface WeakSpotOffset {
  forward: number;
  up: number;
  radius: number;
  labelZh: string;
}

/** Head / crest / throat anatomical weak-spot anchor in dinosaur local space (+Z forward, +Y up) */
export function getWeakSpotOffset(species: DinoSpecies): WeakSpotOffset {
  switch (species) {
    case 'trex':
      return { forward: 2.9, up: 4.35, radius: 1.55, labelZh: '頭部' };
    case 'brachiosaurus':
      return { forward: 3.15, up: 10.6, radius: 1.9, labelZh: '頭頸' };
    case 'triceratops':
      return { forward: 1.9, up: 1.95, radius: 1.25, labelZh: '頸側' };
    case 'parasaurolophus':
      return { forward: 1.45, up: 2.65, radius: 1.05, labelZh: '頭冠' };
    case 'velociraptor':
      return { forward: 1.25, up: 1.45, radius: 0.95, labelZh: '頭部' };
  }
}

export function isWeakSpotHit(
  species: DinoSpecies,
  dinoX: number,
  dinoY: number,
  dinoZ: number,
  dinoYaw: number,
  hitX: number,
  hitY: number,
  hitZ: number,
  extraRadius = 0.45
): boolean {
  const off = getWeakSpotOffset(species);
  const wx = dinoX + Math.sin(dinoYaw) * off.forward;
  const wy = dinoY + off.up;
  const wz = dinoZ + Math.cos(dinoYaw) * off.forward;
  const dist = Math.hypot(hitX - wx, hitY - wy, hitZ - wz);
  return dist <= off.radius + extraRadius;
}

export function calculatePlayerDamage(input: PlayerCombatInput): {
  damage: number;
  crit: boolean;
  weakSpot: boolean;
} {
  const comboMult = input.comboStep === 2 ? 1.55 : input.comboStep === 1 ? 1.2 : 1.0;
  const heavyMult = input.isHeavy ? 1.75 : 1.0;
  const javelinMult = input.isJavelin ? 1.45 : 1.0;
  const weakSpot = Boolean(input.isWeakSpot);
  const weakMult = weakSpot ? 1.65 : 1.0;
  const raw = input.baseDamage * comboMult * heavyMult * javelinMult * weakMult;
  const damage = Math.round(raw);
  const crit = weakSpot || input.isHeavy || input.comboStep === 2 || input.isJavelin;
  return { damage, crit, weakSpot };
}

export interface LockCandidate {
  id: number;
  x: number;
  z: number;
  isBoss: boolean;
  hostile: boolean;
}

/** Deterministic target cycling prioritizing nearby bosses & hostile predators within lock range */
export function selectNextLockTarget(
  candidates: LockCandidate[],
  currentTargetId: number | null,
  playerX: number,
  playerZ: number,
  maxRange = 46
): number | null {
  const eligible = candidates
    .map((c) => ({ ...c, dist: Math.hypot(c.x - playerX, c.z - playerZ) }))
    .filter((c) => c.dist <= maxRange)
    .sort((a, b) => {
      const aScore = a.dist - (a.isBoss ? 14 : a.hostile ? 6 : 0);
      const bScore = b.dist - (b.isBoss ? 14 : b.hostile ? 6 : 0);
      return aScore - bScore;
    });

  if (eligible.length === 0) return null;
  if (currentTargetId === null) return eligible[0].id;
  const curIdx = eligible.findIndex((c) => c.id === currentTargetId);
  if (curIdx === -1) return eligible[0].id;
  return eligible[(curIdx + 1) % eligible.length].id;
}

export function applyIncomingDamage(
  currentHp: number,
  rawDamage: number,
  isDodging: boolean,
  invulnTimer: number
): { nextHp: number; tookDamage: number; blocked: boolean } {
  if (isDodging || invulnTimer > 0) {
    return { nextHp: currentHp, tookDamage: 0, blocked: true };
  }
  const dmg = Math.max(0, Math.round(rawDamage));
  const nextHp = Math.max(0, currentHp - dmg);
  return { nextHp, tookDamage: Math.min(currentHp, dmg), blocked: false };
}

export function calculateScore(huntedBySpecies: Partial<Record<DinoSpecies, number>>): number {
  let total = 0;
  for (const [species, count] of Object.entries(huntedBySpecies)) {
    if (!count) continue;
    const spec = SPECIES_SPECS[species as DinoSpecies];
    if (spec) {
      total += spec.scoreValue * count;
    }
  }
  return total;
}

/** Fair attack token pool so packs coordinate instead of piling on instantaneously */
export class AttackTokenPool {
  private holders = new Set<number>();
  constructor(public readonly maxTokens = 2) {}

  tryAcquire(id: number): boolean {
    if (this.holders.has(id)) return true;
    if (this.holders.size >= this.maxTokens) return false;
    this.holders.add(id);
    return true;
  }

  release(id: number): void {
    this.holders.delete(id);
  }

  has(id: number): boolean {
    return this.holders.has(id);
  }

  count(): number {
    return this.holders.size;
  }

  clear(): void {
    this.holders.clear();
  }
}

export interface AIDecisionInput {
  species: DinoSpecies;
  state: DinoAIState;
  distToPlayer: number;
  hpRatio: number;
  aggro: boolean;
  hasToken: boolean;
  playerSprinting: boolean;
  stateTimer: number;
}

export interface AIDecisionOutput {
  nextState: DinoAIState;
  attackKind: AttackKind;
  releaseToken: boolean;
}

/** Deterministic personality-driven state transitions for all 5 dinosaur species */
export function evaluateDinoAI(input: AIDecisionInput): AIDecisionOutput {
  const spec = SPECIES_SPECS[input.species];
  const { species, state, distToPlayer, aggro, hasToken, playerSprinting, stateTimer } = input;

  if (state === 'ko') {
    return { nextState: 'ko', attackKind: 'none', releaseToken: true };
  }

  // If currently in committed attack phases, let them finish cleanly
  if (state === 'telegraph') {
    if (stateTimer >= spec.telegraphDuration) {
      const kind: AttackKind =
        species === 'trex'
          ? distToPlayer < 4.5
            ? 'seismic_stomp'
            : 'bite_lunge'
          : species === 'triceratops'
            ? 'horn_charge'
            : species === 'velociraptor'
              ? 'pounce'
              : 'tail_sweep';
      return { nextState: 'attack', attackKind: kind, releaseToken: false };
    }
    return { nextState: 'telegraph', attackKind: 'none', releaseToken: false };
  }

  if (state === 'attack') {
    if (stateTimer >= spec.attackDuration) {
      return { nextState: 'recover', attackKind: 'none', releaseToken: true };
    }
    return { nextState: 'attack', attackKind: 'none', releaseToken: false };
  }

  if (state === 'recover') {
    if (stateTimer >= spec.recoverDuration) {
      if (species === 'parasaurolophus') {
        return { nextState: 'flee', attackKind: 'none', releaseToken: true };
      }
      if (species === 'velociraptor') {
        return { nextState: 'orbit', attackKind: 'none', releaseToken: true };
      }
      if (aggro && distToPlayer <= spec.detectRange * 1.45) {
        return { nextState: 'chase', attackKind: 'none', releaseToken: true };
      }
      if (distToPlayer < spec.detectRange) {
        return { nextState: 'chase', attackKind: 'none', releaseToken: true };
      }
      return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
    }
    return { nextState: 'recover', attackKind: 'none', releaseToken: true };
  }

  // Species-specific personality behaviors
  if (species === 'brachiosaurus') {
    // Gentle giant: ignores player unless attacked; if provoked, slowly turns and stomps
    if (!aggro) {
      if (state === 'graze' && stateTimer > 7.5) {
        return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
      }
      if (state === 'patrol' && stateTimer > 9.0) {
        return { nextState: 'graze', attackKind: 'none', releaseToken: true };
      }
      return { nextState: state === 'idle' ? 'graze' : state, attackKind: 'none', releaseToken: true };
    }
    if (distToPlayer <= spec.attackRange) {
      return { nextState: 'telegraph', attackKind: 'seismic_stomp', releaseToken: false };
    }
    if (distToPlayer > 28) {
      return { nextState: 'graze', attackKind: 'none', releaseToken: true };
    }
    return { nextState: 'chase', attackKind: 'none', releaseToken: true };
  }

  if (species === 'parasaurolophus') {
    // Skittish agile herd runner: spooks easily when player approaches or sprints nearby
    const spookDist = playerSprinting ? spec.detectRange * 1.25 : spec.detectRange * 0.72;
    if (aggro || distToPlayer < spookDist) {
      return { nextState: 'flee', attackKind: 'none', releaseToken: true };
    }
    if (state === 'flee' && distToPlayer > spec.detectRange * 1.65) {
      return { nextState: 'graze', attackKind: 'none', releaseToken: true };
    }
    if (state === 'graze' && stateTimer > 5.0) {
      return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
    }
    if (state === 'patrol' && stateTimer > 7.0) {
      return { nextState: 'graze', attackKind: 'none', releaseToken: true };
    }
    return { nextState: state === 'idle' ? 'graze' : state, attackKind: 'none', releaseToken: true };
  }

  if (species === 'triceratops') {
    // Territorial defender: alerts at close range, loses interest easily if you step back
    const alertDist = spec.detectRange;
    if (!aggro && distToPlayer > alertDist) {
      if (state === 'graze' && stateTimer > 6.5) return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
      if (state === 'patrol' && stateTimer > 8.5) return { nextState: 'graze', attackKind: 'none', releaseToken: true };
      return { nextState: state === 'idle' ? 'graze' : state, attackKind: 'none', releaseToken: true };
    }
    if (aggro && distToPlayer > spec.detectRange * 1.65) {
      return { nextState: 'graze', attackKind: 'none', releaseToken: true };
    }
    if (!aggro && distToPlayer > 8.5) {
      return { nextState: 'alert', attackKind: 'none', releaseToken: true };
    }
    if (distToPlayer <= spec.attackRange && hasToken && stateTimer > 0.6) {
      return { nextState: 'telegraph', attackKind: 'horn_charge', releaseToken: false };
    }
    return { nextState: 'chase', attackKind: 'none', releaseToken: true };
  }

  if (species === 'velociraptor') {
    // Clumsier scout: circles hesitantly before leaping and gives up easily at range
    if (!aggro && distToPlayer > spec.detectRange) {
      if (state === 'patrol' && stateTimer > 7.5) return { nextState: 'stalk', attackKind: 'none', releaseToken: true };
      return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
    }
    if (aggro && distToPlayer > spec.detectRange * 1.7) {
      return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
    }
    if (distToPlayer > 12.5) {
      return { nextState: 'chase', attackKind: 'none', releaseToken: true };
    }
    if (distToPlayer <= spec.attackRange && hasToken && stateTimer > 1.8) {
      return { nextState: 'telegraph', attackKind: 'pounce', releaseToken: false };
    }
    return { nextState: 'orbit', attackKind: 'none', releaseToken: true };
  }

  // Apex T-Rex: big, slower to notice and gives up chase if player retreats far away
  if (!aggro && distToPlayer > spec.detectRange) {
    return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
  }
  if (aggro && distToPlayer > spec.detectRange * 1.85) {
    return { nextState: 'patrol', attackKind: 'none', releaseToken: true };
  }
  if (distToPlayer <= spec.attackRange && hasToken && stateTimer > 0.45) {
    const kind: AttackKind = distToPlayer < 4.5 ? 'seismic_stomp' : 'bite_lunge';
    return { nextState: 'telegraph', attackKind: kind, releaseToken: false };
  }
  return { nextState: 'chase', attackKind: 'none', releaseToken: true };
}

export function checkVictoryCondition(apexRemaining: number): boolean {
  return apexRemaining <= 0;
}
