// Процедурные люди: скелет из 20 костей, одна скин-геометрия на шаблон экипировки,
// цвета — через палитру в шейдере (одна геометрия на всех людей с одинаковой экипировкой,
// у каждого — своя палитра). Суставы смешиваются по весам — без «манекенных» шарниров.

import * as THREE from 'three';

export const B = {
  root: 0, hips: 1, spine: 2, chest: 3, neck: 4, head: 5,
  shL: 6, uaL: 7, faL: 8, hL: 9, shR: 10, uaR: 11, faR: 12, hR: 13,
  thL: 14, shinL: 15, ftL: 16, thR: 17, shinR: 18, ftR: 19,
} as const;
export const BONE_COUNT = 20;

/** Положения суставов в позе привязки (модель смотрит на +Z, левая рука — +X). */
export const REST: Record<number, [number, number, number]> = {
  [B.root]: [0, 0, 0],
  [B.hips]: [0, 0.96, 0],
  [B.spine]: [0, 1.08, 0],
  [B.chest]: [0, 1.27, 0],
  [B.neck]: [0, 1.48, 0],
  [B.head]: [0, 1.58, 0.005],
  [B.shL]: [0.04, 1.42, 0], [B.uaL]: [0.185, 1.43, 0], [B.faL]: [0.205, 1.15, 0], [B.hL]: [0.215, 0.895, 0.01],
  [B.shR]: [-0.04, 1.42, 0], [B.uaR]: [-0.185, 1.43, 0], [B.faR]: [-0.205, 1.15, 0], [B.hR]: [-0.215, 0.895, 0.01],
  [B.thL]: [0.095, 0.915, 0], [B.shinL]: [0.095, 0.495, 0.012], [B.ftL]: [0.095, 0.08, -0.01],
  [B.thR]: [-0.095, 0.915, 0], [B.shinR]: [-0.095, 0.495, 0.012], [B.ftR]: [-0.095, 0.08, -0.01],
};
const PARENT: number[] = [-1, 0, 1, 2, 3, 4, 3, 6, 7, 8, 3, 10, 11, 12, 1, 14, 15, 1, 17, 18];

// Слоты палитры
export const S = { skin: 0, hair: 1, top: 2, bottom: 3, boots: 4, armor: 5, helmet: 6, accent: 7, accent2: 8, gloves: 9, dark: 10, metal: 11 } as const;
export const SLOTS = 12;

export type Outfit =
  | 'commander' | 'deputy' | 'leader' | 'operator' | 'observer' | 'medic' | 'driver' | 'ally' | 'ally_lead'
  | 'civ_m_coat' | 'civ_m_jacket' | 'civ_f_coat' | 'civ_f_jacket' | 'civ_m_hood';

// ------------------------------------------------------------------ сборщик

type W = [number, number][]; // (кость, вес)

class Builder {
  pos: number[] = []; nrm: number[] = []; slot: number[] = []; si: number[] = []; sw: number[] = []; idx: number[] = [];
  private v = new THREE.Vector3();
  private n = new THREE.Vector3();
  add(g: THREE.BufferGeometry, slot: number, m: THREE.Matrix4, weights: (p: THREE.Vector3) => W) {
    const gg = g.index ? g : g;
    const p = gg.attributes.position, nn = gg.attributes.normal;
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const base = this.pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      this.v.fromBufferAttribute(p, i).applyMatrix4(m);
      this.n.fromBufferAttribute(nn, i).applyMatrix3(nm).normalize();
      this.pos.push(this.v.x, this.v.y, this.v.z);
      this.nrm.push(this.n.x, this.n.y, this.n.z);
      this.slot.push(slot);
      const w = weights(this.v).slice(0, 4);
      let tot = 0;
      for (const [, x] of w) tot += x;
      for (let k = 0; k < 4; k++) {
        this.si.push(w[k] ? w[k][0] : 0);
        this.sw.push(w[k] ? w[k][1] / tot : 0);
      }
    }
    if (gg.index) for (let i = 0; i < gg.index.count; i++) this.idx.push(base + gg.index.getX(i));
    else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    g.dispose();
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('slot', new THREE.Float32BufferAttribute(this.slot, 1));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    g.boundingSphere!.radius = 1.4;
    g.boundingSphere!.center.set(0, 0.95, 0);
    return g;
  }
}

