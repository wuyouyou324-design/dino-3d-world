import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AttackTokenPool,
  applyIncomingDamage,
  calculatePlayerDamage,
  calculateScore,
  checkVictoryCondition,
  evaluateDinoAI,
  getWeakSpotOffset,
  isWeakSpotHit,
  selectNextLockTarget,
} from './combatRules';

test('combo and heavy strikes scale player damage correctly', () => {
  const light1 = calculatePlayerDamage({ baseDamage: 20, comboStep: 0, isHeavy: false, isJavelin: false });
  const light3 = calculatePlayerDamage({ baseDamage: 20, comboStep: 2, isHeavy: false, isJavelin: false });
  const heavy = calculatePlayerDamage({ baseDamage: 20, comboStep: 0, isHeavy: true, isJavelin: false });

  assert.equal(light1.damage, 20);
  assert.equal(light1.crit, false);
  assert.equal(light3.damage, 31);
  assert.equal(light3.crit, true);
  assert.equal(heavy.damage, 35);
  assert.equal(heavy.crit, true);
});

test('dodge i-frames block incoming damage and HP never goes negative', () => {
  const dodged = applyIncomingDamage(100, 35, true, 0);
  assert.equal(dodged.blocked, true);
  assert.equal(dodged.nextHp, 100);

  const lethal = applyIncomingDamage(20, 45, false, 0);
  assert.equal(lethal.blocked, false);
  assert.equal(lethal.nextHp, 0);
  assert.equal(lethal.tookDamage, 20);
});

test('attack token pool enforces fair simultaneous attackers', () => {
  const pool = new AttackTokenPool(2);
  assert.equal(pool.tryAcquire(1), true);
  assert.equal(pool.tryAcquire(2), true);
  assert.equal(pool.tryAcquire(3), false);
  pool.release(1);
  assert.equal(pool.tryAcquire(3), true);
  assert.equal(pool.count(), 2);
});

test('dinosaur AI respects distinct species personalities', () => {
  // Brachiosaurus stays calm when not aggro even close by
  const brachCalm = evaluateDinoAI({
    species: 'brachiosaurus',
    state: 'graze',
    distToPlayer: 8,
    hpRatio: 1,
    aggro: false,
    hasToken: false,
    playerSprinting: false,
    stateTimer: 1,
  });
  assert.equal(brachCalm.nextState, 'graze');

  // Parasaurolophus flees when player sprints nearby
  const paraSpooked = evaluateDinoAI({
    species: 'parasaurolophus',
    state: 'graze',
    distToPlayer: 18,
    hpRatio: 1,
    aggro: false,
    hasToken: false,
    playerSprinting: true,
    stateTimer: 1,
  });
  assert.equal(paraSpooked.nextState, 'flee');

  // Velociraptor orbits to flank before pouncing
  const raptorFlank = evaluateDinoAI({
    species: 'velociraptor',
    state: 'chase',
    distToPlayer: 9,
    hpRatio: 1,
    aggro: true,
    hasToken: false,
    playerSprinting: false,
    stateTimer: 1,
  });
  assert.equal(raptorFlank.nextState, 'orbit');

  // T-Rex actively chases when close inside its reduced detect range, and telegraphs with token
  const trexChase = evaluateDinoAI({
    species: 'trex',
    state: 'patrol',
    distToPlayer: 14,
    hpRatio: 1,
    aggro: false,
    hasToken: false,
    playerSprinting: false,
    stateTimer: 2,
  });
  assert.equal(trexChase.nextState, 'chase');

  // T-Rex gives up chase if player moves far outside its leash range
  const trexDisengage = evaluateDinoAI({
    species: 'trex',
    state: 'chase',
    distToPlayer: 40,
    hpRatio: 1,
    aggro: true,
    hasToken: false,
    playerSprinting: false,
    stateTimer: 2,
  });
  assert.equal(trexDisengage.nextState, 'patrol');

  const trexTelegraph = evaluateDinoAI({
    species: 'trex',
    state: 'chase',
    distToPlayer: 5.5,
    hpRatio: 1,
    aggro: true,
    hasToken: true,
    playerSprinting: false,
    stateTimer: 1,
  });
  assert.equal(trexTelegraph.nextState, 'telegraph');
  assert.equal(trexTelegraph.attackKind, 'bite_lunge');
});

test('scoring and victory condition match apex count', () => {
  const score = calculateScore({ trex: 1, velociraptor: 2, triceratops: 1 });
  assert.equal(score, 800 + 360 + 260);
  assert.equal(checkVictoryCondition(1), false);
  assert.equal(checkVictoryCondition(0), true);
});

test('weak-spot hit detection matches species head/crest anchors', () => {
  const trexOff = getWeakSpotOffset('trex');
  // Facing +Z (yaw = 0), head sits at (0, 4.35, 2.9)
  assert.equal(isWeakSpotHit('trex', 0, 0, 0, 0, 0, trexOff.up, trexOff.forward), true);
  // Tail/hip miss should not trigger weak spot
  assert.equal(isWeakSpotHit('trex', 0, 0, 0, 0, 0, 1.8, -2.5), false);

  // Facing +X (yaw = Math.PI / 2), head rotates to (+forward, up, 0)
  const paraOff = getWeakSpotOffset('parasaurolophus');
  assert.equal(isWeakSpotHit('parasaurolophus', 10, 0, 5, Math.PI / 2, 10 + paraOff.forward, paraOff.up, 5), true);
});

test('weak-spot strikes apply 1.65x bonus and guarantee crit flag', () => {
  const normal = calculatePlayerDamage({ baseDamage: 20, comboStep: 0, isHeavy: false, isJavelin: false, isWeakSpot: false });
  const weak = calculatePlayerDamage({ baseDamage: 20, comboStep: 0, isHeavy: false, isJavelin: false, isWeakSpot: true });

  assert.equal(normal.damage, 20);
  assert.equal(normal.weakSpot, false);
  assert.equal(weak.damage, 33);
  assert.equal(weak.crit, true);
  assert.equal(weak.weakSpot, true);
});

test('lock-on target selector prioritizes nearby bosses and cycles deterministically', () => {
  const candidates = [
    { id: 1, x: 10, z: 0, isBoss: false, hostile: false },
    { id: 2, x: 18, z: 0, isBoss: true, hostile: true },
    { id: 3, x: 12, z: 0, isBoss: false, hostile: true },
    { id: 4, x: 75, z: 0, isBoss: true, hostile: true }, // out of default range
  ];

  // Scores: id2 = 18-14 = 4, id3 = 12-6 = 6, id1 = 10-0 = 10
  const first = selectNextLockTarget(candidates, null, 0, 0);
  assert.equal(first, 2);
  const second = selectNextLockTarget(candidates, first, 0, 0);
  assert.equal(second, 3);
  const third = selectNextLockTarget(candidates, second, 0, 0);
  assert.equal(third, 1);
  const wrapped = selectNextLockTarget(candidates, third, 0, 0);
  assert.equal(wrapped, 2);
});
