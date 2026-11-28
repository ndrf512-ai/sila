// Сотрудник отряда. Получает пост от командования и сам решает, как его держать:
// стойка по обстановке, куда смотреть, когда поднять щит, как реагировать на броски,
// что делать, пока тихо. Видит не всё: дальность, сектор, стены, усталость.

import { Agent, arrive, type IdleStyle } from '../agents';
import type { Speaker } from '../comms';
import type { MemberDef } from './roster';
import type { Objective, Post } from './planner';
import { escortWorld } from './planner';
import type { Civilian } from '../crowd/crowd';
import { approachAngle, clamp, dist, dist2, wrapAngle, yawOf, type Vec2 } from '../types';
import type { Sim } from '../sim';

export type BusyKind = 'lock' | 'treat' | 'inside' | 'grab' | 'escort_detainee' | 'shove' | 'talk_civ';

export interface Busy { kind: BusyKind; until: number; data?: any }

export const SPEED = { walk: 1.45, quick: 2.6, run: 3.8 };

export class Member extends Agent {
  readonly def: MemberDef;
  readonly speaker: Speaker;
  fatigue = 0;
  stress = 0.12;
  morale = 0.75;
  injury = 0;
  post: Post | null = null;
  obj: Objective | null = null;
  activateAt = 0;
  arrived = false;
  arrivedAt = 0;
  private path: Vec2[] = [];
  private pathI = 0;
  private pathGoal: Vec2 | null = null;
  private repathAt = 0;
  busy: Busy | null = null;
  private nextThink = 0;
  private nextPerceive = 0;
  nextIdle = 0;
  lastGreet = -999;
  lastSpoke = -999;
  private scanT = Math.random() * 10;
  /** Собственная память о группах толпы: что уже знал, когда сообщал. */
  memory = new Map<number, { seen: number; est: number; heading: string | null }>();
  orgSeen = new Map<number, number>();
  detainee: Civilian | null = null;
  readonly hasShield: boolean;
  wobbleUntil = 0;
  hitAt = -100;
  /** Сосед по разговору. */
  chatWith: Member | null = null;
  headYaw = 0;
  idleStyle: IdleStyle = 'neutral';
  /** Последний пост — чтобы вернуться после задержания. */
  returnPost: Post | null = null;
  private lastOdo = 0;
  private lastShove = -100;
  backed = false;
  constructor(def: MemberDef, pos: Vec2, yaw: number) {
    super(def.unit === 'ally' ? 'ally' : 'squad', pos, yaw);
    this.def = def;
    this.speaker = { id: def.id, label: `${def.surname} (${def.radioName})`, voice: def.voice, agent: this };
    this.radius = 0.32;
    this.mass = 2.2;
    this.accel = 3.6;
    this.turnRate = 5.5;
    this.hasShield = (def.role === 'operator' || def.role === 'leader') ;
    this.anim.prop = this.hasShield ? 'shield' : def.role === 'observer' ? 'binoculars' : def.role === 'medic' ? 'medkit' : def.role === 'deputy' ? 'tablet' : 'none';
    this.idleStyle = def.role === 'deputy' ? 'hands_back' : this.hasShield ? 'shield_rest' : def.role === 'driver' ? 'hands_pockets' : 'hands_belt';
    this.anim.idle = this.idleStyle;
    this.nextIdle = 4 + Math.random() * 10;
  }

  get name() { return this.def.surname; }
  /** Насколько боец сейчас работоспособен (0..1). */
  condition() { return clamp(1 - this.fatigue * 0.45 - this.injury * 0.7 - Math.max(0, this.stress - 0.7) * 0.6, 0.1, 1); }

  assign(post: Post | null, obj: Objective | null, activateAt: number) {
    if (this.post && post && this.post.id === post.id) return;
    this.post = post;
    this.obj = obj;
    this.activateAt = activateAt;
    this.arrived = false;
    this.pathGoal = null;
    if (post) post.assignee = this.def.id;
    if (this.busy && this.busy.kind !== 'escort_detainee' && this.busy.kind !== 'inside') this.busy = null;
    this.chatWith = null;
  }

