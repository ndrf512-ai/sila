import { approachAngle, clamp, yawOf, type Vec2 } from './types';
import type { WorldMap } from './world/worldmap';

export type Faction = 'player' | 'squad' | 'ally' | 'civ';

export type Stance = 'relaxed' | 'ready' | 'shield' | 'brace' | 'kneel' | 'crouch';

export type Gesture =
  | 'point' | 'radio' | 'wave_on' | 'halt' | 'nod' | 'shake' | 'check_gear' | 'adjust_helmet'
  | 'watch' | 'binoculars' | 'talk' | 'fist' | 'clap' | 'phone' | 'throw' | 'shrug' | 'stretch'
  | 'salute' | 'treat' | 'grab' | 'lock' | 'megaphone' | 'beckon' | 'calm_down' | 'rub_neck' | 'shove';

export type IdleStyle = 'neutral' | 'hands_belt' | 'arms_crossed' | 'hands_back' | 'hands_pockets' | 'shield_rest';

export type Prop = 'none' | 'shield' | 'binoculars' | 'megaphone' | 'sign' | 'phone' | 'flag' | 'bag' | 'tablet' | 'medkit';

/** То, что рендер-анимация читает у агента. Симуляция только выставляет намерения. */
export interface AnimState {
  stance: Stance;
  gesture: Gesture | null;
  gestureStart: number;
  gestureDur: number;
  gestureTarget: Vec2 | null;
  lookAt: Vec2 | null;
  lookHeight: number;
  talking: boolean;
  talkUntil: number;
  idle: IdleStyle;
  prop: Prop;
  flinchAt: number;
  restrained: boolean;
  fatigue: number;
  agitation: number;
  hidden: boolean;
}

export const newAnim = (): AnimState => ({
  stance: 'relaxed', gesture: null, gestureStart: 0, gestureDur: 0, gestureTarget: null,
  lookAt: null, lookHeight: 1.6, talking: false, talkUntil: 0, idle: 'neutral', prop: 'none',
  flinchAt: -10, restrained: false, fatigue: 0, agitation: 0, hidden: false,
});

let NEXT_ID = 1;

export class Agent {
  readonly id = NEXT_ID++;
  pos: Vec2;
  prev: Vec2;
  vel: Vec2 = { x: 0, z: 0 };
  /** Желаемая скорость от поведения. */
  want: Vec2 = { x: 0, z: 0 };
  yaw = 0;
  prevYaw = 0;
  /** Куда хотим смотреть корпусом, когда стоим. null — по ходу движения. */
  faceYaw: number | null = null;
  radius = 0.3;
  mass = 1;
  /** Закреплён на позиции (цепь) — толпа почти не сдвигает. */
  anchored = false;
  /** Радиус «щита» в стойке — перекрывает зазоры в цепи. */
  blockRadius = 0;
  accel = 3.2;
  turnRate = 4.5;
  anim: AnimState = newAnim();
  /** Пройденная дистанция — для синхронизации шагов. */
  odo = 0;
  /** Обновлять ли подробно (ИИ-LOD). */
  lod = 0;
  /** Давление окружающих (для усталости и прорывов). */
  pressure = 0;
  ghost = false;

  constructor(readonly faction: Faction, pos: Vec2, yaw = 0) {
    this.pos = { ...pos };
    this.prev = { ...pos };
    this.yaw = this.prevYaw = yaw;
  }
  speed() { return Math.hypot(this.vel.x, this.vel.z); }
  gesture(g: Gesture, now: number, dur = 1.6, target: Vec2 | null = null) {
    this.anim.gesture = g; this.anim.gestureStart = now; this.anim.gestureDur = dur; this.anim.gestureTarget = target;
  }
  say(now: number, dur: number) { this.anim.talking = true; this.anim.talkUntil = now + dur; }
}

/** Пространственный хеш для быстрых запросов соседей. */
export class SpatialHash {
  private cells = new Map<number, Agent[]>();
  constructor(private size = 2) {}
  private key(ix: number, iz: number) { return (ix + 512) * 4096 + (iz + 512); }
  rebuild(agents: Agent[]) {
    for (const arr of this.cells.values()) arr.length = 0;
    for (const a of agents) {
      if (a.ghost) continue;
      const k = this.key(Math.floor(a.pos.x / this.size), Math.floor(a.pos.z / this.size));
      let arr = this.cells.get(k);
      if (!arr) { arr = []; this.cells.set(k, arr); }
      arr.push(a);
    }
  }
  query(p: Vec2, r: number, out: Agent[]): Agent[] {
    out.length = 0;
    const s = this.size;
    const x0 = Math.floor((p.x - r) / s), x1 = Math.floor((p.x + r) / s);
    const z0 = Math.floor((p.z - r) / s), z1 = Math.floor((p.z + r) / s);
    const r2 = r * r;
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const arr = this.cells.get(this.key(ix, iz));
      if (!arr) continue;
      for (const a of arr) {
        const dx = a.pos.x - p.x, dz = a.pos.z - p.z;
        if (dx * dx + dz * dz <= r2) out.push(a);
      }
    }
    return out;
  }
}

const tmp: Agent[] = [];

/**
 * Физика перемещения: разгон к желаемой скорости, мягкое расталкивание с учётом массы,
 * скольжение вдоль стен. Шаг фиксированный.
 */
