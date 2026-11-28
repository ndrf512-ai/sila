// Процедурные текстуры (canvas): фасады с окнами и подсветкой, асфальт, брусчатка,
// витрины, знамёна, флаг, плакаты. Никаких внешних файлов — APK остаётся лёгким.

import * as THREE from 'three';
import { Rng } from '../sim/types';

const rng = new Rng(4242);

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d')! };
}

function tex(c: HTMLCanvasElement, repeat = true, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

function noise(g: CanvasRenderingContext2D, w: number, h: number, amt: number, size = 1) {
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let y = 0; y < h; y += size) for (let x = 0; x < w; x += size) {
    const n = (rng.next() - 0.5) * amt;
    for (let yy = 0; yy < size; yy++) for (let xx = 0; xx < size; xx++) {
      const i = ((y + yy) * w + (x + xx)) * 4;
      if (i >= d.length) continue;
      d[i] += n; d[i + 1] += n; d[i + 2] += n;
    }
  }
  g.putImageData(img, 0, 0);
}

function grime(g: CanvasRenderingContext2D, w: number, h: number, strength: number) {
  // потёки и тёмные пятна
  for (let i = 0; i < 40; i++) {
    const x = rng.range(0, w), y = rng.range(0, h);
    const r = rng.range(10, 60);
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, `rgba(20,18,16,${strength * rng.range(0.3, 1)})`);
    grd.addColorStop(1, 'rgba(20,18,16,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  for (let i = 0; i < 30; i++) {
    const x = rng.range(0, w);
    const y0 = rng.range(0, h * 0.8);
    g.fillStyle = `rgba(25,22,20,${strength * 0.5})`;
    g.fillRect(x, y0, rng.range(1, 3), rng.range(20, 90));
  }
}

export interface FacadeStyle { wall: string; wall2: string; frame: string; glass: string; panel: boolean; tall: boolean; brick?: boolean; cols: number; floors: number }

export const FACADES: Record<string, FacadeStyle> = {
  residential: { wall: '#8d8576', wall2: '#7f786b', frame: '#d8d2c4', glass: '#2a333c', panel: true, tall: false, cols: 4, floors: 4 },
  office: { wall: '#6e7174', wall2: '#64676a', frame: '#2c2f33', glass: '#233038', panel: true, tall: false, cols: 3, floors: 4 },
  ministry: { wall: '#5a5752', wall2: '#524f4b', frame: '#c7bda6', glass: '#1f2a33', panel: false, tall: true, cols: 4, floors: 4 },
  shops: { wall: '#7c5c4a', wall2: '#70533f', frame: '#e1d8c8', glass: '#283039', panel: false, tall: false, brick: true, cols: 4, floors: 4 },
  admin: { wall: '#b5a88e', wall2: '#a99c82', frame: '#e6dcc6', glass: '#202a33', panel: false, tall: true, cols: 4, floors: 4 },
};