  update(sim: Sim, dt: number) {
    const t = sim.t;
    const far = dist(this.pos, sim.player.pos) > 45;
    this.lod = far ? 1 : 0;
    if (t >= this.nextThink) {
      this.nextThink = t + (far ? 0.45 : 0.2) + Math.random() * 0.05;
      this.think(sim, far ? 0.45 : 0.2);
    }
    if (t >= this.nextPerceive) {
      this.nextPerceive = t + (far ? 1.0 : 0.5) * (1.15 - this.def.p.attention * 0.3);
      this.perceive(sim);
    }
    this.move(sim, dt);
  }

  // ------------------------------------------------------------------ движение

  private goTo(sim: Sim, target: Vec2, speed: number, stopR = 0.22): number {
    const d = dist(this.pos, target);
    if (d < stopR) { this.want.x = 0; this.want.z = 0; return d; }
    // путь пересчитываем, если цель сместилась или давно не обновляли
    if (!this.pathGoal || dist(this.pathGoal, target) > 1.2 || sim.t > this.repathAt) {
      this.pathGoal = { ...target };
      this.repathAt = sim.t + 6 + Math.random() * 2;
      if (sim.world.walkLine(this.pos, target, 0.3)) { this.path = [target]; }
      else { this.path = sim.pf.find(this.pos, target) ?? [target]; }
      this.pathI = 0;
    }
    let wp = this.path[this.pathI] ?? target;
    while (this.pathI < this.path.length - 1 && dist(this.pos, wp) < 0.9) { this.pathI++; wp = this.path[this.pathI]; }
    const last = this.pathI >= this.path.length - 1;
    arrive(this, wp, speed, last ? 1.5 : 0.01, last ? stopR : 0);
    return d;
  }

  private speedFor(u: 'walk' | 'quick' | 'run') {
    return SPEED[u] * (1 - this.fatigue * 0.25) * (1 - this.injury * 0.4);
  }

  private move(sim: Sim, dt: number) {
    const t = sim.t;
    const post = this.post;
    if (this.busy?.kind === 'inside') { this.want.x = 0; this.want.z = 0; return; }
    if (this.busy && (this.busy.kind === 'lock' || this.busy.kind === 'treat' || this.busy.kind === 'grab' || this.busy.kind === 'shove' || this.busy.kind === 'talk_civ')) {
      this.want.x = 0; this.want.z = 0; return;
    }
    if (this.busy?.kind === 'escort_detainee') {
      const bus = sim.busDoor();
      const d = this.goTo(sim, bus, SPEED.walk * 0.9, 0.8);
      if (d < 1.2) sim.squad.command.onDetaineeDelivered(this);
      return;
    }
    if (!post || t < this.activateAt) { this.want.x *= 0.8; this.want.z *= 0.8; return; }
    let target = post.pos;
    let speed = this.speedFor(post.urgency);
    if (post.kind === 'escort' && post.offset) {
      target = sim.world.nearestFree(escortWorld({ pos: sim.player.pos, yaw: sim.player.yaw }, post.offset), 3);
      const ps = Math.hypot(sim.player.vel.x, sim.player.vel.z);
      const d = dist(this.pos, target);
      speed = clamp(Math.max(ps * 1.05, d > 3 ? SPEED.quick : SPEED.walk), 0.6, SPEED.run);
    } else if (post.kind === 'snatch' && post.targetCiv) {
      const c = sim.crowd.civs.find((q) => q.id === post.targetCiv);
      if (c) target = c.pos;
      speed = this.speedFor('quick');
    } else if (post.kind === 'patrol' || post.kind === 'search') {
      const r = post.route ?? [];
      if (r.length) {
        const i = (post as any)._i ?? 0;
        target = r[i % r.length];
        if (dist(this.pos, target) < 1.2) {
          (post as any)._wait = (post as any)._wait ?? t + 3;
          if (t > (post as any)._wait) { (post as any)._i = i + 1; (post as any)._wait = undefined; }
        }
      }
    }
    // дрогнувший боец отступает на шаг
    if (t < this.wobbleUntil && post.kind === 'line') {
      const back = { x: post.pos.x - Math.sin(post.facing) * 1.6, z: post.pos.z + Math.cos(post.facing) * 1.6 };
      target = back;
    }
    const d = this.goTo(sim, target, speed, post.kind === 'escort' ? 0.6 : 0.22);
    if (!this.arrived && d < 0.6) { this.arrived = true; this.arrivedAt = t; sim.squad.command.onArrived(this); }
    if (this.arrived && d > 2.5 && post.kind !== 'escort' && post.kind !== 'snatch' && post.kind !== 'patrol' && post.kind !== 'search') this.arrived = false;
  }

