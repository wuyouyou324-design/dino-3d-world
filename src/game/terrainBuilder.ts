import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import {
  MUD_GRID_RES,
  MUD_GRID_WORLD_SIZE,
  WATER_LEVEL,
  WORLD_HALF_SIZE,
  getBiomeWeights,
  getTerrainHeight,
} from './terrainMath';
import type { MudDeformationSystem } from './mudSystem';

export interface WorldTerrainHandles {
  group: THREE.Group;
  waterMaterial: THREE.ShaderMaterial;
  sky: Sky;
  sunDirection: THREE.Vector3;
  dispose: () => void;
}

/** Shared world-space non-repeating PBR terrain shader with real-time dynamic mud footprint displacement */
function createTerrainMaterial(mudSystem: MudDeformationSystem): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.02,
    vertexColors: true,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMudMap = { value: mudSystem.texture };
    shader.uniforms.uMudWorldSize = { value: MUD_GRID_WORLD_SIZE };
    shader.uniforms.uMudTexel = { value: 1.0 / MUD_GRID_RES };
    shader.uniforms.uWaterLevel = { value: WATER_LEVEL };

    // Vertex shader: pass world position & displace vertices downward into dinosaur mud prints!
    shader.vertexShader =
      `
      uniform sampler2D uMudMap;
      uniform float uMudWorldSize;
      varying vec3 vWorldPos;
      varying vec4 vMudData;
      varying float vBiomeMud;
      ` + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      vec4 wpTemp = modelMatrix * vec4(transformed, 1.0);
      vec2 mudUv = (wpTemp.xz + uMudWorldSize * 0.5) / uMudWorldSize;
      float inMudBounds = step(0.01, mudUv.x) * step(mudUv.x, 0.99) * step(0.01, mudUv.y) * step(mudUv.y, 0.99);
      vec4 mudSample = texture2D(uMudMap, clamp(mudUv, 0.0, 1.0)) * inMudBounds;
      vMudData = mudSample;
      // Physical vertex depression up to 0.36m deep + raised rim up to 0.14m high
      float mudDisp = -mudSample.r * 0.36 + mudSample.g * 0.14;
      transformed.y += mudDisp;
      vec4 wpFinal = modelMatrix * vec4(transformed, 1.0);
      vWorldPos = wpFinal.xyz;
      #ifdef USE_COLOR
        vBiomeMud = vColor.r;
      #else
        vBiomeMud = 0.0;
      #endif
      `
    );

    // Fragment shader: multi-scale rotated world-space fBM (ZERO repeating ground texture!)
    // + finite-difference normal perturbation for crisp shadowed mud footprints
    shader.fragmentShader =
      `
      uniform sampler2D uMudMap;
      uniform float uMudWorldSize;
      uniform float uMudTexel;
      uniform float uWaterLevel;
      varying vec3 vWorldPos;
      varying vec4 vMudData;
      varying float vBiomeMud;

      float tHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float tNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(tHash(i + vec2(0.0, 0.0)), tHash(i + vec2(1.0, 0.0)), u.x),
          mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float tFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * tNoise(p);
          p = rot * p * 2.05 + vec2(13.7, 7.9);
          a *= 0.5;
        }
        return v;
      }
      ` + shader.fragmentShader;

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `
      // Multi-scale non-repeating natural ground coloration driven by world coordinates
      vec2 wp = vWorldPos.xz;
      float macroN = tFbm(wp * 0.042);
      float midN = tFbm(wp * 0.24 + vec2(21.4, -9.2));
      float microN = tNoise(wp * 1.9 + vec2(-5.7, 14.3));
      float pebbleN = tNoise(wp * 5.2 + midN * 1.4);

      // Biome weights baked into vertex color (r=mud, g=grass, b=moss; rock = remainder)
      float wMud = clamp(vColor.r, 0.0, 1.0);
      float wGrass = clamp(vColor.g, 0.0, 1.0);
      float wMoss = clamp(vColor.b, 0.0, 1.0);
      float wRock = clamp(1.0 - wMud - wGrass - wMoss, 0.0, 1.0);

      // Rich organic prehistoric palettes in LINEAR color space (avoids washed-out pale look!)
      vec3 grassCol = mix(vec3(0.032, 0.068, 0.014), vec3(0.072, 0.105, 0.022), macroN);
      grassCol = mix(grassCol, vec3(0.018, 0.045, 0.010), midN * 0.55);

      vec3 mossCol = mix(vec3(0.018, 0.042, 0.010), vec3(0.044, 0.068, 0.016), midN);
      mossCol *= 0.80 + microN * 0.36;

      vec3 mudCol = mix(vec3(0.042, 0.024, 0.012), vec3(0.078, 0.046, 0.024), midN * 0.72 + macroN * 0.28);
      mudCol *= 0.78 + pebbleN * 0.42;

      // Stratified volcanic cliff rock
      float strata = sin(vWorldPos.y * 2.4 + macroN * 4.5) * 0.5 + 0.5;
      vec3 rockCol = mix(vec3(0.038, 0.036, 0.032), vec3(0.105, 0.088, 0.068), strata * 0.65 + midN * 0.35);
      rockCol *= 0.78 + microN * 0.38;

      vec3 baseCol = (mudCol * wMud + grassCol * wGrass + mossCol * wMoss + rockCol * wRock);

      // Wet shoreline darkening right above river water
      float shoreWet = 1.0 - smoothstep(uWaterLevel - 0.1, uWaterLevel + 1.35, vWorldPos.y);
      baseCol *= mix(1.0, 0.42, shoreWet * 0.88);

      // Dinosaur footprint darkening: sunken floor is deep wet churned earth, rim catches slight warm mud edge
      float fpDepth = vMudData.r;
      float fpRim = vMudData.g;
      vec3 sunkenMud = vec3(0.010, 0.006, 0.003);
      vec3 rimMud = vec3(0.095, 0.056, 0.028);
      baseCol = mix(baseCol, rimMud, clamp(fpRim * 0.85, 0.0, 0.75));
      baseCol = mix(baseCol, sunkenMud, clamp(fpDepth * 0.94, 0.0, 0.92));

      // Subtle warm sunlight mottling across valley floor
      baseCol *= 0.86 + microN * 0.24;

      diffuseColor.rgb = baseCol;
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `
      #include <roughnessmap_fragment>
      float shoreW = 1.0 - smoothstep(uWaterLevel - 0.1, uWaterLevel + 1.1, vWorldPos.y);
      float wetFactor = max(shoreW * 0.85, max(vMudData.b * 0.9, vBiomeMud * 0.45));
      // Wet mud and flooded footprints glint realistically under the golden sun!
      roughnessFactor = mix(0.94, 0.24, clamp(wetFactor, 0.0, 1.0));
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `
      #include <normal_fragment_maps>
      vec2 fMudUv = (vWorldPos.xz + uMudWorldSize * 0.5) / uMudWorldSize;
      if (fMudUv.x > 0.01 && fMudUv.x < 0.99 && fMudUv.y > 0.01 && fMudUv.y < 0.99) {
        vec4 sL = texture2D(uMudMap, fMudUv - vec2(uMudTexel, 0.0));
        vec4 sR = texture2D(uMudMap, fMudUv + vec2(uMudTexel, 0.0));
        vec4 sD = texture2D(uMudMap, fMudUv - vec2(0.0, uMudTexel));
        vec4 sU = texture2D(uMudMap, fMudUv + vec2(0.0, uMudTexel));
        float hL = -sL.r * 1.65 + sL.g * 0.72;
        float hR = -sR.r * 1.65 + sR.g * 0.72;
        float hD = -sD.r * 1.65 + sD.g * 0.72;
        float hU = -sU.r * 1.65 + sU.g * 0.72;
        vec3 mudN = normalize(vec3((hL - hR) * 2.4, 1.0, (hD - hU) * 2.4));
        vec3 mudViewN = normalize(mat3(viewMatrix) * mudN);
        float blendAmt = clamp((vMudData.r + vMudData.g) * 1.6, 0.0, 0.85);
        normal = normalize(mix(normal, mudViewN, blendAmt));
      }
      `
    );
  };

  mat.customProgramCacheKey = () => 'primal-terrain-mud-v1';
  return mat;
}

function buildTerrainPatch(
  size: number,
  segments: number,
  skipInnerHalf?: number
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = getTerrainHeight(x, z);
    pos.setY(i, y);

    const w = getBiomeWeights(x, z);
    colors[i * 3] = w.mud;
    colors[i * 3 + 1] = w.grass;
    colors[i * 3 + 2] = w.moss;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  // If this is the outer skirt ring, remove quads completely inside the high-res center patch
  if (skipInnerHalf && geo.index) {
    const oldIdx = geo.index.array;
    const kept: number[] = [];
    const inner = skipInnerHalf - 1.5;
    for (let i = 0; i < oldIdx.length; i += 3) {
      const a = oldIdx[i];
      const b = oldIdx[i + 1];
      const c = oldIdx[i + 2];
      const ax = pos.getX(a), az = pos.getZ(a);
      const bx = pos.getX(b), bz = pos.getZ(b);
      const cx = pos.getX(c), cz = pos.getZ(c);
      const allInside =
        Math.abs(ax) < inner && Math.abs(az) < inner &&
        Math.abs(bx) < inner && Math.abs(bz) < inner &&
        Math.abs(cx) < inner && Math.abs(cz) < inner;
      if (!allInside) {
        kept.push(a, b, c);
      }
    }
    geo.setIndex(kept);
  }

  geo.computeVertexNormals();
  return geo;
}

function createRiverWater(sunDirection: THREE.Vector3): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
  const geo = new THREE.PlaneGeometry(WORLD_HALF_SIZE * 1.9, WORLD_HALF_SIZE * 1.9, 1, 1);
  geo.rotateX(-Math.PI / 2);

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDirection.clone().normalize() },
      uFogColor: { value: new THREE.Color('#c7d5c6') },
      uFogDensity: { value: 0.0068 },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;

      float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float wNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x),
          mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec2 p = vWorldPos.xz;
        float r1 = wNoise(p * 0.42 + vec2(uTime * 0.38, uTime * 0.14));
        float r2 = wNoise(p * 0.95 + vec2(-uTime * 0.25, uTime * 0.32));
        float ripple = (r1 + r2) * 0.5;

        vec3 n = normalize(vec3((r1 - 0.5) * 0.18, 1.0, (r2 - 0.5) * 0.18));
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(0.0, dot(viewDir, n)), 3.2);

        vec3 halfVec = normalize(uSunDir + viewDir);
        float spec = pow(max(0.0, dot(n, halfVec)), 84.0) * 0.9;

        vec3 deepCol = vec3(0.08, 0.18, 0.16);
        vec3 skyRefl = vec3(0.68, 0.78, 0.74);
        vec3 col = mix(deepCol, skyRefl, fresnel * 0.72 + ripple * 0.12) + vec3(1.0, 0.88, 0.65) * spec;

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = mix(0.66, 0.88, fresnel);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = WATER_LEVEL;
  mesh.renderOrder = 1;
  return { mesh, material };
}

export function buildPrehistoricTerrain(mudSystem: MudDeformationSystem): WorldTerrainHandles {
  const group = new THREE.Group();
  const terrainMat = createTerrainMaterial(mudSystem);

  // High-resolution inner valley mesh (0.9m vertex spacing for crisp real-time mud footprint depressions)
  const innerSize = 150;
  const innerGeo = buildTerrainPatch(innerSize, 160);
  const innerMesh = new THREE.Mesh(innerGeo, terrainMat);
  innerMesh.receiveShadow = true;
  innerMesh.name = 'valley-terrain-inner';
  group.add(innerMesh);

  // Outer continuous caldera skirt mesh reaching the fog horizon
  const outerGeo = buildTerrainPatch(WORLD_HALF_SIZE * 2.2, 110, innerSize * 0.5);
  const outerMesh = new THREE.Mesh(outerGeo, terrainMat);
  outerMesh.receiveShadow = true;
  outerMesh.position.y = -0.06; // subtle offset avoids coplanar z-fighting on seam
  outerMesh.name = 'valley-terrain-outer';
  group.add(outerMesh);

  // Atmospheric golden-hour sky dome
  const sky = new Sky();
  sky.scale.setScalar(500);
  const skyUniforms = sky.material.uniforms;
  skyUniforms['rayleigh'].value = 1.85;
  skyUniforms['mieCoefficient'].value = 0.0085;
  skyUniforms['mieDirectionalG'].value = 0.82;

  const sunDirection = new THREE.Vector3();
  const phi = THREE.MathUtils.degToRad(90 - 20); // warm golden afternoon elevation
  const theta = THREE.MathUtils.degToRad(138);
  sunDirection.setFromSphericalCoords(1, phi, theta);
  skyUniforms['sunPosition'].value.copy(sunDirection);
  group.add(sky);

  // Reflective prehistoric river cutting through the mudflat valley
  const { mesh: waterMesh, material: waterMaterial } = createRiverWater(sunDirection);
  group.add(waterMesh);

  return {
    group,
    waterMaterial,
    sky,
    sunDirection,
    dispose: () => {
      innerGeo.dispose();
      outerGeo.dispose();
      terrainMat.dispose();
      waterMesh.geometry.dispose();
      waterMaterial.dispose();
      sky.geometry.dispose();
      sky.material.dispose();
    },
  };
}