const V = (a: [number, number, number]) => new THREE.Vector3(...a);
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Веса конечности: кость seg от p0 до p1, к концу — плавно в дочернюю, к началу — в родительскую. */
function limbW(bone: number, parent: number, child: number | null, p0: THREE.Vector3, p1: THREE.Vector3, blendIn = 0.12, blendOut = 0.16) {
  const d = new THREE.Vector3().subVectors(p1, p0);
  const L = d.length();
  d.normalize();
  const tmp = new THREE.Vector3();
  return (p: THREE.Vector3): W => {
    const t = tmp.subVectors(p, p0).dot(d) / L;
    const out: W = [];
    const wp = (1 - smooth(-blendIn, blendIn, t)) * 0.5;
    const wc = child !== null ? smooth(1 - blendOut, 1 + blendOut, t) * 0.5 : 0;
    out.push([bone, 1 - wp - wc]);
    if (wp > 0.001) out.push([parent, wp]);
    if (wc > 0.001 && child !== null) out.push([child, wc]);
    return out;
  };
}

/** Вертикальное смешивание по контрольным высотам (торс). */
function heightW(ctrl: [number, number][]) {
  return (p: THREE.Vector3): W => {
    if (p.y <= ctrl[0][0]) return [[ctrl[0][1], 1]];
    for (let i = 1; i < ctrl.length; i++) {
      if (p.y <= ctrl[i][0]) {
        const t = smooth(0, 1, (p.y - ctrl[i - 1][0]) / (ctrl[i][0] - ctrl[i - 1][0]));
        if (ctrl[i][1] === ctrl[i - 1][1]) return [[ctrl[i][1], 1]];
        return [[ctrl[i - 1][1], 1 - t], [ctrl[i][1], t]];
      }
    }
    return [[ctrl[ctrl.length - 1][1], 1]];
  };
}

const one = (b: number) => (): W => [[b, 1]];

/** Конус-капсула между двумя точками. */
function taper(r0: number, r1: number, len: number, seg: number, rings: number): THREE.BufferGeometry {
  const g = new THREE.CapsuleGeometry(1, len, Math.max(2, Math.floor(seg / 3)), seg);
  // приводим к радиусам r0 сверху, r1 снизу (капсула по Y, центр 0)
  const p = g.attributes.position;
  const half = len / 2 + 1;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const t = (y + half) / (2 * half); // 0 низ .. 1 верх
    const r = r1 + (r0 - r1) * t;
    p.setX(i, p.getX(i) * r);
    p.setZ(i, p.getZ(i) * r);
    // концевые полусферы — масштабируем по своему радиусу
    if (Math.abs(y) > len / 2) {
      const cap = y > 0 ? r0 : r1;
      p.setY(i, Math.sign(y) * (len / 2 + (Math.abs(y) - len / 2) * cap));
    }
  }
  void rings;
  g.computeVertexNormals();
  return g;
}

/** Матрица: ось Y сегмента от a к b, центр посередине. */
function segM(a: THREE.Vector3, b: THREE.Vector3, ox = 0, oz = 0): THREE.Matrix4 {
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  mid.x += ox; mid.z += oz;
  const dir = new THREE.Vector3().subVectors(a, b).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  return new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
}
const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

function lathe(profile: [number, number][], seg: number, sx = 1, sz = 0.68): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
  g.scale(sx, 1, sz);
  g.computeVertexNormals();
  return g;
}

function roundBox(w: number, h: number, d: number, seg = 1): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, seg, seg, seg);
  // слегка скругляем: тянем вершины к эллипсоиду
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = new THREE.Vector3(v.x / (w / 2), v.y / (h / 2), v.z / (d / 2));
    const l = n.length();
    if (l > 1.2) v.multiplyScalar(1 - (l - 1.2) * 0.08);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ шаблоны

interface Kit {
  helmet?: 'riot' | 'riot_stripe' | 'officer_helmet' | 'beret' | 'cap' | 'none' | 'beanie' | 'flatcap' | 'hood';
  armor?: 'riot' | 'vest' | 'slim' | 'none';
  coat?: 'long' | 'short' | 'none';
  female?: boolean;
  gloves?: boolean;
  hair?: 'short' | 'long' | 'bald' | 'none';
  insignia?: 'commander' | 'deputy' | 'leader' | 'medic' | 'none';
  radio?: boolean;
  belt?: boolean;
  scarf?: boolean;
}