  // ------------------------------------------------------------------ мышление

  private think(sim: Sim, dt: number) {
    const t = sim.t;
    const post = this.post;
    const p = this.def.p;

    // состояние (по реальному перемещению — упёршийся в стену не «бежит»)
    const realSpeed = (this.odo - this.lastOdo) / Math.max(dt, 1e-3);
    this.lastOdo = this.odo;
    const fast = realSpeed > 2.2;
    const stance = this.anim.stance;
    // «второй ряд» за спиной — держать легче
    this.backed = !!(this.post?.kind === 'line' && sim.squad.all().some((q) => q !== this && (q.post?.kind === 'reserve' || q.post?.kind === 'standby') && dist(q.pos, this.pos) < 2.8));
    let df = (fast ? 0.004 : 0) + (stance === 'shield' ? 0.0008 : 0) + (stance === 'brace' ? 0.0022 : 0) + Math.min(0.004, this.pressure * 0.004);
    if (this.backed) df *= 0.55;
    if (stance === 'relaxed' && !fast) df -= 0.003;
    else if (stance === 'ready' && !fast) df -= 0.001;
    this.fatigue = clamp(this.fatigue + df * dt * (1.25 - p.endurance * 0.6), 0, 1);
    // стресс тянется к напряжённости вокруг
    const nearCrowd = this.nearestCiv(sim, 12, true);
    const crowdAgit = nearCrowd ? (nearCrowd.group?.agit ?? 0) : 0;
    const threat = (nearCrowd ? (1 - dist(nearCrowd.pos, this.pos) / 12) * (0.4 + crowdAgit) : 0) + (t - this.hitAt < 8 ? 0.4 : 0) + this.injury * 0.5;
    const cmdNear = dist(sim.player.pos, this.pos) < 10 ? 0.15 : 0;
    const target = clamp(threat * (1.3 - p.stress) - cmdNear, 0.05, 1);
    this.stress += (target - this.stress) * dt * (target > this.stress ? 0.35 : 0.08);
    this.anim.fatigue = this.fatigue;

    if (this.busy) { this.thinkBusy(sim); return; }
    if (!post) { this.relax(sim, null); return; }
    if (t < this.activateAt) {
      // ждёт команды старшего — смотрит на него
      const lead = sim.squad.leaderOf(this);
      if (lead && lead !== this) this.anim.lookAt = { ...lead.pos };
      return;
    }

    switch (post.kind) {
      case 'line': case 'perimeter': this.holdLine(sim, post); break;
      case 'watch': this.watch(sim, post); break;
      case 'lock': this.doLock(sim, post); break;
      case 'entry': this.doEntry(sim, post); break;
      case 'snatch': this.doSnatch(sim, post); break;
      case 'medic': this.doMedic(sim, post); break;
      case 'guide': this.doGuide(sim, post); break;
      case 'escort': this.doEscort(sim, post); break;
      case 'patrol': case 'search': this.doPatrol(sim, post); break;
      default: this.relax(sim, post);
    }
  }

