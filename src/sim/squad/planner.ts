// Планировщик: «задача → обстановка → ресурсы → ограничения → решение».
// Превращает намерение командира в набор постов (цепи, наблюдатели, резерв, вход, сопровождение…)
// на основе геометрии района и известной картины обстановки. Одна логика для всех сценариев.

import { GATES, PLACES, VANTAGE, ZONES, type RuName } from '../world/layout';
import type { WorldMap } from '../world/worldmap';
import type { CoarseGrid } from '../nav/nav';
import type { PlaceRef, TaskKind, TaskSpec, Trigger, Until } from '../command/order';
import type { Picture } from './picture';
import { clamp, closestOnSegment, dirOfYaw, dist, segmentsIntersect, yawOf, type Vec2 } from '../types';

export type PostKind =
  | 'line' | 'watch' | 'reserve' | 'entry' | 'guide' | 'escort' | 'snatch' | 'medic' | 'lock'
  | 'perimeter' | 'standby' | 'patrol' | 'search' | 'command' | 'driver';

export interface Line {
  id: string;
  a: Vec2;
  b: Vec2;
  width: number;
  /** Нормаль в сторону угрозы. */
  n: Vec2;
  gateId?: string;
  lockable?: string;
  name: RuName;
  need: number;
  prio: number;
}

export interface Post {
  id: string;
  kind: PostKind;
  pos: Vec2;
  facing: number;
  objId: string;
  lineId?: string;
  slot?: number;
  importance: number;
  watch?: Vec2;
  route?: Vec2[];
  /** Смещение относительно командира (для сопровождения). */
  offset?: Vec2;
  targetCiv?: number;
  lockId?: string;
  urgency: 'walk' | 'quick' | 'run';
  /** Кому из группы лучше (для сплочённости). */
  prefUnit?: string;
  assignee: string | null;
  name?: string;
}

export interface Objective {
  id: string;
  kind: TaskKind;
  spec: TaskSpec;
  orderId: number;
  unitIds: string[];
  lines: Line[];
  posts: Post[];
  protect?: { pos: Vec2; name: RuName; id: string };
  zoneId?: string;
  focus: Vec2;
  name: RuName;
  status: 'active' | 'done' | 'suspended';
  createdAt: number;
  triggers: Trigger[];
  until?: Until;
  stableSince: number;
  shortfall: number;
  notes: string[];
  /** Командир ушёл, когда ставил задачу. */
  leftAt?: number;
  meta: Record<string, any>;
}

export interface PlanCtx {
  world: WorldMap;
  coarse: CoarseGrid;
  picture: Picture;
  t: number;
  commander: { pos: Vec2; yaw: number };
  protectDefault?: string;
  incidentBuilding?: string;
  experience: number;
  /** Общее число людей, которыми располагает планировщик. */
  available: number;
}

export const SPACING = 1.5;

// ------------------------------------------------------------------ места

export interface Resolved { pos: Vec2; name: RuName; zoneId?: string; gateId?: string; placeId?: string; kind: string }

const nm = (nom: string, acc = nom, loc = 'у ' + nom, gen = nom): RuName => ({ nom, acc, loc, gen });

export function resolve(ref: PlaceRef | undefined, ctx: PlanCtx): Resolved[] {
  if (!ref) return [];
  switch (ref.kind) {
    case 'zone': {
      const z = ZONES.find((q) => q.id === ref.id);
      if (!z) return [];
      return [{ pos: ctx.world.zoneCenter(z), name: z.name, zoneId: z.id, kind: z.type }];
    }
    case 'gate': {
      const g = GATES.find((q) => q.id === ref.id);
      if (!g) return [];
      return [{ pos: { x: (g.a.x + g.b.x) / 2, z: (g.a.z + g.b.z) / 2 }, name: g.name, gateId: g.id, kind: 'gate' }];
    }
    case 'place': {
      const p = PLACES.find((q) => q.id === ref.id);
      if (!p) return [];
      return [{ pos: p.pos, name: p.name, placeId: p.id, zoneId: p.zoneId, kind: p.kind }];
    }
    case 'point': {
      const z = ctx.world.zoneAt(ref.pos.x, ref.pos.z);
      return [{
        pos: ctx.world.nearestFree(ref.pos), kind: 'point', zoneId: z?.id,
        name: ref.how === 'here' ? nm('это место', 'это место', 'здесь', 'этого места') : nm('указанное место', 'указанное место', 'там', 'указанного места'),
      }];
    }
    case 'commander':
      return [{ pos: { ...ctx.commander.pos }, name: nm('командир', 'командира', 'с командиром', 'командира'), kind: 'commander' }];
    case 'multi':
      return ref.refs.flatMap((r) => resolve(r, ctx));
  }
}

