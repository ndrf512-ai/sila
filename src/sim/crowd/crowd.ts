// Толпа и гражданские. Группы имеют цель, настроение и лидеров; путь к цели ищут по полю
// потока. Если путь перекрыт цепью — давят, злятся, а организаторы уводят часть людей в обход.
// Обход не заскриптован: он возникает из поиска пути вокруг занятых проходов.

import { Agent, arrive } from '../agents';
import { FlowField, type CoarseGrid } from '../nav/nav';
import { EXITS } from '../world/layout';
import { clamp, dist, dist2, Rng, yawOf, type Vec2 } from '../types';
import type { Sim } from '../sim';

export type CivRole = 'protester' | 'organizer' | 'passerby' | 'resident' | 'onlooker';
export type CivState = 'walk' | 'crowd' | 'flee' | 'leave' | 'detained' | 'evac' | 'wait' | 'inside' | 'watch' | 'gone';

export interface CivLook { seed: number; coat: number; pants: number; hat: number; hair: number; skin: number; female: boolean; height: number; build: number; scarf: number }

export class Civilian extends Agent {
  role: CivRole;
  state: CivState = 'walk';
  group: CrowdGroup | null = null;
  agit = 0;
  spot: Vec2 = { x: 0, z: 0 };
  target: Vec2 | null = null;
  route: Vec2[] = [];
  routeI = 0;
  pace: number;
  look: CivLook;
  nextAct = 0;
  detainedBy: Agent | null = null;
  injured = 0;
  treated = false;
  boldness: number;
  /** Узнан ли как организатор кем-то из отряда. */
  recognized = 0;
  waitUntil = 0;
  constructor(role: CivRole, pos: Vec2, rng: Rng) {
    super('civ', pos, rng.range(-Math.PI, Math.PI));
    this.role = role;
    this.pace = rng.range(1.05, 1.45);
    this.boldness = rng.next();
    this.radius = 0.28;
    this.accel = 2.6;
    this.turnRate = 5;
    const female = rng.chance(0.38);
    this.look = {
      seed: rng.int(0, 1e6), coat: rng.int(0, 11), pants: rng.int(0, 5), hat: rng.chance(0.35) ? rng.int(1, 4) : 0,
      hair: rng.int(0, 5), skin: rng.next() * 0.6, female, height: (female ? 0.94 : 1) * rng.range(0.94, 1.06),
      build: rng.range(0.2, 0.85), scarf: role === 'organizer' ? 9 : rng.chance(0.3) ? rng.int(1, 6) : 0,
    };
  }
}

export type GroupMode = 'arrive' | 'rally' | 'march' | 'press' | 'flank' | 'disperse' | 'leave' | 'occupy';

let GID = 1;

export class CrowdGroup {
  readonly id = GID++;
  members: Civilian[] = [];
  mode: GroupMode = 'arrive';
  modeT = 0;
  agit: number;
  split = false;
  pressT = 0;
  calmT = 0;
  goalReached = 0;
  lastOrgT = 0;
  /** Для отображения в рапортах: куда стремится. */
  label = 'толпа';
  /** Центроид, кэшированный на шаг. */
  gc: Vec2 | null = null;
  constructor(public rally: Vec2, public goal: Vec2, agit: number, public rallyDur: number) { this.agit = agit; }
  active() { return this.members.filter((m) => m.state === 'crowd'); }
  centroid(): Vec2 {
    const a = this.active();
    if (!a.length) return { ...this.rally };
    let x = 0, z = 0;
    for (const m of a) { x += m.pos.x; z += m.pos.z; }
    return { x: x / a.length, z: z / a.length };
  }
  velocity(): Vec2 {
    const a = this.active();
    if (!a.length) return { x: 0, z: 0 };
    let x = 0, z = 0;
    for (const m of a) { x += m.vel.x; z += m.vel.z; }
    return { x: x / a.length, z: z / a.length };
  }
  organizers() { return this.members.filter((m) => m.role === 'organizer' && m.state === 'crowd'); }
  setMode(m: GroupMode, t: number) { if (this.mode !== m) { this.mode = m; this.modeT = t; } }
}

