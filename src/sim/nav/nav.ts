import { CELL, WorldMap } from '../world/worldmap';
import { MAP } from '../world/layout';
import { clamp, type Vec2 } from '../types';

/** Двоичная куча по приоритету (минимум сверху) для индексов клеток. */
export class Heap {
  private ids: Int32Array;
  private pri: Float32Array;
  size = 0;
  constructor(cap: number) { this.ids = new Int32Array(cap); this.pri = new Float32Array(cap); }
  clear() { this.size = 0; }
  push(id: number, p: number) {
    if (this.size >= this.ids.length) {
      const ni = new Int32Array(this.ids.length * 2); ni.set(this.ids); this.ids = ni;
      const np = new Float32Array(this.pri.length * 2); np.set(this.pri); this.pri = np;
    }
    let i = this.size++;
    while (i > 0) {
      const par = (i - 1) >> 1;
      if (this.pri[par] <= p) break;
      this.ids[i] = this.ids[par]; this.pri[i] = this.pri[par]; i = par;
    }
    this.ids[i] = id; this.pri[i] = p;
  }
  pop(): number {
    const top = this.ids[0];
    const lid = this.ids[--this.size], lp = this.pri[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.pri[c + 1] < this.pri[c]) c++;
      if (this.pri[c] >= lp) break;
      this.ids[i] = this.ids[c]; this.pri[i] = this.pri[c]; i = c;
    }
    this.ids[i] = lid; this.pri[i] = lp;
    return top;
  }
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DZ = [0, 0, 1, -1, 1, -1, 1, -1];
const DC = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

/**
 * Поиск пути сотрудников по мелкой сетке (0.5 м). Учитывает зазор до стен,
 * чтобы люди не тёрлись о фасады, и сглаживает путь «натягиванием нити».
 */
export class PathFinder {
  private g: Float32Array;
  private parent: Int32Array;
  private stamp: Uint32Array;
  private closed: Uint32Array;
  private gen = 1;
  private heap: Heap;
  private clearance: Uint8Array;
  private clearVer = -1;

  constructor(private world: WorldMap) {
    const n = world.w * world.h;
    this.g = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.heap = new Heap(4096);
    this.clearance = new Uint8Array(n);
  }

  private updateClearance() {
    if (this.clearVer === this.world.navVersion) return;
    this.clearVer = this.world.navVersion;
    const { w, h } = this.world;
    const c = this.clearance;
    c.fill(255);
    const q = new Int32Array(w * h);
    let qh = 0, qt = 0;
    for (let k = 0; k < w * h; k++) if (!this.world.freeIdx(k)) { c[k] = 0; q[qt++] = k; }
    while (qh < qt) {
      const k = q[qh++];
      const d = c[k];
      if (d >= 4) continue;
      const ix = k % w, iz = (k / w) | 0;
      for (let n = 0; n < 4; n++) {
        const nx = ix + DX[n], nz = iz + DZ[n];
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const nk = nz * w + nx;
        if (c[nk] > d + 1) { c[nk] = d + 1; q[qt++] = nk; }
      }
    }
  }

  /** Запасной вариант — путь по грубой сетке (всегда находит, если путь есть). */
  coarse: CoarseGrid | null = null;
  private coarseDist: Float32Array | null = null;

  find(from: Vec2, to: Vec2, maxIter = 120000): Vec2[] | null {
    const r = this.findFine(from, to, maxIter);
    if (r || !this.coarse) return r;
    const g = this.coarse;
    this.coarseDist ??= new Float32Array(g.w * g.h);
    g.dijkstra([g.nearestOpen(to)], this.coarseDist);
    const path = g.pathVia(this.coarseDist, from, 1200);
    if (!path) return null;
    return this.smooth(this.world.nearestFree(from, 3), [...path.filter((_, i) => i % 2 === 0), to]);
  }

  private findFine(from: Vec2, to: Vec2, maxIter: number): Vec2[] | null {
    this.updateClearance();
    const W = this.world;
    const s = W.nearestFree(from, 3), t = W.nearestFree(to, 6);
    if (W.walkLine(s, t, 0.3)) return [t];
    const [sx, sz] = W.cell(s.x, s.z), [tx, tz] = W.cell(t.x, t.z);
    const sk = sz * W.w + sx, tk = tz * W.w + tx;
    const gen = ++this.gen;
    const heap = this.heap; heap.clear();
    this.g[sk] = 0; this.stamp[sk] = gen; this.parent[sk] = -1;
    heap.push(sk, 0);
    let found = false, it = 0, best = sk, bestH = Infinity;
    while (heap.size > 0 && it++ < maxIter) {
      const k = heap.pop();
      if (this.closed[k] === gen) continue;
      this.closed[k] = gen;
      if (k === tk) { found = true; break; }
      const ix = k % W.w, iz = (k / W.w) | 0;
      const hh = Math.hypot(ix - tx, iz - tz);
      if (hh < bestH) { bestH = hh; best = k; }
      for (let n = 0; n < 8; n++) {
        const nx = ix + DX[n], nz = iz + DZ[n];
        if (nx < 0 || nz < 0 || nx >= W.w || nz >= W.h) continue;
        const nk = nz * W.w + nx;
        if (!W.freeIdx(nk)) continue;
        if (n >= 4 && (!W.freeIdx(iz * W.w + nx) || !W.freeIdx(nz * W.w + ix))) continue;
        const cl = this.clearance[nk];
        const pen = cl <= 1 ? 2.5 : cl === 2 ? 0.8 : cl === 3 ? 0.25 : 0;
        const ng = this.g[k] + DC[n] * (1 + pen);
        if (this.stamp[nk] !== gen || ng < this.g[nk]) {
          this.stamp[nk] = gen; this.g[nk] = ng; this.parent[nk] = k;
          const dx = Math.abs(nx - tx), dz = Math.abs(nz - tz);
          const hcost = Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
          heap.push(nk, ng + hcost * 1.15);
        }
      }
    }
    const end = found ? tk : best;
    if (!found && bestH > 6) return null;
    const cells: Vec2[] = [];
    for (let k = end; k !== -1 && cells.length < 5000; k = this.parent[k]) cells.push(W.center(k % W.w, (k / W.w) | 0));
    cells.reverse();
    if (found) cells[cells.length - 1] = t;
    return this.smooth(s, cells);
  }

