import * as THREE from 'three';
import {
  MUD_GRID_RES,
  MUD_GRID_WORLD_SIZE,
  WATER_LEVEL,
  WORLD_HALF_SIZE,
  getBiomeWeights,
  getTerrainHeight,
} from './terrainMath';
import type { MudDeformationSystem } from './mudSystem';

/** Shared luminous sunlit prehistoric afternoon sky/fog constants */
export const SKY_HORIZON_HEX = '#a9cde8';
export const SKY_ZENITH_HEX = '#1f5cb8';
export const FOG_DENSITY = 0.0036;

export interface WorldTerrainHandles {
  group: THREE.Group;
  waterMaterial: THREE.ShaderMaterial;
  skyMaterial: THREE.ShaderMaterial;
  sunDirection: THREE.Vector3;
  updateWaterReflection: (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera
  ) => void;
  dispose: () => void;
}

function makeSolidFallback(r: number, g: number, b: number, isColor = true): THREE.DataTexture {
  const data = new Uint8Array([r, g, b, 255]);
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function loadSeamlessTexture(
  url: string,
  loader: THREE.TextureLoader,
  isColor: boolean,
  onReady?: () => void
): THREE.Texture {
  const tex = loader.load(
    url,
    () => {
      tex.needsUpdate = true;
      onReady?.();
    },
    undefined,
    (err) => {
      console.warn(`[Terrain] Failed to load Blender texture ${url}:`, err);
    }
  );
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Generates an outdoor procedural environment map (blue sky zenith, sunlit golden
 * horizon lobe, olive-brown ground hemisphere) so wet mud, eyes, water edges, and
 * stone reflect real daylight sky instead of an indoor studio box.
 */
export function createOutdoorEnvironmentTexture(
  renderer: THREE.WebGLRenderer,
  sunDirection: THREE.Vector3
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  const geo = new THREE.SphereGeometry(20, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: sunDirection.clone().normalize() },
      uZenith: { value: new THREE.Color('#2d6ec2') },
      uMidSky: { value: new THREE.Color('#6ca8de') },
      uHorizon: { value: new THREE.Color('#d8e6f0') },
      uGround: { value: new THREE.Color('#3b3a24') },
      uGroundDeep: { value: new THREE.Color('#1e1f14') },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uGroundDeep;
      varying vec3 vDir;

      void main() {
        vec3 d = normalize(vDir);
        float y = d.y;
        vec3 col;
        if (y >= 0.0) {
          float t1 = smoothstep(0.0, 0.28, y);
          float t2 = smoothstep(0.22, 0.92, y);
          col = mix(uHorizon, uMidSky, t1);
          col = mix(col, uZenith, t2);
        } else {
          float tg = smoothstep(0.0, -0.55, y);
          col = mix(uGround * 1.15, uGroundDeep, tg);
        }
        float sunDot = max(0.0, dot(d, uSunDir));
        col += vec3(1.0, 0.88, 0.65) * (pow(sunDot, 12.0) * 0.45 + pow(sunDot, 120.0) * 2.2);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const dome = new THREE.Mesh(geo, mat);
  envScene.add(dome);
  const envRT = pmrem.fromScene(envScene, 0.035);
  geo.dispose();
  mat.dispose();
  pmrem.dispose();
  return envRT.texture;
}

/** Atmospheric sky dome with smooth Rayleigh-like gradient, solar halo, and drifting layered cumulus clouds */
function createSkyDome(sunDirection: THREE.Vector3): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
  const geo = new THREE.SphereGeometry(480, 48, 28);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDirection.clone().normalize() },
      uHorizonColor: { value: new THREE.Color(SKY_HORIZON_HEX) },
      uMidSkyColor: { value: new THREE.Color('#4d92d9') },
      uZenithColor: { value: new THREE.Color(SKY_ZENITH_HEX) },
      uSunWarmColor: { value: new THREE.Color('#ffe2ab') },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uHorizonColor;
      uniform vec3 uMidSkyColor;
      uniform vec3 uZenithColor;
      uniform vec3 uSunWarmColor;
      varying vec3 vWorldDir;

      float sHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float sNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(sHash(i), sHash(i + vec2(1.0, 0.0)), u.x),
          mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float sFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 5; i++) {
          v += a * sNoise(p);
          p = rot * p * 2.04 + vec2(11.3, 6.7);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float elev = max(0.0, dir.y);
        float sunAmt = max(0.0, dot(dir, uSunDir));

        float midMix = smoothstep(0.0, 0.24, elev);
        float topMix = smoothstep(0.18, 0.86, elev);
        vec3 sky = mix(uHorizonColor, uMidSkyColor, midMix);
        sky = mix(sky, uZenithColor, topMix);

        float warmBelt = pow(sunAmt, 3.0) * (1.0 - smoothstep(0.0, 0.55, elev)) * 0.42;
        sky = mix(sky, uSunWarmColor * 1.15, warmBelt);

        float halo = pow(sunAmt, 16.0) * 0.28 + pow(sunAmt, 96.0) * 0.65;
        float disc = smoothstep(0.9990, 0.9996, sunAmt) * 2.8;
        sky += vec3(1.0, 0.90, 0.68) * (halo + disc);

        if (dir.y > 0.025) {
          float planeFade = smoothstep(0.03, 0.24, dir.y);
          vec2 uv = dir.xz / (dir.y + 0.16);

          vec2 cUv = uv * 0.68 + vec2(uTime * 0.014, uTime * 0.005);
          float cShape = sFbm(cUv);
          float cDetail = sFbm(cUv * 2.4 - vec2(uTime * 0.008, 0.0));
          float density = smoothstep(0.47, 0.78, cShape * 0.82 + cDetail * 0.26);

          vec2 sunStep = normalize(uSunDir.xz + vec2(0.0001)) * 0.11;
          float cLitSample = sFbm(cUv + sunStep);
          float selfLit = clamp((cShape - cLitSample) * 2.8 + 0.58, 0.0, 1.0);
          float silverLining = pow(sunAmt, 6.0) * (1.0 - density * 0.55) * 0.55;

          vec3 cloudShadow = mix(vec3(0.46, 0.56, 0.72), uHorizonColor * 0.88, 0.35);
          vec3 cloudLight = vec3(1.06, 1.00, 0.90) + vec3(0.32, 0.24, 0.12) * silverLining;
          vec3 cloudCol = mix(cloudShadow, cloudLight, smoothstep(0.18, 0.88, selfLit));

          sky = mix(sky, cloudCol, density * planeFade * 0.82);

          vec2 ciUv = uv * 1.45 + vec2(uTime * 0.007 + 4.2, -uTime * 0.003);
          float cirrus = smoothstep(0.62, 0.88, sFbm(vec2(ciUv.x * 1.7, ciUv.y * 0.7)));
          sky = mix(sky, vec3(0.95, 0.97, 1.0), cirrus * smoothstep(0.08, 0.45, dir.y) * 0.24);
        }

        float below = smoothstep(0.02, -0.08, dir.y);
        sky = mix(sky, uHorizonColor, below);

        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'prehistoric-sky-dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, material };
}

interface TerrainTextureBundle {
  meadowAlbedo: THREE.Texture;
  meadowNormal: THREE.Texture;
  soilAlbedo: THREE.Texture;
  soilNormal: THREE.Texture;
  fallbackGrass: THREE.DataTexture;
  fallbackSoil: THREE.DataTexture;
  fallbackNormal: THREE.DataTexture;
}

/**
 * Shared world-space non-repeating PBR terrain shader using Blender-baked 1024x1024
 * seamless meadow turf & organic riverbank soil/pebble maps with dual-scale rotated
 * UV blending (zero pixelation, zero tiling grid) + dynamic mud footprints.
 */
function createTerrainMaterial(
  mudSystem: MudDeformationSystem,
  tex: TerrainTextureBundle
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.28,
    vertexColors: true,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMudMap = { value: mudSystem.texture };
    shader.uniforms.uMudWorldSize = { value: MUD_GRID_WORLD_SIZE };
    shader.uniforms.uMudTexel = { value: 1.0 / MUD_GRID_RES };
    shader.uniforms.uWaterLevel = { value: WATER_LEVEL };
    shader.uniforms.uMeadowAlbedo = { value: tex.meadowAlbedo };
    shader.uniforms.uMeadowNormal = { value: tex.meadowNormal };
    shader.uniforms.uSoilAlbedo = { value: tex.soilAlbedo };
    shader.uniforms.uSoilNormal = { value: tex.soilNormal };

    shader.vertexShader =
      `
      uniform sampler2D uMudMap;
      uniform float uMudWorldSize;
      varying vec3 vWorldPos;
      varying vec3 vGeoWorldNormal;
      varying vec4 vMudData;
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
      float mudDisp = -mudSample.r * 0.32 + mudSample.g * 0.12;
      transformed.y += mudDisp;
      vec4 wpFinal = modelMatrix * vec4(transformed, 1.0);
      vWorldPos = wpFinal.xyz;
      vGeoWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
      `
    );

    shader.fragmentShader =
      `
      uniform sampler2D uMudMap;
      uniform float uMudWorldSize;
      uniform float uMudTexel;
      uniform float uWaterLevel;
      uniform sampler2D uMeadowAlbedo;
      uniform sampler2D uMeadowNormal;
      uniform sampler2D uSoilAlbedo;
      uniform sampler2D uSoilNormal;
      varying vec3 vWorldPos;
      varying vec3 vGeoWorldNormal;
      varying vec4 vMudData;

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

      vec3 sampleDualAlbedo(sampler2D mapTex, vec2 wp, float scaleA, float scaleB, float blendMask) {
        mat2 rot = mat2(0.766, -0.643, 0.643, 0.766);
        vec3 a = texture2D(mapTex, wp * scaleA).rgb;
        vec3 b = texture2D(mapTex, (rot * wp) * scaleB + vec2(0.37, 0.19)).rgb;
        return mix(a, b, blendMask);
      }

      vec3 sampleDualNormal(sampler2D mapTex, vec2 wp, float scaleA, float scaleB, float blendMask) {
        mat2 rot = mat2(0.766, -0.643, 0.643, 0.766);
        vec3 nA = texture2D(mapTex, wp * scaleA).xyz * 2.0 - 1.0;
        vec3 nB = texture2D(mapTex, (rot * wp) * scaleB + vec2(0.37, 0.19)).xyz * 2.0 - 1.0;
        return normalize(mix(nA, nB, blendMask));
      }
      ` + shader.fragmentShader;

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `
      vec2 wp = vWorldPos.xz;
      float relY = vWorldPos.y - uWaterLevel;
      float macroN = tFbm(wp * 0.036);
      float midN = tFbm(wp * 0.19 + vec2(21.4, -9.2));
      float detailMask = smoothstep(0.28, 0.72, tFbm(wp * 0.14 - vec2(4.1, 8.7)));
      float dryPatch = smoothstep(0.45, 0.78, tFbm(wp * 0.068 - vec2(12.8, 3.1)));

      // Biome weights baked into vertex color (r=mud, g=grass, b=moss; rock = remainder)
      float wMud = clamp(vColor.r, 0.0, 1.0);
      float wGrass = clamp(vColor.g, 0.0, 1.0);
      float wMoss = clamp(vColor.b, 0.0, 1.0);
      float wRock = clamp(1.0 - wMud - wGrass - wMoss, 0.0, 1.0);

      // 1. High-resolution Blender-baked meadow turf (crisp overlapping blades, zero pixelation!)
      vec3 meadowTex = sampleDualAlbedo(uMeadowAlbedo, wp, 0.24, 0.105, detailMask * 0.55);
      vec3 meadowTint = mix(vec3(0.92, 1.06, 0.78), vec3(1.26, 1.18, 0.82), macroN * 0.52 + dryPatch * 0.48);
      vec3 grassCol = meadowTex * meadowTint;

      // 2. Shaded forest moss sharing the crisp blade micro-texture with cooler emerald balance
      vec3 mossCol = meadowTex * mix(vec3(0.64, 0.84, 0.56), vec3(0.94, 1.02, 0.70), midN);

      // 3. Organic Blender-baked wet riverbank loam, grit & natural pebbles
      vec3 soilTex = sampleDualAlbedo(uSoilAlbedo, wp, 0.20, 0.088, detailMask * 0.5);
      vec3 mudCol = soilTex * mix(vec3(0.84, 0.78, 0.70), vec3(1.15, 1.04, 0.92), midN);

      // Let grass creep softly onto higher riverbank edges for natural meadow transition
      float turfCreep = smoothstep(0.46, 0.76, tFbm(wp * 0.26 - vec2(8.1, 4.4))) * smoothstep(0.28, 0.95, relY);
      mudCol = mix(mudCol, grassCol * 0.95, turfCreep * 0.55);

      // Subtle warm wet pebble riverbed tone visible cleanly through shallow water!
      float underWater = 1.0 - smoothstep(-0.95, 0.04, relY);
      vec3 bedCol = soilTex * mix(vec3(0.72, 0.78, 0.64), vec3(1.06, 0.98, 0.80), smoothstep(0.2, 0.8, midN));
      mudCol = mix(mudCol, bedCol, underWater * 0.72);

      // 4. Stratified volcanic basalt cliff rock with warm iron veins & mossy upward shelves
      float strata = sin(vWorldPos.y * 0.95 + macroN * 5.2 + midN * 1.4) * 0.5 + 0.5;
      vec3 rockDark = vec3(0.052, 0.049, 0.043);
      vec3 rockWarm = vec3(0.118, 0.098, 0.076);
      vec3 rockSlate = vec3(0.078, 0.082, 0.085);
      vec3 rockCol = mix(rockDark, rockWarm, strata * 0.28 + midN * 0.58);
      rockCol = mix(rockCol, rockSlate, smoothstep(0.48, 0.82, detailMask) * 0.32);
      rockCol *= soilTex * 3.8 + vec3(0.50);
      float topMoss = smoothstep(0.64, 0.86, vGeoWorldNormal.y) * smoothstep(0.28, 0.68, midN);
      rockCol = mix(rockCol, mossCol * 1.15, topMoss * 0.72);

      vec3 baseCol = mudCol * wMud + grassCol * wGrass + mossCol * wMoss + rockCol * wRock;

      // Narrow damp darkened shoreline capillary band
      float wetLine = 1.0 - smoothstep(-0.08, 0.34 + (midN - 0.5) * 0.18, relY);
      baseCol *= mix(1.0, 0.50, clamp(wetLine, 0.0, 1.0));

      // Damp earthy dinosaur footprints
      float fpDepth = vMudData.r;
      float fpRim = vMudData.g;
      vec3 sunkenEarth = soilTex * 0.34;
      vec3 rimEarth = soilTex * 1.18;
      baseCol = mix(baseCol, rimEarth, clamp(fpRim * 0.72, 0.0, 0.65));
      baseCol = mix(baseCol, sunkenEarth, clamp(fpDepth * 0.76, 0.0, 0.74));

      diffuseColor.rgb = baseCol;
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `
      #include <roughnessmap_fragment>
      float rRelY = vWorldPos.y - uWaterLevel;
      float rMidN = tFbm(vWorldPos.xz * 0.24 + vec2(21.4, -9.2));
      float shoreWetR = 1.0 - smoothstep(-0.04, 0.28 + (rMidN - 0.5) * 0.16, rRelY);
      float fpNearWater = 1.0 - smoothstep(0.0, 2.2, rRelY);
      float fpWetR = clamp(vMudData.b * 0.68 * (0.30 + fpNearWater * 0.70), 0.0, 0.80);
      float rockMask = clamp(1.0 - vColor.r - vColor.g - vColor.b, 0.0, 1.0);
      float dryRough = mix(0.95, 0.84, rockMask);
      float wetFactor = max(shoreWetR * 0.88, fpWetR);
      roughnessFactor = mix(dryRough, 0.24, clamp(wetFactor, 0.0, 1.0));
      `
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `
      #include <normal_fragment_maps>
      float nwMud = clamp(vColor.r, 0.0, 1.0);
      float nwGrass = clamp(vColor.g, 0.0, 1.0);
      float nwMoss = clamp(vColor.b, 0.0, 1.0);
      float nwRock = clamp(1.0 - nwMud - nwGrass - nwMoss, 0.0, 1.0);
      float nDetailMask = smoothstep(0.28, 0.72, tFbm(vWorldPos.xz * 0.14 - vec2(4.1, 8.7)));

      vec3 nMeadow = sampleDualNormal(uMeadowNormal, vWorldPos.xz, 0.24, 0.105, nDetailMask * 0.55);
      vec3 nSoil = sampleDualNormal(uSoilNormal, vWorldPos.xz, 0.20, 0.088, nDetailMask * 0.5);
      float distFade = 1.0 - smoothstep(28.0, 95.0, length(cameraPosition - vWorldPos));

      vec3 tSum = normalize(
        nSoil * (nwMud + nwRock * 0.85) +
        nMeadow * (nwGrass + nwMoss) +
        vec3(0.0, 0.0, 0.001)
      );
      float nStrength = mix(0.88, 1.25, nwRock) * distFade;
      vec3 worldPerturb = vec3(tSum.x * nStrength, 0.0, -tSum.y * nStrength);
      normal = normalize(normal + mat3(viewMatrix) * worldPerturb);

      // Dynamic dinosaur footprint finite-difference normal perturbation
      vec2 fMudUv = (vWorldPos.xz + uMudWorldSize * 0.5) / uMudWorldSize;
      if (fMudUv.x > 0.01 && fMudUv.x < 0.99 && fMudUv.y > 0.01 && fMudUv.y < 0.99) {
        vec4 sL = texture2D(uMudMap, fMudUv - vec2(uMudTexel, 0.0));
        vec4 sR = texture2D(uMudMap, fMudUv + vec2(uMudTexel, 0.0));
        vec4 sD = texture2D(uMudMap, fMudUv - vec2(0.0, uMudTexel));
        vec4 sU = texture2D(uMudMap, fMudUv + vec2(0.0, uMudTexel));
        float hL = -sL.r * 1.35 + sL.g * 0.62;
        float hR = -sR.r * 1.35 + sR.g * 0.62;
        float hD = -sD.r * 1.35 + sD.g * 0.62;
        float hU = -sU.r * 1.35 + sU.g * 0.62;
        vec3 mudN = normalize(vec3((hL - hR) * 2.1, 1.0, (hD - hU) * 2.1));
        vec3 mudViewN = normalize(mat3(viewMatrix) * mudN);
        float blendAmt = clamp((vMudData.r + vMudData.g) * 1.4, 0.0, 0.80);
        normal = normalize(mix(normal, mudViewN, blendAmt));
      }
      `
    );
  };

  mat.customProgramCacheKey = () => 'primal-terrain-blender-v4';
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

interface WaterTextureBundle {
  normalMacro: THREE.Texture;
  normalMicro: THREE.Texture;
  caustics: THREE.Texture;
  foam: THREE.Texture;
}

// Pre-allocated scratch helpers for zero-GC planar mirror reflection pass
const _biasMatrix = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0
);
const _reflMatrix = new THREE.Matrix4();
const _camFwd = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -WATER_LEVEL + 0.06);

/**
 * Photorealistic flowing river water combining:
 * - REAL planar mirror reflection (512x512 mirrored camera reflecting Brachiosaurus,
 *   trees, basalt stone arch, hills, and sunlit drifting clouds!)
 * - Dual counter-scrolling Blender-authored seamless tangent-space normal maps
 * - Physical Schlick Fresnel (F0 = 0.02) for crisp glass-like grazing reflections
 *   and crystal-clear steep look-down pebble transparency
 * - Natural river Beer-Lambert absorption (clear olive-amber shallows -> dark slate teal)
 * - Blender Voronoi underwater caustics & lacy cellular shoreline meniscus foam
 * - Tight golden afternoon sun glints + full ACES Filmic tonemapping
 */
function createRiverWater(
  sunDirection: THREE.Vector3,
  waterTex: WaterTextureBundle
): {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  renderTarget: THREE.WebGLRenderTarget;
  mirrorCamera: THREE.PerspectiveCamera;
} {
  const span = WORLD_HALF_SIZE * 1.9;
  const geo = new THREE.PlaneGeometry(span, span, 96, 96);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const depths = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    depths[i] = Math.max(-0.5, WATER_LEVEL - getTerrainHeight(x, z));
  }
  geo.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));

  if (geo.index) {
    const oldIdx = geo.index.array;
    const kept: number[] = [];
    for (let i = 0; i < oldIdx.length; i += 3) {
      const a = oldIdx[i];
      const b = oldIdx[i + 1];
      const c = oldIdx[i + 2];
      if (depths[a] > -0.25 || depths[b] > -0.25 || depths[c] > -0.25) {
        kept.push(a, b, c);
      }
    }
    geo.setIndex(kept);
  }

  const renderTarget = new THREE.WebGLRenderTarget(512, 512, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });
  renderTarget.texture.colorSpace = THREE.NoColorSpace;

  const mirrorCamera = new THREE.PerspectiveCamera();

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDirection.clone().normalize() },
      uFogColor: { value: new THREE.Color(SKY_HORIZON_HEX) },
      uFogDensity: { value: FOG_DENSITY },
      uNormalMacro: { value: waterTex.normalMacro },
      uNormalMicro: { value: waterTex.normalMicro },
      uCausticsMap: { value: waterTex.caustics },
      uFoamMap: { value: waterTex.foam },
      uReflMap: { value: renderTarget.texture },
      uReflMatrix: { value: new THREE.Matrix4() },
    },
    vertexShader: `
      attribute float aDepth;
      uniform mat4 uReflMatrix;
      varying vec3 vWorldPos;
      varying float vDepth;
      varying vec4 vReflUv;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vDepth = aDepth;
        vReflUv = uReflMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform sampler2D uNormalMacro;
      uniform sampler2D uNormalMicro;
      uniform sampler2D uCausticsMap;
      uniform sampler2D uFoamMap;
      uniform sampler2D uReflMap;
      varying vec3 vWorldPos;
      varying float vDepth;
      varying vec4 vReflUv;

      void main() {
        float depth = max(0.0, vDepth);
        if (depth <= 0.002) discard;

        vec2 p = vWorldPos.xz;
        float t = uTime;
        float dist = length(cameraPosition - vWorldPos);

        // Multi-layer counter-scrolling Blender-authored tangent-space water normals
        vec3 nM1 = texture2D(uNormalMacro, p * 0.048 + vec2(-t * 0.022, t * 0.006)).xyz * 2.0 - 1.0;
        vec3 nM2 = texture2D(uNormalMacro, p * 0.082 * mat2(0.84, -0.54, 0.54, 0.84) + vec2(-t * 0.017, -t * 0.014)).xyz * 2.0 - 1.0;
        vec3 nC1 = texture2D(uNormalMicro, p * 0.14 + vec2(-t * 0.045, t * 0.022)).xyz * 2.0 - 1.0;
        vec3 nC2 = texture2D(uNormalMicro, p * 0.23 + vec2(t * 0.028, -t * 0.036)).xyz * 2.0 - 1.0;

        vec2 rippleXZ =
          nM1.xy * 0.42 +
          nM2.xy * 0.30 +
          nC1.xy * 0.20 +
          nC2.xy * 0.12;

        float normFade = mix(1.0, 0.38, smoothstep(22.0, 125.0, dist));
        float waveStrength = 0.20 * normFade;
        vec3 n = normalize(vec3(-rippleXZ.x * waveStrength, 1.0, -rippleXZ.y * waveStrength));

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndotv = max(0.001, dot(viewDir, n));

        // Physical Schlick Fresnel (F0 = 0.02) — clear looking down, mirror-reflective at low angles!
        float fresnel = 0.02 + 0.94 * pow(1.0 - ndotv, 3.8);
        fresnel = clamp(fresnel, 0.14, 0.92);

        // REAL planar mirror reflection of sky clouds, trees, stone arch & wading dinosaurs!
        vec2 projUv = vReflUv.xy / max(0.0001, vReflUv.w);
        float distortAmt = mix(0.036, 0.012, smoothstep(8.0, 72.0, dist));
        vec2 reflUv = clamp(projUv + rippleXZ * distortAmt, 0.003, 0.997);
        vec3 planarRefl = texture2D(uReflMap, reflUv).rgb;

        // Crisp golden afternoon sun specular glints (GGX-like sharp sparkle + soft sheen)
        vec3 halfVec = normalize(uSunDir + viewDir);
        float ndoth = max(0.0, dot(n, halfVec));
        float specTight = pow(ndoth, 380.0) * 5.2;
        float specMid = pow(ndoth, 48.0) * 0.24;
        vec3 sunGlint = vec3(1.0, 0.92, 0.72) * (specTight + specMid);

        // Natural clear mountain-river Beer-Lambert color (olive-amber shallows -> dark slate-teal deep)
        vec3 shallowCol = vec3(0.046, 0.068, 0.048);
        vec3 deepCol = vec3(0.010, 0.032, 0.038);
        float absorb = 1.0 - exp(-depth * 2.25);
        vec3 waterBody = mix(shallowCol, deepCol, absorb);

        // Blender Voronoi underwater caustics shimmering over submerged pebbles & dinosaur legs
        vec2 cUvA = p * 0.14 + rippleXZ * 0.09 + vec2(-t * 0.026, t * 0.010);
        vec2 cUvB = p * 0.19 + rippleXZ * 0.06 + vec2(t * 0.018, -t * 0.022);
        vec3 caust = texture2D(uCausticsMap, cUvA).rgb * 0.65 + texture2D(uCausticsMap, cUvB).rgb * 0.55;
        float causticMask = smoothstep(0.02, 0.16, depth) * (1.0 - smoothstep(0.55, 1.45, depth));
        waterBody += caust * vec3(0.28, 0.30, 0.18) * causticMask * 0.85;

        // Blend dark clear depth body with crisp REAL planar reflection + sun glints
        vec3 col = mix(waterBody, planarRefl * 0.96, fresnel) + sunGlint;

        // Subtle organic lacy Blender shoreline foam meniscus (razor-thin edge highlight)
        float foamTex =
          texture2D(uFoamMap, p * 0.22 + vec2(-t * 0.024, t * 0.010)).r * 0.65 +
          texture2D(uFoamMap, p * 0.41 + vec2(t * 0.012, -t * 0.018)).r * 0.35;
        float shoreEdge = 1.0 - smoothstep(0.0, 0.16, depth);
        float lap = sin(depth * 32.0 - t * 2.4 + foamTex * 4.0) * 0.5 + 0.5;
        float foam = clamp(smoothstep(0.42, 0.78, foamTex * 0.88 + lap * 0.22) * shoreEdge * 0.62, 0.0, 0.62);
        col = mix(col, vec3(0.84, 0.89, 0.88), foam);

        // Transparent shallow shoreline fading cleanly into wet pebbles, opaque reflective deep channel
        float edgeAlpha = smoothstep(0.0, 0.18, depth);
        float bodyAlpha = mix(0.32, 0.92, clamp(absorb * 0.55 + fresnel * 0.58, 0.0, 1.0));
        float alpha = clamp(max(edgeAlpha * bodyAlpha, foam * 0.68), 0.0, 0.95);

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = WATER_LEVEL;
  mesh.renderOrder = 1;
  mesh.name = 'prehistoric-river-water';
  return { mesh, material, renderTarget, mirrorCamera };
}

export function buildPrehistoricTerrain(mudSystem: MudDeformationSystem): WorldTerrainHandles {
  const group = new THREE.Group();
  const loader = new THREE.TextureLoader();

  let waterTexReady = 0;
  let groundTexReady = 0;
  document.body.dataset.blenderWaterTex = '0';
  document.body.dataset.blenderGroundTex = '0';

  const markWaterTex = () => {
    waterTexReady += 1;
    document.body.dataset.blenderWaterTex = String(waterTexReady);
  };
  const markGroundTex = () => {
    groundTexReady += 1;
    document.body.dataset.blenderGroundTex = String(groundTexReady);
  };

  const fallbackGrass = makeSolidFallback(58, 92, 32, true);
  const fallbackSoil = makeSolidFallback(56, 42, 28, true);
  const fallbackNormal = makeSolidFallback(128, 128, 255, false);

  const terrainTex: TerrainTextureBundle = {
    meadowAlbedo: loadSeamlessTexture('/textures/meadow_albedo.png', loader, true, markGroundTex),
    meadowNormal: loadSeamlessTexture('/textures/meadow_normal.png', loader, false, markGroundTex),
    soilAlbedo: loadSeamlessTexture('/textures/soil_albedo.png', loader, true, markGroundTex),
    soilNormal: loadSeamlessTexture('/textures/soil_normal.png', loader, false, markGroundTex),
    fallbackGrass,
    fallbackSoil,
    fallbackNormal,
  };

  const waterTex: WaterTextureBundle = {
    normalMacro: loadSeamlessTexture('/textures/water_normal_macro.png', loader, false, markWaterTex),
    normalMicro: loadSeamlessTexture('/textures/water_normal_micro.png', loader, false, markWaterTex),
    caustics: loadSeamlessTexture('/textures/water_caustics.png', loader, true, markWaterTex),
    foam: loadSeamlessTexture('/textures/water_foam.png', loader, false, markWaterTex),
  };

  const terrainMat = createTerrainMaterial(mudSystem, terrainTex);

  const innerSize = 150;
  const innerGeo = buildTerrainPatch(innerSize, 160);
  const innerMesh = new THREE.Mesh(innerGeo, terrainMat);
  innerMesh.receiveShadow = true;
  innerMesh.name = 'valley-terrain-inner';
  group.add(innerMesh);

  const outerGeo = buildTerrainPatch(WORLD_HALF_SIZE * 2.2, 110, innerSize * 0.5);
  const outerMesh = new THREE.Mesh(outerGeo, terrainMat);
  outerMesh.receiveShadow = true;
  outerMesh.position.y = -0.06;
  outerMesh.name = 'valley-terrain-outer';
  group.add(outerMesh);

  const sunDirection = new THREE.Vector3();
  const phi = THREE.MathUtils.degToRad(90 - 29);
  const theta = THREE.MathUtils.degToRad(80);
  sunDirection.setFromSphericalCoords(1, phi, theta);

  const { mesh: skyMesh, material: skyMaterial } = createSkyDome(sunDirection);
  group.add(skyMesh);

  const { mesh: waterMesh, material: waterMaterial, renderTarget, mirrorCamera } =
    createRiverWater(sunDirection, waterTex);
  group.add(waterMesh);

  const updateWaterReflection = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera
  ): void => {
    if (camera.position.y <= WATER_LEVEL + 0.08) return;

    camera.getWorldDirection(_camFwd);
    _camTarget.copy(camera.position).add(_camFwd);

    mirrorCamera.position.set(
      camera.position.x,
      2 * WATER_LEVEL - camera.position.y,
      camera.position.z
    );
    mirrorCamera.up.set(0, 1, 0);
    mirrorCamera.lookAt(
      _camTarget.x,
      2 * WATER_LEVEL - _camTarget.y,
      _camTarget.z
    );
    mirrorCamera.fov = camera.fov;
    mirrorCamera.aspect = camera.aspect;
    mirrorCamera.near = camera.near;
    mirrorCamera.far = camera.far;
    mirrorCamera.updateProjectionMatrix();
    mirrorCamera.updateMatrixWorld();

    _reflMatrix
      .copy(_biasMatrix)
      .multiply(mirrorCamera.projectionMatrix)
      .multiply(mirrorCamera.matrixWorldInverse);
    waterMaterial.uniforms.uReflMatrix.value.copy(_reflMatrix);

    const prevTarget = renderer.getRenderTarget();
    const prevShadows = renderer.shadowMap.autoUpdate;
    const prevClips = renderer.clippingPlanes;
    const prevToneMapping = renderer.toneMapping;

    waterMesh.visible = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.clippingPlanes = [_clipPlane];
    // Render reflection in linear space (water shader applies final ACES + sRGB once!)
    renderer.toneMapping = THREE.NoToneMapping;

    renderer.setRenderTarget(renderTarget);
    renderer.clear();
    renderer.render(scene, mirrorCamera);

    renderer.setRenderTarget(prevTarget);
    renderer.clippingPlanes = prevClips;
    renderer.shadowMap.autoUpdate = prevShadows;
    renderer.toneMapping = prevToneMapping;
    waterMesh.visible = true;
  };

  return {
    group,
    waterMaterial,
    skyMaterial,
    sunDirection,
    updateWaterReflection,
    dispose: () => {
      innerGeo.dispose();
      outerGeo.dispose();
      terrainMat.dispose();
      terrainTex.meadowAlbedo.dispose();
      terrainTex.meadowNormal.dispose();
      terrainTex.soilAlbedo.dispose();
      terrainTex.soilNormal.dispose();
      terrainTex.fallbackGrass.dispose();
      terrainTex.fallbackSoil.dispose();
      terrainTex.fallbackNormal.dispose();
      waterTex.normalMacro.dispose();
      waterTex.normalMicro.dispose();
      waterTex.caustics.dispose();
      waterTex.foam.dispose();
      renderTarget.dispose();
      waterMesh.geometry.dispose();
      waterMaterial.dispose();
      skyMesh.geometry.dispose();
      skyMaterial.dispose();
    },
  };
}