const KITS: Record<Outfit, Kit> = {
  commander: { helmet: 'beret', armor: 'slim', gloves: true, hair: 'short', insignia: 'commander', radio: true, belt: true },
  deputy: { helmet: 'officer_helmet', armor: 'vest', gloves: true, hair: 'none', insignia: 'deputy', radio: true, belt: true },
  leader: { helmet: 'riot_stripe', armor: 'riot', gloves: true, hair: 'none', insignia: 'leader', radio: true, belt: true },
  operator: { helmet: 'riot', armor: 'riot', gloves: true, hair: 'none', belt: true },
  observer: { helmet: 'cap', armor: 'vest', gloves: true, hair: 'short', radio: true, belt: true },
  medic: { helmet: 'cap', armor: 'vest', gloves: false, hair: 'long', insignia: 'medic', female: true, belt: true },
  driver: { helmet: 'cap', armor: 'none', gloves: false, hair: 'short', belt: true },
  ally: { helmet: 'officer_helmet', armor: 'riot', gloves: true, hair: 'none', belt: true },
  ally_lead: { helmet: 'officer_helmet', armor: 'vest', gloves: true, hair: 'none', radio: true, belt: true },
  civ_m_coat: { coat: 'long', hair: 'short', helmet: 'none', scarf: true },
  civ_m_jacket: { coat: 'short', hair: 'short', helmet: 'none', scarf: true },
  civ_f_coat: { coat: 'long', hair: 'long', female: true, helmet: 'none', scarf: true },
  civ_f_jacket: { coat: 'short', hair: 'long', female: true, helmet: 'none', scarf: true },
  civ_m_hood: { coat: 'short', hair: 'short', helmet: 'beanie', scarf: true },
};