  private thinkBusy(sim: Sim) {
    const b = this.busy!;
    const t = sim.t;
    if (b.kind === 'lock' && t >= b.until) {
      this.busy = null;
      sim.world.setLocked(b.data, true);
      sim.emit('lock', this.pos);
      sim.squad.command.onLocked(this, b.data);
    } else if (b.kind === 'treat' && t >= b.until) {
      const c = sim.crowd.civs.find((q) => q.id === b.data);
      if (c) { c.treated = true; c.anim.stance = 'relaxed'; }
      const m = sim.squad.byId.get(b.data);
      if (m) { m.injury = Math.max(0, m.injury - 0.6); }
      this.busy = null;
      this.anim.stance = 'relaxed';
      sim.squad.command.onTreated(this, b.data);
    } else if (b.kind === 'grab' && t >= b.until) {
      const c = sim.crowd.civs.find((q) => q.id === b.data);
      if (c && c.state === 'crowd') {
        c.state = 'detained';
        c.detainedBy = this;
        if (c.group) { c.group.members = c.group.members.filter((m) => m !== c); c.group.agit = clamp(c.group.agit + 0.12, 0, 1); }
        c.group = null;
        this.detainee = c;
        this.busy = { kind: 'escort_detainee', until: t + 120, data: c.id };
        sim.emit('detain', c.pos);
        sim.squad.command.onDetained(this, c);
      } else {
        this.busy = null;
        sim.squad.command.onSnatchFailed(this);
      }
    } else if (b.kind === 'shove' && t >= b.until) {
      this.busy = null;
    } else if (b.kind === 'talk_civ' && t >= b.until) {
      this.busy = null;
    } else if (b.kind === 'inside' && t >= b.until) {
      // выход из здания после проверки
      if (sim.crowd.residentsInside <= 0) {
        this.busy = null;
        this.ghost = false;
        this.anim.hidden = false;
        const door = b.data as Vec2;
        this.pos = { x: door.x, z: door.z - 1.2 };
        this.prev = { ...this.pos };
        sim.emit('door', door);
        sim.squad.command.onEntryDone(this);
      } else b.until = t + 2;
    }
    if (b.kind === 'lock' || b.kind === 'treat') this.anim.lookAt = null;
  }