export function protectTarget(ctx: PlanCtx, spec: TaskSpec): { pos: Vec2; name: RuName; id: string } | undefined {
  const r = resolve(spec.protect, ctx)[0];
  if (r) {
    const id = r.placeId ?? r.gateId ?? r.zoneId ?? 'point';
    // для здания целимся во вход — к нему и пойдёт толпа
    if (r.placeId === 'admin') return { pos: PLACES.find((p) => p.id === 'admin_entrance')!.pos, name: r.name, id: 'admin' };
    if (r.placeId === 'res') return { pos: PLACES.find((p) => p.id === 'res_entrance')!.pos, name: r.name, id: 'res' };
    return { pos: r.pos, name: r.name, id };
  }
  if (ctx.protectDefault) {
    const p = PLACES.find((q) => q.id === ctx.protectDefault)!;
    const ent = PLACES.find((q) => q.buildingId === p.buildingId && q.kind === 'entrance');
    return { pos: ent?.pos ?? p.pos, name: p.name, id: p.id };
  }
  return undefined;
}

// ------------------------------------------------------------------ линии

let LINE_SEQ = 1;

export function lineFromGate(gateId: string, threatPos: Vec2 | null, prio: number): Line {
  const g = GATES.find((q) => q.id === gateId)!;
  const width = dist(g.a, g.b);
  const mid = { x: (g.a.x + g.b.x) / 2, z: (g.a.z + g.b.z) / 2 };
  const dx = g.b.x - g.a.x, dz = g.b.z - g.a.z;
  let n = { x: -dz / width, z: dx / width };
  const tp = threatPos ?? gateThreatSide(g.id) ?? { x: mid.x + n.x, z: mid.z + n.z };
  if ((tp.x - mid.x) * n.x + (tp.z - mid.z) * n.z < 0) n = { x: -n.x, z: -n.z };
  return { id: 'L' + LINE_SEQ++, a: { ...g.a }, b: { ...g.b }, width, n, gateId: g.id, lockable: g.lockable, name: g.name, need: slotsFor(width), prio };
}

/** Со стороны какой зоны ожидается угроза для прохода по умолчанию. */
function gateThreatSide(gateId: string): Vec2 | null {
  switch (gateId) {
    case 'g_main': return { x: 0, z: -10 };
    case 'g_east': return { x: 37, z: -28 };
    case 'g_west': return { x: -37, z: -28 };
    default: return null;
  }
}

export const slotsFor = (w: number) => Math.max(1, Math.round(w / SPACING));

export function lineAcross(world: WorldMap, p: Vec2, along: Vec2, threat: Vec2, name: RuName, prio: number): Line {
  const perp = { x: -along.z, z: along.x };
  const s = world.span(p, perp, 14);
  const dxl = s.b.x - s.a.x, dzl = s.b.z - s.a.z;
  const w = Math.max(0.5, s.width);
  let n = { x: -dzl / w, z: dxl / w };
  if ((threat.x - p.x) * n.x + (threat.z - p.z) * n.z < 0) n = { x: -n.x, z: -n.z };
  return { id: 'L' + LINE_SEQ++, a: s.a, b: s.b, width: w, n, name, need: slotsFor(w), prio };
}

/**
 * Минимальный набор линий, отсекающий угрозу от цели: ищем путь толпы, ставим заслон
 * в самом узком месте пути, повторяем, пока путей не останется (или не кончатся люди/опыт).
 */