  private smooth(start: Vec2, pts: Vec2[]): Vec2[] {
    const out: Vec2[] = [];
    let anchor = start;
    let i = 0;
    while (i < pts.length) {
      let j = pts.length - 1;
      // ищем самую дальнюю точку, видимую по проходимости
      for (; j > i; j--) if (this.world.walkLine(anchor, pts[j], 0.32)) break;
      out.push(pts[j]);
      anchor = pts[j];
      i = j + 1;
    }
    return out;
  }
}

// ---------------------------------------------------------------------- грубая сетка

export const COARSE = 1;

/**
 * Грубая сетка 1 м для полей потоков толпы и для рассуждений планировщика
 * («есть ли путь от толпы к зданию, если перекрыть эти проходы?»).
 */
export class CoarseGrid {
  readonly w: number;
  readonly h: number;
  readonly blocked: Uint8Array;
  private ver = -1;
  private heap = new Heap(8192);
  constructor(readonly world: WorldMap) {
    this.w = Math.round((MAP.x1 - MAP.x0) / COARSE);
    this.h = Math.round((MAP.z1 - MAP.z0) / COARSE);
    this.blocked = new Uint8Array(this.w * this.h);
    this.sync();
  }
  sync() {
    if (this.ver === this.world.navVersion) return false;
    this.ver = this.world.navVersion;
    const f = COARSE / CELL;
    for (let iz = 0; iz < this.h; iz++) for (let ix = 0; ix < this.w; ix++) {
      let b = 0;
      for (let a = 0; a < f && !b; a++) for (let c = 0; c < f && !b; c++) {
        const k = (iz * f + a) * this.world.w + (ix * f + c);
        if (!this.world.freeIdx(k)) b = 1;
      }
      this.blocked[iz * this.w + ix] = b;
    }
    return true;
  }
  cell(x: number, z: number): [number, number] {
    return [clamp(Math.floor((x - MAP.x0) / COARSE), 0, this.w - 1), clamp(Math.floor((z - MAP.z0) / COARSE), 0, this.h - 1)];
  }
  center(k: number): Vec2 {
    return { x: MAP.x0 + ((k % this.w) + 0.5) * COARSE, z: MAP.z0 + (((k / this.w) | 0) + 0.5) * COARSE };
  }
  nearestOpen(p: Vec2): number {
    const [ix, iz] = this.cell(p.x, p.z);
    for (let r = 0; r < 8; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const x = ix + dx, z = iz + dz;
      if (x < 0 || z < 0 || x >= this.w || z >= this.h) continue;
      if (!this.blocked[z * this.w + x]) return z * this.w + x;
    }
    return iz * this.w + ix;
  }

