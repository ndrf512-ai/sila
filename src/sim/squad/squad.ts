// Отряд как целое: люди, командование, общая картина обстановки и «жизнь» между задачами —
// разговоры, шутки, нервы перед делом.

import { Member } from './member';
import { Command } from './command';
import { Picture } from './picture';
import { ALLY_ROSTER, ROSTER } from './roster';
import { CHATTER, greet, pick, type ChatTopic } from './dialogue';
import { STAGING } from '../world/layout';
import { dist, type Vec2 } from '../types';
import type { Sim } from '../sim';

export class Squad {
  members: Member[] = [];
  allies: Member[] = [];
  byId = new Map<string, Member>();
  picture = new Picture();
  command: Command;
  private nextChat = 20;
  private allyArrival: { at: number; pos: Vec2 } | null = null;

  constructor(private sim: Sim) {
    // построение у автобуса: группы шеренгами, управление впереди
    const base = STAGING.center;
    const layout: Record<string, Vec2> = {
      deputy: { x: -3.2, z: -0.6 }, observer: { x: -3.4, z: 1.0 },
      g1_lead: { x: -1.2, z: -1.4 }, g1_kostin: { x: 0.2, z: -1.6 }, g1_sidorenko: { x: 1.6, z: -1.5 }, g1_bayramov: { x: 3.0, z: -1.3 },
      g2_lead: { x: -1.0, z: 1.6 }, g2_melnik: { x: 0.4, z: 1.8 }, g2_zaytsev: { x: 1.8, z: 1.5 }, g2_tarasov: { x: 3.2, z: 1.9 },
      medic: { x: 5.2, z: 0.4 }, driver: { x: -5.6, z: -3.0 },
    };
    for (const def of ROSTER) {
      const off = layout[def.id] ?? { x: 0, z: 0 };
      const m = new Member(def, sim.world.nearestFree({ x: base.x + off.x, z: base.z + off.z }), Math.atan2(-1, 0) + (Math.random() - 0.5) * 0.8);
      this.members.push(m);
      this.byId.set(def.id, m);
      sim.addAgent(m);
    }
    this.command = new Command(sim, this);
  }

  all(): Member[] { return this.allies.length ? [...this.members, ...this.allies] : this.members; }

  leaderOf(m: Member): Member | null {
    if (m.def.unit === 'g1' || m.def.unit === 'g2') return this.members.find((q) => q.def.unit === m.def.unit && q.def.role === 'leader') ?? null;
    if (m.def.unit === 'ally') return this.allies.find((q) => q.def.role === 'leader') ?? null;
    return this.byId.get('deputy') ?? null;
  }

  greetLine(m: Member) { return greet(m.def); }

  sayNear(m: Member, text: string) {
    this.sim.comms.voice(m.speaker, text, this.sim.t, m.pos, { kind: 'chatter' });
  }

  scheduleAllies(pos: Vec2, delay: number) { this.allyArrival = { at: this.sim.t + delay, pos }; }

  update(dt: number) {
    const sim = this.sim;
    for (const m of this.all()) m.update(sim, dt);
    this.command.tick(dt);
    if (this.allyArrival && sim.t >= this.allyArrival.at) {
      const p = this.allyArrival.pos;
      this.allyArrival = null;
      ALLY_ROSTER.forEach((def, i) => {
        const a = new Member(def, sim.world.nearestFree({ x: p.x + i * 1.4, z: p.z + (i % 2) }), -Math.PI / 2);
        this.allies.push(a);
        this.byId.set(def.id, a);
        sim.addAgent(a);
      });
      sim.emit('siren', p);
      this.command.alliesArrived(this.allies);
    }
    if (sim.t >= this.nextChat) this.chatter();
  }

  /** Бытовые разговоры между бойцами в паузах (слышно, если командир рядом). */
  private chatter() {
    const sim = this.sim;
    this.nextChat = sim.t + 9 + Math.random() * 14;
    const idle = this.members.filter((m) => !m.busy && m.speed() < 0.2 && (m.anim.stance === 'relaxed' || m.anim.stance === 'ready') && !m.anim.talking && !m.ghost);
    const talkers = idle.filter((m) => Math.random() < 0.3 + m.def.p.talk * 0.6);
    for (const a of talkers) {
      const b = idle.find((q) => q !== a && dist(q.pos, a.pos) < 4 && !q.chatWith);
      if (!b) continue;
      // разговор слышно, только если командир рядом — иначе не тратим реплики
      if (dist(a.pos, sim.player.pos) > 18) continue;
      const topic = this.topic(a);
      const line = pick(CHATTER[topic]);
      a.chatWith = b; b.chatWith = a;
      sim.comms.voice(a.speaker, line.a, sim.t, a.pos, { kind: 'chatter' });
      a.turnTo(b.pos, sim.t); a.gesture('talk', sim.t, 2);
      const reply = pick(line.b);
      const delay = 1.4 + line.a.length / 15;
      setTimeoutSim(sim, delay, () => {
        sim.comms.voice(b.speaker, reply, sim.t, b.pos, { kind: 'chatter' });
        b.turnTo(a.pos, sim.t); b.gesture(Math.random() < 0.5 ? 'talk' : 'nod', sim.t, 1.8);
      });
      setTimeoutSim(sim, delay + 3, () => { a.chatWith = null; b.chatWith = null; });
      return;
    }
  }

  private topic(m: Member): ChatTopic {
    const sim = this.sim;
    const alert = this.command.alert;
    if (m.fatigue > 0.55) return 'tired';
    if (alert > 0.55) return 'tense';
    if (sim.director.phase === 'brief' || sim.director.phase === 'start') return Math.random() < 0.15 ? 'commander' : 'wait';
    if (sim.stats.breaches > 0 && Math.random() < 0.3) return 'after';
    if (alert > 0.25) return 'calm';
    return Math.random() < 0.2 ? 'cold' : 'wait';
  }
}

/** Отложенный вызов в игровом времени. */
export function setTimeoutSim(sim: Sim, sec: number, fn: () => void) { sim.later(sec, fn); }
