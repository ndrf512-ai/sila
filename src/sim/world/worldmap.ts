import { BUILDINGS, GATES, LOCKABLE, LOW_OBSTACLES, MAP, PLACES, ZONES, type GateDef, type PlaceDef, type ZoneDef } from './layout';
import { clamp, inRect, type Vec2 } from '../types';

export const CELL = 0.5;

/**
 * Сетка мира: проходимость (статическая + динамическая), прозрачность для взгляда,
 * быстрый поиск зоны. Используется навигацией, восприятием и планировщиком.
 */
export class WorldMap {
  readonly w: number;
  readonly h: number;
  /** 0 — свободно, 1 — здание, 2 — низкое препятствие (ограда, машина). */
  readonly solid: Uint8Array;
  /** 1 — перекрывает видимость. */
  readonly opaque: Uint8Array;
  /** Высота препятствия в клетке (для рендера/обзора). */
  readonly height: Float32Array;
  /** Динамические блокировки (запертые калитки). */
  readonly dyn: Uint8Array;
  /** Индекс зоны в клетке (+1), 0 — вне зон. */
  readonly zoneIdx: Uint8Array;
  /** Растёт при любом изменении проходимости — навигация сбрасывает кэши. */
  navVersion = 0;
  readonly locked = new Map<string, boolean>();
  readonly zones = ZONES;
  readonly gates = GATES;
  readonly places = PLACES;

