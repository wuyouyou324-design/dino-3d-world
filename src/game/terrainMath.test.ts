import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAYABLE_RADIUS,
  clampToPlayableBounds,
  getBiomeWeights,
  getMudSoftness,
  getRiverCenterZ,
  getTerrainHeight,
  sampleFootprintKernel,
  worldToMudUV,
} from './terrainMath';

test('terrain heightfield is continuous and forms a natural caldera rim', () => {
  const centerH = getTerrainHeight(0, 16);
  const rimH = getTerrainHeight(PLAYABLE_RADIUS + 20, 0);
  assert.ok(Number.isFinite(centerH), 'center height must be finite');
  assert.ok(rimH > centerH + 10, `expected rim (${rimH}) to rise well above center (${centerH})`);

  // Adjacent samples should not jump abruptly
  const h1 = getTerrainHeight(10.0, 5.0);
  const h2 = getTerrainHeight(10.1, 5.0);
  assert.ok(Math.abs(h1 - h2) < 0.25, `terrain discontinuity detected: ${Math.abs(h1 - h2)}`);
});

test('riverbed is softer and muddier than high cliffs', () => {
  const rz = getRiverCenterZ(12);
  const mudRiver = getMudSoftness(12, rz);
  const mudRim = getMudSoftness(PLAYABLE_RADIUS + 18, 0);
  assert.ok(mudRiver > 0.7, `expected river mud softness > 0.7, got ${mudRiver}`);
  assert.ok(mudRiver > mudRim + 0.5, 'river mud must be much softer than rocky caldera rim');
});

test('biome weights always normalize to 1.0', () => {
  const samples = [
    [0, getRiverCenterZ(0)],
    [25, 25],
    [-40, -50],
    [PLAYABLE_RADIUS + 10, 0],
  ];
  for (const [x, z] of samples) {
    const w = getBiomeWeights(x, z);
    const sum = w.mud + w.grass + w.moss + w.rock;
    assert.ok(Math.abs(sum - 1) < 1e-5, `biome weights sum ${sum} != 1 at (${x}, ${z})`);
  }
});

test('footprint kernels produce deep centers and raised displaced rims', () => {
  const theropodCenter = sampleFootprintKernel(0, 0.3, 'theropod');
  const theropodRim = sampleFootprintKernel(0.95, 0.1, 'theropod');
  assert.ok(theropodCenter.depth > 0.7, 'theropod center toe must depress mud');
  assert.ok(theropodRim.rim >= 0, 'theropod rim must be non-negative');

  const sauropodCenter = sampleFootprintKernel(0, 0, 'sauropod');
  const sauropodRim = sampleFootprintKernel(1.02, 0, 'sauropod');
  assert.ok(sauropodCenter.depth > 0.9, 'sauropod footprint center must be deep');
  assert.ok(sauropodRim.rim > 0.5, 'sauropod footprint must push mud upward around rim');
});

test('worldToMudUV and clampToPlayableBounds keep values valid', () => {
  const uv = worldToMudUV(0, 0);
  assert.equal(uv.inBounds, true);
  assert.ok(Math.abs(uv.u - 0.5) < 1e-5);
  assert.ok(Math.abs(uv.v - 0.5) < 1e-5);

  const clamped = clampToPlayableBounds(PLAYABLE_RADIUS + 50, 0, 3);
  assert.equal(clamped.clamped, true);
  assert.ok(Math.hypot(clamped.x, clamped.z) <= PLAYABLE_RADIUS - 2.9);
});