function buildTemplate(outfit: Outfit, lod: 0 | 1): THREE.BufferGeometry {
  const k = KITS[outfit];
  const q = lod === 0 ? 1 : 0.5;
  const seg = (n: number) => Math.max(4, Math.round(n * q));
  const b = new Builder();
  const P = (i: number) => V(REST[i]);
  const fem = !!k.female;

  // --- торс
  const torsoProfile: [number, number][] = fem
    ? [[0.04, 0.85], [0.16, 0.9], [0.18, 0.98], [0.145, 1.09], [0.15, 1.2], [0.17, 1.3], [0.175, 1.39], [0.13, 1.46], [0.06, 1.5]]
    : [[0.04, 0.85], [0.15, 0.9], [0.165, 0.98], [0.155, 1.08], [0.168, 1.2], [0.19, 1.32], [0.198, 1.4], [0.14, 1.47], [0.06, 1.5]];
  const torsoW = heightW([[0.92, B.hips], [1.02, B.hips], [1.14, B.spine], [1.3, B.chest], [1.47, B.chest], [1.51, B.neck]]);
  b.add(lathe(torsoProfile, seg(14)), S.top, at(0, 0, 0), torsoW);
  // таз/брюки
  b.add(lathe([[0.03, 0.83], [0.145, 0.86], [0.16, 0.92], [0.162, 1.0], [0.04, 1.02]], seg(12)), S.bottom, at(0, 0, 0), one(B.hips));

  // --- шея и голова
  b.add(new THREE.CylinderGeometry(0.052, 0.058, 0.13, seg(10), 1, true), S.skin, at(0, 1.53, 0.008), heightW([[1.48, B.chest], [1.52, B.neck], [1.58, B.head]]));
  const head = new THREE.SphereGeometry(0.105, seg(16), seg(12));
  b.add(head, S.skin, at(0, 1.685, 0.018, 0, 0, 0, fem ? 0.9 : 0.94, 1.12, 1.0), one(B.head));
  // челюсть/подбородок
  b.add(new THREE.SphereGeometry(0.07, seg(10), seg(6)), S.skin, at(0, 1.615, 0.045, 0, 0, 0, fem ? 0.95 : 1.1, 0.75, 1), one(B.head));
  // нос, уши, глаза, брови
  b.add(new THREE.BoxGeometry(0.024, 0.045, 0.032), S.skin, at(0, 1.675, 0.118, -0.3), one(B.head));
  b.add(new THREE.BoxGeometry(0.04, 0.007, 0.01), S.dark, at(0, 1.628, 0.112), one(B.head));
  if (lod === 0) {
    for (const sx of [1, -1]) {
      b.add(new THREE.SphereGeometry(0.022, 6, 4), S.skin, at(sx * 0.098, 1.685, 0.01, 0, 0, 0, 0.5, 1, 0.9), one(B.head));
      b.add(new THREE.SphereGeometry(0.019, 8, 6), S.dark, at(sx * 0.036, 1.703, 0.093, 0, 0, 0, 1.2, 0.75, 0.6), one(B.head));
      b.add(new THREE.SphereGeometry(0.011, 6, 4), S.accent2 === S.accent2 ? S.dark : S.dark, at(sx * 0.036, 1.704, 0.101), one(B.head));
      b.add(new THREE.BoxGeometry(0.042, 0.012, 0.016), S.hair, at(sx * 0.037, 1.728, 0.103, 0, 0, sx * 0.14), one(B.head));
      b.add(new THREE.SphereGeometry(0.03, 6, 4), S.skin, at(sx * 0.05, 1.655, 0.085, 0, 0, 0, 1, 0.6, 0.6), one(B.head));
    }
  }

  // --- волосы
  if (k.hair === 'short') b.add(new THREE.SphereGeometry(0.111, seg(14), seg(8), 0, Math.PI * 2, 0, Math.PI * 0.42), S.hair, at(0, 1.695, 0.005, -0.25, 0, 0, 0.96, 1.08, 1.04), one(B.head));
  if (k.hair === 'long') {
    b.add(new THREE.SphereGeometry(0.115, seg(14), seg(8), 0, Math.PI * 2, 0, Math.PI * 0.55), S.hair, at(0, 1.69, -0.005, -0.3, 0, 0, 0.98, 1.1, 1.06), one(B.head));
    b.add(roundBox(0.19, 0.2, 0.07), S.hair, at(0, 1.6, -0.075, 0.1), heightW([[1.5, B.chest], [1.6, B.head]]));
  }

  // --- руки
  for (const side of [1, -1] as const) {
    const L = side > 0;
    const sh = L ? B.shL : B.shR, ua = L ? B.uaL : B.uaR, fa = L ? B.faL : B.faR, h = L ? B.hL : B.hR;
    const p0 = P(ua), p1 = P(fa), p2 = P(h);
    b.add(taper(0.066, 0.055, p0.distanceTo(p1) - 0.04, seg(10), 3), S.top, segM(p0, p1), limbW(ua, sh, fa, p0, p1, 0.12, 0.18));
    b.add(taper(0.054, 0.042, p1.distanceTo(p2) - 0.03, seg(9), 3), S.top, segM(p1, p2), limbW(fa, ua, h, p1, p2, 0.16, 0.12));
    // плечо (дельта)
    b.add(new THREE.SphereGeometry(0.078, seg(10), seg(8)), S.top, at(side * 0.172, 1.42, 0, 0, 0, 0, 1, 0.9, 0.95), (p) => [[ua, 0.55], [B.chest, 0.45]]);
    // кисть
    const handSlot = k.gloves ? S.gloves : S.skin;
    b.add(roundBox(0.068, 0.085, 0.036, 1), handSlot, at(p2.x + side * 0.004, p2.y - 0.058, p2.z + 0.006), one(h));
    b.add(roundBox(0.024, 0.05, 0.026), handSlot, at(p2.x - side * 0.008, p2.y - 0.035, p2.z + 0.032, 0.4, 0, -side * 0.35), one(h));
  }

  // --- ноги
  for (const side of [1, -1] as const) {
    const L = side > 0;
    const th = L ? B.thL : B.thR, sn = L ? B.shinL : B.shinR, ft = L ? B.ftL : B.ftR;
    const p0 = P(th), p1 = P(sn), p2 = P(ft);
    b.add(taper(fem ? 0.1 : 0.096, 0.066, p0.distanceTo(p1) - 0.05, seg(10), 3), S.bottom, segM(p0, p1), limbW(th, B.hips, sn, p0, p1, 0.1, 0.14));
    b.add(taper(0.064, 0.048, p1.distanceTo(p2) - 0.04, seg(9), 3), S.bottom, segM(p1, p2), limbW(sn, th, ft, p1, p2, 0.12, 0.1));
    // обувь: голенище + стопа
    const boot = k.armor && k.armor !== 'none' || outfit === 'driver' || outfit === 'observer' || outfit === 'medic' || outfit === 'commander';
    if (boot) b.add(new THREE.CylinderGeometry(0.05, 0.052, 0.2, seg(9)), S.boots, at(p2.x, 0.15, p2.z), (pp) => [[ft, smooth(0.25, 0.1, pp.y)], [sn, 1 - smooth(0.25, 0.1, pp.y)]]);
    b.add(roundBox(0.104, 0.09, 0.27, 1), S.boots, at(p2.x, 0.047, p2.z + 0.065), one(ft));
  }

  // --- пальто/куртка
  if (k.coat === 'long') {
    b.add(lathe([[0.17, 0.52], [0.18, 0.7], [0.175, 0.9], [0.172, 1.0], [0.16, 1.08]], seg(14), 1.02, 0.78), S.top, at(0, 0, 0), (p) => {
      const lw = p.y < 0.85 ? smooth(0.85, 0.55, p.y) * 0.4 : 0;
      return p.x > 0 ? [[B.hips, 1 - lw], [B.thL, lw]] : [[B.hips, 1 - lw], [B.thR, lw]];
    });
    // воротник
    b.add(new THREE.TorusGeometry(0.07, 0.025, 6, seg(12)), S.top, at(0, 1.49, 0.01, Math.PI / 2 + 0.2), one(B.chest));
  } else if (k.coat === 'short') {
    b.add(lathe([[0.175, 0.88], [0.18, 0.98], [0.172, 1.06]], seg(14), 1.02, 0.78), S.top, at(0, 0, 0), one(B.hips));
    b.add(new THREE.TorusGeometry(0.068, 0.022, 6, seg(12)), S.top, at(0, 1.49, 0.01, Math.PI / 2 + 0.2), one(B.chest));
  }

  if (k.scarf) {
    b.add(new THREE.TorusGeometry(0.068, 0.03, 6, seg(12)), S.accent, at(0, 1.5, 0.012, Math.PI / 2 + 0.25), heightW([[1.48, B.chest], [1.53, B.neck]]));
    b.add(roundBox(0.07, 0.16, 0.025), S.accent, at(0.05, 1.38, 0.17, 0.1, 0, 0.1), one(B.chest));
  }
  // --- бронежилет/разгрузка
  const vestW = heightW([[1.02, B.hips], [1.1, B.spine], [1.3, B.chest]]);
  if (k.armor === 'riot') {
    b.add(lathe([[0.17, 1.0], [0.18, 1.08], [0.195, 1.22], [0.212, 1.36], [0.19, 1.43], [0.12, 1.47]], seg(14), 1.06, 0.82), S.armor, at(0, 0, 0.004), vestW);
    b.add(roundBox(0.3, 0.3, 0.05, 1), S.armor, at(0, 1.27, 0.14, 0.05), one(B.chest));
    // наплечники, налокотники, щитки
    for (const side of [1, -1] as const) {
      const ua = side > 0 ? B.uaL : B.uaR, fa = side > 0 ? B.faL : B.faR, sn = side > 0 ? B.shinL : B.shinR, th = side > 0 ? B.thL : B.thR;
      b.add(new THREE.SphereGeometry(0.085, seg(10), seg(6), 0, Math.PI * 2, 0, Math.PI * 0.5), S.armor, at(side * 0.19, 1.43, 0, 0, 0, side * -0.5, 1, 0.8, 1.05), (p) => [[ua, 0.7], [B.chest, 0.3]]);
      const fp = V(REST[fa]), hp = V(REST[side > 0 ? B.hL : B.hR]);
      b.add(roundBox(0.072, 0.2, 0.08), S.armor, segM(fp, hp, side * 0.004, 0.012), one(fa));
      const kp = V(REST[sn]), ap = V(REST[side > 0 ? B.ftL : B.ftR]);
      b.add(roundBox(0.09, 0.3, 0.06), S.armor, segM(kp, ap, 0, 0.045), one(sn));
      b.add(new THREE.SphereGeometry(0.058, seg(8), seg(6)), S.armor, at(kp.x, kp.y, kp.z + 0.05, 0, 0, 0, 1, 1, 0.7), (p) => [[sn, 0.6], [th, 0.4]]);
      b.add(roundBox(0.12, 0.2, 0.05), S.armor, at(side * 0.1, 0.72, 0.08, -0.05), one(th));
    }
  } else if (k.armor === 'vest' || k.armor === 'slim') {
    const slim = k.armor === 'slim';
    b.add(lathe([[0.168, 1.02], [0.172, 1.1], [0.188, 1.24], [0.2, 1.36], [0.17, 1.42], [0.11, 1.45]], seg(14), 1.04, slim ? 0.76 : 0.8), S.armor, at(0, 0, 0.004), vestW);
    // подсумки
    const pouches: [number, number][] = slim ? [[-0.09, 1.16], [0.0, 1.16], [0.09, 1.16]] : [[-0.11, 1.15], [-0.04, 1.15], [0.04, 1.15], [0.11, 1.15]];
    for (const [x, y] of pouches) b.add(roundBox(0.06, 0.08, 0.04), S.armor, at(x, y, 0.15), one(B.spine));
  }

  // --- ремень, дубинка, рация
  if (k.belt) {
    b.add(new THREE.TorusGeometry(0.162, 0.022, 4, seg(16)), S.dark, at(0, 0.99, 0.0, Math.PI / 2, 0, 0, 1, 0.74, 1), one(B.hips));
    b.add(new THREE.BoxGeometry(0.05, 0.04, 0.02), S.metal, at(0, 0.99, 0.125), one(B.hips));
    if (k.armor === 'riot') b.add(new THREE.CylinderGeometry(0.016, 0.016, 0.55, 6), S.dark, at(-0.17, 0.84, -0.02, 0.15, 0, 0.12), one(B.hips));
  }
  if (k.radio) {
    b.add(roundBox(0.05, 0.1, 0.035), S.dark, at(0.1, 1.33, 0.17, 0.1), one(B.chest));
    b.add(new THREE.CylinderGeometry(0.005, 0.005, 0.1, 4), S.dark, at(0.115, 1.41, 0.165), one(B.chest));
  }

  // --- знаки различия
  if (k.insignia === 'commander') {
    // нарукавная повязка (левая рука), шевроны, погоны, нагрудный знак
    const ua = V(REST[B.uaL]), fa = V(REST[B.faL]);
    const m = segM(ua, fa); m.multiply(new THREE.Matrix4().makeTranslation(0, 0.02, 0));
    b.add(new THREE.CylinderGeometry(0.06, 0.058, 0.075, seg(12), 1, true), S.accent, m, one(B.uaL));
    const m2 = segM(ua, fa); m2.multiply(new THREE.Matrix4().makeTranslation(0, 0.02, 0));
    b.add(new THREE.CylinderGeometry(0.0612, 0.0612, 0.012, seg(12), 1, true), S.accent2, m2, one(B.uaL));
    for (const side of [1, -1]) {
      b.add(new THREE.BoxGeometry(0.06, 0.008, 0.11), S.dark, at(side * 0.13, 1.465, 0, 0, 0, side * -0.25), one(B.chest));
      for (let i = 0; i < 2; i++) b.add(new THREE.BoxGeometry(0.014, 0.006, 0.014), S.accent2, at(side * (0.12 + i * 0.022), 1.472 - i * 0.005, 0.02, 0, 0.7, side * -0.25), one(B.chest));
    }
    b.add(new THREE.BoxGeometry(0.075, 0.05, 0.01), S.dark, at(-0.08, 1.33, 0.185), one(B.chest));
    for (let i = 0; i < 4; i++) b.add(new THREE.BoxGeometry(0.012, 0.012, 0.008), S.accent2, at(-0.105 + i * 0.017, 1.335, 0.191, 0, 0, 0.785), one(B.chest));
    // шеврон отряда на правом плече
    b.add(new THREE.BoxGeometry(0.008, 0.07, 0.055), S.accent2, at(-0.24, 1.33, 0, 0, 0, -0.08), one(B.uaR));
    // планшет/карта на бедре
    b.add(roundBox(0.16, 0.2, 0.03), S.dark, at(0.21, 0.88, 0.02, 0, 0, 0.1), one(B.hips));
    // кобура
    b.add(roundBox(0.06, 0.14, 0.05), S.dark, at(-0.2, 0.9, 0.04), one(B.hips));
  } else if (k.insignia === 'deputy') {
    b.add(new THREE.BoxGeometry(0.075, 0.05, 0.01), S.dark, at(-0.08, 1.33, 0.18), one(B.chest));
    for (let i = 0; i < 3; i++) b.add(new THREE.BoxGeometry(0.012, 0.012, 0.008), S.accent2, at(-0.097 + i * 0.017, 1.335, 0.186, 0, 0, 0.785), one(B.chest));
  } else if (k.insignia === 'medic') {
    const ua = V(REST[B.uaL]), fa = V(REST[B.faL]);
    const m = segM(ua, fa); m.multiply(new THREE.Matrix4().makeTranslation(0, 0.03, 0));
    b.add(new THREE.CylinderGeometry(0.06, 0.058, 0.08, seg(12), 1, true), S.accent2, m, one(B.uaL));
    b.add(new THREE.BoxGeometry(0.004, 0.05, 0.016), S.accent, at(0.262, 1.33, 0, 0, 0, 0.08), one(B.uaL));
    b.add(new THREE.BoxGeometry(0.004, 0.016, 0.05), S.accent, at(0.262, 1.33, 0, 0, 0, 0.08), one(B.uaL));
    b.add(roundBox(0.2, 0.16, 0.09), S.accent2, at(0.2, 0.93, -0.06, 0, 0, 0.1), one(B.hips));
  }

  // --- головной убор
  const hc = new THREE.Vector3(0, 1.69, 0.012);
  if (k.helmet === 'riot' || k.helmet === 'riot_stripe' || k.helmet === 'officer_helmet') {
    b.add(new THREE.SphereGeometry(0.138, seg(16), seg(10), 0, Math.PI * 2, 0, Math.PI * 0.56), S.helmet, at(hc.x, hc.y + 0.015, hc.z - 0.008, -0.12, 0, 0, 0.96, 1.02, 1.08), one(B.head));
    // назатыльник
    b.add(new THREE.CylinderGeometry(0.128, 0.14, 0.07, seg(14), 1, true, Math.PI * 0.6, Math.PI * 0.8), S.dark, at(hc.x, hc.y - 0.07, hc.z - 0.01), one(B.head));
    if (k.helmet !== 'officer_helmet') {
      // забрало (поднято наполовину)
      b.add(new THREE.SphereGeometry(0.15, seg(14), seg(6), -Math.PI * 0.32, Math.PI * 0.64, Math.PI * 0.32, Math.PI * 0.34), S.accent2, at(hc.x, hc.y + 0.01, hc.z + 0.004, -0.15, 0, 0, 0.98, 1.0, 1.05), one(B.head));
    }
    if (k.helmet === 'riot_stripe' || k.helmet === 'officer_helmet') {
      const n = k.helmet === 'officer_helmet' ? 2 : 1;
      for (let i = 0; i < n; i++) b.add(new THREE.TorusGeometry(0.135, 0.008, 4, seg(16), Math.PI), S.accent, at(hc.x, hc.y + 0.02 + i * 0.03 - (n - 1) * 0.015, hc.z - 0.008, 0, Math.PI / 2, 0, 1, 1, 1.07), one(B.head));
    }
  } else if (k.helmet === 'beret') {
    // берет с наклоном вправо, кокарда
    b.add(new THREE.SphereGeometry(0.128, seg(16), seg(8), 0, Math.PI * 2, 0, Math.PI * 0.42), S.helmet, at(-0.025, 1.725, 0.0, -0.08, 0, 0.22, 1.08, 0.6, 1.08), one(B.head));
    b.add(new THREE.TorusGeometry(0.103, 0.012, 5, seg(16)), S.dark, at(0, 1.744, 0.01, Math.PI / 2 - 0.08, 0, 0.12, 1, 1.12, 1), one(B.head));
    b.add(new THREE.BoxGeometry(0.026, 0.032, 0.008), S.accent2, at(0.05, 1.77, 0.1, -0.3, 0.35, 0), one(B.head));
    // гарнитура
    b.add(roundBox(0.03, 0.05, 0.04), S.dark, at(0.1, 1.68, 0.0), one(B.head));
    b.add(new THREE.CylinderGeometry(0.004, 0.004, 0.09, 4), S.dark, at(0.085, 1.64, 0.06, 1.1, 0, 0.3), one(B.head));
  } else if (k.helmet === 'cap') {
    b.add(new THREE.CylinderGeometry(0.108, 0.112, 0.07, seg(14)), S.helmet, at(0, 1.765, 0.01, -0.06), one(B.head));
    b.add(new THREE.SphereGeometry(0.108, seg(14), 4, 0, Math.PI * 2, 0, Math.PI * 0.3), S.helmet, at(0, 1.78, 0.01, -0.06, 0, 0, 1, 0.5, 1), one(B.head));
    b.add(new THREE.BoxGeometry(0.15, 0.012, 0.08), S.helmet, at(0, 1.738, 0.13, -0.2), one(B.head));
  } else if (k.helmet === 'beanie') {
    b.add(new THREE.SphereGeometry(0.118, seg(14), seg(8), 0, Math.PI * 2, 0, Math.PI * 0.5), S.helmet, at(0, 1.71, 0.005, -0.2, 0, 0, 1, 1.15, 1.05), one(B.head));
  }
  return b.build();
}

