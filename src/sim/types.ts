// Базовые типы симуляции. Симуляция не зависит от Three.js — рендер только читает её состояние.

export interface Vec2 { x: number; z: number }

export const v2 = (x: number, z: number): Vec2 => ({ x, z });
export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);
export const dist2 = (a: Vec2, b: Vec2) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
export const len = (x: number, z: number) => Math.hypot(x, z);
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);

/** Угол поворота в плоскости XZ: 0 — смотрит на -Z (север), по часовой. */
export const yawOf = (dx: number, dz: number) => Math.atan2(dx, -dz);
export const dirOfYaw = (yaw: number): Vec2 => ({ x: Math.sin(yaw), z: -Math.cos(yaw) });
export const wrapAngle = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const approachAngle = (cur: number, target: number, maxStep: number) => {
  const d = wrapAngle(target - cur);
  if (Math.abs(d) <= maxStep) return target;
  return wrapAngle(cur + Math.sign(d) * maxStep);
};

/** Ближайшая точка отрезка ab к p и параметр t. */
export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): { pt: Vec2; t: number; d: number } {
  const abx = b.x - a.x, abz = b.z - a.z;
  const l2 = abx * abx + abz * abz || 1e-9;
  let t = ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2;
  t = clamp(t, 0, 1);
  const pt = { x: a.x + abx * t, z: a.z + abz * t };
  return { pt, t, d: dist(p, pt) };
}

export function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

export interface Rect { x0: number; z0: number; x1: number; z1: number }
export const inRect = (r: Rect, x: number, z: number) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
export const rectCenter = (r: Rect): Vec2 => ({ x: (r.x0 + r.x1) / 2, z: (r.z0 + r.z1) / 2 });

/** Детерминированный ГПСЧ (mulberry32) — симуляция воспроизводима при одном зерне. */
export class Rng {
  private s: number;
  constructor(seed = 1) { this.s = seed >>> 0 || 1; }
  next(): number {
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number) { return a + (b - a) * this.next(); }
  int(a: number, b: number) { return Math.floor(this.range(a, b + 1)); }
  pick<T>(arr: readonly T[]): T { return arr[Math.floor(this.next() * arr.length)]; }
  chance(p: number) { return this.next() < p; }
  gauss() { return (this.next() + this.next() + this.next() - 1.5) * 1.15; }
}