export function cutLines(ctx: PlanCtx, target: Vec2, sources: Vec2[], forced: Line[], maxLines: number, zoneLimit?: string): Line[] {
  const g = ctx.coarse;
  const mask = new Uint8Array(g.w * g.h);
  const lines: Line[] = [...forced];
  g.rasterize(forced.map((l) => ({ a: l.a, b: l.b })), mask, 1);
  const goal = [g.nearestOpen(target)];
  const distArr = new Float32Array(g.w * g.h);
  const usedGates = new Set(forced.map((l) => l.gateId).filter(Boolean) as string[]);
  for (let iter = 0; iter < 8 && lines.length < forced.length + maxLines; iter++) {
    g.dijkstra(goal, distArr, undefined, mask);
    // ближайший достижимый источник
    let best: { src: Vec2; d: number } | null = null;
    for (const s of sources) {
      const k = g.nearestOpen(s);
      const d = distArr[k];
      if (isFinite(d) && (!best || d < best.d)) best = { src: s, d };
    }
    if (!best) break;
    const path = g.pathVia(distArr, best.src);
    if (!path || path.length < 2) break;
    // кандидаты: известные узкие места на пути
    let chosen: Line | null = null;
    let bestScore = Infinity;
    for (const gate of GATES) {
      if (usedGates.has(gate.id)) continue;
      if (gate.lockable && ctx.world.isLocked(gate.lockable)) continue;
      for (let i = 1; i < path.length; i++) {
        if (segmentsIntersect(path[i - 1], path[i], gate.a, gate.b)) {
          const w = dist(gate.a, gate.b);
          // ближе к цели — предпочтительнее (глубина обороны), но узость важнее
          const along = i / path.length;
          const score = w + along * 4 + (zoneLimit && !gate.zones.includes(zoneLimit) ? 20 : 0);
          if (score < bestScore) { bestScore = score; chosen = lineFromGate(gate.id, path[Math.max(0, i - 3)], 0); }
          break;
        }
      }
    }
    if (!chosen || chosen.width > 14) {
      // нет удобного прохода — поперечное сечение пути в узком месте у цели
      let bw = Infinity, bl: Line | null = null;
      for (let i = 2; i < Math.min(path.length - 2, 60); i += 2) {
        const p = path[path.length - 1 - i];
        const q = path[path.length - 1 - i - 1] ?? path[0];
        const along = { x: p.x - q.x, z: p.z - q.z };
        const l0 = Math.hypot(along.x, along.z) || 1;
        const ln = lineAcross(ctx.world, p, { x: along.x / l0, z: along.z / l0 }, q, nm('проход'), 0);
        if (ln.width < bw && ln.width > 1.5) { bw = ln.width; bl = ln; }
      }
      if (bl && (!chosen || bl.width < chosen.width)) {
        const z = ctx.world.zoneAt((bl.a.x + bl.b.x) / 2, (bl.a.z + bl.b.z) / 2);
        if (z) bl.name = { nom: z.name.nom, acc: z.name.acc, loc: z.name.loc, gen: z.name.gen };
        chosen = bl;
      }
    }
    if (!chosen) break;
    if (chosen.gateId) usedGates.add(chosen.gateId);
    lines.push(chosen);
    g.rasterize([{ a: chosen.a, b: chosen.b }], mask, 1);
  }
  lines.forEach((l, i) => (l.prio = lines.length - i + (l.gateId === 'g_main' ? 1 : 0)));
  return lines;
}