/** Фасад 12×12 м: карта цвета и карта свечения окон. */
export function facade(style: FacadeStyle, litFrac: number): { map: THREE.Texture; emissive: THREE.Texture } {
  const S = 512;
  const { c, g } = canvas(S, S);
  const e = canvas(S, S);
  g.fillStyle = style.wall;
  g.fillRect(0, 0, S, S);
  if (style.brick) {
    for (let y = 0; y < S; y += 8) for (let x = (y / 8) % 2 ? -8 : 0; x < S; x += 16) {
      g.fillStyle = rng.chance(0.5) ? style.wall : style.wall2;
      g.fillRect(x + 1, y + 1, 14, 6);
    }
  }
  noise(g, S, S, 18, 2);
  const cw = S / style.cols, fh = S / style.floors;
  if (style.panel) {
    // швы панелей
    g.strokeStyle = 'rgba(40,38,34,0.55)';
    g.lineWidth = 2;
    for (let i = 0; i <= style.cols; i++) { g.beginPath(); g.moveTo(i * cw, 0); g.lineTo(i * cw, S); g.stroke(); }
    for (let j = 0; j <= style.floors; j++) { g.beginPath(); g.moveTo(0, j * fh); g.lineTo(S, j * fh); g.stroke(); }
  } else {
    // карнизы между этажами
    for (let j = 0; j < style.floors; j++) {
      g.fillStyle = 'rgba(255,250,235,0.08)';
      g.fillRect(0, j * fh + fh - 6, S, 4);
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.fillRect(0, j * fh + fh - 2, S, 2);
    }
  }
  e.g.fillStyle = '#000';
  e.g.fillRect(0, 0, S, S);
  for (let i = 0; i < style.cols; i++) for (let j = 0; j < style.floors; j++) {
    const ww = cw * (style.tall ? 0.42 : 0.5), wh = fh * (style.tall ? 0.64 : 0.5);
    const x = i * cw + (cw - ww) / 2, y = j * fh + (fh - wh) / 2 - fh * 0.04;
    // откос/тень
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(x - 3, y - 3, ww + 6, wh + 6);
    g.fillStyle = style.frame;
    g.fillRect(x - 2, y - 2, ww + 4, wh + 4);
    const lit = rng.chance(litFrac);
    const warm = rng.chance(0.78);
    const grd = g.createLinearGradient(x, y, x + ww, y + wh);
    if (lit) {
      grd.addColorStop(0, warm ? '#c9a56e' : '#9fb3c8');
      grd.addColorStop(1, warm ? '#8a6a3e' : '#6e8096');
    } else {
      grd.addColorStop(0, '#3b4a57');
      grd.addColorStop(0.5, style.glass);
      grd.addColorStop(1, '#151b21');
    }
    g.fillStyle = grd;
    g.fillRect(x, y, ww, wh);
    // переплёт
    g.fillStyle = style.frame;
    g.fillRect(x + ww / 2 - 1.5, y, 3, wh);
    g.fillRect(x, y + wh * 0.32, ww, 2.5);
    // шторы
    if (rng.chance(0.45)) {
      g.fillStyle = lit ? 'rgba(240,210,160,0.45)' : 'rgba(150,140,120,0.35)';
      g.fillRect(x + 2, y + 2, ww * rng.range(0.15, 0.3), wh - 4);
      g.fillRect(x + ww - ww * rng.range(0.15, 0.3) - 2, y + 2, ww * 0.2, wh - 4);
    }
    // подоконник
    g.fillStyle = 'rgba(230,225,210,0.6)';
    g.fillRect(x - 4, y + wh + 2, ww + 8, 4);
    if (lit) {
      e.g.fillStyle = warm ? `rgb(${200 + rng.int(0, 55)},${150 + rng.int(0, 40)},${80 + rng.int(0, 30)})` : 'rgb(150,175,210)';
      e.g.globalAlpha = rng.range(0.45, 1);
      e.g.fillRect(x, y, ww, wh);
      e.g.globalAlpha = 1;
      e.g.fillStyle = '#000';
      e.g.fillRect(x + ww / 2 - 1.5, y, 3, wh);
      e.g.fillRect(x, y + wh * 0.32, ww, 2.5);
    }
  }
  grime(g, S, S, 0.22);
  return { map: tex(c), emissive: tex(e.c) };
}

const SHOP_NAMES = ['ГАСТРОНОМ', 'АПТЕКА', 'ХЛЕБ', 'КНИГИ', 'ОПТИКА', 'ПОЧТА', 'ОВОЩИ', 'ЧАСЫ', 'ТКАНИ', 'СТОЛОВАЯ', 'ПАРИКМАХЕРСКАЯ', 'ГАЗЕТЫ'];

/** Первый этаж с витринами и вывесками, 24×4 м. */
export function shopBand(): { map: THREE.Texture; emissive: THREE.Texture } {
  const W = 1024, H = 170;
  const { c, g } = canvas(W, H);
  const e = canvas(W, H);
  g.fillStyle = '#4a4540'; g.fillRect(0, 0, W, H);
  noise(g, W, H, 14, 2);
  e.g.fillStyle = '#000'; e.g.fillRect(0, 0, W, H);
  const n = 3;
  for (let i = 0; i < n; i++) {
    const x0 = i * (W / n) + 14, w = W / n - 28;
    // вывеска
    const name = SHOP_NAMES[rng.int(0, SHOP_NAMES.length - 1)];
    g.fillStyle = '#1d1f22'; g.fillRect(x0, 8, w, 34);
    const col = rng.pick(['#e8d29a', '#d9e6f2', '#f0b27a', '#c8e0b0']);
    g.fillStyle = col; g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(name, x0 + w / 2, 26);
    e.g.fillStyle = col; e.g.font = 'bold 26px sans-serif'; e.g.textAlign = 'center'; e.g.textBaseline = 'middle';
    if (rng.chance(0.8)) e.g.fillText(name, x0 + w / 2, 26);
    // витрина
    const lit = rng.chance(0.7);
    const grd = g.createLinearGradient(0, 50, 0, H - 10);
    grd.addColorStop(0, lit ? '#d7c08f' : '#2e3a44');
    grd.addColorStop(1, lit ? '#7a6644' : '#12171c');
    g.fillStyle = '#d0c8b8'; g.fillRect(x0 - 3, 48, w + 6, H - 54);
    g.fillStyle = grd; g.fillRect(x0, 51, w, H - 60);
    g.fillStyle = '#d0c8b8';
    for (let k = 1; k < 3; k++) g.fillRect(x0 + (w * k) / 3 - 2, 51, 4, H - 60);
    // силуэты товаров
    for (let k = 0; k < 10; k++) {
      g.fillStyle = `rgba(30,25,20,${rng.range(0.2, 0.5)})`;
      g.fillRect(x0 + rng.range(5, w - 30), H - rng.range(25, 60), rng.range(10, 26), rng.range(10, 40));
    }
    if (lit) { e.g.globalAlpha = 0.55; e.g.fillStyle = '#c9a46a'; e.g.fillRect(x0, 51, w, H - 60); e.g.globalAlpha = 1; }
  }
  const map = tex(c), emissive = tex(e.c);
  return { map, emissive };
}

