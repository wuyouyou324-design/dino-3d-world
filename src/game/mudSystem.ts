import * as THREE from 'three';
import {
  MUD_GRID_RES,
  MUD_GRID_WORLD_SIZE,
  getMudSoftness,
  sampleFootprintKernel,
  worldToMudUV,
} from './terrainMath';

export type FootprintKind = 'theropod' | 'sauropod' | 'quadruped' | 'hadrosaur' | 'boot';

/**
 * Maintains a real-time 256x256 RGBA DataTexture covering the central 180m x 180m valley.
 * R = depression depth (0..255)
 * G = displaced mud rim (0..255)
 * B = churned wetness sheen (0..255)
 * A = track freshness (0..255)
 */
export class MudDeformationSystem {
  public readonly texture: THREE.DataTexture;
  private readonly data: Uint8Array;
  private dirty = false;
  private relaxAccum = 0;

  constructor() {
    this.data = new Uint8Array(MUD_GRID_RES * MUD_GRID_RES * 4);
    this.texture = new THREE.DataTexture(
      this.data,
      MUD_GRID_RES,
      MUD_GRID_RES,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;

    // Seed a few believable ancient herd tracks leading across the riverbank clearing
    this.seedInitialTracks();
  }

  private seedInitialTracks(): void {
    // Sauropod craters curving right across the sunlit foreground riverbank mudflat
    for (let i = 0; i < 6; i++) {
      const side = i % 2 === 0 ? -1.4 : 1.4;
      const x = -12 + i * 3.6 + side * 0.3;
      const z = 8.5 + Math.sin(i * 0.55) * 1.9 + side * 0.7;
      this.stampFootprint(x, z, 1.35, 1.45, 1.0, 'sauropod');
    }
    // Iconic massive 3-toed T-Rex prints cutting right across the center clearing in front of the hunter!
    for (let i = 0; i < 5; i++) {
      const side = i % 2 === 0 ? -0.95 : 0.95;
      this.stampFootprint(side + i * 0.9 - 1.8, 12.2 - i * 2.1, -0.35, 1.35, 1.0, 'theropod');
    }
  }

  /** Stamp an oriented footprint depression into the dynamic mud heightmap */
  stampFootprint(
    worldX: number,
    worldZ: number,
    yaw: number,
    worldRadius: number,
    strength: number,
    kind: FootprintKind
  ): number {
    const softness = getMudSoftness(worldX, worldZ);
    if (softness < 0.08) return 0;

    const uv = worldToMudUV(worldX, worldZ);
    if (!uv.inBounds) return 0;

    const cx = uv.u * MUD_GRID_RES;
    const cz = uv.v * MUD_GRID_RES;
    const texelsPerMeter = MUD_GRID_RES / MUD_GRID_WORLD_SIZE;
    const rTexels = Math.max(1.8, worldRadius * texelsPerMeter * 1.45);
    const minX = Math.max(0, Math.floor(cx - rTexels));
    const maxX = Math.min(MUD_GRID_RES - 1, Math.ceil(cx + rTexels));
    const minZ = Math.max(0, Math.floor(cz - rTexels));
    const maxZ = Math.min(MUD_GRID_RES - 1, Math.ceil(cz + rTexels));

    const cosY = Math.cos(-yaw);
    const sinY = Math.sin(-yaw);
    const effective = Math.min(1, softness * strength * 1.15);

    for (let tz = minZ; tz <= maxZ; tz++) {
      const wz = (tz + 0.5) / texelsPerMeter - MUD_GRID_WORLD_SIZE * 0.5;
      const dz = wz - worldZ;
      for (let tx = minX; tx <= maxX; tx++) {
        const wx = (tx + 0.5) / texelsPerMeter - MUD_GRID_WORLD_SIZE * 0.5;
        const dx = wx - worldX;

        // Rotate into footprint local space (+Z forward)
        const lx = (dx * cosY - dz * sinY) / worldRadius;
        const lz = (dx * sinY + dz * cosY) / worldRadius;

        const k = sampleFootprintKernel(lx, lz, kind);
        if (k.depth <= 0.01 && k.rim <= 0.01) continue;

        const idx = (tz * MUD_GRID_RES + tx) * 4;
        const targetDepth = Math.min(255, Math.round(k.depth * effective * 255));
        const targetRim = Math.min(255, Math.round(k.rim * effective * 255));
        const targetWet = Math.min(255, Math.round((k.depth * 0.95 + k.rim * 0.45) * (0.45 + 0.55 * softness) * 255));

        if (targetDepth > this.data[idx]) {
          this.data[idx] = targetDepth;
        }
        // Keep raised mud rim strong where depth isn't stomped flat
        const newRim = Math.max(this.data[idx + 1], targetRim);
        this.data[idx + 1] = Math.max(0, Math.min(255, newRim - Math.floor(targetDepth * 0.25)));
        if (targetWet > this.data[idx + 2]) {
          this.data[idx + 2] = targetWet;
        }
        this.data[idx + 3] = Math.max(this.data[idx + 3], Math.round(Math.max(k.depth, k.rim) * 255));
        this.dirty = true;
      }
    }

    return effective;
  }

  /** Sample current mud depression depth directly under a world point (for sinking actor feet) */
  getDepressionAt(worldX: number, worldZ: number): number {
    const uv = worldToMudUV(worldX, worldZ);
    if (!uv.inBounds) return 0;
    const tx = Math.min(MUD_GRID_RES - 1, Math.max(0, Math.floor(uv.u * MUD_GRID_RES)));
    const tz = Math.min(MUD_GRID_RES - 1, Math.max(0, Math.floor(uv.v * MUD_GRID_RES)));
    const idx = (tz * MUD_GRID_RES + tx) * 4;
    return this.data[idx] / 255;
  }

  /** Very slow natural settling for old tracks so the world stays lively without wiping footprints */
  update(dt: number): void {
    this.relaxAccum += dt;
    if (this.relaxAccum > 3.5) {
      this.relaxAccum = 0;
      let changed = false;
      for (let i = 0; i < this.data.length; i += 4) {
        if (this.data[i] > 0) {
          this.data[i] = Math.max(0, this.data[i] - 1);
          changed = true;
        }
        if (this.data[i + 1] > 0) {
          this.data[i + 1] = Math.max(0, this.data[i + 1] - 1);
          changed = true;
        }
        if (this.data[i + 2] > 0) {
          this.data[i + 2] = Math.max(0, this.data[i + 2] - 2);
          changed = true;
        }
      }
      if (changed) this.dirty = true;
    }

    if (this.dirty) {
      this.texture.needsUpdate = true;
      this.dirty = false;
    }
  }

  reset(): void {
    this.data.fill(0);
    this.seedInitialTracks();
    this.dirty = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