  constructor() {
    this.w = Math.round((MAP.x1 - MAP.x0) / CELL);
    this.h = Math.round((MAP.z1 - MAP.z0) / CELL);
    const n = this.w * this.h;
    this.solid = new Uint8Array(n);
    this.opaque = new Uint8Array(n);
    this.height = new Float32Array(n);
    this.dyn = new Uint8Array(n);
    this.zoneIdx = new Uint8Array(n);
    for (const b of BUILDINGS) this.fillRect(b.rect, 1, true, b.height);
    for (const o of LOW_OBSTACLES) this.fillRect(o.rect, 2, o.blocksSight, o.height);
    // зоны: заполняем по возрастанию приоритета, чтобы более приоритетные перекрыли
    const order = ZONES.map((z, i) => ({ z, i })).sort((a, b) => a.z.prio - b.z.prio);
    for (const { z, i } of order) {
      for (const r of z.rects) {
        const [ix0, iz0] = this.cell(r.x0, r.z0), [ix1, iz1] = this.cell(r.x1 - 0.01, r.z1 - 0.01);
        for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) this.zoneIdx[iz * this.w + ix] = i + 1;
      }
    }
    // края карты непроходимы
    for (let ix = 0; ix < this.w; ix++) { this.solid[ix] = 1; this.solid[(this.h - 1) * this.w + ix] = 1; }
    for (let iz = 0; iz < this.h; iz++) { this.solid[iz * this.w] = 1; this.solid[iz * this.w + this.w - 1] = 1; }
  }

  private fillRect(r: { x0: number; z0: number; x1: number; z1: number }, v: number, opaque: boolean, h: number) {
    const [ix0, iz0] = this.cell(r.x0, r.z0), [ix1, iz1] = this.cell(r.x1 - 0.001, r.z1 - 0.001);
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      const k = iz * this.w + ix;
      if (this.solid[k] !== 1) this.solid[k] = v;
      if (opaque) this.opaque[k] = 1;
      this.height[k] = Math.max(this.height[k], h);
    }
  }

  cell(x: number, z: number): [number, number] {
    return [
      clamp(Math.floor((x - MAP.x0) / CELL), 0, this.w - 1),
      clamp(Math.floor((z - MAP.z0) / CELL), 0, this.h - 1),
    ];
  }
  idx(x: number, z: number) { const [ix, iz] = this.cell(x, z); return iz * this.w + ix; }
  center(ix: number, iz: number): Vec2 { return { x: MAP.x0 + (ix + 0.5) * CELL, z: MAP.z0 + (iz + 0.5) * CELL }; }

  freeIdx(k: number) { return this.solid[k] === 0 && this.dyn[k] === 0; }
  free(x: number, z: number) {
    if (x <= MAP.x0 || x >= MAP.x1 || z <= MAP.z0 || z >= MAP.z1) return false;
    return this.freeIdx(this.idx(x, z));
  }
  /** Свободно ли пространство радиуса r вокруг точки (4 угла + центр). */
  freeDisc(x: number, z: number, r: number) {
    return this.free(x, z) && this.free(x + r, z) && this.free(x - r, z) && this.free(x, z + r) && this.free(x, z - r);
  }

  zoneAt(x: number, z: number): ZoneDef | undefined {
    if (x < MAP.x0 || x > MAP.x1 || z < MAP.z0 || z > MAP.z1) return undefined;
    const i = this.zoneIdx[this.idx(x, z)];
    return i ? ZONES[i - 1] : undefined;
  }
  zone(id: string) { return ZONES.find((z) => z.id === id); }
  gate(id: string): GateDef | undefined { return GATES.find((g) => g.id === id); }
  place(id: string): PlaceDef | undefined { return PLACES.find((p) => p.id === id); }

  zoneCenter(z: ZoneDef): Vec2 {
    // центр самого большого прямоугольника, обрезанный картой
    const r = z.rects[0];
    const x0 = Math.max(r.x0, MAP.x0 + 2), x1 = Math.min(r.x1, MAP.x1 - 2);
    const z0 = Math.max(r.z0, MAP.z0 + 2), z1 = Math.min(r.z1, MAP.z1 - 2);
    return this.nearestFree({ x: (x0 + x1) / 2, z: (z0 + z1) / 2 });
  }

  inZone(z: ZoneDef, p: Vec2) { return z.rects.some((r) => inRect(r, p.x, p.z)); }

  /** Прямая видимость на уровне глаз (здания, памятник, автобус перекрывают). */
  los(a: Vec2, b: Vec2): boolean {
    const dx = b.x - a.x, dz = b.z - a.z;
    const d = Math.hypot(dx, dz);
    const steps = Math.ceil(d / (CELL * 0.8));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (this.opaque[this.idx(a.x + dx * t, a.z + dz * t)]) return false;
    }
    return true;
  }

  /** Можно ли пройти по прямой (для сглаживания пути). */
  walkLine(a: Vec2, b: Vec2, r = 0.3): boolean {
    const dx = b.x - a.x, dz = b.z - a.z;
    const d = Math.hypot(dx, dz);
    const steps = Math.ceil(d / (CELL * 0.5));
    const nx = d > 0 ? -dz / d : 0, nz = d > 0 ? dx / d : 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + dx * t, z = a.z + dz * t;
      if (!this.free(x, z) || !this.free(x + nx * r, z + nz * r) || !this.free(x - nx * r, z - nz * r)) return false;
    }
    return true;
  }

  nearestFree(p: Vec2, maxR = 8): Vec2 {
    if (this.free(p.x, p.z)) return { ...p };
    for (let r = CELL; r <= maxR; r += CELL) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const x = p.x + Math.cos(ang) * r, z = p.z + Math.sin(ang) * r;
        if (this.freeDisc(x, z, 0.3)) return { x, z };
      }
    }
    return { ...p };
  }

  /**
   * Поперечное сечение прохода: от точки в обе стороны вдоль направления до препятствий.
   * Возвращает отрезок свободного пространства.
   */
  span(p: Vec2, dir: Vec2, maxHalf = 30): { a: Vec2; b: Vec2; width: number } {
    const l = Math.hypot(dir.x, dir.z) || 1;
    const ux = dir.x / l, uz = dir.z / l;
    let ta = 0, tb = 0;
    for (let t = 0; t < maxHalf; t += CELL * 0.5) { if (!this.free(p.x + ux * t, p.z + uz * t)) break; tb = t; }
    for (let t = 0; t < maxHalf; t += CELL * 0.5) { if (!this.free(p.x - ux * t, p.z - uz * t)) break; ta = t; }
    const a = { x: p.x - ux * ta, z: p.z - uz * ta }, b = { x: p.x + ux * tb, z: p.z + uz * tb };
    return { a, b, width: ta + tb };
  }

  setLocked(lockId: string, on: boolean) {
    const l = LOCKABLE.find((q) => q.id === lockId);
    if (!l) return;
    if ((this.locked.get(lockId) ?? false) === on) return;
    this.locked.set(lockId, on);
    const r = l.rect;
    const [ix0, iz0] = this.cell(r.x0, r.z0), [ix1, iz1] = this.cell(r.x1 - 0.001, r.z1 - 0.001);
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) this.dyn[iz * this.w + ix] = on ? 1 : 0;
    this.navVersion++;
  }
  isLocked(lockId: string) { return this.locked.get(lockId) ?? false; }
}