export function asphalt(): THREE.Texture {
  const S = 512;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#3a3b3d'; g.fillRect(0, 0, S, S);
  noise(g, S, S, 30, 1);
  noise(g, S, S, 14, 4);
  // заплаты и трещины
  for (let i = 0; i < 6; i++) {
    g.fillStyle = `rgba(${rng.chance(0.5) ? '20,20,22' : '70,70,72'},${rng.range(0.15, 0.35)})`;
    g.fillRect(rng.range(0, S), rng.range(0, S), rng.range(40, 140), rng.range(30, 100));
  }
  g.strokeStyle = 'rgba(15,15,15,0.5)'; g.lineWidth = 1.2;
  for (let i = 0; i < 14; i++) {
    let x = rng.range(0, S), y = rng.range(0, S);
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 8; k++) { x += rng.range(-18, 18); y += rng.range(-18, 18); g.lineTo(x, y); }
    g.stroke();
  }
  return tex(c);
}

/** Брусчатка/гранитные плиты: size — плиток на текстуру. */
export function paving(base: [number, number, number], tiles: number, offsetRows = true): THREE.Texture {
  const S = 512;
  const { c, g } = canvas(S, S);
  g.fillStyle = `rgb(${base[0] - 38},${base[1] - 38},${base[2] - 38})`; g.fillRect(0, 0, S, S);
  const ts = S / tiles;
  for (let j = 0; j < tiles; j++) for (let i = 0; i < tiles + 1; i++) {
    const off = offsetRows && j % 2 ? ts / 2 : 0;
    const v = rng.range(-12, 12);
    g.fillStyle = `rgb(${base[0] + v},${base[1] + v},${base[2] + v})`;
    g.fillRect(i * ts - off + 0.8, j * ts + 0.8, ts - 1.6, ts - 1.6);
  }
  noise(g, S, S, 16, 1);
  grime(g, S, S, 0.12);
  return tex(c);
}

export function radialGlow(inner: string, outer = 'rgba(0,0,0,0)'): THREE.Texture {
  const S = 128;
  const { c, g } = canvas(S, S);
  const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grd.addColorStop(0, inner);
  grd.addColorStop(1, outer);
  g.fillStyle = grd; g.fillRect(0, 0, S, S);
  return tex(c, false);
}

/** Эмблема вымышленного государства: щит с шевронами и звездой. */
export function drawEmblem(g: CanvasRenderingContext2D, cx: number, cy: number, s: number, gold = '#d6b46a') {
  g.save();
  g.translate(cx, cy);
  g.fillStyle = '#2b3036'; g.strokeStyle = gold; g.lineWidth = s * 0.04;
  g.beginPath();
  g.moveTo(-s * 0.4, -s * 0.45); g.lineTo(s * 0.4, -s * 0.45); g.lineTo(s * 0.4, s * 0.05); g.lineTo(0, s * 0.5); g.lineTo(-s * 0.4, s * 0.05); g.closePath();
  g.fill(); g.stroke();
  g.fillStyle = '#b33a2a';
  for (let k = 0; k < 2; k++) {
    const y = -s * 0.1 + k * s * 0.18;
    g.beginPath(); g.moveTo(-s * 0.3, y); g.lineTo(0, y + s * 0.12); g.lineTo(s * 0.3, y); g.lineTo(s * 0.3, y + s * 0.06); g.lineTo(0, y + s * 0.18); g.lineTo(-s * 0.3, y + s * 0.06); g.closePath(); g.fill();
    g.fillStyle = gold;
  }
  g.fillStyle = gold;
  g.beginPath();
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5, r = k % 2 ? s * 0.05 : s * 0.12;
    g.lineTo(Math.cos(a) * r, -s * 0.28 + Math.sin(a) * r);
  }
  g.closePath(); g.fill();
  g.restore();
}

