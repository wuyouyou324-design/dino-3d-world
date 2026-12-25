import * as THREE from 'three';

export interface ProceduralTexturePack {
  contactShadow: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  rockBump: THREE.CanvasTexture;
  dinoBump: THREE.CanvasTexture;
  skinTrex: THREE.CanvasTexture;
  skinRaptor: THREE.CanvasTexture;
  skinTrike: THREE.CanvasTexture;
  skinBrachio: THREE.CanvasTexture;
  skinPara: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeContactShadow(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  grad.addColorStop(0, 'rgba(8, 10, 6, 0.72)');
  grad.addColorStop(0.5, 'rgba(8, 10, 6, 0.34)');
  grad.addColorStop(1, 'rgba(8, 10, 6, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBarkTextures(anisotropy: number): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  const cColor = document.createElement('canvas');
  const cBump = document.createElement('canvas');
  cColor.width = cBump.width = size;
  cColor.height = cBump.height = size;
  const ctx = cColor.getContext('2d')!;
  const btx = cBump.getContext('2d')!;
  const rand = seededRand(4041);

  ctx.fillStyle = '#4f3f30';
  ctx.fillRect(0, 0, size, size);
  btx.fillStyle = '#808080';
  btx.fillRect(0, 0, size, size);

  // Vertical fibrous bark furrows with mossy crevices
  for (let i = 0; i < 190; i++) {
    const x = rand() * size;
    const w = 2 + rand() * 8;
    const shade = Math.floor(42 + rand() * 48);
    ctx.fillStyle = `rgb(${shade + 18}, ${shade + 6}, ${shade - 8})`;
    ctx.fillRect(x, 0, w, size);

    const b = Math.floor(55 + rand() * 140);
    btx.fillStyle = `rgb(${b},${b},${b})`;
    btx.fillRect(x, 0, w * 0.7, size);

    // Subtle vertical bark crevice shadow (avoid artificial horizontal stripes on curved trunks)
    if (rand() < 0.28) {
      const y = rand() * size;
      ctx.fillStyle = 'rgba(26,20,14,0.22)';
      ctx.fillRect(x, y, Math.max(1.5, w * 0.45), 14 + rand() * 32);
      btx.fillStyle = 'rgba(38,38,38,0.45)';
      btx.fillRect(x, y, Math.max(1.5, w * 0.45), 14 + rand() * 32);
    }
  }

  // Subtle green lichen/moss flecks
  for (let i = 0; i < 70; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 4 + rand() * 14;
    ctx.fillStyle = `rgba(68, 92, 52, ${0.14 + rand() * 0.2})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 0.65, r, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const map = new THREE.CanvasTexture(cColor);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, 2.5);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;

  const bump = new THREE.CanvasTexture(cBump);
  bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(1, 2.5);
  bump.anisotropy = anisotropy;
  return { map, bump };
}

function makeRockBump(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(8819);

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  // Stratified sedimentary/basalt bands
  for (let y = 0; y < size; y += 3) {
    const v = 95 + Math.floor(Math.sin(y * 0.11) * 28 + (rand() - 0.5) * 40);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(0, y, size, 3 + rand() * 3);
  }
  for (let i = 0; i < 220; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rx = 5 + rand() * 18;
    const ry = 3 + rand() * 10;
    const v = Math.floor(40 + rand() * 170);
    ctx.fillStyle = `rgba(${v},${v},${v},0.28)`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, rand() * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Organic reptilian pebbled scale bump map for dinosaurs */
function makeDinoBump(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(1337);

  ctx.fillStyle = '#505050';
  ctx.fillRect(0, 0, size, size);

  // Subtle skin folds
  for (let y = 0; y < size; y += 18) {
    const g = ctx.createLinearGradient(0, y, 0, y + 18);
    g.addColorStop(0, 'rgba(20,20,20,0.35)');
    g.addColorStop(0.5, 'rgba(220,220,220,0.22)');
    g.addColorStop(1, 'rgba(20,20,20,0.35)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y, size, 18);
  }

  // Pebbled osteoderm scales
  for (let i = 0; i < 1400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1.6 + rand() * 3.8;
    const v = Math.floor(120 + rand() * 125);
    ctx.fillStyle = `rgba(${v},${v},${v},0.55)`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.15, r * 0.85, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.5, 2.5);
  tex.anisotropy = anisotropy;
  return tex;
}

/** Species-specific mottled hide / stripe / counter-shading albedo textures */
function makeDinoSkin(
  baseHex: string,
  stripeHex: string,
  bellyHex: string,
  spotHex: string,
  pattern: 'stripes' | 'mottled' | 'bands' | 'speckled',
  seed: number,
  anisotropy: number
): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(seed);

  // Subtle dorsal-to-ventral countershading gradient
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, baseHex);
  grad.addColorStop(0.65, baseHex);
  grad.addColorStop(1, bellyHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  if (pattern === 'stripes') {
    for (let x = -20; x < size + 20; x += 18) {
      ctx.fillStyle = stripeHex;
      ctx.globalAlpha = 0.42 + rand() * 0.25;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 7 + rand() * 5, 0);
      ctx.lineTo(x + 2 + (rand() - 0.5) * 14, size * 0.72);
      ctx.lineTo(x - 4 + (rand() - 0.5) * 10, size * 0.72);
      ctx.closePath();
      ctx.fill();
    }
  } else if (pattern === 'bands') {
    for (let x = 0; x < size; x += 28) {
      ctx.fillStyle = stripeHex;
      ctx.globalAlpha = 0.45 + rand() * 0.2;
      ctx.fillRect(x, 0, 12 + rand() * 8, size * 0.65);
    }
  } else {
    for (let i = 0; i < 65; i++) {
      ctx.fillStyle = stripeHex;
      ctx.globalAlpha = 0.24 + rand() * 0.26;
      ctx.beginPath();
      ctx.ellipse(rand() * size, rand() * size * 0.78, 8 + rand() * 24, 5 + rand() * 14, rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Fine organic speckles
  for (let i = 0; i < 380; i++) {
    ctx.fillStyle = spotHex;
    ctx.globalAlpha = 0.16 + rand() * 0.28;
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, 1 + rand() * 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

export function createProceduralTexturePack(renderer: THREE.WebGLRenderer): ProceduralTexturePack {
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const contactShadow = makeContactShadow();
  const { map: barkMap, bump: barkBump } = makeBarkTextures(anisotropy);
  const rockBump = makeRockBump(anisotropy);
  const dinoBump = makeDinoBump(anisotropy);

  const skinTrex = makeDinoSkin('#4d4636', '#262118', '#7d7158', '#997f54', 'bands', 101, anisotropy);
  const skinRaptor = makeDinoSkin('#7a5b32', '#261a10', '#c4a878', '#e0913a', 'stripes', 202, anisotropy);
  const skinTrike = makeDinoSkin('#555f4d', '#31372c', '#8c8369', '#a69672', 'mottled', 303, anisotropy);
  const skinBrachio = makeDinoSkin('#5c6655', '#3c4536', '#8d8c74', '#b4ae92', 'speckled', 404, anisotropy);
  const skinPara = makeDinoSkin('#486e68', '#223836', '#9da98b', '#d9a441', 'stripes', 505, anisotropy);

  const all = [
    contactShadow,
    barkMap,
    barkBump,
    rockBump,
    dinoBump,
    skinTrex,
    skinRaptor,
    skinTrike,
    skinBrachio,
    skinPara,
  ];

  return {
    contactShadow,
    barkMap,
    barkBump,
    rockBump,
    dinoBump,
    skinTrex,
    skinRaptor,
    skinTrike,
    skinBrachio,
    skinPara,
    dispose: () => {
      all.forEach((t) => t.dispose());
    },
  };
}