  private nearestCiv(sim: Sim, r: number, crowdOnly = false): Civilian | null {
    let best: Civilian | null = null, bd = r * r;
    for (const c of sim.crowd.civs) {
      if (c.ghost || c.state === 'detained' || c.state === 'gone') continue;
      if (crowdOnly && c.state !== 'crowd') continue;
      const d = dist2(c.pos, this.pos);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  /** Самый близкий гражданский перед линией (со стороны угрозы). */
  private frontCiv(sim: Sim, post: Post, r: number): { c: Civilian; d: number } | null {
    const fx = Math.sin(post.facing), fz = -Math.cos(post.facing);
    let best: Civilian | null = null, bd = r;
    for (const c of sim.crowd.civs) {
      if (c.ghost || c.state === 'detained' || c.state === 'gone' || c.state === 'evac' || c.state === 'wait') continue;
      const dx = c.pos.x - post.pos.x, dz = c.pos.z - post.pos.z;
      const ahead = dx * fx + dz * fz;
      if (ahead < -1) continue;
      const d = Math.hypot(dx, dz);
      if (d < bd) { bd = d; best = c; }
    }
    return best ? { c: best, d: bd } : null;
  }

  private holdLine(sim: Sim, post: Post) {
    const t = sim.t;
    const p = this.def.p;
    if (!this.arrived) {
      this.anim.stance = dist(this.pos, post.pos) < 6 ? 'ready' : 'relaxed';
      this.anchored = false;
      this.blockRadius = 0;
      this.faceYaw = null;
      return;
    }
    this.faceYaw = post.facing;
    const front = this.frontCiv(sim, post, 18);
    const d = front ? front.d : 99;
    const hot = (front?.c.group?.agit ?? 0) > 0.5;
    let stance = this.anim.stance;
    // реакция с задержкой: опытный поднимает щит раньше
    const early = 1 + p.experience * 0.6;
    if (d < 4.5 * early || (hot && d < 8)) stance = this.pressure > 0.15 ? 'brace' : 'shield';
    else if (d < 12 * early || (sim.squad.command.alert > 0.5 && p.discipline > 0.6)) stance = 'ready';
    else stance = 'relaxed';
    if (post.kind === 'perimeter' && stance === 'shield') stance = 'ready';
    if (!this.hasShield && (stance === 'shield' || stance === 'brace')) stance = 'ready';
    this.anim.stance = stance;
    this.anchored = stance === 'shield' || stance === 'brace' || stance === 'ready';
    this.blockRadius = stance === 'shield' || stance === 'brace' ? 0.8 : stance === 'ready' ? 0.62 : 0.45;
    if (t < this.wobbleUntil) { this.blockRadius = 0.3; this.anchored = false; }
    this.anim.lookAt = front && d < 14 ? { ...front.c.pos } : post.watch ? { ...post.watch } : null;
    this.anim.lookHeight = 1.6;
    // дрогнул под давлением (неопытный, низкая стрессоустойчивость); командир рядом или «второй ряд» — держится
    const cmdClose = dist(sim.player.pos, this.pos) < 10;
    if (stance === 'brace' && this.stress > 0.8 && p.stress < 0.5 && !this.backed && !cmdClose && t > this.wobbleUntil + 60 && Math.random() < 0.012 * (1 - p.discipline * 0.5)) {
      this.wobbleUntil = t + 3 + Math.random() * 2.5;
      sim.squad.command.onWobble(this);
    }
    // срыв: толкнул щитом (горячий характер, по нему попали или давят)
    const provoked = t - this.hitAt < 4 || this.pressure > 0.6;
    if (front && d < 1.8 && provoked && this.hasShield && p.restraint < 0.5 && sim.posture !== 'calm' && t - this.lastShove > 50) {
      const chance = (0.5 - p.restraint) * 0.025 * (sim.posture === 'firm' ? 2 : 1) * (0.5 + this.stress);
      if (Math.random() < chance) this.shove(sim, front.c);
    }
    if (stance === 'relaxed') this.idleLife(sim, post, 0.45);
  }

  private shove(sim: Sim, c: Civilian) {
    const t = sim.t;
    this.lastShove = t;
    this.busy = { kind: 'shove', until: t + 0.9 };
    this.gesture('shove', t, 0.9, c.pos);
    const dx = c.pos.x - this.pos.x, dz = c.pos.z - this.pos.z;
    const l = Math.hypot(dx, dz) || 1;
    c.vel.x += (dx / l) * 3; c.vel.z += (dz / l) * 3;
    c.anim.flinchAt = t;
    if (c.group) c.group.agit = clamp(c.group.agit + 0.07, 0, 1);
    sim.emit('force', c.pos);
    sim.squad.command.onForce(this);
  }

  private watch(sim: Sim, post: Post) {
    const t = sim.t;
    this.anim.stance = sim.squad.command.alert > 0.6 ? 'ready' : 'relaxed';
    this.anchored = false;
    this.blockRadius = this.hasShield ? 0.45 : 0;
    if (!this.arrived) { this.faceYaw = null; return; }
    const w = post.watch ?? post.pos;
    this.faceYaw = yawOf(w.x - this.pos.x, w.z - this.pos.z);
    // осмотр сектора: голова ходит по дуге
    this.scanT += 0.2;
    const sweep = Math.sin(this.scanT * 0.35) * 0.7;
    const base = this.faceYaw + sweep;
    this.anim.lookAt = { x: this.pos.x + Math.sin(base) * 20, z: this.pos.z - Math.cos(base) * 20 };
    if (this.def.role === 'observer' && t > this.nextIdle) {
      this.nextIdle = t + 10 + Math.random() * 10;
      this.gesture('binoculars', t, 4.5, w);
    }
    if (this.def.role !== 'observer') this.idleLife(sim, post, 0.5);
  }

  private doLock(sim: Sim, post: Post) {
    if (!this.arrived || !post.lockId) { this.anim.stance = 'relaxed'; return; }
    if (sim.world.isLocked(post.lockId)) { sim.squad.command.onLocked(this, post.lockId); return; }
    this.faceYaw = post.facing;
    this.busy = { kind: 'lock', until: sim.t + 3.2 + (1 - this.def.p.experience) * 1.5, data: post.lockId };
    this.gesture('lock', sim.t, 3.2, post.watch ?? null);
  }

  private doEntry(sim: Sim, post: Post) {
    if (!this.arrived) { this.anim.stance = 'ready'; return; }
    const door = post.watch ?? post.pos;
    this.busy = { kind: 'inside', until: sim.t + 14 + (1 - this.def.p.experience) * 8, data: door };
    this.ghost = true;
    this.anim.hidden = true;
    sim.emit('door', door);
    sim.squad.command.onEntered(this);
  }

  private doSnatch(sim: Sim, post: Post) {
    const c = sim.crowd.civs.find((q) => q.id === post.targetCiv);
    if (!c || c.state !== 'crowd') { sim.squad.command.onSnatchFailed(this); return; }
    this.anim.stance = 'ready';
    this.anim.lookAt = { ...c.pos };
    if (dist(this.pos, c.pos) < 1.4) {
      this.busy = { kind: 'grab', until: sim.t + 1.1, data: c.id };
      this.gesture('grab', sim.t, 1.1, c.pos);
      c.anim.flinchAt = sim.t;
    }
  }

  private doMedic(sim: Sim, post: Post) {
    // ищем непомеченных пострадавших рядом с точкой
    const pic = sim.squad.picture;
    let target: { id: number; pos: Vec2 } | null = null;
    for (const c of sim.crowd.civs) {
      if (c.injured > 0 && !c.treated && (c.state === 'wait' || c.state === 'evac') && dist(c.pos, post.pos) < 25) { target = { id: c.id, pos: c.pos }; break; }
    }
    if (!target) {
      for (const m of sim.squad.members) if (m !== this && m.injury > 0.3 && !m.ghost && dist(m.pos, this.pos) < 40) { target = { id: m.def.id as any, pos: m.pos }; break; }
    }
    if (target) {
      const d = this.goTo(sim, target.pos, SPEED.quick, 0.9);
      this.anim.lookAt = { ...target.pos };
      if (d < 1.1) {
        this.busy = { kind: 'treat', until: sim.t + 6 + Math.random() * 3, data: target.id };
        this.anim.stance = 'kneel';
        this.gesture('treat', sim.t, 6, target.pos);
      }
      return;
    }
    void pic;
    this.relax(sim, post);
  }

  private doGuide(sim: Sim, post: Post) {
    this.anim.stance = 'relaxed';
    if (!this.arrived) return;
    this.faceYaw = post.facing;
    const res = sim.crowd.civs.find((c) => c.state === 'evac' && dist(c.pos, this.pos) < 6);
    if (res && sim.t > this.nextIdle) {
      this.nextIdle = sim.t + 3;
      this.gesture('wave_on', sim.t, 1.8, sim.crowd.assembly ?? null);
      this.anim.lookAt = { ...res.pos };
    } else this.idleLife(sim, post, 0.4);
  }

  private doEscort(sim: Sim, post: Post) {
    const ps = Math.hypot(sim.player.vel.x, sim.player.vel.z);
    this.anim.stance = sim.squad.command.alert > 0.5 ? 'ready' : 'relaxed';
    this.anchored = false;
    this.blockRadius = 0;
    if (ps < 0.3 && dist(this.pos, sim.player.pos) < 9) {
      // командир стоит — разворачиваемся наружу, прикрываем
      const off = post.offset ?? { x: 0, z: 1 };
      const outward = sim.player.yaw + Math.atan2(off.x, -off.z) * 0.6;
      this.faceYaw = outward;
      this.anim.lookAt = null;
      if (this.speed() < 0.2) this.idleLife(sim, post, 0.6);
    } else {
      this.faceYaw = null;
      this.anim.lookAt = null;
    }
  }

  private doPatrol(sim: Sim, post: Post) {
    this.anim.stance = 'relaxed';
    if (post.kind === 'search' && sim.t > this.nextIdle) {
      const c = this.nearestCiv(sim, 3);
      if (c && c.state === 'walk' && Math.random() < 0.3) {
        this.nextIdle = sim.t + 20;
        this.busy = { kind: 'talk_civ', until: sim.t + 4 };
        this.gesture('halt', sim.t, 1.2, c.pos);
        c.waitUntil = sim.t + 4.5;
        c.want.x = 0; c.want.z = 0;
        this.anim.lookAt = { ...c.pos };
      }
    }
  }

  private relax(sim: Sim, post: Post | null) {
    this.anim.stance = sim.squad.command.alert > 0.7 && post?.kind !== 'standby' && post?.kind !== 'driver' ? 'ready' : 'relaxed';
    this.anchored = false;
    this.blockRadius = 0;
    if (post && this.arrived) this.faceYaw = post.facing;
    this.idleLife(sim, post);
  }

  /** Живое поведение в паузах: снаряжение, взгляд по сторонам, командир рядом. */
  private idleLife(sim: Sim, post: Post | null, rate = 1) {
    const t = sim.t;
    const p = this.def.p;
    if (this.speed() > 0.3) return;
    // командир рядом — смотрит на него, иногда здоровается
    const dp = dist(sim.player.pos, this.pos);
    if (dp < 4.5) {
      this.anim.lookAt = { ...sim.player.pos };
      this.anim.lookHeight = 1.7;
      if (t - this.lastGreet > 140 && !sim.squad.command.isTalking(this)) {
        this.lastGreet = t;
        if (Math.random() < 0.55) {
          sim.squad.sayNear(this, sim.squad.greetLine(this));
          this.gesture('nod', t, 1.2);
        }
      }
      return;
    }
    if (t < this.nextIdle || this.chatWith) return;
    this.nextIdle = t + (7 + Math.random() * 16) / rate;
    this.anim.idle = this.idleStyle;
    const r = Math.random();
    const tired = this.fatigue > 0.45;
    if (tired && r < 0.3) this.gesture(Math.random() < 0.5 ? 'rub_neck' : 'stretch', t, 2.6);
    else if (r < 0.22) this.gesture('check_gear', t, 2.4);
    else if (r < 0.34 && this.def.role !== 'driver') this.gesture('adjust_helmet', t, 1.8);
    else if (r < 0.42) this.gesture('watch', t, 1.6);
    else if (r < 0.48 && this.def.role === 'deputy') this.gesture('radio', t, 2.2);
    else if (r < 0.7) {
      // посмотреть по сторонам
      const a = this.yaw + (Math.random() - 0.5) * 2.4;
      this.anim.lookAt = { x: this.pos.x + Math.sin(a) * 15, z: this.pos.z - Math.cos(a) * 15 };
    } else if (r < 0.8) {
      // сменить позу
      const styles: IdleStyle[] = this.hasShield ? ['shield_rest', 'neutral', 'hands_belt'] : this.def.role === 'deputy' ? ['hands_back', 'arms_crossed', 'neutral'] : ['hands_belt', 'arms_crossed', 'neutral', 'hands_pockets'];
      this.idleStyle = styles[Math.floor(Math.random() * styles.length)];
      this.anim.idle = this.idleStyle;
    } else {
      this.anim.lookAt = null;
    }
    void post; void p;
  }

  // ------------------------------------------------------------------ восприятие

  /** Куда сейчас смотрит голова. */
  private viewYaw() {
    const la = this.anim.lookAt;
    if (la) return yawOf(la.x - this.pos.x, la.z - this.pos.z);
    return this.yaw;
  }

  private perceive(sim: Sim) {
    if (this.ghost) return;
    const p = this.def.p;
    const t = sim.t;
    const binoc = this.def.role === 'observer' && this.anim.gesture === 'binoculars' && t - this.anim.gestureStart < this.anim.gestureDur;
    const range = (this.def.role === 'observer' ? 62 : 36) * (0.75 + p.attention * 0.4) * (1 - this.fatigue * 0.25) * (binoc ? 1.4 : 1);
    const halfFov = this.def.role === 'observer' || this.post?.kind === 'watch' ? 1.6 : 1.15;
    const vy = this.viewYaw();
    this.headYaw = vy;
    const eye = this.pos;
    for (const g of sim.crowd.groups) {
      const act = g.active();
      if (!act.length) continue;
      let vis = 0, sampled = 0;
      const step = Math.max(1, Math.floor(act.length / 6));
      for (let i = 0; i < act.length; i += step) {
        const c = act[i];
        sampled++;
        const dx = c.pos.x - eye.x, dz = c.pos.z - eye.z;
        const d = Math.hypot(dx, dz);
        if (d > range) continue;
        if (d > 4 && Math.abs(wrapAngle(yawOf(dx, dz) - vy)) > halfFov) continue;
        if (!sim.world.los(eye, c.pos)) continue;
        vis++;
      }
      if (!vis) continue;
      const mem = this.memory.get(g.id);
      // заметить новую группу — не гарантировано (внимание, усталость)
      if (!mem && Math.random() > 0.35 + p.attention * 0.55 - this.fatigue * 0.2) continue;
      const trueN = act.length;
      const err = (1 - p.experience) * 0.35;
      const est = Math.max(3, Math.round(trueN * (1 + (Math.random() * 2 - 1) * err) * (0.6 + 0.4 * vis / sampled)));
      const c = g.centroid(), v = g.velocity();
      sim.squad.command.observe(this, { gid: g.id, pos: c, vel: v, est, agit: g.agit, t, by: this.def.id, heading: null });
      // организаторы — узнать вблизи
      for (const o of g.organizers()) {
        const d = dist(o.pos, eye);
        if (d > (binoc ? 48 : this.def.role === 'observer' ? 32 : 20)) continue;
        if (!sim.world.los(eye, o.pos)) continue;
        if (d > 4 && Math.abs(wrapAngle(yawOf(o.pos.x - eye.x, o.pos.z - eye.z) - vy)) > halfFov) continue;
        const k = (this.orgSeen.get(o.id) ?? 0) + (0.25 + p.attention * 0.5 + p.experience * 0.25) * (binoc ? 2 : 1);
        this.orgSeen.set(o.id, k);
        if (k >= 1.6) sim.squad.command.observeOrg(this, o, g.id);
      }
    }
  }

  /** Попадание брошенным предметом. */
  hit(sim: Sim) {
    const t = sim.t;
    this.hitAt = t;
    this.anim.flinchAt = t;
    const shielded = this.anim.stance === 'shield' || this.anim.stance === 'brace';
    this.stress = clamp(this.stress + (shielded ? 0.05 : 0.15), 0, 1);
    if (!shielded && Math.random() < 0.18) {
      this.injury = clamp(this.injury + 0.25, 0, 1);
      sim.squad.command.onInjured(this);
    }
    return shielded;
  }

  turnTo(p: Vec2, t: number) {
    this.faceYaw = yawOf(p.x - this.pos.x, p.z - this.pos.z);
    this.anim.lookAt = { ...p };
    void t;
    void approachAngle;
  }
}