export function banner(text: string): THREE.Texture {
  const W = 256, H = 1024;
  const { c, g } = canvas(W, H);
  const grd = g.createLinearGradient(0, 0, W, 0);
  grd.addColorStop(0, '#6e1d17'); grd.addColorStop(0.5, '#8f2a20'); grd.addColorStop(1, '#6e1d17');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  g.fillStyle = '#d6b46a'; g.fillRect(14, 0, 6, H); g.fillRect(W - 20, 0, 6, H);
  drawEmblem(g, W / 2, 230, 190);
  g.fillStyle = '#e8d6a4'; g.font = 'bold 46px serif'; g.textAlign = 'center';
  const words = text.split(' ');
  words.forEach((wd, i) => g.fillText(wd, W / 2, 480 + i * 70));
  for (let y = 0; y < H; y += 3) { g.fillStyle = `rgba(0,0,0,${0.03 + (y % 9 === 0 ? 0.03 : 0)})`; g.fillRect(0, y, W, 1); }
  return tex(c, false);
}

export function slogan(text: string): THREE.Texture {
  const W = 1024, H = 128;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#7d2219'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#d6b46a'; g.fillRect(0, 6, W, 4); g.fillRect(0, H - 10, W, 4);
  g.fillStyle = '#ecdcae'; g.font = 'bold 64px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, W / 2, H / 2 + 2);
  return tex(c, false);
}

export function plaque(text: string): THREE.Texture {
  const W = 1024, H = 96;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#3a3329'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#d8bd7c'; g.font = 'bold 62px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, W / 2, H / 2 + 3);
  return tex(c, false);
}

export function flag(): THREE.Texture {
  const W = 256, H = 160;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#3a4048'; g.fillRect(0, 0, W, H / 3);
  g.fillStyle = '#e4dfd2'; g.fillRect(0, H / 3, W, H / 3);
  g.fillStyle = '#8f2a20'; g.fillRect(0, (2 * H) / 3, W, H / 3);
  drawEmblem(g, W * 0.28, H / 2, 90);
  return tex(c, false);
}

const PLACARDS = ['ПРАВДУ!', 'ХЛЕБ И ЗАКОН', 'МЫ — НАРОД', 'ГОЛОС ГОРОДУ', 'ВЕРНИТЕ ЗАВОД', 'НЕТ ПРОИЗВОЛУ', 'ОТВЕТЬТЕ НАМ', 'ЗАРПЛАТУ!'];

export function placards(): THREE.Texture {
  const W = 512, H = 512;
  const { c, g } = canvas(W, H);
  for (let i = 0; i < 8; i++) {
    const x = (i % 4) * 128, y = Math.floor(i / 4) * 256;
    g.fillStyle = rng.pick(['#e9e3d2', '#f0e9c8', '#dfe6e8', '#efe0d0']);
    g.fillRect(x + 2, y + 2, 124, 252);
    g.fillStyle = rng.pick(['#20201e', '#7a1f17', '#1e2a52']);
    g.font = 'bold 26px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const words = PLACARDS[i].split(' ');
    words.forEach((w, k) => g.fillText(w, x + 64, y + 128 + (k - (words.length - 1) / 2) * 34, 118));
  }
  return tex(c, false);
}

export function lightBarGlow(): THREE.Texture { return radialGlow('rgba(255,255,255,1)'); }

export function smokeSprite(): THREE.Texture {
  const S = 128;
  const { c, g } = canvas(S, S);
  for (let i = 0; i < 14; i++) {
    const x = S / 2 + rng.range(-20, 20), y = S / 2 + rng.range(-20, 20), r = rng.range(20, 50);
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(200,200,200,0.18)');
    grd.addColorStop(1, 'rgba(200,200,200,0)');
    g.fillStyle = grd; g.fillRect(0, 0, S, S);
  }
  return tex(c, false);
}

const FACADE_CACHE = new Map<string, { map: THREE.Texture; emissive: THREE.Texture }>();
export function facades(kind: string) {
  let f = FACADE_CACHE.get(kind);
  if (!f) { f = facade(FACADES[kind] ?? FACADES.office, kind === 'admin' ? 0.4 : kind === 'ministry' ? 0.22 : 0.34); FACADE_CACHE.set(kind, f); }
  return f;
}