/** Где перекрыть улицу: между угрозой и целью, иначе — у точки взгляда/центра. */
export function streetLine(ctx: PlanCtx, zoneId: string, near: Vec2 | null, threat: Vec2 | null, protect: Vec2 | null): Line {
  const z = ZONES.find((q) => q.id === zoneId)!;
  const r = z.rects[0];
  const axis = z.axis ?? (r.x1 - r.x0 > r.z1 - r.z0 ? 'x' : 'z');
  const along = axis === 'x' ? { x: 1, z: 0 } : { x: 0, z: 1 };
  // готовые сечения этой улицы
  const preset = GATES.filter((g) => g.zones[0] === zoneId && g.zones[1] === zoneId);
  if (threat && protect) {
    const g = ctx.coarse;
    const d = new Float32Array(g.w * g.h);
    g.dijkstra([g.nearestOpen(protect)], d);
    const path = g.pathVia(d, threat);
    if (path) {
      for (const gate of preset) {
        for (let i = 1; i < path.length; i++) if (segmentsIntersect(path[i - 1], path[i], gate.a, gate.b)) return lineFromGate(gate.id, path[Math.max(0, i - 3)], 5);
      }
      // точка входа пути в улицу
      const inZ = path.findIndex((p) => ctx.world.inZone(z, p));
      if (inZ >= 0) {
        const k = Math.min(path.length - 1, inZ + 5);
        return lineAcross(ctx.world, path[k], along, path[Math.max(0, k - 4)], z.name, 5);
      }
    }
  }
  const ref = near ?? ctx.commander.pos;
  // ближайшее готовое сечение к точке
  if (preset.length) {
    preset.sort((a, b) => dist(mid(a), ref) - dist(mid(b), ref));
    if (dist(mid(preset[0]), ref) < 25) return lineFromGate(preset[0].id, threat, 5);
  }
  const p = {
    x: clamp(ref.x, r.x0 + 2, r.x1 - 2),
    z: clamp(ref.z, r.z0 + 2, r.z1 - 2),
  };
  return lineAcross(ctx.world, ctx.world.nearestFree(p), along, threat ?? ctx.commander.pos, z.name, 5);
}
const mid = (g: { a: Vec2; b: Vec2 }) => ({ x: (g.a.x + g.b.x) / 2, z: (g.a.z + g.b.z) / 2 });

// ------------------------------------------------------------------ посты

let POST_SEQ = 1;
export const newPostId = () => 'P' + POST_SEQ++;

export function linePosts(line: Line, objId: string, importance: number, n = line.need): Post[] {
  const out: Post[] = [];
  const facing = yawOf(line.n.x, line.n.z);
  const ux = (line.b.x - line.a.x) / line.width, uz = (line.b.z - line.a.z) / line.width;
  // при нехватке людей — встают плотнее к центру, оставляя края
  const span = Math.min(line.width, Math.max(n, 1) * SPACING);
  const startOff = (line.width - span) / 2;
  for (let i = 0; i < n; i++) {
    const t = startOff + (n === 1 ? span / 2 : (i + 0.5) * (span / n));
    out.push({
      id: newPostId(), kind: 'line', objId, lineId: line.id, slot: i, importance: importance + (n > 2 && (i === 0 || i === n - 1) ? -0.5 : 0),
      pos: { x: line.a.x + ux * t - line.n.x * 0.6, z: line.a.z + uz * t - line.n.z * 0.6 },
      facing, urgency: 'quick', assignee: null, watch: { x: line.a.x + ux * t + line.n.x * 10, z: line.a.z + uz * t + line.n.z * 10 },
    });
  }
  return out;
}

/** Точка наблюдения за целью: видимость, дистанция, безопасность. */
export function bestVantage(ctx: PlanCtx, target: Vec2, exclude: Vec2[] = [], within?: Vec2): { pos: Vec2; name: string } {
  const cands: { pos: Vec2; name: string; h: number }[] = VANTAGE.map((v) => ({ pos: v.pos, name: v.name, h: v.h }));
  // дополнительно — точки на подходе к цели
  for (let a = 0; a < 8; a++) {
    const ang = (a / 8) * Math.PI * 2;
    for (const r of [8, 14]) {
      const p = { x: target.x + Math.cos(ang) * r, z: target.z + Math.sin(ang) * r };
      if (ctx.world.freeDisc(p.x, p.z, 0.4)) cands.push({ pos: p, name: 'точка у цели', h: 0 });
    }
  }
  let best = cands[0], bs = -Infinity;
  for (const c of cands) {
    const d = dist(c.pos, target);
    if (d > 55) continue;
    if (!ctx.world.los(c.pos, target)) continue;
    let s = 10 - Math.abs(d - 16) * 0.25 + c.h * 2;
    const crowd = ctx.picture.nearestCrowd(c.pos, ctx.t);
    if (crowd && dist(crowd.pos, c.pos) < 10) s -= 8;
    for (const e of exclude) if (dist(e, c.pos) < 3) s -= 6;
    if (within) s -= dist(c.pos, within) * 0.08;
    if (s > bs) { bs = s; best = c; }
  }
  return { pos: ctx.world.nearestFree(best.pos), name: best.name };
}