export class CrowdSystem {
  civs: Civilian[] = [];
  groups: CrowdGroup[] = [];
  private fields = new Map<string, FlowField>();
  readonly penalty: Float32Array;
  penaltyVer = 0;
  private lastPenalty = -10;
  private exitField: FlowField | null = null;
  private tmp = { x: 0, z: 0 };
  private nextGroupThink = 0;
  residentsInside = 0;
  residentsOut = 0;
  residentSpawnAt = 0;
  evacuationDoor: Vec2 | null = null;
  assembly: Vec2 | null = null;
  evacOpen = false;
  reachedGoal = 0;

  constructor(private grid: CoarseGrid, private rng: Rng) {
    this.penalty = new Float32Array(grid.w * grid.h);
  }

  field(goal: Vec2, pen: boolean, radius = 2): FlowField {
    const key = `${goal.x.toFixed(0)},${goal.z.toFixed(0)}:${pen ? 1 : 0}:${radius}`;
    let f = this.fields.get(key);
    if (!f) { f = new FlowField(this.grid, goal, radius); this.fields.set(key, f); }
    const nav = this.grid.world.navVersion;
    if (f.builtVer !== nav || (pen && f.costVer !== this.penaltyVer)) f.build(pen ? this.penalty : undefined, nav, this.penaltyVer);
    return f;
  }

