// Картина обстановки у командования отряда. Строится ТОЛЬКО из того, что увидели сами
// или о чём доложили по рации. Если за переулком никто не следит — отряд о нём не знает.

import { dist, type Vec2 } from '../types';

export interface CrowdTrack {
  gid: number;
  pos: Vec2;
  vel: Vec2;
  /** Оценка численности (с ошибкой наблюдателя). */
  est: number;
  agit: number;
  seen: number;
  firstSeen: number;
  by: string;
  /** Куда, по оценке, направляется (id прохода/зоны). */
  heading: string | null;
  lastReportT: number;
  lastReportedHeading: string | null;
  lastReportedEst: number;
}

export interface OrgTrack { cid: number; gid: number; pos: Vec2; seen: number; by: string; reported: boolean; detained: boolean }

export interface LineState { lineId: string; pressure: number; breaches: number; lastBreach: number; present: number; need: number }

export class Picture {
  crowds = new Map<number, CrowdTrack>();
  orgs = new Map<number, OrgTrack>();
  lines = new Map<string, LineState>();
  injuredSquad = new Set<string>();
  injuredCivs = new Map<number, { pos: Vec2; t: number }>();
  lastThrowT = -100;
  lastForceT = -100;
  incidents: { kind: string; pos: Vec2; t: number }[] = [];

  integrateCrowd(o: { gid: number; pos: Vec2; vel: Vec2; est: number; agit: number; t: number; by: string; heading: string | null }) {
    const c = this.crowds.get(o.gid);
    if (!c) {
      this.crowds.set(o.gid, {
        gid: o.gid, pos: { ...o.pos }, vel: { ...o.vel }, est: o.est, agit: o.agit, seen: o.t, firstSeen: o.t,
        by: o.by, heading: o.heading, lastReportT: -100, lastReportedHeading: null, lastReportedEst: 0,
      });
      return;
    }
    const k = o.t - c.seen > 20 ? 1 : 0.5;
    c.pos.x += (o.pos.x - c.pos.x) * k; c.pos.z += (o.pos.z - c.pos.z) * k;
    c.vel.x += (o.vel.x - c.vel.x) * 0.5; c.vel.z += (o.vel.z - c.vel.z) * 0.5;
    c.est = Math.round(c.est + (o.est - c.est) * 0.5);
    c.agit += (o.agit - c.agit) * 0.4;
    c.seen = o.t; c.by = o.by; c.heading = o.heading;
  }

  integrateOrg(o: { cid: number; gid: number; pos: Vec2; t: number; by: string }) {
    const g = this.orgs.get(o.cid);
    if (!g) this.orgs.set(o.cid, { ...o, seen: o.t, reported: false, detained: false, pos: { ...o.pos } });
    else { g.pos = { ...o.pos }; g.seen = o.t; g.by = o.by; }
  }

  forget(t: number) {
    for (const [k, c] of this.crowds) if (t - c.seen > 120 || c.est <= 0) this.crowds.delete(k);
    for (const [k, o] of this.orgs) if (o.detained || t - o.seen > 180) this.orgs.delete(k);
  }

  /** Известные источники угрозы (где толпа). Если ничего не знаем — пусто. */
  sources(t: number, maxAge = 90): CrowdTrack[] {
    return [...this.crowds.values()].filter((c) => t - c.seen < maxAge && c.est >= 4);
  }
  totalEst(t: number) { return this.sources(t).reduce((s, c) => s + c.est, 0); }
  agitation(t: number) {
    const s = this.sources(t);
    const n = s.reduce((a, c) => a + c.est, 0);
    return n ? s.reduce((a, c) => a + c.agit * c.est, 0) / n : 0;
  }
  nearestCrowd(p: Vec2, t: number): CrowdTrack | null {
    let best: CrowdTrack | null = null, bd = Infinity;
    for (const c of this.sources(t)) { const d = dist(c.pos, p); if (d < bd) { bd = d; best = c; } }
    return best;
  }
  line(id: string) {
    let s = this.lines.get(id);
    if (!s) { s = { lineId: id, pressure: 0, breaches: 0, lastBreach: -100, present: 0, need: 0 }; this.lines.set(id, s); }
    return s;
  }
}