const TEMPLATE_CACHE = new Map<string, THREE.BufferGeometry>();
export function template(outfit: Outfit, lod: 0 | 1) {
  const key = outfit + lod;
  let g = TEMPLATE_CACHE.get(key);
  if (!g) { g = buildTemplate(outfit, lod); TEMPLATE_CACHE.set(key, g); }
  return g;
}

// ------------------------------------------------------------------ материал с палитрой

export interface Palette { colors: THREE.Color[]; rm: THREE.Vector2[] }

export function makePalette(spec: Partial<Record<keyof typeof S, [number, number, number] | number>>, rmSpec: Partial<Record<keyof typeof S, [number, number]>> = {}): Palette {
  const def: Record<keyof typeof S, number> = {
    skin: 0xc89a7c, hair: 0x3a2c22, top: 0x3e4650, bottom: 0x353b42, boots: 0x18191b, armor: 0x2b3036, helmet: 0x2a2f35,
    accent: 0x8a2a22, accent2: 0xc9b37a, gloves: 0x1c1d1f, dark: 0x121315, metal: 0x8a8a86,
  };
  const rmDef: Record<keyof typeof S, [number, number]> = {
    skin: [0.6, 0], hair: [0.75, 0], top: [0.88, 0], bottom: [0.9, 0], boots: [0.45, 0.1], armor: [0.55, 0.15], helmet: [0.38, 0.25],
    accent: [0.8, 0], accent2: [0.35, 0.7], gloves: [0.6, 0], dark: [0.5, 0.2], metal: [0.3, 0.9],
  };
  const colors: THREE.Color[] = [];
  const rm: THREE.Vector2[] = [];
  for (const key of Object.keys(S) as (keyof typeof S)[]) {
    const v = spec[key] ?? def[key];
    colors[S[key]] = typeof v === 'number' ? new THREE.Color(v) : new THREE.Color(v[0], v[1], v[2]);
    const r = rmSpec[key] ?? rmDef[key];
    rm[S[key]] = new THREE.Vector2(r[0], r[1]);
  }
  for (const c of colors) c.convertSRGBToLinear();
  return { colors, rm };
}