export function watchPost(ctx: PlanCtx, objId: string, target: Vec2, importance: number, exclude: Vec2[] = [], within?: Vec2, name?: string): Post {
  const v = bestVantage(ctx, target, exclude, within);
  return {
    id: newPostId(), kind: 'watch', objId, importance, pos: v.pos, facing: yawOf(target.x - v.pos.x, target.z - v.pos.z),
    watch: target, urgency: 'quick', assignee: null, name: name ?? v.name,
  };
}

export function reservePost(objId: string, pos: Vec2, facing: number, importance = 3, name = 'резерв'): Post {
  return { id: newPostId(), kind: 'reserve', objId, importance, pos, facing, urgency: 'walk', assignee: null, name };
}

/** Позиция за линией — для командного пункта и резерва. */
export function behindLine(world: WorldMap, l: Line, d: number): Vec2 {
  const m = mid(l);
  return world.nearestFree({ x: m.x - l.n.x * d, z: m.z - l.n.z * d });
}

export const ESCORT_OFFSETS: Vec2[] = [
  { x: -1.7, z: 1.6 }, { x: 1.7, z: 1.6 }, { x: -2.6, z: 3.4 }, { x: 2.6, z: 3.4 },
  { x: 0, z: 4.2 }, { x: -3.4, z: 5.2 }, { x: 3.4, z: 5.2 }, { x: -1.4, z: 6.2 }, { x: 1.4, z: 6.2 }, { x: 0, z: 7.4 }, { x: -2.2, z: 7.8 }, { x: 2.2, z: 7.8 },
];

/** Смещение относительно командира → мировые координаты (z+ — за спиной). */
export function escortWorld(commander: { pos: Vec2; yaw: number }, off: Vec2): Vec2 {
  const f = dirOfYaw(commander.yaw);
  const r = { x: -f.z, z: f.x };
  return { x: commander.pos.x + r.x * off.x - f.x * off.z, z: commander.pos.z + r.z * off.x - f.z * off.z };
}

/** Точка сбора эвакуированных — подальше от толпы, недалеко от входа. */
export function assemblyPoint(ctx: PlanCtx, entrance: Vec2): Vec2 {
  const cands = [{ x: 22, z: 33 }, { x: -22, z: 33 }, { x: 0, z: 80 }, { x: 48, z: 36 }, { x: -50, z: 33 }];
  let best = cands[0], bs = -Infinity;
  for (const c of cands) {
    const d = dist(c, entrance);
    if (d > 70) continue;
    let s = -d * 0.15;
    for (const cr of ctx.picture.sources(ctx.t)) s += Math.min(40, dist(cr.pos, c)) * (cr.est / 20);
    if (s > bs) { bs = s; best = c; }
  }
  return ctx.world.nearestFree(best);
}

/** Маршрут патруля по зоне: обход по периметру с отступом. */
export function patrolRoute(ctx: PlanCtx, zoneId: string): Vec2[] {
  const z = ZONES.find((q) => q.id === zoneId);
  if (!z) return [];
  const r = z.rects[0];
  const x0 = Math.max(r.x0, -96) + 3, x1 = Math.min(r.x1, 96) - 3, z0 = Math.max(r.z0, -86) + 3, z1 = Math.min(r.z1, 96) - 3;
  const pts = [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
  if (x1 - x0 > 30 || z1 - z0 > 30) {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    pts.splice(1, 0, { x: cx, z: z0 });
    pts.splice(3, 0, { x: x1, z: cz });
    pts.splice(5, 0, { x: cx, z: z1 });
    pts.push({ x: x0, z: cz });
  }
  return pts.map((p) => ctx.world.nearestFree(p));
}

/** Выходы из зоны (проходы, ведущие наружу) — для контроля района. */
export function zoneExits(zoneId: string): string[] {
  const direct = GATES.filter((g) => g.zones.includes(zoneId) && g.zones[0] !== g.zones[1]).map((g) => g.id);
  const extra: Record<string, string[]> = {
    square: ['g_main', 'g_lit_s', 'g_zav_s'],
    forecourt: ['g_main', 'g_east', 'g_west'],
    lit: ['g_east', 'g_ealley', 'g_lit_s', 'g_lit_n'],
    zav: ['g_west', 'g_walley', 'g_zav_s', 'g_zav_n'],
    ave: ['g_sad', 'g_yard'],
  };
  return [...new Set([...(extra[zoneId] ?? []), ...direct])];
}

export { nm };
