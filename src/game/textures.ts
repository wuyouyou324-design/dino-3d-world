import * as THREE from 'three';

export interface ProceduralTexturePack {
  contactShadow: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  rockBump: THREE.CanvasTexture;
  dinoBump: THREE.CanvasTexture;
  dinoDetail: THREE.CanvasTexture;
  skinTrex: THREE.CanvasTexture;
  skinRaptor: THREE.CanvasTexture;
  skinTrike: THREE.CanvasTexture;
  skinBrachio: THREE.CanvasTexture;
  skinPara: THREE.CanvasTexture;
  leafBroadleaf: THREE.CanvasTexture;
  leafAraucaria: THREE.CanvasTexture;
  leafCypress: THREE.CanvasTexture;
  leafFern: THREE.CanvasTexture;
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

/** High-key neutral reptilian scale micro-contrast texture (multiplies over Blender vertex colors!) */
function makeDinoDetail(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(2442);

  // Neutral-bright base so vertex colors remain vivid and sunlit
  ctx.fillStyle = '#e0e0dc';
  ctx.fillRect(0, 0, size, size);

  // Subtle organic skin crease shading bands
  for (let y = 0; y < size; y += 22) {
    const g = ctx.createLinearGradient(0, y, 0, y + 22);
    g.addColorStop(0, 'rgba(130, 126, 118, 0.30)');
    g.addColorStop(0.5, 'rgba(255, 255, 248, 0.25)');
    g.addColorStop(1, 'rgba(130, 126, 118, 0.30)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y, size, 22);
  }

  // Distinct pebbled osteoderm scales with dark rims & raised highlights
  for (let i = 0; i < 1500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1.6 + rand() * 3.8;
    const lum = Math.floor(195 + rand() * 60);
    ctx.fillStyle = `rgba(110, 106, 98, 0.34)`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.25, r * 0.95, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(${lum}, ${lum}, ${Math.max(0, lum - 4)}, 0.58)`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 0.95, r * 0.72, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.2, 3.2);
  tex.colorSpace = THREE.SRGBColorSpace;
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

/** Crisp alpha-cutout cluster of prehistoric Ginkgo / broadleaf foliage */
function makeBroadleafAlphaCard(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(5151);

  ctx.clearRect(0, 0, size, size);

  // Inner dark branching twigs
  ctx.strokeStyle = 'rgba(54, 42, 28, 0.95)';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(128, 232);
  ctx.quadraticCurveTo(124, 150, 128, 92);
  ctx.moveTo(126, 178);
  ctx.lineTo(64, 122);
  ctx.moveTo(128, 165);
  ctx.lineTo(194, 118);
  ctx.moveTo(127, 124);
  ctx.lineTo(82, 72);
  ctx.moveTo(128, 120);
  ctx.lineTo(176, 68);
  ctx.stroke();

  // Layered fan-shaped leaves radiating organically with natural gaps
  for (let i = 0; i < 42; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = Math.pow(rand(), 0.65) * 92;
    const lx = 128 + Math.cos(angle) * dist;
    const ly = 118 + Math.sin(angle) * dist * 0.88;
    const r = 18 + rand() * 22;
    const rot = Math.atan2(ly - 180, lx - 128) + (rand() - 0.5) * 0.7;

    const shade = 0.62 + (1 - ly / size) * 0.45 + (rand() - 0.5) * 0.25;
    const red = Math.round(78 * shade);
    const grn = Math.round(122 * shade);
    const blu = Math.round(48 * shade);

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);
    ctx.fillStyle = `rgb(${red},${grn},${blu})`;
    ctx.beginPath();
    // Classic ginkgo/broadleaf fan lobe
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(r * 0.65, -r * 0.55, r * 0.98, -r * 0.14);
    ctx.quadraticCurveTo(r * 0.78, 0, r * 0.96, r * 0.18);
    ctx.quadraticCurveTo(r * 0.55, r * 0.58, 0, 0);
    ctx.closePath();
    ctx.fill();

    // Fine leaf center vein highlight
    ctx.strokeStyle = `rgba(${Math.min(255, red + 26)}, ${Math.min(255, grn + 30)}, ${blu + 12}, 0.45)`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(r * 0.75, 0);
    ctx.stroke();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Crisp alpha-cutout Araucaria (Monkey-Puzzle Pine) radiating spiky needle whorls */
function makeAraucariaAlphaCard(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(6262);
  ctx.clearRect(0, 0, size, size);

  // Branch arms radiating from center hub
  const arms = 9;
  for (let a = 0; a < arms; a++) {
    const ang = (a / arms) * Math.PI * 2 + (rand() - 0.5) * 0.25;
    const len = 78 + rand() * 36;
    const ex = 128 + Math.cos(ang) * len;
    const ey = 128 + Math.sin(ang) * len;

    ctx.strokeStyle = 'rgba(48, 38, 26, 0.95)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(128, 128);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Spiral overlapping stiff scale-needles along each twig
    const steps = 14;
    for (let s = 2; s <= steps; s++) {
      const t = s / steps;
      const sx = 128 + Math.cos(ang) * len * t;
      const sy = 128 + Math.sin(ang) * len * t;
      const needleLen = (1 - t * 0.42) * (16 + rand() * 10);
      const bright = 0.68 + t * 0.36 + (rand() - 0.5) * 0.2;

      for (const side of [-1, 1]) {
        const na = ang + side * (0.68 + (rand() - 0.5) * 0.22);
        ctx.fillStyle = `rgb(${Math.round(46 * bright)}, ${Math.round(92 * bright)}, ${Math.round(52 * bright)})`;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + Math.cos(na - 0.16) * needleLen * 0.6, sy + Math.sin(na - 0.16) * needleLen * 0.6);
        ctx.lineTo(sx + Math.cos(na) * needleLen, sy + Math.sin(na) * needleLen);
        ctx.lineTo(sx + Math.cos(na + 0.16) * needleLen * 0.6, sy + Math.sin(na + 0.16) * needleLen * 0.6);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Crisp alpha-cutout feathery drooping Bald Cypress needle curtain */
function makeCypressAlphaCard(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(7373);
  ctx.clearRect(0, 0, size, size);

  // Horizontal upper branch bar
  ctx.strokeStyle = 'rgba(66, 52, 36, 0.95)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(14, 34);
  ctx.quadraticCurveTo(128, 22, 242, 42);
  ctx.stroke();

  // Hanging wispy feathery needles with natural daylight gaps
  for (let i = 0; i < 20; i++) {
    const startX = 20 + i * 11.2 + (rand() - 0.5) * 6;
    const startY = 30 + (rand() - 0.5) * 10;
    const drop = 115 + rand() * 98;
    const sway = (rand() - 0.5) * 18;

    ctx.strokeStyle = 'rgba(72, 64, 40, 0.85)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.quadraticCurveTo(startX + sway * 0.5, startY + drop * 0.5, startX + sway, startY + drop);
    ctx.stroke();

    const leaflets = 18;
    for (let j = 1; j < leaflets; j++) {
      const t = j / leaflets;
      const px = startX + sway * t * t;
      const py = startY + drop * t;
      const w = (1 - t * 0.65) * (9 + rand() * 6);
      const warm = 0.72 + (1 - t) * 0.3 + (rand() - 0.5) * 0.2;
      ctx.fillStyle = `rgb(${Math.round(92 * warm)}, ${Math.round(112 * warm)}, ${Math.round(48 * warm)})`;
      ctx.fillRect(px - w, py - 1.5, w * 2, 3);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/** Crisp alpha-cutout serrated pinnate fern frond (used for ferns & cycad palm fronds) */
function makeFernAlphaCard(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const rand = seededRand(8484);
  ctx.clearRect(0, 0, size, size);

  // Central stem (rachis)
  ctx.strokeStyle = '#3c5e24';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(128, 248);
  ctx.lineTo(128, 14);
  ctx.stroke();

  // Pairs of tapering serrated leaflets (pinnae)
  const pairs = 15;
  for (let i = 0; i < pairs; i++) {
    const t = i / (pairs - 1);
    const y = 232 - t * 204;
    const span = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.96) * 102 + 12;
    const thick = (1 - t * 0.5) * 10 + 3;
    const bright = 0.7 + t * 0.38 + (rand() - 0.5) * 0.14;

    for (const side of [-1, 1]) {
      ctx.fillStyle = `rgb(${Math.round(62 * bright)}, ${Math.round(118 * bright)}, ${Math.round(38 * bright)})`;
      ctx.beginPath();
      ctx.moveTo(128, y + 2);
      ctx.quadraticCurveTo(128 + side * span * 0.55, y - thick * 1.1, 128 + side * span, y - 9);
      ctx.quadraticCurveTo(128 + side * span * 0.55, y + thick * 0.65, 128, y + 6);
      ctx.closePath();
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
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
  const dinoDetail = makeDinoDetail(anisotropy);

  const skinTrex = makeDinoSkin('#4a4232', '#231d14', '#7a6f56', '#9b8356', 'bands', 101, anisotropy);
  const skinRaptor = makeDinoSkin('#7c552b', '#23160c', '#c7a976', '#e08d34', 'stripes', 202, anisotropy);
  const skinTrike = makeDinoSkin('#4e5846', '#2a3025', '#877e65', '#a3926d', 'mottled', 303, anisotropy);
  const skinBrachio = makeDinoSkin('#555f4e', '#353d30', '#87856d', '#aca688', 'speckled', 404, anisotropy);
  const skinPara = makeDinoSkin('#3d6660', '#1d312e', '#9da98b', '#d99e3a', 'stripes', 505, anisotropy);

  const leafBroadleaf = makeBroadleafAlphaCard(anisotropy);
  const leafAraucaria = makeAraucariaAlphaCard(anisotropy);
  const leafCypress = makeCypressAlphaCard(anisotropy);
  const leafFern = makeFernAlphaCard(anisotropy);

  const all = [
    contactShadow,
    barkMap,
    barkBump,
    rockBump,
    dinoBump,
    dinoDetail,
    skinTrex,
    skinRaptor,
    skinTrike,
    skinBrachio,
    skinPara,
    leafBroadleaf,
    leafAraucaria,
    leafCypress,
    leafFern,
  ];

  return {
    contactShadow,
    barkMap,
    barkBump,
    rockBump,
    dinoBump,
    dinoDetail,
    skinTrex,
    skinRaptor,
    skinTrike,
    skinBrachio,
    skinPara,
    leafBroadleaf,
    leafAraucaria,
    leafCypress,
    leafFern,
    dispose: () => {
      all.forEach((t) => t.dispose());
    },
  };
}