export function characterMaterial(pal: Palette, lod: 0 | 1): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0 });
  const uniforms = { uPal: { value: pal.colors }, uRM: { value: pal.rm } };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uPal = uniforms.uPal;
    sh.uniforms.uRM = uniforms.uRM;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float slot;\nvarying float vSlot;\nvarying vec3 vWP;')
      .replace('#include <skinning_vertex>', '#include <skinning_vertex>\nvSlot = slot;\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uPal[${SLOTS}];\nuniform vec2 uRM[${SLOTS}];\nvarying float vSlot;\nvarying vec3 vWP;\nfloat hn(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719)))*43758.5453); }\nfloat vn(vec3 p){ vec3 i=floor(p); vec3 f=fract(p); f=f*f*(3.0-2.0*f); float a=mix(mix(hn(i),hn(i+vec3(1,0,0)),f.x),mix(hn(i+vec3(0,1,0)),hn(i+vec3(1,1,0)),f.x),f.y); float b=mix(mix(hn(i+vec3(0,0,1)),hn(i+vec3(1,0,1)),f.x),mix(hn(i+vec3(0,1,1)),hn(i+vec3(1,1,1)),f.x),f.y); return mix(a,b,f.z); }`)
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `int si = int(vSlot + 0.5);\nvec3 pc = uPal[si];\n${lod === 0 ? 'float fab = vn(vWP * 22.0) * 0.6 + vn(vWP * 61.0) * 0.4; pc *= 0.9 + 0.16 * fab;' : ''}\nvec4 diffuseColor = vec4( diffuse * pc, opacity );`)
      .replace('float roughnessFactor = roughness;', 'float roughnessFactor = uRM[si].x;')
      .replace('float metalnessFactor = metalness;', 'float metalnessFactor = uRM[si].y;');
  };
  mat.customProgramCacheKey = () => 'sila-char-' + lod;
  return mat;
}

