import * as THREE from 'three';
import { PLAYABLE_RADIUS, WATER_LEVEL, getRiverCenterZ } from './terrainMath';

interface WakeRing {
  active: boolean;
  mesh: THREE.Mesh;
  x: number;
  z: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  peakOpacity: number;
}

const WAKE_CAP = 32;
const POLLEN_COUNT = 220;
const MIST_COUNT = 16;

function makeSoftMistTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(220, 236, 248, 0.52)');
  grad.addColorStop(0.45, 'rgba(205, 224, 240, 0.24)');
  grad.addColorStop(1, 'rgba(205, 224, 240, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeWakeRippleTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  ctx.clearRect(0, 0, size, size);

  // Outer soft luminous ripple ring
  const drawRing = (r: number, width: number, alpha: number) => {
    const grad = ctx.createRadialGradient(c, c, Math.max(0, r - width), c, c, r + width);
    grad.addColorStop(0, `rgba(225, 244, 255, 0)`);
    grad.addColorStop(0.5, `rgba(235, 248, 255, ${alpha})`);
    grad.addColorStop(1, `rgba(225, 244, 255, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(c, c, r + width, 0, Math.PI * 2);
    ctx.fill();
  };
  drawRing(102, 14, 0.85);
  drawRing(68, 10, 0.52);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class AtmosphereEffectsSystem {
  public readonly group = new THREE.Group();
  private readonly wakeGeo: THREE.PlaneGeometry;
  private readonly wakeTex: THREE.CanvasTexture;
  private readonly wakes: WakeRing[] = [];
  private wakeCursor = 0;

  private readonly pollenGeo: THREE.BufferGeometry;
  private readonly pollenMat: THREE.ShaderMaterial;

  private readonly mistTex: THREE.CanvasTexture;
  private readonly mistGeo: THREE.PlaneGeometry;
  private readonly mistMeshes: Array<{
    mesh: THREE.Mesh;
    baseX: number;
    baseZ: number;
    baseY: number;
    speed: number;
    phase: number;
  }> = [];

  constructor() {
    // 1. Expanding dual-concentric river wake ripples (pooled, zero-GC)
    this.wakeGeo = new THREE.PlaneGeometry(2.2, 2.2);
    this.wakeGeo.rotateX(-Math.PI / 2);
    this.wakeTex = makeWakeRippleTexture();
    for (let i = 0; i < WAKE_CAP; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.wakeTex,
        color: 0xeef7fc,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.wakeGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.wakes.push({
        active: false,
        mesh,
        x: 0,
        z: 0,
        age: 0,
        maxAge: 1.4,
        startScale: 0.5,
        endScale: 3.0,
        peakOpacity: 0.55,
      });
    }

    // 2. Floating sunlit golden pollen / forest spore motes
    const positions = new Float32Array(POLLEN_COUNT * 3);
    const scales = new Float32Array(POLLEN_COUNT);
    const phases = new Float32Array(POLLEN_COUNT);

    let s = 42197;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    for (let i = 0; i < POLLEN_COUNT; i++) {
      const r = Math.pow(rand(), 0.72) * (PLAYABLE_RADIUS * 0.85);
      const a = rand() * Math.PI * 2;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = 0.6 + rand() * 8.5;
      positions[i * 3 + 2] = Math.sin(a) * r - 4;
      scales[i] = 0.65 + rand() * 1.15;
      phases[i] = rand() * Math.PI * 2;
    }

    this.pollenGeo = new THREE.BufferGeometry();
    this.pollenGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.pollenGeo.setAttribute('aScale', new THREE.BufferAttribute(scales, 1));
    this.pollenGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

    this.pollenMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: `
        attribute float aScale;
        attribute float aPhase;
        uniform float uTime;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float t = uTime * 0.45 + aPhase;
          p.x += sin(t * 0.9) * 1.45 + cos(t * 0.35) * 0.8;
          p.y += sin(t * 1.35) * 0.65;
          p.z += cos(t * 0.78) * 1.25;

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.0, -mv.z);
          gl_PointSize = clamp((54.0 * aScale) / dist, 2.2, 13.5);
          vAlpha = (0.48 + 0.35 * sin(t * 2.2)) * smoothstep(70.0, 12.0, dist);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float d = length(uv);
          if (d > 0.5) discard;
          float soft = pow(1.0 - d * 2.0, 1.8);
          vec3 col = mix(vec3(0.98, 0.88, 0.52), vec3(1.0, 0.97, 0.80), soft);
          gl_FragColor = vec4(col, soft * vAlpha * 0.82);
        }
      `,
    });

    const pollenPoints = new THREE.Points(this.pollenGeo, this.pollenMat);
    pollenPoints.frustumCulled = false;
    pollenPoints.renderOrder = 3;
    this.group.add(pollenPoints);

    // 3. Soft low valley mist wisps drifting gently over the meandering river & northern plateau
    this.mistTex = makeSoftMistTexture();
    this.mistGeo = new THREE.PlaneGeometry(24, 14);
    this.mistGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < MIST_COUNT; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.mistTex,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        color: 0xdcebf5,
      });
      const mesh = new THREE.Mesh(this.mistGeo, mat);
      const bx = (rand() - 0.5) * 145;
      const riverZ = getRiverCenterZ(bx);
      const bz = i < 10 ? riverZ + (rand() - 0.5) * 12 : -44 - rand() * 34;
      const by = i < 10 ? WATER_LEVEL + 0.55 + rand() * 0.95 : 2.8 + rand() * 4.5;
      const sc = i < 10 ? 0.85 + rand() * 0.85 : 1.35 + rand() * 1.1;
      mesh.position.set(bx, by, bz);
      mesh.scale.set(sc * 1.25, 1, sc);
      mesh.rotation.y = (rand() - 0.5) * 0.8;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.mistMeshes.push({
        mesh,
        baseX: bx,
        baseZ: bz,
        baseY: by,
        speed: 0.18 + rand() * 0.25,
        phase: rand() * Math.PI * 2,
      });
    }
  }

  public spawnWakeRing(
    x: number,
    z: number,
    startScale = 0.45,
    endScale = 2.6,
    duration = 1.45,
    peakOpacity = 0.55
  ): void {
    const slot = this.wakes[this.wakeCursor];
    this.wakeCursor = (this.wakeCursor + 1) % WAKE_CAP;
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.age = 0;
    slot.maxAge = duration;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.peakOpacity = peakOpacity;
    slot.mesh.position.set(x, WATER_LEVEL + 0.04, z);
    slot.mesh.scale.setScalar(startScale);
    slot.mesh.visible = true;
    (slot.mesh.material as THREE.MeshBasicMaterial).opacity = peakOpacity;
  }

  public update(dt: number, simTime: number): void {
    this.pollenMat.uniforms.uTime.value = simTime;

    for (const w of this.wakes) {
      if (!w.active) continue;
      w.age += dt;
      if (w.age >= w.maxAge) {
        w.active = false;
        w.mesh.visible = false;
        continue;
      }
      const t = w.age / w.maxAge;
      const easeOut = 1 - (1 - t) * (1 - t);
      const scale = THREE.MathUtils.lerp(w.startScale, w.endScale, easeOut);
      w.mesh.scale.setScalar(scale);
      const fade = Math.sin(Math.min(1, t * 4.5) * Math.PI * 0.5) * Math.pow(1 - t, 1.35);
      (w.mesh.material as THREE.MeshBasicMaterial).opacity = fade * w.peakOpacity;
    }

    for (const m of this.mistMeshes) {
      m.mesh.position.x = m.baseX + Math.sin(simTime * m.speed * 0.4 + m.phase) * 7.5;
      m.mesh.position.y = m.baseY + Math.sin(simTime * m.speed + m.phase) * 0.32;
      (m.mesh.material as THREE.MeshBasicMaterial).opacity =
        0.18 + 0.08 * Math.sin(simTime * 0.45 + m.phase);
    }
  }

  public reset(): void {
    for (const w of this.wakes) {
      w.active = false;
      w.mesh.visible = false;
    }
  }

  public dispose(): void {
    this.wakeGeo.dispose();
    this.wakeTex.dispose();
    for (const w of this.wakes) {
      (w.mesh.material as THREE.MeshBasicMaterial).dispose();
    }
    this.pollenGeo.dispose();
    this.pollenMat.dispose();
    this.mistGeo.dispose();
    this.mistTex.dispose();
    for (const m of this.mistMeshes) {
      (m.mesh.material as THREE.MeshBasicMaterial).dispose();
    }
  }
}