  exits(): FlowField {
    // многоцелевое поле к краям карты — строим вручную
    if (!this.exitField) {
      const f = new FlowField(this.grid, EXITS[0].pos, 3);
      const goals = EXITS.map((e) => this.grid.nearestOpen(e.pos));
      this.grid.dijkstra(goals, f.dist);
      this.exitField = f;
      this.rebuildExitDirs();
    }
    return this.exitField;
  }
  private rebuildExitDirs() {
    const f = this.exitField!;
    const g = this.grid;
    for (let iz = 0; iz < g.h; iz++) for (let ix = 0; ix < g.w; ix++) {
      const k = iz * g.w + ix;
      const d = f.dist[k];
      let bx = 0, bz = 0, bd = d;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = ix + dx, nz = iz + dz;
        if (nx < 0 || nz < 0 || nx >= g.w || nz >= g.h) continue;
        const nd = f.dist[nz * g.w + nx];
        if (nd < bd) { bd = nd; bx = dx; bz = dz; }
      }
      const l = Math.hypot(bx, bz) || 1;
      f.dirX[k] = bx / l; f.dirZ[k] = bz / l;
    }
  }

  /** Штраф клеток возле стоящих цепей — по нему толпа ищет обход. */
  updatePenalty(sim: Sim) {
    if (sim.t - this.lastPenalty < 2.5) return;
    this.lastPenalty = sim.t;
    const p = this.penalty;
    p.fill(0);
    const g = this.grid;
    let any = false;
    for (const m of sim.squad.all()) {
      if (!m.post || m.post.kind !== 'line' && m.post.kind !== 'perimeter' && m.post.kind !== 'lock' && m.post.kind !== 'watch') continue;
      if (dist(m.pos, m.post.pos) > 3) continue;
      const w = m.post.kind === 'line' ? 60 : m.post.kind === 'watch' ? 4 : 20;
      const [cx, cz] = g.cell(m.pos.x, m.pos.z);
      for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
        const x = cx + dx, z = cz + dz;
        if (x < 0 || z < 0 || x >= g.w || z >= g.h) continue;
        const r = Math.hypot(dx, dz);
        if (r > 3) continue;
        p[z * g.w + x] = Math.max(p[z * g.w + x], w * (1 - r / 3.5));
        any = true;
      }
    }
    if (any || this.penaltyVer === 0) this.penaltyVer++;
  }

  spawnGroup(sim: Sim, spec: { from: Vec2; n: number; rally: Vec2; goal: Vec2; agit: number; rallyDur: number; organizers: number; spread?: number }): CrowdGroup {
    const g = new CrowdGroup(spec.rally, spec.goal, spec.agit, spec.rallyDur);
    g.modeT = sim.t;
    for (let i = 0; i < spec.n; i++) {
      const role: CivRole = i < spec.organizers ? 'organizer' : 'protester';
      const p = sim.world.nearestFree({ x: spec.from.x + this.rng.gauss() * (spec.spread ?? 3), z: spec.from.z + this.rng.gauss() * (spec.spread ?? 3) });
      const c = new Civilian(role, p, this.rng);
      c.state = 'crowd';
      c.group = g;
      c.agit = clamp(spec.agit + this.rng.gauss() * 0.15, 0, 1);
      c.anim.prop = role === 'organizer' ? 'megaphone' : this.rng.chance(0.18) ? 'sign' : this.rng.chance(0.08) ? 'flag' : this.rng.chance(0.1) ? 'phone' : 'none';
      // место в толпе: плотнее к центру, фронт — к цели
      const ang = this.rng.next() * Math.PI * 2;
      const r = Math.sqrt(this.rng.next()) * Math.sqrt(spec.n) * 0.85 + 0.5;
      c.spot = { x: Math.cos(ang) * r, z: Math.sin(ang) * r * 0.8 };
      if (role === 'organizer') c.spot = { x: this.rng.range(-2, 2), z: -1.5 };
      c.nextAct = sim.t + this.rng.range(2, 10);
      g.members.push(c);
      this.civs.push(c);
      sim.addAgent(c);
    }
    this.groups.push(g);
    return g;
  }

  spawnPasserby(sim: Sim) {
    const a = this.rng.pick(EXITS), b = this.rng.pick(EXITS.filter((e) => e !== a));
    const c = new Civilian(this.rng.chance(0.25) ? 'onlooker' : 'passerby', sim.world.nearestFree(a.pos), this.rng);
    c.state = 'walk';
    const f = this.field(b.pos, false, 3);
    const path = this.grid.pathVia(f.dist, a.pos, 800);
    c.route = path ? path.filter((_, i) => i % 6 === 0).concat([b.pos]) : [b.pos];
    c.pace = this.rng.range(1.0, 1.4);
    c.anim.prop = this.rng.chance(0.25) ? 'bag' : this.rng.chance(0.15) ? 'phone' : 'none';
    this.civs.push(c);
    sim.addAgent(c);
  }

  /** Жильцы выходят из подъезда по одному, когда внутри работает группа. */
  startEvacuation(door: Vec2, assembly: Vec2) {
    this.evacuationDoor = door;
    this.assembly = assembly;
    this.evacOpen = true;
  }

  update(sim: Sim, dt: number) {
    this.updatePenalty(sim);
    if (sim.t >= this.nextGroupThink) {
      this.nextGroupThink = sim.t + 0.5;
      for (const g of this.groups) this.thinkGroup(sim, g);
    }
    // эвакуация
    if (this.evacOpen && this.residentsInside > 0 && sim.t >= this.residentSpawnAt && this.evacuationDoor) {
      this.residentSpawnAt = sim.t + this.rng.range(1.6, 3.4);
      this.residentsInside--;
      this.residentsOut++;
      const c = new Civilian('resident', { x: this.evacuationDoor.x + this.rng.range(-0.6, 0.6), z: this.evacuationDoor.z - 0.8 }, this.rng);
      c.state = 'evac';
      c.injured = this.rng.chance(0.22) ? this.rng.range(0.4, 0.9) : 0;
      c.pace = c.injured ? 0.7 : this.rng.range(1.2, 1.7);
      const ang = this.rng.next() * Math.PI * 2;
      c.spot = { x: Math.cos(ang) * this.rng.range(0.5, 4), z: Math.sin(ang) * this.rng.range(0.5, 3) };
      this.civs.push(c);
      sim.addAgent(c);
      sim.emit('door', this.evacuationDoor);
      if (c.injured) sim.squad.picture.injuredCivs.set(c.id, { pos: c.pos, t: sim.t });
    }
    for (const g of this.groups) g.gc = g.centroid();
    for (const c of this.civs) this.steer(sim, c, dt);
    // убираем ушедших
    const gone = this.civs.filter((c) => c.state === 'gone');
    if (gone.length) {
      for (const c of gone) { sim.removeAgent(c); if (c.group) c.group.members = c.group.members.filter((m) => m !== c); }
      this.civs = this.civs.filter((c) => c.state !== 'gone');
      this.groups = this.groups.filter((g) => g.members.length > 0);
    }
  }

  private thinkGroup(sim: Sim, g: CrowdGroup) {
    const t = sim.t;
    const act = g.active();
    if (!act.length) return;
    const c = g.centroid();
    const orgs = g.organizers().length;
    // давление на линии: касаются цепи или упёрлись и стоят, хотя хотят идти
    let pressing = 0, blocked = 0;
    for (const m of act) {
      if (m.pressure > 0.08) pressing++;
      const want = Math.hypot(m.want.x, m.want.z), real = m.speed();
      if (want > 0.5 && real < 0.35) blocked++;
    }
    const pressFrac = pressing / act.length;
    const blockedFrac = blocked / act.length;
    const nearPolice = act.some((m) => m.pressure > 0.02);
    // динамика настроения
    let d = -0.004;
    d += orgs * 0.0035;
    // давят — злятся; но долгое стояние у цепи без вожаков выматывает
    if (g.mode === 'press') d += 0.009 * Math.min(1, pressFrac * 3) * Math.max(0, 1 - Math.max(0, g.pressT - 60) / 150) * (orgs ? 1 : 0.45);
    if (sim.posture === 'calm' && g.mode !== 'press') d -= 0.004;
    if (sim.posture === 'firm') d += 0.002;
    if (!orgs) d -= 0.006;
    g.agit = clamp(g.agit + d * 0.5, 0, 1);
    for (const m of act) m.agit += (g.agit - m.agit) * 0.08 + (this.rng.next() - 0.5) * 0.01;

    switch (g.mode) {
      case 'arrive': {
        const near = act.filter((m) => dist(m.pos, g.rally) < 16).length;
        if (near > act.length * 0.6 || t - g.modeT > 90) g.setMode('rally', t);
        // группа без своих заводил вливается в ближайший митинг
        if (!orgs) {
          const host = this.groups.find((h) => h !== g && h.organizers().length && (h.mode === 'rally' || h.mode === 'arrive' || h.mode === 'march' || h.mode === 'press') && dist(h.centroid(), c) < 30);
          if (host) this.merge(g, host);
        }
        break;
      }
      case 'rally':
        if (t - g.modeT > g.rallyDur && g.agit > 0.32 && orgs > 0) { g.setMode('march', t); sim.emit('march', c); }
        break;
      case 'march':
      case 'flank': {
        if (pressFrac > 0.1 || (nearPolice && blockedFrac > 0.3)) { g.setMode('press', t); g.pressT = 0; }
        const atGoal = act.filter((m) => dist(m.pos, g.goal) < 5).length;
        if (atGoal > 3) { g.setMode('occupy', t); sim.emit('breach', g.goal); }
        break;
      }
      case 'press': {
        g.pressT += 0.5;
        if (pressFrac < 0.03 && blockedFrac < 0.15 && g.pressT > 6) g.setMode('march', t);
        // организатор уводит часть людей в обход, если в лоб не выходит
        if (!g.split && g.pressT > 22 && orgs > 0 && act.length >= 14 && g.agit > 0.4) this.splitFlank(sim, g);
        break;
      }
      case 'occupy': {
        this.reachedGoal = Math.max(this.reachedGoal, act.filter((m) => dist(m.pos, g.goal) < 8).length);
        break;
      }
    }
    // расход: долго спокойно — или без заводил и остыли
    if (orgs) g.lastOrgT = t;
    if (g.mode !== 'disperse' && g.mode !== 'leave') {
      if (g.agit < 0.17) g.calmT += 0.5; else g.calmT = 0;
      const leaderless = !orgs && t - g.lastOrgT > 45 && g.mode !== 'arrive' && (g.agit < 0.27 || (g.mode === 'press' && g.pressT > 140 && g.agit < 0.5));
      if (g.calmT > 25 || leaderless) { g.setMode('disperse', t); sim.emit('disperse', c); }
    } else if (g.mode === 'disperse') {
      // уходят постепенно
      for (const m of act) if (this.rng.chance(0.06)) { m.state = 'leave'; m.target = null; }
    }
    // броски при сильном возбуждении
    if ((g.mode === 'press' || g.mode === 'march' || g.mode === 'occupy') && g.agit > 0.6 && this.rng.chance(0.12 * g.agit)) {
      const front = act.filter((m) => m.pressure > 0.02 || this.nearestOfficer(sim, m, 9));
      const thrower = front.length ? this.rng.pick(front) : null;
      const target = thrower ? this.nearestOfficer(sim, thrower, 14) : null;
      if (thrower && target) {
        thrower.gesture('throw', t, 1.0, target.pos);
        sim.throwObject(thrower, target);
      }
    }
  }

  private merge(g: CrowdGroup, host: CrowdGroup) {
    for (const m of g.members) {
      m.group = host;
      const ang = this.rng.next() * Math.PI * 2;
      const r = Math.sqrt(this.rng.next()) * Math.sqrt(host.members.length + g.members.length) * 0.85 + 0.5;
      m.spot = { x: Math.cos(ang) * r, z: Math.sin(ang) * r * 0.8 };
      host.members.push(m);
    }
    g.members = [];
  }

  private splitFlank(sim: Sim, g: CrowdGroup) {
    g.split = true;
    const act = g.active();
    const org = g.organizers()[0];
    // уходят ближайшие к организатору
    const sorted = act.filter((m) => m !== org).sort((a, b) => dist2(a.pos, org.pos) - dist2(b.pos, org.pos));
    const n = Math.round(act.length * 0.38);
    const sub = new CrowdGroup(g.rally, g.goal, Math.min(1, g.agit + 0.05), 0);
    sub.mode = 'flank';
    sub.modeT = sim.t;
    sub.split = true;
    sub.label = 'обход';
    const take = [org, ...sorted.slice(0, n - 1)];
    for (const m of take) {
      g.members = g.members.filter((q) => q !== m);
      m.group = sub;
      sub.members.push(m);
    }
    this.groups.push(sub);
    sim.emit('flank', g.centroid());
  }

  private nearestOfficer(sim: Sim, c: Civilian, r: number): Agent | null {
    let best: Agent | null = null, bd = r * r;
    for (const m of sim.squad.all()) {
      if (m.ghost) continue;
      const d = dist2(m.pos, c.pos);
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }

  private steer(sim: Sim, c: Civilian, dt: number) {
    const t = sim.t;
    const g = c.group;
    switch (c.state) {
      case 'crowd': {
        if (!g) { c.state = 'leave'; break; }
        const sp = c.pace * (g.mode === 'march' || g.mode === 'flank' ? 1 : 0.9);
        if (g.mode === 'arrive' || g.mode === 'rally') {
          const f = this.field(g.rally, false, 4);
          const target = { x: g.rally.x + c.spot.x, z: g.rally.z + c.spot.z };
          if (dist(c.pos, g.rally) > 14 && f.distAt(c.pos) > 14) {
            f.sample(c.pos, this.tmp);
            c.want.x = this.tmp.x * sp; c.want.z = this.tmp.z * sp;
          } else {
            const d = arrive(c, target, sp * 0.8, 2.5, 0.6);
            if (d < 1.2) { c.want.x *= 0.2; c.want.z *= 0.2; }
          }
          c.faceYaw = yawOf(g.goal.x - c.pos.x, g.goal.z - c.pos.z);
        } else if (g.mode === 'march' || g.mode === 'press' || g.mode === 'flank' || g.mode === 'occupy') {
          if (g.mode === 'occupy' && dist(c.pos, g.goal) < 7) {
            arrive(c, { x: g.goal.x + c.spot.x * 0.6, z: g.goal.z + 3 + Math.abs(c.spot.z) * 0.6 }, sp * 0.6, 2, 0.5);
          } else {
            const f = this.field(g.goal, g.mode === 'flank', 2);
            f.sample(c.pos, this.tmp);
            // в толпе разброс: держатся своих
            const gc = g.gc ?? g.centroid();
            const coh = g.mode === 'flank' ? 0.03 : 0.05;
            let wx = this.tmp.x + (gc.x + c.spot.x * 0.3 - c.pos.x) * coh;
            let wz = this.tmp.z + (gc.z + c.spot.z * 0.3 - c.pos.z) * coh;
            const l = Math.hypot(wx, wz) || 1;
            const push = g.mode === 'press' ? (0.55 + c.agit * 0.6 + c.boldness * 0.3) : 1;
            c.want.x = (wx / l) * sp * push; c.want.z = (wz / l) * sp * push;
            if (c.pressure > 0.1 && c.boldness < 0.35) { c.want.x *= -0.3; c.want.z *= -0.3; }
          }
          c.faceYaw = yawOf(g.goal.x - c.pos.x, g.goal.z - c.pos.z);
        } else if (g.mode === 'disperse' || g.mode === 'leave') {
          c.state = 'leave';
        }
        // жесты: кричалки, кулаки, телефон
        if (t >= c.nextAct) {
          c.nextAct = t + this.rng.range(3, 9) * (1.3 - c.agit);
          const r = this.rng.next();
          if (c.role === 'organizer') c.gesture('megaphone', t, 3.2, g.goal);
          else if (c.anim.prop === 'phone') c.gesture('phone', t, 4, g.goal);
          else if (c.anim.prop === 'sign' || c.anim.prop === 'flag') c.gesture('fist', t, 2.4);
          else if (r < 0.3 + c.agit * 0.4) c.gesture('fist', t, 1.8);
          else if (r < 0.55) c.gesture('clap', t, 2.2);
          else if (r < 0.7) c.gesture('talk', t, 2);
        }
        c.anim.agitation = c.agit;
        break;
      }
      case 'walk': {
        // прохожие: маршрут, при волнениях обходят толпу/уходят, зеваки останавливаются снимать
        const goal = c.route[c.routeI];
        if (!goal) { c.state = 'gone'; break; }
        const d = arrive(c, goal, c.pace, 1, 0.8);
        if (d < 1.4) c.routeI++;
        c.faceYaw = null;
        if (c.role === 'onlooker' && t > c.waitUntil) {
          for (const gr of this.groups) {
            if (gr.mode === 'arrive' || !gr.active().length) continue;
            const gc = gr.centroid();
            const dd = dist(gc, c.pos);
            if (dd < 26 && dd > 12 && this.rng.chance(0.02)) {
              c.state = 'watch'; c.waitUntil = t + this.rng.range(15, 40); c.target = gc;
              c.anim.prop = 'phone';
            }
          }
        }
        break;
      }
      case 'watch': {
        c.want.x = 0; c.want.z = 0;
        if (c.target) c.faceYaw = yawOf(c.target.x - c.pos.x, c.target.z - c.pos.z);
        if (t >= c.nextAct) { c.nextAct = t + this.rng.range(4, 8); c.gesture('phone', t, 5, c.target); }
        if (t > c.waitUntil) { c.state = 'walk'; c.waitUntil = t + 60; }
        break;
      }
      case 'leave': {
        const f = this.exits();
        f.sample(c.pos, this.tmp);
        const sp = c.pace * 1.1;
        c.want.x = this.tmp.x * sp; c.want.z = this.tmp.z * sp;
        c.faceYaw = null;
        if (f.distAt(c.pos) < 3) c.state = 'gone';
        break;
      }
      case 'flee': {
        const f = this.exits();
        f.sample(c.pos, this.tmp);
        c.want.x = this.tmp.x * 3; c.want.z = this.tmp.z * 3;
        if (f.distAt(c.pos) < 3) c.state = 'gone';
        break;
      }
      case 'detained': {
        // идёт рядом с задержавшим, руки за спиной
        const by = c.detainedBy;
        c.anim.restrained = true;
        if (!by) { c.state = 'leave'; break; }
        const behind = { x: by.pos.x - Math.sin(by.yaw) * 0.9, z: by.pos.z + Math.cos(by.yaw) * 0.9 };
        arrive(c, behind, 2.2, 1, 0.25);
        c.faceYaw = by.yaw;
        break;
      }
      case 'evac': {
        const a = this.assembly;
        if (!a) { c.state = 'leave'; break; }
        const target = { x: a.x + c.spot.x, z: a.z + c.spot.z };
        const f = this.field(a, false, 4);
        if (dist(c.pos, a) > 8) {
          f.sample(c.pos, this.tmp);
          c.want.x = this.tmp.x * c.pace; c.want.z = this.tmp.z * c.pace;
        } else if (arrive(c, target, c.pace * 0.7, 1.5, 0.4) < 0.5) {
          c.state = 'wait';
          c.waitUntil = t + this.rng.range(80, 160);
          c.faceYaw = yawOf((this.evacuationDoor?.x ?? 0) - c.pos.x, (this.evacuationDoor?.z ?? 0) - c.pos.z);
        }
        if (c.injured) c.anim.stance = 'crouch';
        break;
      }
      case 'wait': {
        c.want.x = 0; c.want.z = 0;
        c.anim.stance = c.injured && !c.treated ? 'kneel' : 'relaxed';
        if (t >= c.nextAct) { c.nextAct = t + this.rng.range(4, 10); c.gesture(this.rng.chance(0.5) ? 'talk' : this.rng.chance(0.5) ? 'rub_neck' : 'phone', t, 3); }
        if (t > c.waitUntil && (!c.injured || c.treated)) c.state = 'leave';
        break;
      }
      default:
        c.want.x = 0; c.want.z = 0;
    }
    c.anim.fatigue = 0;
  }
}