  /** Растеризация отрезков в маску (для «мысленных» перекрытий). */
  rasterize(segs: { a: Vec2; b: Vec2 }[], mask: Uint8Array, thick = 1) {
    for (const s of segs) {
      const d = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z);
      const n = Math.max(2, Math.ceil(d / (COARSE * 0.4)));
      for (let i = 0; i <= n; i++) {
        const x = s.a.x + (s.b.x - s.a.x) * (i / n), z = s.a.z + (s.b.z - s.a.z) * (i / n);
        const [cx, cz] = this.cell(x, z);
        for (let a = -thick + 1; a < thick; a++) for (let b = -thick + 1; b < thick; b++) {
          const xx = cx + a, zz = cz + b;
          if (xx >= 0 && zz >= 0 && xx < this.w && zz < this.h) mask[zz * this.w + xx] = 1;
        }
      }
    }
  }

  /**
   * Дейкстра от целевых клеток. cost — доп. штраф клетки (может быть undefined),
   * extra — доп. маска непроходимости. Возвращает расстояния.
   */
  dijkstra(goals: number[], out: Float32Array, cost?: Float32Array, extra?: Uint8Array, maxDist = 1e9) {
    this.sync();
    out.fill(Infinity);
    const heap = this.heap; heap.clear();
    for (const g of goals) { out[g] = 0; heap.push(g, 0); }
    const { w, h } = this;
    while (heap.size > 0) {
      const k = heap.pop();
      const d = out[k];
      if (d > maxDist) break;
      const ix = k % w, iz = (k / w) | 0;
      for (let n = 0; n < 8; n++) {
        const nx = ix + DX[n], nz = iz + DZ[n];
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const nk = nz * w + nx;
        if (this.blocked[nk] || (extra && extra[nk])) continue;
        if (n >= 4 && (this.blocked[iz * w + nx] || this.blocked[nz * w + ix])) continue;
        const nd = d + DC[n] * COARSE * (1 + (cost ? cost[nk] : 0));
        if (nd < out[nk]) { out[nk] = nd; heap.push(nk, nd); }
      }
    }
  }

  /** Путь по грубой сетке (через поле расстояний от цели). */
  pathVia(dist: Float32Array, from: Vec2, maxSteps = 600): Vec2[] | null {
    let k = this.nearestOpen(from);
    if (!isFinite(dist[k])) return null;
    const out: Vec2[] = [this.center(k)];
    const { w, h } = this;
    for (let s = 0; s < maxSteps && dist[k] > 0; s++) {
      const ix = k % w, iz = (k / w) | 0;
      let best = k, bd = dist[k];
      for (let n = 0; n < 8; n++) {
        const nx = ix + DX[n], nz = iz + DZ[n];
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const nk = nz * w + nx;
        if (dist[nk] < bd) { bd = dist[nk]; best = nk; }
      }
      if (best === k) break;
      k = best;
      out.push(this.center(k));
    }
    return out;
  }
}

/** Поле потока к цели: для каждой клетки — направление движения. Делится всеми агентами с этой целью. */
export class FlowField {
  readonly dist: Float32Array;
  readonly dirX: Float32Array;
  readonly dirZ: Float32Array;
  builtVer = -1;
  costVer = -1;
  constructor(private grid: CoarseGrid, readonly goal: Vec2, readonly goalRadius = 2) {
    const n = grid.w * grid.h;
    this.dist = new Float32Array(n);
    this.dirX = new Float32Array(n);
    this.dirZ = new Float32Array(n);
  }
  build(cost?: Float32Array, navVer = 0, costVer = 0) {
    const g = this.grid;
    const goals: number[] = [];
    const [gx, gz] = g.cell(this.goal.x, this.goal.z);
    const r = Math.ceil(this.goalRadius / COARSE);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const x = gx + dx, z = gz + dz;
      if (x < 0 || z < 0 || x >= g.w || z >= g.h) continue;
      if (dx * dx + dz * dz > r * r) continue;
      const k = z * g.w + x;
      if (!g.blocked[k]) goals.push(k);
    }
    if (!goals.length) goals.push(g.nearestOpen(this.goal));
    g.dijkstra(goals, this.dist, cost);
    const { w, h } = g;
    for (let iz = 0; iz < h; iz++) for (let ix = 0; ix < w; ix++) {
      const k = iz * w + ix;
      const d = this.dist[k];
      if (!isFinite(d) || d === 0) { this.dirX[k] = 0; this.dirZ[k] = 0; continue; }
      // градиент по соседям — даёт плавное направление
      let bx = 0, bz = 0, bd = d;
      for (let n = 0; n < 8; n++) {
        const nx = ix + DX[n], nz = iz + DZ[n];
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const nd = this.dist[nz * w + nx];
        if (nd < bd) { bd = nd; bx = DX[n]; bz = DZ[n]; }
      }
      const l = Math.hypot(bx, bz) || 1;
      this.dirX[k] = bx / l; this.dirZ[k] = bz / l;
    }
    this.builtVer = navVer;
    this.costVer = costVer;
  }
  /** Сглаженное направление (билинейно по 4 клеткам). */
  sample(p: Vec2, out: { x: number; z: number }) {
    const g = this.grid;
    const fx = (p.x - MAP.x0) / COARSE - 0.5, fz = (p.z - MAP.z0) / COARSE - 0.5;
    const ix = clamp(Math.floor(fx), 0, g.w - 2), iz = clamp(Math.floor(fz), 0, g.h - 2);
    const tx = clamp(fx - ix, 0, 1), tz = clamp(fz - iz, 0, 1);
    const k00 = iz * g.w + ix, k10 = k00 + 1, k01 = k00 + g.w, k11 = k01 + 1;
    const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
    let x = this.dirX[k00] * w00 + this.dirX[k10] * w10 + this.dirX[k01] * w01 + this.dirX[k11] * w11;
    let z = this.dirZ[k00] * w00 + this.dirZ[k10] * w10 + this.dirZ[k01] * w01 + this.dirZ[k11] * w11;
    const l = Math.hypot(x, z);
    if (l < 1e-4) {
      const k = g.nearestOpen(p);
      x = this.dirX[k]; z = this.dirZ[k];
    } else { x /= l; z /= l; }
    out.x = x; out.z = z;
  }
  distAt(p: Vec2) { return this.dist[this.grid.nearestOpen(p)]; }
}