export function integrate(agents: Agent[], world: WorldMap, hash: SpatialHash, dt: number) {
  for (const a of agents) {
    a.prev.x = a.pos.x; a.prev.z = a.pos.z; a.prevYaw = a.yaw;
    if (a.ghost) continue;
    // разгон
    const dvx = a.want.x - a.vel.x, dvz = a.want.z - a.vel.z;
    const dl = Math.hypot(dvx, dvz);
    const maxDv = a.accel * dt * (dl > 2 ? 1.6 : 1);
    if (dl > maxDv) { a.vel.x += (dvx / dl) * maxDv; a.vel.z += (dvz / dl) * maxDv; }
    else { a.vel.x = a.want.x; a.vel.z = a.want.z; }
  }
  hash.rebuild(agents);
  for (const a of agents) {
    if (a.ghost) continue;
    a.pressure *= 0.9;
    const near = hash.query(a.pos, 1.8, tmp);
    let px = 0, pz = 0;
    for (const b of near) {
      if (b === a) continue;
      const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z;
      const d = Math.hypot(dx, dz) || 1e-3;
      // щит закрывает зазор только для толпы
      const br = a.faction === 'civ' && (b.faction === 'squad' || b.faction === 'ally') ? Math.max(b.radius, b.blockRadius) : b.radius;
      const ar = b.faction === 'civ' && (a.faction === 'squad' || a.faction === 'ally') ? Math.max(a.radius, a.blockRadius) : a.radius;
      const min = ar + br;
      if (d < min) {
        const overlap = min - d;
        const ma = a.anchored ? 25 : a.mass, mb = b.anchored ? 25 : b.mass;
        const share = mb / (ma + mb);
        px += (dx / d) * overlap * share;
        pz += (dz / d) * overlap * share;
        if (a.faction !== b.faction) a.pressure += overlap * mb;
      }
    }
    const pl = Math.hypot(px, pz);
    const maxPush = 0.12;
    if (pl > maxPush) { px *= maxPush / pl; pz *= maxPush / pl; }
    let nx = a.pos.x + a.vel.x * dt + px * 0.6;
    let nz = a.pos.z + a.vel.z * dt + pz * 0.6;
    const r = a.radius * 0.9;
    if (!world.freeDisc(nx, nz, r)) {
      if (world.freeDisc(nx, a.pos.z, r)) { nz = a.pos.z; a.vel.z *= 0.3; }
      else if (world.freeDisc(a.pos.x, nz, r)) { nx = a.pos.x; a.vel.x *= 0.3; }
      else { nx = a.pos.x; nz = a.pos.z; a.vel.x *= 0.2; a.vel.z *= 0.2; }
    }
    a.odo += Math.hypot(nx - a.pos.x, nz - a.pos.z);
    a.pos.x = nx; a.pos.z = nz;
    if (a.faction === 'civ') shieldWall(a, near, world);
    // поворот корпуса
    const sp = Math.hypot(a.vel.x, a.vel.z);
    let target = a.yaw;
    if (sp > 0.35 && (a.faceYaw === null || sp > 1.2)) target = yawOf(a.vel.x, a.vel.z);
    else if (a.faceYaw !== null) target = a.faceYaw;
    const rate = a.turnRate * (sp > 2.5 ? 1.4 : 1) * dt;
    a.yaw = approachAngle(a.yaw, target, rate);
  }
}

/** Скорость к точке с плавным торможением. */
export function arrive(a: Agent, target: Vec2, speed: number, slowR = 1.6, stopR = 0.18): number {
  const dx = target.x - a.pos.x, dz = target.z - a.pos.z;
  const d = Math.hypot(dx, dz);
  if (d < stopR) { a.want.x = 0; a.want.z = 0; return d; }
  const s = d < slowR ? speed * clamp(d / slowR, 0.25, 1) : speed;
  a.want.x = (dx / d) * s; a.want.z = (dz / d) * s;
  return d;
}

const isWall = (b: Agent) => (b.faction === 'squad' || b.faction === 'ally') && b.anchored && b.blockRadius > 0 && !b.ghost;

/**
 * Щитовая стена: гражданский не проходит сквозь бойца в стойке и между соседними щитами.
 * Прорыв возможен только через реальную брешь (пустое место, отступивший боец).
 */
function shieldWall(a: Agent, near: Agent[], world: WorldMap) {
  const walls: Agent[] = [];
  for (const b of near) if (isWall(b)) walls.push(b);
  if (!walls.length) return;
  for (const b of walls) {
    const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z;
    const d = Math.hypot(dx, dz) || 1e-3;
    const min = b.blockRadius + a.radius * 0.85;
    if (d < min) {
      const nx = b.pos.x + (dx / d) * min, nz = b.pos.z + (dz / d) * min;
      if (world.freeDisc(nx, nz, a.radius * 0.8)) { a.pos.x = nx; a.pos.z = nz; }
      else { a.pos.x = a.prev.x; a.pos.z = a.prev.z; }
      const vn = (a.vel.x * dx + a.vel.z * dz) / d;
      if (vn < 0) { a.vel.x -= (vn * dx) / d; a.vel.z -= (vn * dz) / d; }
      a.pressure += (min - d) * 6;
    }
  }
  for (let i = 0; i < walls.length; i++) for (let j = i + 1; j < walls.length; j++) {
    const b = walls[i], c = walls[j];
    const gap = Math.hypot(b.pos.x - c.pos.x, b.pos.z - c.pos.z);
    if (gap > b.blockRadius + c.blockRadius + a.radius * 1.6) continue;
    if (crosses(a.prev, a.pos, b.pos, c.pos)) {
      a.pos.x = a.prev.x; a.pos.z = a.prev.z;
      a.vel.x *= -0.2; a.vel.z *= -0.2;
      a.pressure += 0.3;
    }
  }
}

function crosses(p: Vec2, q: Vec2, a: Vec2, b: Vec2) {
  const o = (u: Vec2, v: Vec2, w: Vec2) => (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
  return o(p, q, a) * o(p, q, b) < 0 && o(a, b, p) * o(a, b, q) <= 0;
}