// ------------------------------------------------------------------ экземпляр

export interface Character {
  root: THREE.Group;
  bones: THREE.Bone[];
  mesh0: THREE.SkinnedMesh;
  mesh1: THREE.SkinnedMesh;
  skeleton: THREE.Skeleton;
  height: number;
}

export function createCharacter(outfit: Outfit, pal: Palette, height = 1, build = 0.5): Character {
  const bones: THREE.Bone[] = [];
  for (let i = 0; i < BONE_COUNT; i++) {
    const b = new THREE.Bone();
    b.name = 'b' + i;
    bones.push(b);
  }
  for (let i = 0; i < BONE_COUNT; i++) {
    const p = PARENT[i];
    const r = REST[i];
    if (p < 0) b0(bones[i], r);
    else {
      const pr = REST[p];
      bones[i].position.set(r[0] - pr[0], r[1] - pr[1], r[2] - pr[2]);
      bones[p].add(bones[i]);
    }
  }
  function b0(b: THREE.Bone, r: [number, number, number]) { b.position.set(r[0], r[1], r[2]); }
  bones[0].updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const g0 = template(outfit, 0), g1 = template(outfit, 1);
  const mesh0 = new THREE.SkinnedMesh(g0, characterMaterial(pal, 0));
  const mesh1 = new THREE.SkinnedMesh(g1, characterMaterial(pal, 1));
  const root = new THREE.Group();
  root.add(bones[0]);
  root.add(mesh0, mesh1);
  mesh0.bind(skeleton, new THREE.Matrix4());
  mesh1.bind(skeleton, new THREE.Matrix4());
  mesh0.frustumCulled = false; mesh1.frustumCulled = false;
  // пропорции: рост и комплекция
  bones[0].scale.setScalar(height);
  bones[B.chest].scale.set(0.92 + build * 0.16, 1, 0.94 + build * 0.12);
  bones[B.hips].scale.set(0.95 + build * 0.1, 1, 0.96 + build * 0.08);
  return { root, bones, mesh0, mesh1, skeleton, height };
}
