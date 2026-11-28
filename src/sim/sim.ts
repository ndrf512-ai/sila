// Корень симуляции: мир, навигация, агенты, отряд, толпа, связь, сценарий.
// Фиксированный шаг; рендер интерполирует между шагами.

import { Agent, SpatialHash, integrate } from './agents';
import { CoarseGrid, PathFinder } from './nav/nav';
import { WorldMap } from './world/worldmap';
import { Comms, garbleText } from './comms';
import { Squad } from './squad/squad';
import { CrowdSystem } from './crowd/crowd';
import { Director } from './director';
import { interpret, type InterpretCtx } from './command/interpreter';
import type { Order, Posture } from './command/order';
import { Rng, dist, type Vec2 } from './types';
import type { Member } from './squad/member';

export interface SimEvent { kind: string; pos: Vec2; t: number; data?: any }

export interface Projectile { from: Vec2; to: Agent; t0: number; dur: number; h0: number; id: number }

export interface Stats {
  orders: number;
  breaches: number;
  detained: number;
  squadInjuries: number;
  forceIncidents: number;
  residentsTrapped: number;
  reachedAdmin: number;
}

let PROJ_ID = 1;

export class Sim {
  t = 0;
  readonly dt = 1 / 30;
  private acc = 0;
  readonly rng: Rng;
  readonly world = new WorldMap();
  readonly pf: PathFinder;
  readonly coarse: CoarseGrid;
  readonly agents: Agent[] = [];
  private hash = new SpatialHash(2);
  readonly player: Agent;
  readonly comms = new Comms();
  readonly crowd: CrowdSystem;
  readonly squad: Squad;
  readonly director: Director;
  events: SimEvent[] = [];
  projectiles: Projectile[] = [];
  stats: Stats = { orders: 0, breaches: 0, detained: 0, squadInjuries: 0, forceIncidents: 0, residentsTrapped: 0, reachedAdmin: 0 };
  mission: { protect?: string; incident?: string } = {};
  /** Куда смотрит командир (точка на земле) — для «эту улицу», «туда». */
  gaze: Vec2 | null = null;
  private laterQ: { at: number; fn: () => void }[] = [];
  private orderSeq = 0;
  paused = false;
  orderLog: { t: number; text: string; order: Order; via: 'radio' | 'voice' }[] = [];

  constructor(seed = 20261128) {
    this.rng = new Rng(seed);
    this.pf = new PathFinder(this.world);
    this.coarse = new CoarseGrid(this.world);
    this.pf.coarse = this.coarse;
    this.player = new Agent('player', { x: 52, z: 35.5 }, -Math.PI / 2);
    this.player.radius = 0.34;
    this.player.mass = 3;
    this.player.accel = 9;
    this.addAgent(this.player);
    this.crowd = new CrowdSystem(this.coarse, this.rng);
    this.squad = new Squad(this);
    this.director = new Director(this);
    this.comms.los = (a, b) => this.world.los(a, b);
    // исходно отряд в готовности у автобуса
    this.squad.command.halt();
  }

  get posture(): Posture | 'normal' { return this.squad.command.posture; }

  addAgent(a: Agent) { this.agents.push(a); }
  removeAgent(a: Agent) { const i = this.agents.indexOf(a); if (i >= 0) this.agents.splice(i, 1); }
  later(sec: number, fn: () => void) { this.laterQ.push({ at: this.t + sec, fn }); }
  emit(kind: string, pos: Vec2, data?: any) { this.events.push({ kind, pos: { ...pos }, t: this.t, data }); }
  busDoor(): Vec2 { return { x: 57.2, z: 35.2 }; }

  /** Продвинуть симуляцию на реальное время (фиксированными шагами). */
  advance(realDt: number) {
    if (this.paused) return;
    this.acc += Math.min(realDt, 0.25);
    let n = 0;
    while (this.acc >= this.dt && n < 8) { this.step(); this.acc -= this.dt; n++; }
    if (n === 8) this.acc = 0;
  }
  /** Доля между шагами — для интерполяции в рендере. */
  alpha() { return this.acc / this.dt; }

  step() {
    const dt = this.dt;
    this.t += dt;
    if (this.laterQ.length) {
      const due = this.laterQ.filter((l) => l.at <= this.t);
      if (due.length) { this.laterQ = this.laterQ.filter((l) => l.at > this.t); for (const l of due) l.fn(); }
    }
    this.director.update();
    this.squad.update(dt);
    this.crowd.update(this, dt);
    integrate(this.agents, this.world, this.hash, dt);
    this.updateProjectiles();
    this.comms.listenerPos = this.player.pos;
    this.comms.update(this.t);
    this.stats.reachedAdmin = Math.max(this.stats.reachedAdmin, this.crowd.reachedGoal);
  }

  throwObject(from: Agent, to: Agent) {
    const d = dist(from.pos, to.pos);
    this.projectiles.push({ from: { ...from.pos }, to, t0: this.t + 0.35, dur: 0.35 + d / 14, h0: 1.9, id: PROJ_ID++ });
    this.emit('throw', from.pos);
  }

  private updateProjectiles() {
    const done: Projectile[] = [];
    for (const p of this.projectiles) {
      if (this.t < p.t0 + p.dur) continue;
      done.push(p);
      const m = p.to as Member;
      const miss = Math.random() < 0.35;
      if (!miss && (m as any).hit) {
        const shield = m.hit(this);
        if (shield) this.squad.command.onHitShield();
        this.emit('impact', m.pos, { shield });
      } else {
        this.emit('impact', { x: p.to.pos.x + (Math.random() - 0.5) * 2, z: p.to.pos.z + (Math.random() - 0.5) * 2 }, { shield: false, ground: true });
      }
    }
    if (done.length) this.projectiles = this.projectiles.filter((p) => !done.includes(p));
  }

  interpretCtx(): InterpretCtx {
    return {
      world: this.world,
      player: { pos: { ...this.player.pos }, yaw: this.player.yaw },
      gaze: this.gaze,
      protectDefault: this.mission.protect,
      incidentBuilding: this.mission.incident,
      pendingProposal: !!this.squad.command.pendingProposal(),
      members: this.squad.all().map((m) => ({ id: m.def.id, aliases: m.def.aliases })),
    };
  }

  /** Приказ командира: голосом рядом или по рации издалека. */
  issueOrder(text: string): { order: Order; via: 'radio' | 'voice' } {
    const dep = this.squad.byId.get('deputy')!;
    const via: 'radio' | 'voice' = dist(dep.pos, this.player.pos) < 11 && this.world.los(dep.pos, this.player.pos) ? 'voice' : 'radio';
    let heard = text;
    if (via === 'radio') {
      this.comms.playerTransmit(text, this.t);
      const d = dist(dep.pos, this.player.pos);
      const blocked = !this.world.los(dep.pos, this.player.pos);
      const g = Math.max(0, Math.min(0.45, (d - 110) / 150 + (blocked && d > 70 ? 0.06 : 0)));
      if (g > 0.05) heard = garbleText(text, g, () => this.rng.next());
    }
    const order = interpret(heard, this.interpretCtx(), ++this.orderSeq);
    if (heard !== text) order.garbled = true;
    this.stats.orders++;
    this.orderLog.push({ t: this.t, text, order, via });
    this.squad.command.receive(order, via);
    return { order, via };
  }

  answerProposal(yes: boolean) { this.squad.command.answer(yes); }

  drainEvents(): SimEvent[] { const e = this.events; this.events = []; return e; }
}
