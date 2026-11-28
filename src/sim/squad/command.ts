// Командование отряда (заместитель — ст. лейтенант Волков).
// Получает намерение командира, строит план, распределяет группы, следит за обстановкой
// по докладам, сам делает очевидное в рамках приказа, а серьёзные изменения предлагает.

import type { Order, TaskSpec, Trigger, Posture } from '../command/order';
import type { Member } from './member';
import { Picture } from './picture';
import {
  ESCORT_OFFSETS, assemblyPoint, behindLine, bestVantage, cutLines, lineAcross, lineFromGate, linePosts, newPostId, nm,
  patrolRoute, protectTarget, reservePost, resolve, slotsFor, streetLine, watchPost, zoneExits,
  type Line, type Objective, type PlanCtx, type Post, type Resolved,
} from './planner';
import * as D from './dialogue';
import { GATES, PLACES, STAGING, ZONES } from '../world/layout';
import type { Civilian } from '../crowd/crowd';
import { clamp, closestOnSegment, dist, segmentsIntersect, yawOf, type Vec2 } from '../types';
import type { Sim } from '../sim';
import type { Squad } from './squad';

export interface Proposal {
  id: number;
  text: string;
  short: string;
  created: number;
  timeout: number;
  urgency: number;
  yesLabel: string;
  noLabel: string;
  onYes: () => void;
  onNo: () => void;
  /** Что делать, если командир молчит. */
  onTimeout: 'yes' | 'no' | 'repeat';
  repeated: boolean;
  key: string;
}

const ADDITIVE = new Set(['observe', 'lock', 'detain', 'evacuate', 'reinforce', 'search', 'patrol']);
let OBJ_SEQ = 1;
let PROP_SEQ = 1;

export class Command {
  objectives: Objective[] = [];
  proposals: Proposal[] = [];
  readonly picture: Picture;
  alert = 0;
  posture: Posture | 'normal' = 'normal';
  discretion = false;
  commanderAway = false;
  private awaySince = 0;
  private lastReportToCmd = -100;
  private nextTick = 0;
  private cool = new Map<string, number>();
  private later: { at: number; fn: () => void }[] = [];
  private breachSeen = new Map<string, Set<number>>();
  reinforcementRequested = false;
  ordersReceived = 0;
  proposalsAccepted = 0;
  proposalsRejected = 0;
  initiativeActs = 0;
  private lastStatusT = -100;
  private evacStarted = false;

  constructor(private sim: Sim, private squad: Squad) {
    this.picture = squad.picture;
  }

  get deputy(): Member { return this.squad.byId.get('deputy')!; }

  // ------------------------------------------------------------------ утилиты

  private planCtx(): PlanCtx {
    const s = this.sim;
    return {
      world: s.world, coarse: s.coarse, picture: this.picture, t: s.t,
      commander: { pos: s.player.pos, yaw: s.player.yaw },
      protectDefault: s.mission.protect, incidentBuilding: s.mission.incident,
      experience: this.deputy.def.p.experience, available: this.squad.members.length,
    };
  }
  private cooldown(key: string, sec: number) {
    const t = this.sim.t;
    if ((this.cool.get(key) ?? -1e9) > t) return false;
    this.cool.set(key, t + sec);
    return true;
  }
  private after(sec: number, fn: () => void) { this.later.push({ at: this.sim.t + sec, fn }); }
  isTalking(m: Member) { return m.anim.talking && this.sim.t < m.anim.talkUntil; }

  /** Командир рядом с заместителем — говорим голосом, иначе по рации. */
  private near(m: Member) { return dist(m.pos, this.sim.player.pos) < 11 && this.sim.world.los(m.pos, this.sim.player.pos); }

  /** Сказать командиру. */
  tell(m: Member, text: string, kind: 'ack' | 'report' | 'proposal' | 'warning' | 'question' = 'report', prio = 1, proposalId?: number) {
    if (this.near(m)) {
      this.sim.comms.voice(m.speaker, text, this.sim.t, m.pos, { kind, proposalId });
      m.turnTo(this.sim.player.pos, this.sim.t);
    } else {
      const p2 = kind === 'ack' ? Math.max(prio, 5) : kind === 'proposal' ? Math.max(prio, 4) : prio;
      this.sim.comms.radio(m.speaker, text, this.sim.t, { kind, prio: p2, proposalId, ttl: kind === 'ack' || kind === 'proposal' ? 60 : 25 });
      m.gesture('radio', this.sim.t, Math.min(4, D.cap(text).length / 14));
    }
    this.lastReportToCmd = this.sim.t;
  }
  /** Внутренний эфир отряда (слышен командиру). */
  private net(m: Member, text: string, prio = 1, onDone?: () => void) {
    if (dist(m.pos, this.deputy.pos) < 14 && m !== this.deputy) {
      this.sim.comms.voice(m.speaker, text, this.sim.t, m.pos, { kind: 'internal', onDone });
      return;
    }
    this.sim.comms.radio(m.speaker, text, this.sim.t, { kind: 'internal', prio, onDone });
    m.gesture('radio', this.sim.t, 2);
  }

  members() { return this.squad.all().filter((m) => !m.ghost || m.busy?.kind === 'inside'); }

  // ------------------------------------------------------------------ приём приказа

  receive(order: Order, via: 'radio' | 'voice') {
    this.ordersReceived++;
    const dep = this.deputy;
    const react = 0.7 + (1 - dep.def.p.experience) * 0.8 + Math.random() * 0.5 + (via === 'radio' ? 0.4 : 0);
    if (via === 'voice') { dep.turnTo(this.sim.player.pos, this.sim.t); }
    this.after(react, () => this.process(order, via));
  }

  private process(order: Order, via: 'radio' | 'voice') {
    const dep = this.deputy;
    const t = this.sim.t;
    const nTasks = order.parts.reduce((s, p) => s + p.tasks.length, 0);

    if (order.garbled && order.confidence < 0.5) {
      this.tell(dep, D.pick(['Гранит-1, вас не слышно, повторите.', 'Командир, помехи. Повторите, приём.', 'Не понял, повторите — пропадаете.']), 'question', 2);
      return;
    }
    if (order.posture) this.posture = order.posture;
    if (order.discretion) this.discretion = true;
    if (order.commanderLeaving) { this.commanderAway = true; this.awaySince = t; }

    // ответ на предложение
    if (order.answer) {
      const p = this.proposals[0];
      if (p) {
        this.proposals.shift();
        if (order.answer === 'yes') { this.proposalsAccepted++; p.onYes(); this.moraleAll(+0.02); }
        else { this.proposalsRejected++; p.onNo(); }
        if (!nTasks && !order.cancel) {
          if (order.answer === 'no') this.tell(dep, order.keep ? D.pick(['Понял, держим как есть.', 'Есть, остаёмся.']) : D.pick(['Понял, отставить.', 'Есть, не делаем.']), 'ack');
          return;
        }
      } else if (!nTasks && !order.query) {
        this.tell(dep, D.pick(['Понял.', 'Есть.']), 'ack');
        return;
      }
    }

    if (order.cancel && !nTasks) {
      this.halt();
      this.tell(dep, D.pick(['Есть отставить. Стоим на месте.', 'Отставить. Все на месте, ждём.']), 'ack', 2);
      return;
    }
    if (order.query) {
      this.tell(dep, this.status(order.query), 'report', 2);
      if (!nTasks) return;
    }
    if (order.keep && !nTasks) {
      this.tell(dep, D.pick(['Понял, держим позиции.', 'Есть, стоим как стоим.']), 'ack');
      return;
    }
    if (!nTasks) {
      // поправка к текущему плану: условия, длительность, манера
      const trig = order.triggers;
      for (const o of this.objectives) { o.triggers.push(...trig); if (order.until) o.until = order.until; }
      const bits: string[] = [];
      if (trig.length) bits.push(trig.map((x) => describeTrigger(x)).join('; '));
      if (order.until) bits.push(describeUntil(order.until));
      if (order.posture === 'calm') bits.push('силу не применяем, не провоцируем');
      if (order.posture === 'firm') bits.push('работаем жёстче');
      if (order.discretion && !trig.length) bits.push('действуем по обстановке');
      if (order.commanderLeaving) bits.push('работаем без вас, связь по рации');
      if (bits.length) this.tell(dep, `${D.pick(['Принял:', 'Понял:'])} ${bits.join(', ')}.`, 'ack');
      else this.tell(dep, D.pick(['Не понял, командир. Что делать?', 'Уточните задачу, командир.', 'Командир, не разобрал — что требуется?']), 'question');
      return;
    }

    // неуверенность — переспросить
    if (order.confidence < 0.4) {
      this.askClarify(order);
      return;
    }
    this.plan(order, via);
  }

  private askClarify(order: Order) {
    const dep = this.deputy;
    const task = order.parts[0]?.tasks[0];
    const ctx = this.planCtx();
    const placeName = task ? resolve(task.place, ctx)[0]?.name.acc : undefined;
    const what = task ? D.describeTask(task, { place: placeName }) : '';
    const text = what ? `Командир, правильно понял — ${what}?` : 'Командир, уточните задачу.';
    if (task) {
      this.propose({
        key: 'clarify', text, short: D.cap(what), urgency: 1, timeout: 25, onTimeout: 'no',
        yesLabel: 'Да', noLabel: 'Нет',
        onYes: () => { order.confidence = 1; this.plan(order, 'radio'); },
        onNo: () => this.tell(dep, D.pick(['Понял, ждём уточнения.', 'Ждём указаний.']), 'ack'),
      });
    } else this.tell(dep, text, 'question');
  }

  /** Отставить: все замирают на текущих местах. */
  halt() {
    for (const o of this.objectives) o.status = 'done';
    this.objectives = [];
    const obj = this.makeObjective('standby', { kind: 'standby', triggers: [], explicitPlace: false }, 0, this.squad.members.map((m) => m.def.id), nm('позиции'), this.deputy.pos);
    for (const m of this.squad.all()) {
      if (m.def.role === 'driver') { this.toDriverPost(m); continue; }
      const post: Post = reservePost(obj.id, { ...m.pos }, m.yaw, 2, 'на месте');
      obj.posts.push(post);
      m.assign(post, obj, this.sim.t);
    }
    this.objectives.push(obj);
  }

  private makeObjective(kind: Objective['kind'], spec: TaskSpec, orderId: number, unitIds: string[], name: Objective['name'], focus: Vec2): Objective {
    return {
      id: 'O' + OBJ_SEQ++, kind, spec, orderId, unitIds, lines: [], posts: [], focus, name, status: 'active',
      createdAt: this.sim.t, triggers: [...spec.triggers], until: spec.until, stableSince: -1, shortfall: 0, notes: [], meta: {},
    };
  }

  // ------------------------------------------------------------------ адресаты

  private resolveUnits(to: Order['parts'][number]['to'], used: Set<string>, kinds: string[]): Member[] {
    const all = this.squad.members.filter((m) => m.def.role !== 'driver' || kinds.includes('standby'));
    switch (to.kind) {
      case 'all': return all;
      case 'group': return this.squad.members.filter((m) => m.def.unit === to.id || (to.id === 'cmd' && (m.def.role === 'deputy' || m.def.role === 'observer')));
      case 'member': {
        const m = this.squad.byId.get(to.id) ?? this.squad.members.find((q) => q.def.id === to.id);
        return m ? [m] : [];
      }
      case 'main': return this.squad.members.filter((m) => m.def.unit === 'g1');
      case 'rest': return all.filter((m) => !used.has(m.def.id));
      case 'count': {
        // кого отдать: свободных, из резерва, ближе к командиру; не заместителя и не специалистов
        const cand = all.filter((m) => !used.has(m.def.id) && (m.def.role === 'operator' || m.def.role === 'leader'));
        cand.sort((a, b) => this.releaseCost(a) - this.releaseCost(b) || dist(a.pos, this.sim.player.pos) - dist(b.pos, this.sim.player.pos));
        return cand.slice(0, to.n);
      }
    }
  }

  /** Насколько «дорого» снять человека с текущего поста. */
  private releaseCost(m: Member): number {
    if (!m.post) return 0;
    const k = m.post.kind;
    if (k === 'reserve' || k === 'standby') return 1;
    if (k === 'escort') return 2;
    if (k === 'watch') return 4;
    if (k === 'line') {
      const st = m.post.lineId ? this.picture.line(m.post.lineId) : null;
      const crowdNear = this.picture.sources(this.sim.t, 30).some((c) => dist(c.pos, m.post!.pos) < 16);
      return 6 + (crowdNear ? 6 : 0) + (st ? st.pressure * 4 : 0);
    }
    return 3 + m.post.importance * 0.2;
  }

  private unassign(m: Member) {
    if (m.post) {
      for (const o of this.objectives) {
        const p = o.posts.find((q) => q.id === m.post!.id);
        if (p) p.assignee = null;
        o.unitIds = o.unitIds.filter((id) => id !== m.def.id);
      }
    }
    m.assign(null, null, this.sim.t);
  }

  // ------------------------------------------------------------------ план

  plan(order: Order, via: 'radio' | 'voice') {
    const ctx = this.planCtx();
    const dep = this.deputy;
    const used = new Set<string>();
    const understood: string[] = [];
    const assignments: string[] = [];
    const notes: string[] = [];
    const newObjs: Objective[] = [];
    const pendingAlloc: { objs: Objective[]; pool: Member[]; superseding: boolean }[] = [];

    // сначала адресаты явных частей, потом «остальные»
    const parts = [...order.parts].sort((a, b) => (a.to.kind === 'rest' ? 1 : 0) - (b.to.kind === 'rest' ? 1 : 0));
    for (const part of parts) {
      const kinds = part.tasks.map((t) => t.kind);
      let pool = this.resolveUnits(part.to, used, kinds);
      // снимать бойца с цепи, на которую давят, — нельзя; опытный заместитель оставит его
      if (part.to.kind === 'group' || part.to.kind === 'all' || part.to.kind === 'rest') {
        const keep = pool.filter((m) => m.post?.kind === 'line' && m.post.lineId && this.lineUnderThreat(m.post.lineId) && !part.tasks.some((t) => t.kind === 'block' || t.kind === 'deny' || t.kind === 'guard' || t.kind === 'hold'));
        if (keep.length && keep.length < pool.length && dep.def.p.experience > 0.6) {
          pool = pool.filter((m) => !keep.includes(m));
          const ln = this.lineName(keep[0].post!.lineId!);
          notes.push(`${keep.map((m) => m.def.surname).join(' и ')} ${keep.length > 1 ? 'остаются' : 'остаётся'} ${ln} — там давят, снимать нельзя.`);
        }
      }
      if (!pool.length) { notes.push('Свободных людей нет.'); continue; }
      const supTasks = part.tasks.filter((t) => !ADDITIVE.has(t.kind) || part.to.kind !== 'all');
      const addTasks = part.tasks.filter((t) => ADDITIVE.has(t.kind) && part.to.kind === 'all');
      const objsSup: Objective[] = [];
      for (const task of supTasks) {
        const o = this.buildObjective(task, order, pool.map((m) => m.def.id), ctx, notes);
        if (o) objsSup.push(o);
      }
      const objsAdd: Objective[] = [];
      for (const task of addTasks) {
        const o = this.buildObjective(task, order, [], ctx, notes);
        if (o) objsAdd.push(o);
      }
      for (const o of [...objsSup, ...objsAdd]) {
        const names = {
          place: resolve(o.spec.place, ctx).map((r) => r.name.acc).join(' и ') || undefined,
          protect: o.protect?.name.nom,
          from: resolve(o.spec.from, ctx)[0]?.name.gen,
        };
        if (o.kind === 'block' || o.kind === 'deny') names.place = o.lines.length ? summarizeLines(o.lines, this.sim) : names.place;
        understood.push(D.describeTask(o.spec, names));
      }
      if (objsSup.length) {
        for (const m of pool) { this.unassign(m); used.add(m.def.id); }
        pendingAlloc.push({ objs: objsSup, pool, superseding: true });
      }
      if (objsAdd.length) pendingAlloc.push({ objs: objsAdd, pool, superseding: false });
      newObjs.push(...objsSup, ...objsAdd);
    }
    // убираем опустевшие старые задачи
    this.objectives = this.objectives.filter((o) => o.status === 'active' && o.posts.some((p) => p.assignee));
    this.objectives.push(...newObjs);

    // распределение: сначала вытесняющие, затем добавочные с квотой
    for (const a of pendingAlloc) {
      if (a.superseding) this.allocate(a.objs, a.pool.filter((m) => !m.post), assignments);
    }
    for (const a of pendingAlloc) {
      if (!a.superseding) this.allocateQuota(a.objs, a.pool, assignments);
    }
    // на эвакуацию нужен медик, даже если его не называли
    for (const o of newObjs) {
      if (o.kind !== 'evacuate') continue;
      const mp = o.posts.find((p) => p.kind === 'medic' && !p.assignee);
      const medic = this.squad.byId.get('medic');
      if (mp && medic && medic.post?.kind !== 'medic' || (mp && medic && medic.obj?.kind !== 'evacuate')) {
        if (mp && medic) { this.unassign(medic); medic.assign(mp, o, this.sim.t + 1.5); assignments.push('Белова — точка сбора'); }
      }
    }
    for (const o of newObjs) {
      o.shortfall = o.posts.filter((p) => !p.assignee && (p.kind === 'line' || p.kind === 'lock')).length;
      if (o.shortfall > 0) notes.push(this.shortfallNote(o));
    }
    // ответ заместителя
    const low = order.confidence < 0.58 || order.parts.some((p) => p.tasks.some((t) => t.place && (t.place as any).how === 'gaze' && !t.explicitPlace));
    const text = D.planAck(dep.def, order, understood, uniq(assignments).slice(0, 5), uniq(notes).slice(0, 2), low, via === 'radio');
    this.tell(dep, text, 'ack', 2);
    if (order.parts.some((p) => p.tasks.some((t) => t.kind === 'reinforce'))) this.requestReinforcement();
    this.alert = Math.max(this.alert, 0.3);
  }

  private lineUnderThreat(lineId: string): boolean {
    const st = this.picture.line(lineId);
    if (st.pressure > 0.1) return true;
    for (const o of this.objectives) {
      const l = o.lines.find((q) => q.id === lineId);
      if (l) return this.picture.sources(this.sim.t, 30).some((c) => dist(c.pos, mid(l)) < 18);
    }
    return false;
  }
  private lineName(lineId: string): string {
    for (const o of this.objectives) { const l = o.lines.find((q) => q.id === lineId); if (l) return l.name.loc; }
    return 'на месте';
  }

  private shortfallNote(o: Objective): string {
    const lacks = o.shortfall;
    if (o.lines.some((l) => l.lockable)) return D.pick([`Людей впритык: не хватает ${lacks}.`, `На всё не хватает — ${lacks} мест пустые.`]);
    return D.pick([`Не хватает ${lacks} человек на цепь.`, `Цепь неполная, людей мало.`]);
  }

  /** Распределение по постам с учётом сплочённости групп и ролей. */
  private allocate(objs: Objective[], pool: Member[], assignments: string[]) {
    const free = new Set(pool);
    const posts = objs.flatMap((o) => o.posts).sort((a, b) => b.importance - a.importance);
    const objOf = (p: Post) => objs.find((o) => o.id === p.objId)!;
    const t = this.sim.t;
    const relay = (m: Member) => {
      const lead = this.squad.leaderOf(m);
      const base = 1.2 + Math.random() * 0.6;
      const chain = lead && lead !== m && free.has(lead) === false ? 0.8 + (1 - lead.def.p.experience) * 0.8 : 0.3;
      return t + base + chain + (1 - m.def.p.experience) * 0.7 + Math.random() * 0.4;
    };
    const assignedBy = new Map<string, string[]>();
    const give = (m: Member, p: Post) => {
      free.delete(m);
      m.assign(p, objOf(p), relay(m));
      const u = m.def.unit === 'cmd' || m.def.unit === 'spec' ? m.def.surname : m.def.unit;
      const what = p.kind === 'line' ? objOf(p).lines.find((l) => l.id === p.lineId)?.name.nom ?? 'цепь'
        : p.kind === 'watch' ? `наблюдение${p.name ? ' — ' + p.name : ''}`
        : p.kind === 'lock' ? 'запереть ' + (GATES.find((g) => g.lockable === p.lockId)?.name.acc ?? 'калитку')
        : p.kind === 'reserve' ? 'резерв'
        : p.kind === 'escort' ? 'с командиром'
        : p.kind === 'entry' ? 'вход в здание'
        : p.kind === 'medic' ? 'точка медпомощи'
        : p.kind === 'command' ? ''
        : p.kind === 'guide' ? 'встречает людей'
        : p.kind === 'perimeter' ? 'оцепление'
        : p.kind === 'snatch' ? 'группа захвата'
        : p.kind === 'patrol' ? 'патруль' : p.kind === 'search' ? 'поиск' : p.kind === 'standby' ? 'сбор' : '';
      if (what) {
        const arr = assignedBy.get(u) ?? [];
        if (!arr.includes(what)) arr.push(what);
        assignedBy.set(u, arr);
      }
    };
    // 1) линии — целыми группами
    const lineIds = [...new Set(posts.filter((p) => p.kind === 'line').map((p) => p.lineId!))];
    for (const lid of lineIds) {
      const slots = posts.filter((p) => p.lineId === lid && !p.assignee).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
      if (!slots.length) continue;
      const mid = slots[Math.floor(slots.length / 2)].pos;
      const groups = ['g1', 'g2', 'ally'].map((u) => ({ u, ms: [...free].filter((m) => m.def.unit === u && m.hasShield) }))
        .filter((g) => g.ms.length)
        .sort((a, b) => b.ms.length - a.ms.length + (avgDist(a.ms, mid) - avgDist(b.ms, mid)) * 0.02);
      const order: Member[] = [];
      for (const g of groups) {
        // старший — в середину
        const lead = g.ms.find((m) => m.def.role === 'leader');
        const others = g.ms.filter((m) => m !== lead).sort((a, b) => a.fatigue - b.fatigue);
        order.push(...others);
        if (lead) order.splice(Math.floor(Math.min(order.length, slots.length) / 2), 0, lead);
        if (order.length >= slots.length) break;
      }
      for (let i = 0; i < slots.length && i < order.length; i++) give(order[i], slots[i]);
    }
    // 2) остальные посты — по пригодности
    for (const p of posts) {
      if (p.assignee || p.kind === 'line') continue;
      let best: Member | null = null, bs = -Infinity;
      for (const m of free) {
        const s = suit(m, p) * 10 - dist(m.pos, p.pos) * 0.04 - m.fatigue * 2 + m.def.p.experience;
        if (s > bs && suit(m, p) > 0) { bs = s; best = m; }
      }
      if (best) give(best, p);
    }
    // 3) оставшиеся — в резерв при главной задаче
    const main = objs[0];
    let k = 0;
    for (const m of [...free]) {
      if (m.def.role === 'driver') { this.toDriverPost(m); free.delete(m); continue; }
      const base = main.meta.reservePos ?? main.focus;
      const pos = this.sim.world.nearestFree({ x: base.x + ((k % 3) - 1) * 1.6, z: base.z + Math.floor(k / 3) * 1.6 });
      const rp = reservePost(main.id, pos, main.meta.reserveYaw ?? yawOf(main.focus.x - pos.x, main.focus.z - pos.z) , 3);
      main.posts.push(rp);
      give(m, rp);
      k++;
    }
    for (const [u, arr0] of assignedBy) {
      let arr = arr0;
      const locks = arr.filter((a) => a.startsWith('запереть'));
      if (locks.length > 1) arr = [...arr.filter((a) => !a.startsWith('запереть')), 'запереть калитки'];
      assignments.push(D.assignmentPhrase(u, arr.join(', ')));
    }
    // старшие групп подтверждают и показывают направление
    this.leaderAcks(objs);
  }

  /** Добавочные задачи (наблюдать, запереть, задержать, эвакуировать) берут людей по квоте. */
  private allocateQuota(objs: Objective[], pool: Member[], assignments: string[]) {
    for (const o of objs) {
      const posts = o.posts.filter((p) => !p.assignee).sort((a, b) => b.importance - a.importance);
      for (const p of posts) {
        const cand = pool.filter((m) => suit(m, p) > 0 && !(m.post && m.post.objId === o.id));
        if (!cand.length) continue;
        cand.sort((a, b) => (this.releaseCost(a) - suit(a, p) * 3 + dist(a.pos, p.pos) * 0.03) - (this.releaseCost(b) - suit(b, p) * 3 + dist(b.pos, p.pos) * 0.03));
        const m = cand[0];
        if (this.releaseCost(m) > 8 && p.importance < 8) continue;
        this.unassign(m);
        m.assign(p, o, this.sim.t + 1.2 + Math.random() * 1.2);
        o.unitIds.push(m.def.id);
        const what = p.kind === 'watch' ? `наблюдение — ${p.name ?? ''}` : p.kind === 'lock' ? 'запирает калитку' : p.kind === 'entry' ? 'в здание' : p.kind === 'snatch' ? 'на задержание' : p.kind === 'medic' ? 'точка сбора' : p.kind === 'guide' ? 'у подъезда' : p.kind;
        assignments.push(`${m.def.surname} — ${what}`.replace(/ — $/, ''));
      }
    }
  }

  private toDriverPost(m: Member) {
    const o = this.objectives.find((q) => q.kind === 'standby' && q.meta.driver) ?? (() => {
      const no = this.makeObjective('standby', { kind: 'standby', triggers: [], explicitPlace: false }, 0, [m.def.id], nm('автобус'), STAGING.center);
      no.meta.driver = true;
      this.objectives.push(no);
      return no;
    })();
    const p: Post = { id: newPostId(), kind: 'driver', objId: o.id, importance: 1, pos: { x: 55.2, z: 33.6 }, facing: yawOf(-1, 0.3), urgency: 'walk', assignee: null };
    o.posts.push(p);
    m.assign(p, o, this.sim.t);
  }

  private leaderAcks(objs: Objective[]) {
    for (const u of ['g1', 'g2', 'ally']) {
      const lead = this.squad.members.find((m) => m.def.unit === u && m.def.role === 'leader') ?? this.squad.allies.find((m) => m.def.role === 'leader' && u === 'ally');
      if (!lead || !lead.post || !objs.some((o) => o.id === lead.post!.objId)) continue;
      const target = lead.post.pos;
      this.after(1.8 + Math.random() * 1.2, () => {
        this.net(lead, D.ack(lead.def, false), 1);
        lead.gesture('point', this.sim.t, 1.6, target);
      });
    }
    // заместитель показывает рукой основное направление
    const main = objs[0];
    if (main) this.after(0.4, () => this.deputy.gesture('point', this.sim.t, 1.8, main.focus));
  }

  // ------------------------------------------------------------------ построение задач

  private buildObjective(task: TaskSpec, order: Order, unitIds: string[], ctx: PlanCtx, notes: string[]): Objective | null {
    const places = resolve(task.place, ctx);
    const prot = (task.kind === 'block' || task.kind === 'deny' || task.kind === 'cordon') ? protectTarget(ctx, task) : undefined;
    const sources = this.threatSources();
    const focus0 = places[0]?.pos ?? prot?.pos ?? ctx.commander.pos;
    const name = places[0]?.name ?? prot?.name ?? nm('район');
    const o = this.makeObjective(task.kind, task, order.id, unitIds, name, focus0);
    if (order.commanderLeaving) o.leftAt = this.sim.t;
    o.protect = prot;
    o.triggers.push(...order.triggers);
    if (order.until && !o.until) o.until = order.until;
    const maxLines = 1 + Math.round(this.deputy.def.p.experience * 4);

    switch (task.kind) {
      case 'block': case 'deny': {
        const forced: Line[] = [];
        for (const r of places) {
          const l = this.lineFor(r, ctx, sources[0] ?? null, prot?.pos ?? null);
          if (l) { l.prio = 20; forced.push(l); }
        }
        let lines = forced;
        if (prot) lines = cutLines(ctx, prot.pos, sources.length ? sources : [{ x: 0, z: 5 }], forced, Math.max(0, maxLines - forced.length));
        if (!lines.length && !prot) {
          // нечего перекрывать — ближайший к взгляду проход
          const g = GATES.slice().sort((a, b) => dist(mid(a), ctx.commander.pos) - dist(mid(b), ctx.commander.pos))[0];
          lines = [lineFromGate(g.id, null, 5)];
        }
        this.linesToPosts(o, lines, ctx);
        break;
      }
      case 'guard': {
        const r = places[0] ?? resolve({ kind: 'place', id: 'admin_entrance', how: 'context' }, ctx)[0];
        const ent = r.placeId === 'admin' || r.placeId === 'res' ? PLACES.find((p) => p.buildingId === r.placeId && p.kind === 'entrance')! : PLACES.find((p) => p.id === r.placeId);
        if (r.gateId) { this.linesToPosts(o, [lineFromGate(r.gateId, null, 10)], ctx); break; }
        const pos = ent?.pos ?? r.pos;
        const f = ent?.facing ?? { x: 0, z: 1 };
        const c = { x: pos.x + f.x * 2.2, z: pos.z + f.z * 2.2 };
        const l = lineAcross(ctx.world, c, f, { x: c.x + f.x * 10, z: c.z + f.z * 10 }, ent?.name ?? r.name, 10);
        // вход — ограничиваем ширину
        clampLine(l, c, 7);
        o.focus = c;
        o.name = ent?.name ?? r.name;
        this.linesToPosts(o, [l], ctx);
        break;
      }
      case 'cordon': {
        const r = places[0];
        if (!r) return null;
        if (r.kind === 'building' || r.placeId) {
          const ent = PLACES.find((p) => p.buildingId === (r.placeId === 'res_entrance' ? 'res' : r.placeId === 'admin_entrance' ? 'admin' : r.placeId) && p.kind === 'entrance');
          const pos = ent?.pos ?? r.pos, f = ent?.facing ?? { x: 0, z: 1 };
          for (let i = 0; i < 6; i++) {
            const a = -1.2 + (i / 5) * 2.4;
            const base = Math.atan2(f.x, f.z);
            const p = ctx.world.nearestFree({ x: pos.x + Math.sin(base + a) * 8, z: pos.z + Math.cos(base + a) * 8 });
            o.posts.push({ id: newPostId(), kind: 'perimeter', objId: o.id, importance: 7, pos: p, facing: yawOf(p.x - pos.x, p.z - pos.z), urgency: 'quick', assignee: null });
          }
          o.focus = pos;
          this.addSupport(o, ctx, pos, pos);
          break;
        }
        const zid = r.zoneId!;
        let lines = zoneExits(zid).map((g) => lineFromGate(g, ctx.world.zoneCenter(ZONES.find((z) => z.id === zid)!), 5));
        const need = lines.reduce((s, l) => s + l.need, 0);
        if (need > ctx.available * 1.25 && prot) {
          lines = cutLines(ctx, prot.pos, [ctx.world.zoneCenter(ZONES.find((z) => z.id === zid)!)], [], maxLines);
          notes.push(D.pick(['На полное оцепление людей нет — перекрываю подходы к объекту, остальное под наблюдением.', 'Кольцом не встанем, мало нас. Держу ключевые проходы.']));
        } else if (need > ctx.available * 1.25) {
          lines = lines.sort((a, b) => a.width - b.width).slice(0, 3);
          notes.push('Людей мало — держу самые узкие выходы.');
        }
        this.linesToPosts(o, lines, ctx);
        break;
      }
      case 'hold': this.buildHold(o, places, ctx); break;
      case 'follow': {
        o.focus = ctx.commander.pos;
        o.name = nm('командир', 'командира', 'с командиром');
        const ids = unitIds.length ? unitIds : [];
        const ordered = ids.map((id) => this.squad.byId.get(id)!).filter(Boolean).sort((a, b) => roleRank(a) - roleRank(b));
        ordered.forEach((m, i) => {
          o.posts.push({ id: newPostId(), kind: 'escort', objId: o.id, importance: 6 - i * 0.1, pos: { ...ctx.commander.pos }, facing: 0, offset: ESCORT_OFFSETS[i % ESCORT_OFFSETS.length], urgency: 'quick', assignee: null });
        });
        break;
      }
      case 'move': case 'standby': {
        const r = places[0];
        const dest = r?.pos ?? (task.kind === 'standby' ? STAGING.center : ctx.commander.pos);
        const n = Math.max(unitIds.length, 4);
        const face = task.kind === 'standby' ? yawOf(STAGING.facing.x, STAGING.facing.z) : yawOf(dest.x - ctx.commander.pos.x, dest.z - ctx.commander.pos.z);
        for (let i = 0; i < n; i++) {
          const p = ctx.world.nearestFree({ x: dest.x + ((i % 4) - 1.5) * 1.8, z: dest.z + (Math.floor(i / 4) - 0.5) * 1.8 });
          o.posts.push({ id: newPostId(), kind: task.kind === 'standby' ? 'standby' : 'reserve', objId: o.id, importance: 2, pos: p, facing: face + (Math.random() - 0.5) * 0.6, urgency: task.kind === 'move' ? 'quick' : 'walk', assignee: null });
        }
        o.focus = dest;
        if (r) o.name = r.name;
        break;
      }
      case 'observe': {
        const targets = places.length ? places : this.defaultWatchTargets(ctx);
        const used: Vec2[] = this.squad.all().filter((m) => m.post?.kind === 'watch').map((m) => m.post!.pos);
        for (const r of targets) {
          const target = r.zoneId && (r.kind === 'alley' || r.kind === 'street') ? this.zoneMouth(r.zoneId, ctx) : r.pos;
          const wp = watchPost(ctx, o.id, target, 7.5, used, this.deputy.pos, r.name.nom);
          used.push(wp.pos);
          o.posts.push(wp);
        }
        o.focus = targets[0]?.pos ?? ctx.commander.pos;
        break;
      }
      case 'lock': {
        const gates = places.length ? places.filter((p) => p.gateId) : resolve({ kind: 'multi', refs: [{ kind: 'gate', id: 'g_east', how: 'type' }, { kind: 'gate', id: 'g_west', how: 'type' }], how: 'type', label: '' }, ctx);
        for (const r of gates) {
          const g = GATES.find((q) => q.id === r.gateId);
          if (!g?.lockable) continue;
          if (ctx.world.isLocked(g.lockable)) continue;
          o.posts.push(this.lockPost(o, g.id, ctx));
        }
        if (!o.posts.length) { notes.push('Запирать нечего — калитки уже закрыты.'); return null; }
        o.focus = o.posts[0].pos;
        break;
      }
      case 'detain': {
        const orgs = [...this.picture.orgs.values()].filter((g) => !g.detained && this.sim.t - g.seen < 60);
        if (!orgs.length) {
          // никого не знаем — сначала найти
          notes.push(D.pick(['Организаторов пока не вижу — Лебедев ищет, как опознаем — берём.', 'Пока не опознали. Ищем, при появлении — задержим.']));
          o.meta.waitingOrg = true;
          const tgt = this.picture.sources(this.sim.t)[0]?.pos ?? { x: 0, z: 0 };
          o.posts.push(watchPost(ctx, o.id, tgt, 7, [], this.deputy.pos, 'поиск организаторов'));
          o.triggers.push({ cond: 'organizers', acts: ['detain', 'report'] });
        } else {
          const target = orgs.sort((a, b) => dist(a.pos, ctx.commander.pos) - dist(b.pos, ctx.commander.pos))[0];
          this.addSnatch(o, target.cid, ctx);
        }
        break;
      }
      case 'evacuate': {
        const bId = places[0]?.placeId === 'res_entrance' ? 'res' : places[0]?.placeId ?? ctx.incidentBuilding ?? 'res';
        const ent = PLACES.find((p) => p.buildingId === bId && p.kind === 'entrance') ?? PLACES.find((p) => p.id === 'res_entrance')!;
        const door = ent.pos;
        const f = ent.facing ?? { x: 0, z: -1 };
        const asm = assemblyPoint(ctx, door);
        o.meta.door = door; o.meta.assembly = asm; o.meta.building = bId;
        o.focus = door;
        o.name = PLACES.find((p) => p.id === bId)?.name ?? ent.name;
        for (let i = 0; i < 2; i++) o.posts.push({ id: newPostId(), kind: 'entry', objId: o.id, importance: 9.5, pos: ctx.world.nearestFree({ x: door.x + (i ? 0.7 : -0.7), z: door.z + f.z * 1.0 }), facing: yawOf(-f.x, -f.z), watch: door, urgency: 'run', assignee: null });
        o.posts.push({ id: newPostId(), kind: 'medic', objId: o.id, importance: 9, pos: asm, facing: yawOf(door.x - asm.x, door.z - asm.z), urgency: 'quick', assignee: null, name: 'точка сбора' });
        o.posts.push({ id: newPostId(), kind: 'guide', objId: o.id, importance: 7.5, pos: ctx.world.nearestFree({ x: door.x + 3, z: door.z + f.z * 3 }), facing: yawOf(asm.x - door.x, asm.z - door.z), urgency: 'quick', assignee: null });
        const crowd = this.picture.nearestCrowd(door, this.sim.t);
        if (crowd && dist(crowd.pos, door) < 45) {
          for (let i = 0; i < 2; i++) {
            const p = ctx.world.nearestFree({ x: door.x + (crowd.pos.x - door.x) * 0.25 + (i ? 2 : -2), z: door.z + (crowd.pos.z - door.z) * 0.25 });
            o.posts.push({ id: newPostId(), kind: 'perimeter', objId: o.id, importance: 6, pos: p, facing: yawOf(crowd.pos.x - p.x, crowd.pos.z - p.z), urgency: 'quick', assignee: null });
          }
        }
        break;
      }
      case 'disperse': {
        const crowd = this.picture.nearestCrowd(places[0]?.pos ?? ctx.commander.pos, this.sim.t);
        if (!crowd) { notes.push('Толпы не вижу — вытеснять некого.'); return null; }
        const toward = prot?.pos ?? this.sim.player.pos;
        const dx = crowd.pos.x - toward.x, dz = crowd.pos.z - toward.z;
        const l0 = Math.hypot(dx, dz) || 1;
        const p = ctx.world.nearestFree({ x: crowd.pos.x - (dx / l0) * 9, z: crowd.pos.z - (dz / l0) * 9 });
        const line = lineAcross(ctx.world, p, { x: dx / l0, z: dz / l0 }, crowd.pos, nm('цепь'), 10);
        clampLine(line, p, 12);
        o.meta.advance = true;
        o.meta.crowdGid = crowd.gid;
        this.linesToPosts(o, [line], ctx);
        if (this.posture !== 'firm') o.notes.push('мегафон');
        break;
      }
      case 'patrol': case 'search': {
        const zid = places[0]?.zoneId ?? ctx.world.zoneAt(ctx.commander.pos.x, ctx.commander.pos.z)?.id ?? 'square';
        const route = patrolRoute(ctx, zid);
        for (let i = 0; i < 2; i++) {
          const r = i ? [...route].reverse() : route;
          o.posts.push({ id: newPostId(), kind: task.kind, objId: o.id, importance: 5, pos: r[0], facing: 0, route: r, urgency: 'walk', assignee: null });
          o.posts.push({ id: newPostId(), kind: task.kind, objId: o.id, importance: 4.9, pos: r[0], facing: 0, route: r.map((q) => ({ x: q.x + 1.2, z: q.z + 0.8 })), urgency: 'walk', assignee: null });
        }
        o.focus = ctx.world.zoneCenter(ZONES.find((z) => z.id === zid)!);
        break;
      }
      case 'reinforce':
        return null;
    }
    return o;
  }

  private lineFor(r: Resolved, ctx: PlanCtx, threat: Vec2 | null, protect: Vec2 | null): Line | null {
    if (r.gateId) return lineFromGate(r.gateId, threat, 10);
    if (r.zoneId && (r.kind === 'street' || r.kind === 'alley' || r.kind === 'avenue')) {
      const gazeNear = r.kind === 'street' && this.sim.gaze ? this.sim.gaze : null;
      return streetLine(ctx, r.zoneId, gazeNear, threat, protect);
    }
    if (r.kind === 'point') {
      const dir = protect ? { x: protect.x - r.pos.x, z: protect.z - r.pos.z } : { x: Math.sin(ctx.commander.yaw), z: -Math.cos(ctx.commander.yaw) };
      const l = Math.hypot(dir.x, dir.z) || 1;
      const ln = lineAcross(ctx.world, r.pos, { x: dir.x / l, z: dir.z / l }, threat ?? { x: r.pos.x - dir.x, z: r.pos.z - dir.z }, r.name, 10);
      clampLine(ln, r.pos, 10);
      return ln;
    }
    return null;
  }

  private lockPost(o: Objective, gateId: string, ctx: PlanCtx): Post {
    const g = GATES.find((q) => q.id === gateId)!;
    const m = mid(g);
    const inside = ctx.world.nearestFree({ x: m.x - Math.sign(m.x) * 1.2, z: m.z });
    return { id: newPostId(), kind: 'lock', objId: o.id, importance: 8.6, pos: inside, facing: yawOf(m.x - inside.x, m.z - inside.z), lockId: g.lockable, watch: m, urgency: 'quick', assignee: null, name: g.name.nom };
  }

  private linesToPosts(o: Objective, lines: Line[], ctx: PlanCtx) {
    o.lines = lines;
    let imp = 10;
    for (const l of [...lines].sort((a, b) => b.prio - a.prio)) {
      if (l.lockable && !ctx.world.isLocked(l.lockable)) {
        o.posts.push(this.lockPost(o, l.gateId!, ctx));
      } else if (l.lockable) {
        // уже заперто — присмотреть изнутри
        const m = mid(l);
        const p = ctx.world.nearestFree({ x: m.x - Math.sign(m.x) * 2, z: m.z });
        o.posts.push({ id: newPostId(), kind: 'watch', objId: o.id, importance: 6.5, pos: p, facing: yawOf(m.x - p.x, m.z - p.z), watch: m, lineId: l.id, urgency: 'walk', assignee: null, name: l.name.nom });
      } else {
        o.posts.push(...linePosts(l, o.id, imp));
      }
      imp -= 1.2;
    }
    const main = [...lines].sort((a, b) => b.prio - a.prio)[0];
    if (main) {
      o.focus = mid(main);
      this.addSupport(o, ctx, behindLine(ctx.world, main, 5), mid(main), main);
    }
  }

  /** Командный пункт, наблюдатель и место резерва. */
  private addSupport(o: Objective, ctx: PlanCtx, cp: Vec2, focus: Vec2, main?: Line) {
    o.posts.push({ id: newPostId(), kind: 'command', objId: o.id, importance: 9.8, pos: cp, facing: yawOf(focus.x - cp.x, focus.z - cp.z), urgency: 'quick', assignee: null });
    const src = this.threatSources()[0] ?? { x: 0, z: 0 };
    o.posts.push(watchPost(ctx, o.id, src, 8.8, [cp], cp));
    if (main) {
      const rp = behindLine(ctx.world, main, 8.5);
      o.meta.reservePos = rp;
      o.meta.reserveYaw = yawOf(main.n.x, main.n.z);
    } else o.meta.reservePos = cp;
    o.posts.push({ id: newPostId(), kind: 'medic', objId: o.id, importance: 4, pos: ctx.world.nearestFree({ x: (o.meta.reservePos as Vec2).x + 2.5, z: (o.meta.reservePos as Vec2).z + 1 }), facing: o.meta.reserveYaw ?? 0, urgency: 'walk', assignee: null, name: 'медпункт' });
  }

  private buildHold(o: Objective, places: Resolved[], ctx: PlanCtx) {
    const r = places[0] ?? { pos: ctx.commander.pos, name: nm('этот район', 'этот район', 'здесь'), kind: 'point', zoneId: ctx.world.zoneAt(ctx.commander.pos.x, ctx.commander.pos.z)?.id } as Resolved;
    if (r.gateId) { this.linesToPosts(o, [lineFromGate(r.gateId, null, 10)], ctx); return; }
    if (r.zoneId && (r.kind === 'street' || r.kind === 'alley') ) {
      const l = streetLine(ctx, r.zoneId, this.sim.gaze, this.threatSources()[0] ?? null, ctx.protectDefault ? protectTarget(ctx, o.spec)?.pos ?? null : null);
      this.linesToPosts(o, [l], ctx);
      o.posts.push(watchPost(ctx, o.id, this.zoneMouth(r.zoneId, ctx), 6, [], l.a, r.name.nom));
      return;
    }
    if (r.kind === 'point' || r.kind === 'building' || r.kind === 'entrance' || r.kind === 'monument' || r.kind === 'vehicle' || !r.zoneId || r.zoneId === 'ave' && r.kind !== 'avenue') {
      // кольцо вокруг точки, лицом наружу
      const c = r.kind === 'building' ? (PLACES.find((p) => p.buildingId === r.placeId && p.kind === 'entrance')?.pos ?? r.pos) : r.pos;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.3;
        const p = ctx.world.nearestFree({ x: c.x + Math.cos(a) * 5.5, z: c.z + Math.sin(a) * 5.5 });
        o.posts.push({ id: newPostId(), kind: 'perimeter', objId: o.id, importance: 6 - i * 0.05, pos: p, facing: yawOf(p.x - c.x, p.z - c.z), urgency: 'quick', assignee: null });
      }
      o.focus = c;
      this.addSupport(o, ctx, ctx.world.nearestFree({ x: c.x + 1.5, z: c.z + 1.5 }), c);
      return;
    }
    // контроль зоны: выходы к охраняемому объекту — под наблюдение с готовностью встать цепью
    const zid = r.zoneId;
    const z = ZONES.find((q) => q.id === zid)!;
    const zc = ctx.world.zoneCenter(z);
    o.zoneId = zid;
    o.focus = zc;
    const prot = protectTarget(ctx, o.spec);
    const exits = new Set(zoneExits(zid));
    let sensitive: Line[] = [];
    if (prot) sensitive = cutLines(ctx, prot.pos, [zc], [], 3).filter((l) => !l.gateId || exits.has(l.gateId) || true);
    o.meta.escalate = sensitive.map((l) => l.id);
    o.lines = sensitive;
    const crowdHere = this.picture.sources(this.sim.t).some((c) => ctx.world.inZone(z, c.pos));
    let imp = 9;
    for (const l of sensitive) {
      if (l.lockable) { o.posts.push(this.lockPost(o, l.gateId!, ctx)); continue; }
      // если толпа уже в зоне — сразу цепь на опасном выходе, иначе пара наблюдателей
      if (crowdHere || l.width <= 4) o.posts.push(...linePosts(l, o.id, imp));
      else {
        const pp = linePosts(l, o.id, imp, Math.min(2, l.need));
        o.posts.push(...pp);
        o.meta.thin = [...(o.meta.thin ?? []), l.id];
      }
      imp -= 1;
    }
    // присутствие на краях зоны
    const edgePts = this.zoneEdgePoints(z, ctx, prot?.pos ?? null);
    for (const p of edgePts) o.posts.push({ id: newPostId(), kind: 'watch', objId: o.id, importance: 6.5, pos: p, facing: yawOf(zc.x - p.x, zc.z - p.z), watch: zc, urgency: 'walk', assignee: null, name: z.name.loc });
    const cp = sensitive[0] ? behindLine(ctx.world, sensitive[0], 5) : zc;
    this.addSupport(o, ctx, cp, zc, sensitive[0]);
  }

  private zoneEdgePoints(z: (typeof ZONES)[number], ctx: PlanCtx, toward: Vec2 | null): Vec2[] {
    const r = z.rects[0];
    const pts = [
      { x: r.x0 + 3, z: (r.z0 + r.z1) / 2 }, { x: r.x1 - 3, z: (r.z0 + r.z1) / 2 },
      { x: (r.x0 + r.x1) / 2, z: r.z1 - 3 }, { x: (r.x0 + r.x1) / 2, z: r.z0 + 3 },
    ].map((p) => ({ x: clamp(p.x, -95, 95), z: clamp(p.z, -85, 95) }));
    const crowds = this.picture.sources(this.sim.t);
    const scored = pts.map((p) => ({ p, s: (toward ? -dist(p, toward) * 0.05 : 0) + Math.min(...crowds.map((c) => dist(c.pos, p)), 40) * 0.1 }));
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, 2).map((s) => ctx.world.nearestFree(s.p));
  }

  private zoneMouth(zoneId: string, ctx: PlanCtx): Vec2 {
    const g = GATES.find((q) => q.zones.includes(zoneId) && q.zones[0] !== q.zones[1]);
    if (g) return mid(g);
    return ctx.world.zoneCenter(ZONES.find((z) => z.id === zoneId)!);
  }

  private defaultWatchTargets(ctx: PlanCtx): Resolved[] {
    const s = this.threatSources();
    return [{ pos: s[0] ?? { x: 0, z: 0 }, name: nm('толпа', 'толпу', 'у толпы', 'толпы'), kind: 'point' }];
  }

  private addSnatch(o: Objective, cid: number, ctx: PlanCtx) {
    const c = this.sim.crowd.civs.find((q) => q.id === cid);
    if (!c) return;
    for (let i = 0; i < 2; i++) o.posts.push({ id: newPostId(), kind: 'snatch', objId: o.id, importance: 8.2 - i * 0.1, pos: { ...c.pos }, facing: 0, targetCiv: cid, urgency: 'quick', assignee: null });
    o.focus = { ...c.pos };
    o.meta.target = cid;
    void ctx;
  }

  threatSources(): Vec2[] {
    const s = this.picture.sources(this.sim.t).sort((a, b) => b.est - a.est);
    return s.map((c) => c.pos);
  }

  // ------------------------------------------------------------------ события от бойцов

  observe(m: Member, o: { gid: number; pos: Vec2; vel: Vec2; est: number; agit: number; t: number; by: string; heading: string | null }) {
    const t = this.sim.t;
    o.heading = this.headingOf(o.pos, o.vel);
    const close = m === this.deputy || dist(m.pos, this.deputy.pos) < 18;
    const known = this.picture.crowds.get(o.gid);
    const mem = m.memory.get(o.gid);
    m.memory.set(o.gid, { seen: t, est: o.est, heading: o.heading });
    if (close) { this.picture.integrateCrowd(o); this.reactToTrack(o.gid); return; }
    // по рации — только то, что важно
    const isNew = !known || t - known.seen > 45;
    const headingChanged = known && o.heading && o.heading !== known.lastReportedHeading && this.sensitiveHeading(o.heading) && Math.hypot(o.vel.x, o.vel.z) > 0.4;
    const grew = known && known.lastReportedEst > 0 && o.est > known.lastReportedEst * 1.5 && o.est - known.lastReportedEst > 12;
    if (!isNew && !headingChanged && !grew) {
      // незначительное — передадут при случае (без эфира, с запаздыванием)
      if (!mem || t - mem.seen > 8) this.after(4 + Math.random() * 4, () => this.picture.integrateCrowd({ ...o, t: this.sim.t - 4 }));
      return;
    }
    const speaker = this.reporterFor(m);
    // одно и то же событие докладывает один человек — остальные слышат эфир
    const key = `rep:${o.gid}:${isNew ? 'new' : headingChanged ? 'head:' + o.heading : 'grow'}`;
    if (!this.cooldown(key, isNew ? 40 : 30)) return;
    if (known && headingChanged) known.lastReportedHeading = o.heading;
    if (known && grew) known.lastReportedEst = o.est;
    const where = this.whereText(o.pos);
    const headTxt = o.heading ? this.headingText(o.heading) : null;
    let text: string;
    if (isNew) text = D.sightingNew(speaker.def, o.est, where, headTxt);
    else if (headingChanged) text = D.sightingHeading(speaker.def, o.est, headTxt!, o.heading !== 'g_main' && o.heading !== 'zone:square');
    else text = D.sightingGrow(o.est);
    const prefix = speaker.def.role === 'observer' || speaker.def.role === 'leader' ? `Гранит-2, ${speaker.def.radioName}: ` : '';
    const snapshot = { ...o };
    this.net(speaker, prefix + text, headingChanged ? 3 : 2, () => {
      this.picture.integrateCrowd({ ...snapshot, t: this.sim.t - 1 });
      const tr = this.picture.crowds.get(o.gid);
      if (tr) { tr.lastReportedHeading = o.heading; tr.lastReportedEst = o.est; tr.lastReportT = this.sim.t; }
      this.reactToTrack(o.gid);
    });
  }

  observeOrg(m: Member, c: Civilian, gid: number) {
    const known = this.picture.orgs.get(c.id);
    const close = m === this.deputy || dist(m.pos, this.deputy.pos) < 18;
    const integ = () => {
      this.picture.integrateOrg({ cid: c.id, gid, pos: { ...c.pos }, t: this.sim.t, by: m.def.id });
      this.reactToOrg(c.id);
    };
    if (known) { known.pos = { ...c.pos }; known.seen = this.sim.t; return; }
    if (close) { integ(); return; }
    const sp = this.reporterFor(m);
    if (!this.cooldown(`org:${c.id}`, 60)) return;
    this.net(sp, `Гранит-2, ${sp.def.radioName}: ${[...this.picture.orgs.values()].some((q) => q.cid !== c.id) ? 'Ещё один! ' : ''}${D.orgSpotted(this.whereText(c.pos))}`, 3, integ);
  }

  /** Кто передаёт доклад: оператор — через старшего, если тот рядом. */
  private reporterFor(m: Member): Member {
    if (m.def.role === 'operator') {
      const lead = this.squad.leaderOf(m);
      if (lead && lead !== m && dist(lead.pos, m.pos) < 15) return lead;
    }
    return m;
  }

  /** Куда идёт группа: к проходу (если он близко по курсу) или в какую зону. */
  private headingOf(pos: Vec2, vel: Vec2): string | null {
    const sp = Math.hypot(vel.x, vel.z);
    if (sp < 0.35) return null;
    let best: string | null = null, bs = 0;
    for (const g of GATES) {
      const m = mid(g);
      const dx = m.x - pos.x, dz = m.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 32 || d < 1.5) continue;
      const cos = (dx * vel.x + dz * vel.z) / (d * sp);
      if (cos < 0.72) continue;
      const s = cos * 2 - d / 32;
      if (s > bs) { bs = s; best = g.id; }
    }
    if (best) return best;
    const ahead = { x: pos.x + (vel.x / sp) * 18, z: pos.z + (vel.z / sp) * 18 };
    // с площади во двор можно попасть только через главный проход
    if (pos.z > -22 && ahead.z < -22 && Math.abs(ahead.x) < 32) return 'g_main';
    const zNow = this.sim.world.zoneAt(pos.x, pos.z)?.id;
    const zAhead = this.sim.world.zoneAt(ahead.x, ahead.z)?.id;
    if (zAhead && zAhead !== zNow) return 'zone:' + zAhead;
    return null;
  }
  private sensitiveHeading(h: string) {
    if (h === 'zone:forecourt') return true;
    if (h.startsWith('zone:')) return h === 'zone:lit' || h === 'zone:zav';
    return ['g_main', 'g_east', 'g_west', 'g_lit_n', 'g_zav_n'].includes(h) || this.objectives.some((o) => o.lines.some((l) => l.gateId === h));
  }
  headingText(h: string): string {
    const m: Record<string, string> = {
      g_main: 'к главному проходу', g_east: 'к восточной калитке', g_west: 'к западной калитке', g_lit_n: 'на север по Литейной',
      g_lit_s: 'на Литейную', g_zav_n: 'на север по Заводской', g_zav_s: 'на Заводскую', g_ealley: 'в Восточный переулок',
      g_walley: 'в Западный переулок', g_sad: 'к Садовой', g_yard: 'во двор',
      'zone:square': 'на площадь', 'zone:forecourt': 'во двор администрации', 'zone:lit': 'на Литейную', 'zone:zav': 'на Заводскую',
      'zone:ave': 'на проспект', 'zone:sad': 'на Садовую', 'zone:ealley': 'в Восточный переулок', 'zone:walley': 'в Западный переулок', 'zone:yard': 'во двор',
    };
    return m[h] ?? 'в сторону';
  }
  whereText(p: Vec2): string {
    const z = this.sim.world.zoneAt(p.x, p.z);
    if (dist(p, { x: 0, z: -2 }) < 10) return 'у памятника';
    if (!z) return 'рядом';
    if (z.id === 'square') return p.z < -10 ? 'на площади у ограды' : p.z > 15 ? 'на площади у проспекта' : 'на площади';
    return z.name.loc;
  }

  // ------------------------------------------------------------------ реакция на картину

  /** Защитная задача (не пускать к объекту), если она есть. */
  private protectiveObj(): Objective | undefined {
    return this.objectives.find((o) => o.status === 'active' && (o.kind === 'deny' || o.kind === 'block' || o.kind === 'hold' || o.kind === 'guard' || o.kind === 'cordon') && (o.protect || o.meta.escalate));
  }

  /**
   * Есть ли у толпы открытый путь к охраняемому объекту при текущих заслонах
   * (занятые цепи и запертые/запираемые калитки). Если есть — какой проход на этом пути.
   */
  openApproach(from: Vec2, obj: Objective): { gateId: string | null; d: number } | null {
    const target = obj.protect?.pos ?? protectTarget(this.planCtx(), obj.spec)?.pos;
    if (!target) return null;
    const g = this.sim.coarse;
    const mask = new Uint8Array(g.w * g.h);
    const held: { a: Vec2; b: Vec2 }[] = [];
    for (const o of this.objectives) {
      if (o.status !== 'active') continue;
      for (const l of o.lines) {
        if (l.lockable) {
          if (this.sim.world.isLocked(l.lockable)) continue;
          if (o.posts.some((p) => p.kind === 'lock' && p.lockId === l.lockable && p.assignee)) { held.push(l); continue; }
        }
        const assigned = o.posts.filter((p) => p.lineId === l.id && p.assignee).length;
        if (assigned >= Math.max(1, Math.ceil(l.need * 0.5))) held.push(l);
      }
    }
    // запираемые калитки, к которым уже идут с ключом, — тоже считаем закрытыми
    for (const m of this.squad.all()) if (m.post?.kind === 'lock' && m.post.lockId) {
      const gate = GATES.find((q) => q.lockable === m.post!.lockId);
      if (gate) held.push(gate);
    }
    g.rasterize(held, mask, 1);
    const d = new Float32Array(g.w * g.h);
    g.dijkstra([g.nearestOpen(target)], d, undefined, mask);
    const k = g.nearestOpen(from);
    if (!isFinite(d[k])) return null;
    const path = g.pathVia(d, from);
    if (!path) return null;
    for (let i = 1; i < path.length; i++) {
      for (const gate of GATES) {
        if (segmentsIntersect(path[i - 1], path[i], gate.a, gate.b)) return { gateId: gate.id, d: i };
      }
    }
    return { gateId: null, d: d[k] };
  }

  /** Толпа может пройти к объекту в обход заслонов — что делать. */
  private reactToTrack(gid: number) {
    const tr = this.picture.crowds.get(gid);
    if (!tr) return;
    const obj = this.protectiveObj();
    if (!obj) return;
    const open = this.openApproach(tr.pos, obj);
    if (!open || !open.gateId) return;
    const gate = GATES.find((g) => g.id === open.gateId)!;
    // реагируем, когда это реально: близко к проходу или идут к нему
    const gm = mid(gate);
    const dGate = dist(tr.pos, gm);
    const sp = Math.hypot(tr.vel.x, tr.vel.z);
    const toward = sp > 0.3 && ((gm.x - tr.pos.x) * tr.vel.x + (gm.z - tr.pos.z) * tr.vel.z) / (dGate * sp + 1e-6) > 0.5;
    if (dGate > 42 && !(toward && dGate < 70)) return;
    if (!this.cooldown(`flank:${gate.id}`, 25)) return;
    this.reinforceGate(obj, gate.id, tr.est);
  }

  private lineMembers(o: Objective, lineId: string) {
    return this.squad.all().filter((m) => m.post?.lineId === lineId && m.arrived && !m.ghost);
  }

  /** Перебросить людей на проход: резерв — сам; снять с другой линии — предложить. */
  reinforceGate(obj: Objective, gateId: string, est: number) {
    const ctx = this.planCtx();
    const gate = GATES.find((g) => g.id === gateId)!;
    const dep = this.deputy;
    let line = obj.lines.find((l) => l.gateId === gateId);
    if (!line) {
      line = lineFromGate(gateId, this.picture.crowds.size ? [...this.picture.crowds.values()][0].pos : null, 6);
      obj.lines.push(line);
    }
    const need = Math.max(2, Math.min(line.need, Math.ceil(est / 10) + 1));
    // свободные: резерв этой и других задач
    const reserve = this.squad.all().filter((m) => (m.post?.kind === 'reserve' || m.post?.kind === 'standby' || !m.post) && m.hasShield && !m.busy && m.def.role !== 'driver');
    if (gate.lockable && !this.sim.world.isLocked(gate.lockable)) {
      const lp = this.lockPost(obj, gateId, ctx);
      obj.posts.push(lp);
      const who = reserve[0] ?? this.cheapest(obj, [lp.pos]);
      if (who) {
        this.unassign(who);
        who.assign(lp, obj, this.sim.t + 0.8);
        this.initiativeActs++;
        this.tell(dep, `${D.pick(['Командир,', 'Гранит-1,'])} ${D.count(est)} идут ${this.headingText(gateId)}. ${who.def.surname} запирает ${gate.name.acc}.`, 'report', 2);
        return;
      }
    }
    // снимаем существующие посты этой линии, ставим полноценную цепь
    const existing = obj.posts.filter((p) => p.lineId === line!.id);
    for (const p of existing) { const m = p.assignee ? this.squad.byId.get(p.assignee) : null; if (m) m.assign(null, null, this.sim.t); }
    obj.posts = obj.posts.filter((p) => p.lineId !== line!.id);
    const slots = linePosts(line, obj.id, 9.5, need);
    obj.posts.push(...slots);
    const prevOnLine = existing.map((p) => (p.assignee ? this.squad.byId.get(p.assignee) : null)).filter(Boolean) as Member[];
    const avail = [...prevOnLine, ...reserve.filter((m) => !prevOnLine.includes(m))];
    const fill = avail.slice(0, need);
    fill.forEach((m, i) => { this.unassign(m); m.assign(slots[i], obj, this.sim.t + 0.6 + i * 0.3); });
    if (fill.length >= need) {
      this.initiativeActs++;
      const fromRes = fill.filter((m) => !prevOnLine.includes(m)).length;
      this.tell(dep, `${D.pick(['Командир,', 'Гранит-1,'])} ${D.count(est)} пошли ${this.headingText(gateId)}. ${fromRes ? 'Перебрасываю резерв' : 'Ставлю цепь'} — ${gate.name.nom}.`, 'report', 3);
      return;
    }
    // не хватает — предложить снять с другой линии
    const lack = need - fill.length;
    const donor = obj.lines.filter((l) => l.id !== line!.id && !l.lockable)
      .map((l) => ({ l, ms: this.lineMembers(obj, l.id), press: this.picture.line(l.id).pressure }))
      .filter((x) => x.ms.length > 2)
      .sort((a, b) => a.press - b.press)[0];
    if (!donor) {
      this.proposeReinforcement(`${D.count(est)} идут ${this.headingText(gateId)}, людей на ${gate.name.acc} нет.`);
      return;
    }
    const take = donor.ms.filter((m) => m.def.role !== 'leader').slice(0, lack);
    const urgent = est > 10;
    this.propose({
      key: `shift:${gateId}`, urgency: urgent ? 2 : 1, timeout: urgent ? 14 : 22,
      text: `Командир, ${D.count(est)} идут ${this.headingText(gateId)}. Людей нет. Предлагаю снять ${take.length === 1 ? 'одного' : take.length === 2 ? 'двоих' : take.length + ' человек'} с ${donor.l.name.gen} на ${gate.name.acc}.`,
      short: `Снять ${take.length} с ${donor.l.name.gen} на ${gate.name.acc}?`,
      yesLabel: 'Да, перебросить', noLabel: 'Нет, держать',
      onTimeout: this.discretion || this.commanderAway ? 'yes' : 'repeat',
      onYes: () => {
        const free = obj.posts.filter((p) => p.lineId === line!.id && !p.assignee);
        take.forEach((m, i) => { if (free[i]) { this.unassign(m); m.assign(free[i], obj, this.sim.t + 0.6); } });
        this.tell(dep, D.pick(['Есть, перебрасываю.', 'Понял, снимаю.']), 'ack');
      },
      onNo: () => this.tell(dep, D.pick(['Понял, держим как есть. Смотрим за калиткой.', 'Есть, остаёмся.']), 'ack'),
    });
  }

  private cheapest(obj: Objective, near: Vec2[]): Member | null {
    const c = this.squad.all().filter((m) => m.post && m.def.role !== 'deputy' && m.def.role !== 'driver' && m.def.role !== 'medic' && !m.busy);
    c.sort((a, b) => this.releaseCost(a) - this.releaseCost(b) + (dist(a.pos, near[0]) - dist(b.pos, near[0])) * 0.03);
    void obj;
    return c[0] ?? null;
  }

  private reactToOrg(cid: number) {
    const org = this.picture.orgs.get(cid);
    if (!org || org.reported) return;
    org.reported = true;
    const dep = this.deputy;
    const where = this.whereText(org.pos);
    // есть ли приказ на это
    const trig = this.objectives.flatMap((o) => o.triggers).filter((t) => t.cond === 'organizers');
    const detainObj = this.objectives.find((o) => o.kind === 'detain' && o.meta.waitingOrg);
    if (detainObj || trig.some((t) => t.acts.includes('detain'))) {
      this.tryDetain(cid, detainObj ?? null, trig.some((t) => t.acts.includes('report')));
      return;
    }
    if (trig.some((t) => t.acts.includes('report')) || this.deputy.def.p.initiative > 0.5) {
      // доложить и предложить
      this.propose({
        key: `org:${cid}`, urgency: 1, timeout: 30, onTimeout: this.discretion ? 'yes' : 'no',
        text: `Командир, ${[...this.picture.orgs.values()].filter((q) => q.reported && q.cid !== cid).length ? 'вижу ещё одного организатора' : 'вижу организатора'} — с мегафоном, ${where}. ${this.detainRisk(cid) > 0.6 ? 'Стоит в гуще, будет шум.' : 'Можем взять тихо.'} Брать?`,
        short: 'Задержать организатора?', yesLabel: 'Брать', noLabel: 'Не трогать',
        onYes: () => this.tryDetain(cid, null, true),
        onNo: () => this.tell(dep, D.pick(['Понял, наблюдаем.', 'Есть, не трогаем. Держим его в поле зрения.']), 'ack'),
      });
    }
  }

  /** Насколько рискованно брать: плотность и злость толпы вокруг цели. */
  private detainRisk(cid: number): number {
    const c = this.sim.crowd.civs.find((q) => q.id === cid);
    if (!c) return 0;
    let n = 0;
    for (const q of this.sim.crowd.civs) if (q !== c && q.state === 'crowd' && dist(q.pos, c.pos) < 4) n++;
    return clamp(n / 14 + (c.group?.agit ?? 0) * 0.5, 0, 1);
  }

  private tryDetain(cid: number, obj: Objective | null, report: boolean) {
    const dep = this.deputy;
    const risk = this.detainRisk(cid);
    const go = () => {
      const o = obj ?? this.makeObjective('detain', { kind: 'detain', triggers: [], explicitPlace: false, target: 'organizers' }, 0, [], nm('задержание'), this.picture.orgs.get(cid)?.pos ?? dep.pos);
      o.meta.waitingOrg = false;
      o.posts = o.posts.filter((p) => p.kind !== 'snatch');
      this.addSnatch(o, cid, this.planCtx());
      if (!this.objectives.includes(o)) this.objectives.push(o);
      const a: string[] = [];
      this.allocateQuota([o], this.squad.members, a);
      if (report) this.tell(dep, `${D.pick(['Работаем по организатору.', 'Берём заводилу.'])} ${a.length ? a.join(', ') + '.' : ''}`, 'report', 2);
    };
    // осторожный заместитель предложит дождаться удобного момента
    if (risk > 0.65 && (this.posture === 'calm' || dep.def.p.restraint > 0.7) && !this.discretion) {
      this.propose({
        key: `wait:${cid}`, urgency: 1, timeout: 25, onTimeout: 'yes',
        text: 'Командир, организатор в гуще толпы — брать сейчас, будет свалка. Предлагаю дождаться, когда выйдет к краю.',
        short: 'Дождаться удобного момента?', yesLabel: 'Ждать', noLabel: 'Брать сейчас',
        onYes: () => { this.tell(dep, 'Понял, ждём момента.', 'ack'); this.watchForOpportunity(cid, go); },
        onNo: () => go(),
      });
      return;
    }
    go();
  }

  private watchForOpportunity(cid: number, go: () => void) {
    const check = () => {
      const c = this.sim.crowd.civs.find((q) => q.id === cid);
      if (!c || c.state !== 'crowd') return;
      if (this.detainRisk(cid) < 0.5) { this.tell(this.deputy, 'Организатор отошёл к краю — берём.', 'report', 2); go(); return; }
      this.after(3, check);
    };
    this.after(3, check);
  }

  // ------------------------------------------------------------------ предложения

  propose(p: Omit<Proposal, 'id' | 'created' | 'repeated'>) {
    if (this.proposals.some((q) => q.key === p.key)) return;
    const prop: Proposal = { ...p, id: PROP_SEQ++, created: this.sim.t, repeated: false };
    this.proposals.push(prop);
    if (this.proposals.length === 1) this.tell(this.deputy, prop.text, 'proposal', 3, prop.id);
  }

  private tickProposals() {
    const p = this.proposals[0];
    if (!p) return;
    const t = this.sim.t;
    if (t - p.created > p.timeout) {
      if (p.onTimeout === 'repeat' && !p.repeated) {
        p.repeated = true;
        p.created = t;
        this.tell(this.deputy, `Командир, повторяю: ${p.short}`, 'proposal', 3, p.id);
        return;
      }
      this.proposals.shift();
      if (p.onTimeout === 'yes' || (p.onTimeout === 'repeat' && (this.discretion || this.commanderAway || p.urgency >= 2))) {
        this.initiativeActs++;
        this.tell(this.deputy, D.pick(['Ответа нет — действую по обстановке.', 'Командир молчит — решаю сам.', 'Не слышу вас, выполняю на своё усмотрение.']), 'report', 2);
        p.onYes();
      } else {
        p.onNo();
      }
      const next = this.proposals[0];
      if (next) { next.created = t; this.tell(this.deputy, next.text, 'proposal', 3, next.id); }
    }
  }

  pendingProposal(): Proposal | null { return this.proposals[0] ?? null; }

  answer(yes: boolean) {
    const p = this.proposals.shift();
    if (!p) return;
    if (yes) { this.proposalsAccepted++; p.onYes(); } else { this.proposalsRejected++; p.onNo(); }
    const next = this.proposals[0];
    if (next) { next.created = this.sim.t; this.tell(this.deputy, next.text, 'proposal', 3, next.id); }
  }

  requestReinforcement() {
    if (this.reinforcementRequested) { this.tell(this.deputy, 'Подкрепление уже запрошено, ждём.', 'report'); return; }
    this.reinforcementRequested = true;
    this.after(2.5, () => this.sim.director.requestReinforcement());
  }

  private proposeReinforcement(reason: string) {
    if (this.reinforcementRequested) return;
    this.propose({
      key: 'reinf', urgency: 1, timeout: 30, onTimeout: this.discretion || this.commanderAway ? 'yes' : 'no',
      text: `Командир, ${reason} Предлагаю запросить подкрепление у Центральной.`, short: 'Запросить подкрепление?', yesLabel: 'Запросить', noLabel: 'Не надо',
      onYes: () => this.requestReinforcement(),
      onNo: () => this.tell(this.deputy, 'Понял, справляемся своими.', 'ack'),
    });
  }

  /** Пришло смежное подразделение: ставим на самый слабый участок. */
  alliesArrived(allies: Member[]) {
    const obj = this.objectives.find((o) => o.status === 'active' && o.lines.length);
    const dep = this.deputy;
    if (!obj) {
      for (const a of allies) a.assign(reservePost('ally', { ...a.pos }, a.yaw), null, this.sim.t);
      this.tell(dep, '«Кедр» прибыл, стоит в резерве на проспекте.', 'report');
      return;
    }
    // самая уязвимая линия: где больше всего нехватки (запертые калитки тоже)
    const cand = obj.lines.map((l) => ({ l, lack: l.lockable && this.sim.world.isLocked(l.lockable) ? 1.5 : l.need - this.lineMembers(obj, l.id).length }))
      .sort((a, b) => b.lack - a.lack)[0];
    const line = cand?.l ?? obj.lines[0];
    obj.posts = obj.posts.filter((p) => !(p.lineId === line.id && !p.assignee));
    const slots = linePosts(line, obj.id, 9, Math.max(allies.length, line.need));
    obj.posts.push(...slots);
    allies.forEach((a, i) => a.assign(slots[i], obj, this.sim.t + 1 + i * 0.4));
    this.initiativeActs++;
    this.tell(dep, `Командир, «Кедр» прибыл — четыре человека. Ставлю их на ${line.name.acc}.`, 'report', 2);
  }

  // ------------------------------------------------------------------ события постов

  onArrived(m: Member) {
    const p = m.post;
    if (!p) return;
    if (p.kind === 'command') m.gesture('radio', this.sim.t, 1.5);
  }

  onLocked(m: Member, lockId: string) {
    const obj = m.obj;
    const g = GATES.find((q) => q.lockable === lockId);
    if (!obj || !m.post) return;
    const lp = m.post;
    // теперь — присматривать изнутри
    const watch: Post = { ...lp, id: newPostId(), kind: 'watch', importance: 6.4, assignee: null, name: g?.name.nom };
    obj.posts = obj.posts.filter((p) => p.id !== lp.id);
    obj.posts.push(watch);
    m.assign(watch, obj, this.sim.t);
    if (this.cooldown(`locked:${lockId}`, 30)) this.net(m, `${D.cap(g?.name.nom ?? 'калитка')} заперта.`, 1);
  }

  onEntered(m: Member) {
    const obj = m.obj;
    if (!obj || this.evacStarted) return;
    this.evacStarted = true;
    this.after(5, () => {
      this.sim.crowd.startEvacuation(obj.meta.door, obj.meta.assembly);
      this.net(m, D.pick(['Внутри, начинаем выводить. Подъезд в дыму.', 'Зашли. Выводим людей по одному.']), 2);
    });
  }

  onEntryDone(m: Member) {
    const obj = m.obj;
    if (!obj) return;
    const g: Post = { id: newPostId(), kind: 'guide', objId: obj.id, importance: 5, pos: this.sim.world.nearestFree({ x: obj.meta.door.x + (Math.random() - 0.5) * 4, z: obj.meta.door.z - 2.5 }), facing: yawOf(obj.meta.assembly.x - obj.meta.door.x, obj.meta.assembly.z - obj.meta.door.z), urgency: 'walk', assignee: null };
    obj.posts.push(g);
    m.assign(g, obj, this.sim.t);
    if (this.cooldown('evacdone', 30)) {
      this.tell(this.deputy, `Командир, из ${obj.name.gen} вывели всех: ${this.sim.crowd.residentsOut} человек. ${this.injuredResidents() ? 'Есть пострадавшие, Белова работает.' : 'Пострадавших нет.'}`, 'report', 2);
      obj.meta.evacDone = this.sim.t;
    }
  }

  private injuredResidents() { return this.sim.crowd.civs.filter((c) => c.role === 'resident' && c.injured > 0).length; }

  onTreated(m: Member, id: any) { void m; void id; }

  onDetained(m: Member, c: Civilian) {
    const org = this.picture.orgs.get(c.id);
    if (org) org.detained = true;
    this.sim.stats.detained++;
    this.net(m, D.pick(['Есть, взяли. Ведём к автобусу.', 'Задержан. Выводим.', 'Взяли заводилу, ведём.']), 2);
    // второй из пары — назад
    if (m.obj) for (const q of this.squad.all()) if (q !== m && q.post?.kind === 'snatch' && q.post.targetCiv === c.id) this.backToReserve(q);
  }

  onSnatchFailed(m: Member) {
    this.backToReserve(m);
  }

  onDetaineeDelivered(m: Member) {
    const c = m.detainee;
    if (c) { c.state = 'gone'; c.ghost = true; }
    m.detainee = null;
    m.busy = null;
    this.backToReserve(m);
    if (this.cooldown('delivered', 20)) this.net(m, 'Задержанный в автобусе.', 1);
  }

  private backToReserve(m: Member) {
    const main = this.objectives.find((o) => o.status === 'active' && o.meta.reservePos);
    const pos = main?.meta.reservePos ?? STAGING.center;
    const rp = reservePost(main?.id ?? 'none', this.sim.world.nearestFree({ x: pos.x + (Math.random() - 0.5) * 3, z: pos.z + (Math.random() - 0.5) * 3 }), main?.meta.reserveYaw ?? 0);
    main?.posts.push(rp);
    m.assign(rp, main ?? null, this.sim.t + 0.5);
  }

  onWobble(m: Member) {
    const lead = this.squad.leaderOf(m);
    if (lead && lead !== m && dist(lead.pos, m.pos) < 12 && this.cooldown(`wob:${m.def.id}`, 25)) {
      const react = 0.6 + (1 - lead.def.p.experience) * 1.2;
      this.after(react, () => {
        this.sim.comms.voice(lead.speaker, D.pick([`${m.def.surname}, на место!`, `${m.def.surname}! Держать строй!`, 'Сомкнуться! Не отходить!']), this.sim.t, lead.pos, { kind: 'internal' });
        lead.gesture('point', this.sim.t, 1.2, m.post?.pos ?? m.pos);
        // окрик старшего возвращает в строй
        m.wobbleUntil = Math.min(m.wobbleUntil, this.sim.t + 0.8);
      });
    }
  }

  onForce(m: Member) {
    this.picture.lastForceT = this.sim.t;
    this.sim.stats.forceIncidents++;
    if (this.cooldown('force', 40)) {
      const lead = this.squad.leaderOf(m);
      if (lead && lead !== m) this.sim.comms.voice(lead.speaker, D.pick([`${m.def.surname}, отставить! Не отвечать!`, `${m.def.surname}, назад!`]), this.sim.t, lead.pos, { kind: 'internal' });
      this.after(2.5, () => this.tell(this.deputy, `Командир, ${m.def.surname} сорвался — толкнул щитом. Толпа заводится.`, 'warning', 2));
    }
  }

  onInjured(m: Member) {
    this.picture.injuredSquad.add(m.def.id);
    this.sim.stats.squadInjuries++;
    if (this.cooldown(`inj:${m.def.id}`, 60)) this.after(1, () => this.tell(this.deputy, m === this.deputy ? D.pick(['Меня зацепило, ерунда. Работаю.', 'Задело меня, пустяк.']) : `${accName(m.def.surname, !!m.def.female)} задело. ${m.def.role === 'medic' ? 'Сама справится.' : 'Белова, посмотри.'}`, 'warning', 2));
  }

  onHitShield() {
    this.picture.lastThrowT = this.sim.t;
    if (this.cooldown('throws', 70)) this.after(1.5, () => this.tell(this.deputy, D.throwReport(), 'report', 1));
  }

  // ------------------------------------------------------------------ мониторинг

  tick(dt: number) {
    const t = this.sim.t;
    // отложенные действия (задержки в цепочке командования)
    if (this.later.length) {
      const due = this.later.filter((l) => l.at <= t);
      this.later = this.later.filter((l) => l.at > t);
      for (const l of due) l.fn();
    }
    if (t < this.nextTick) return;
    this.nextTick = t + 1;
    this.picture.forget(t);
    this.tickProposals();
    const agit = this.picture.agitation(t);
    const near = this.picture.sources(t).some((c) => this.objectives.some((o) => dist(c.pos, o.focus) < 30));
    this.alert += ((near ? 0.4 + agit * 0.6 : agit * 0.4) - this.alert) * 0.15;

    for (const o of this.objectives) if (o.status === 'active') this.monitor(o);
    this.objectives = this.objectives.filter((o) => o.status === 'active');

    // командир далеко — короткая сводка время от времени
    const dCmd = dist(this.sim.player.pos, this.deputy.pos);
    if (dCmd > 60 && this.objectives.length && t - this.lastReportToCmd > 120 && this.picture.sources(t).length) {
      this.tell(this.deputy, `Гранит-1, Гранит-2: ${this.status('status')}`, 'report', 0);
    }
    if (dCmd < 25 && this.commanderAway && t - this.awaySince > 20) this.commanderAway = false;
    this.rotateFatigued();
  }

  private monitor(o: Objective) {
    const t = this.sim.t;
    // состояние линий и прорывы
    for (const l of o.lines) {
      const st = this.picture.line(l.id);
      const ms = this.lineMembers(o, l.id);
      st.present = ms.length;
      st.need = l.need;
      st.pressure = ms.reduce((s, m) => s + m.pressure, 0);
      this.detectBreach(o, l);
    }
    // под давлением: резерв встаёт вплотную за цепью, при нехватке — просим помощи
    for (const l of o.lines) {
      const st = this.picture.line(l.id);
      if (st.present === 0) continue;
      const per = st.pressure / st.present;
      if (per > 0.25) {
        o.meta.hotSince = o.meta.hotSince ?? t;
        if (!o.meta.backing && t - o.meta.hotSince > 6) {
          o.meta.backing = l.id;
          const res = o.posts.filter((p) => p.kind === 'reserve');
          res.forEach((p, i) => {
            const b = behindLine(this.sim.world, l, 2.2);
            const ux = (l.b.x - l.a.x) / l.width, uz = (l.b.z - l.a.z) / l.width;
            p.pos = this.sim.world.nearestFree({ x: b.x + ux * (i - (res.length - 1) / 2) * 1.6, z: b.z + uz * (i - (res.length - 1) / 2) * 1.6 });
            p.facing = yawOf(l.n.x, l.n.z);
            const m = p.assignee ? this.squad.byId.get(p.assignee) : null;
            if (m) m.arrived = false;
          });
          if (res.length) { this.initiativeActs++; this.net(this.deputy, `Резерв — вторым рядом на ${l.name.acc}! Подпереть!`, 2); }
        }
        if (t - o.meta.hotSince > 25 && st.present < st.need + 2) this.proposeReinforcement(`на ${l.name.loc.replace(/^на /, '')} давят, люди на пределе.`);
      } else if (per < 0.05) o.meta.hotSince = undefined;
    }
    // усиление тонких выходов при контроле района
    if (o.meta.thin?.length) {
      for (const lid of [...o.meta.thin]) {
        const l = o.lines.find((q) => q.id === lid);
        if (!l) continue;
        const c = this.picture.nearestCrowd(mid(l), t);
        if (c && dist(c.pos, mid(l)) < 24) {
          o.meta.thin = o.meta.thin.filter((x: string) => x !== lid);
          if (l.gateId) this.reinforceGate(o, l.gateId, c.est);
        }
      }
    }
    // открытые подходы к объекту по известной картине (раз в 3 с)
    if ((o.protect || o.meta.escalate) && this.cooldown(`scan:${o.id}`, 3)) {
      for (const tr of this.picture.sources(t, 40)) this.reactToTrack(tr.gid);
    }
    // вытеснение: цепь медленно продвигается, пока толпа перед ней
    if (o.meta.advance) this.advanceLine(o);
    // задержание ждёт опознания
    if (o.kind === 'detain' && !o.posts.some((p) => p.kind === 'snatch' && p.assignee) && !o.meta.waitingOrg && t - o.createdAt > 5) o.status = 'done';
    // условия завершения
    if (o.until) {
      let done = false;
      if (o.until.kind === 'stable') {
        const calm = this.picture.agitation(t) < 0.3 && !this.picture.sources(t).some((c) => dist(c.pos, o.focus) < 25 && c.est > 6);
        if (calm) { if (o.stableSince < 0) o.stableSince = t; } else o.stableSince = -1;
        done = o.stableSince > 0 && t - o.stableSince > 35;
      } else if (o.until.kind === 'timer') done = t - o.createdAt > o.until.sec;
      else if (o.until.kind === 'return') {
        const back = dist(this.sim.player.pos, o.focus) < 25;
        done = !!o.leftAt && back && t - o.leftAt > 30;
      }
      if (done) this.complete(o);
    }
    // эвакуация закончилась — люди вернутся в резерв через минуту
    if (o.kind === 'evacuate' && o.meta.evacDone && t - o.meta.evacDone > 60 && !this.sim.crowd.civs.some((c) => c.role === 'resident' && c.injured && !c.treated)) {
      o.status = 'done';
      for (const m of this.squad.all()) if (m.obj === o) this.backToReserve(m);
      this.tell(this.deputy, 'Эвакуацию закончили. Люди с подъезда — обратно в резерв.', 'report');
    }
  }

  private complete(o: Objective) {
    o.status = 'done';
    const dep = this.deputy;
    const where = o.name.loc;
    this.tell(dep, D.pick([`Командир, обстановка ${where} спокойная. Задачу считаю выполненной, ждём указаний.`, `${D.cap(where)} тихо. Отряд в готовности, ждём.`]), 'report', 1);
    // отряд остаётся на месте в готовности, а не разбегается
    const so = this.makeObjective('standby', { kind: 'standby', triggers: [], explicitPlace: false }, 0, o.unitIds, o.name, o.focus);
    for (const m of this.squad.all()) {
      if (m.obj !== o) continue;
      const p = reservePost(so.id, { ...m.pos }, m.yaw, 2, 'готовность');
      so.posts.push(p);
      m.assign(p, so, this.sim.t);
    }
    this.objectives.push(so);
  }

  private detectBreach(o: Objective, l: Line) {
    const set = this.breachSeen.get(l.id) ?? new Set<number>();
    this.breachSeen.set(l.id, set);
    const midp = mid(l);
    let fresh = 0;
    const lineMs = this.lineMembers(o, l.id);
    for (const c of this.sim.crowd.civs) {
      if (c.state !== 'crowd') continue;
      const cl = closestOnSegment(c.pos, l.a, l.b);
      if (cl.d > 5 || cl.t <= 0.01 || cl.t >= 0.99) continue;
      const side = (c.pos.x - midp.x) * l.n.x + (c.pos.z - midp.z) * l.n.z;
      if (side < -1.2 && !set.has(c.id)) {
        // заметил ли кто-то из цепи
        if (!lineMs.some((m) => dist(m.pos, c.pos) < 9)) continue;
        set.add(c.id);
        fresh++;
      }
    }
    if (!fresh) return;
    const st = this.picture.line(l.id);
    st.breaches += fresh;
    st.lastBreach = this.sim.t;
    this.sim.stats.breaches += fresh;
    this.sim.emit('whistle', midp);
    const trig = o.triggers.filter((t) => t.cond === 'breach');
    const report = trig.length === 0 || trig.some((t) => t.acts.includes('report'));
    o.meta.leak = (o.meta.leak ?? 0) + fresh;
    if (report && (o.meta.leak >= 2 || !this.cool.has(`breach:${l.id}`)) && this.cooldown(`breach:${l.id}`, fresh > 3 ? 12 : 35)) {
      this.tell(this.deputy, D.breachReport(l.name.loc, o.meta.leak), 'warning', 4);
      o.meta.leak = 0;
    }
    // крупный прорыв к объекту — вторая линия у входа из того, что есть
    if (st.breaches >= 6 && o.protect && !o.meta.innerLine && this.cooldown(`inner:${o.id}`, 60)) {
      o.meta.innerLine = true;
      const ent = PLACES.find((p) => p.id === 'admin_entrance')!;
      const c = { x: ent.pos.x, z: ent.pos.z + 2.4 };
      const il = lineAcross(this.sim.world, c, { x: 0, z: 1 }, { x: c.x, z: c.z + 10 }, ent.name, 9);
      clampLine(il, c, 6);
      o.lines.push(il);
      const slots = linePosts(il, o.id, 9.3, il.need);
      o.posts.push(...slots);
      const cands = this.squad.all().filter((m) => !m.busy && (m.post?.kind === 'reserve' || m.post?.kind === 'watch' || m.post?.kind === 'standby') && m.def.role !== 'driver' && m.def.role !== 'medic' && m.def.role !== 'deputy')
        .sort((a, b) => dist(a.pos, c) - dist(b.pos, c)).slice(0, slots.length);
      cands.forEach((m, i) => { this.unassign(m); m.assign(slots[i], o, this.sim.t + 0.3); });
      this.initiativeActs++;
      this.tell(this.deputy, `Командир, прорвались к зданию, человек ${st.breaches}! Ставлю вторую линию у входа${cands.length < slots.length ? ', людей мало' : ''}.`, 'warning', 4);
    }
    // очевидное действие: закрыть брешь резервом
    const res = this.squad.all().filter((m) => (m.post?.kind === 'reserve' || m.post?.kind === 'standby') && m.hasShield && !m.busy).sort((a, b) => dist(a.pos, midp) - dist(b.pos, midp));
    if (res.length && this.cooldown(`plug:${l.id}`, 20)) {
      const slots = linePosts(l, o.id, 9.4, l.need).filter((p) => !this.lineMembers(o, l.id).some((m) => dist(m.post!.pos, p.pos) < 0.8));
      const take = res.slice(0, Math.min(2, slots.length));
      take.forEach((m, i) => { o.posts.push(slots[i]); this.unassign(m); m.assign(slots[i], o, this.sim.t + 0.4); });
      if (take.length) { this.initiativeActs++; this.net(this.deputy, `Резерв — на ${l.name.acc}, закрыть брешь!`, 3); }
    }
  }

  private advanceLine(o: Objective) {
    const t = this.sim.t;
    const crowd = [...this.picture.crowds.values()].find((c) => c.gid === o.meta.crowdGid) ?? this.picture.sources(t)[0];
    const line = o.lines[0];
    if (!crowd || !line) { o.status = 'done'; return; }
    const ms = this.lineMembers(o, line.id);
    if (ms.length < Math.max(2, line.need * 0.6)) return;
    const d = ((crowd.pos.x - mid(line).x) * line.n.x + (crowd.pos.z - mid(line).z) * line.n.z);
    if (d < 4 || d > 18) return;
    const step = this.posture === 'firm' ? 0.55 : 0.32;
    line.a = { x: line.a.x + line.n.x * step, z: line.a.z + line.n.z * step };
    line.b = { x: line.b.x + line.n.x * step, z: line.b.z + line.n.z * step };
    for (const p of o.posts) if (p.lineId === line.id) { p.pos = { x: p.pos.x + line.n.x * step, z: p.pos.z + line.n.z * step }; }
    // голос в мегафон
    if (this.cooldown('megaphone', 14)) {
      this.sim.comms.voice(this.deputy.speaker, D.pick(['Граждане! Мероприятие не согласовано. Просим разойтись!', 'Освободите площадь! Проход к проспекту открыт!', 'Граждане, расходитесь спокойно. Никого не задерживаем.']), t, this.deputy.pos, { kind: 'internal' });
      this.deputy.gesture('megaphone', t, 3);
      this.sim.emit('megaphone', this.deputy.pos);
      for (const g of this.sim.crowd.groups) if (dist(g.centroid(), this.deputy.pos) < 40) g.agit = clamp(g.agit + (this.posture === 'calm' ? -0.04 : 0.02), 0, 1);
    }
  }

  /** Уставших в цепи меняем на резерв. */
  private rotateFatigued() {
    if (!this.cooldown('rotate', 8)) return;
    for (const o of this.objectives) {
      for (const p of o.posts) {
        if (p.kind !== 'line' || !p.assignee) continue;
        const m = this.squad.byId.get(p.assignee);
        if (!m || m.fatigue < 0.78) continue;
        const res = this.squad.all().find((q) => q.faction === m.faction && (q.post?.kind === 'reserve' || q.post?.kind === 'standby') && q.hasShield && q.fatigue < 0.4 && !q.busy && q.def.role !== 'driver');
        if (!res) continue;
        const rpost = res.post!;
        this.unassign(res);
        this.unassign(m);
        res.assign(p, o, this.sim.t + 0.5);
        m.assign({ ...rpost, assignee: null, id: newPostId() }, o, this.sim.t + 1);
        this.initiativeActs++;
        if (this.cooldown('swapmsg', 40)) this.net(this.deputy, D.fatigueSwap(accName(m.def.surname, !!m.def.female), res.def.surname, accName(res.def.surname, !!res.def.female)), 1);
        return;
      }
    }
  }

  // ------------------------------------------------------------------ сводка

  status(kind: 'status' | 'count' | 'where'): string {
    const t = this.sim.t;
    const parts: string[] = [];
    const crowds = this.picture.sources(t).sort((a, b) => b.est - a.est);
    if (kind === 'count' || kind === 'status') {
      if (crowds.length) {
        const main = crowds[0];
        parts.push(`${D.cap(this.whereText(main.pos))} ${D.count(main.est)}${main.agit > 0.6 ? ', заведены' : main.agit > 0.35 ? ', шумят' : ', спокойно'}`);
        if (crowds[1]) parts.push(`ещё ${D.count(crowds[1].est)} ${this.whereText(crowds[1].pos)}`);
      } else parts.push(this.picture.crowds.size ? 'толпу потеряли из вида' : 'толпы не наблюдаем');
    }
    if (kind === 'status' || kind === 'where') {
      for (const o of this.objectives.slice(0, 3)) {
        for (const l of o.lines.slice(0, 3)) {
          const st = this.picture.line(l.id);
          if (l.lockable && this.sim.world.isLocked(l.lockable)) { parts.push(`${l.name.nom} заперта`); continue; }
          if (st.present) parts.push(`${l.name.loc} ${st.present} ${st.present === 1 ? 'человек' : st.present < 5 ? 'человека' : 'человек'}${st.pressure > 0.3 ? ', давят' : ''}`);
        }
        if (o.kind === 'follow') parts.push('группа с вами');
        if (o.kind === 'evacuate') parts.push(`эвакуация: вывели ${this.sim.crowd.residentsOut}, внутри ещё ${this.sim.crowd.residentsInside}`);
      }
      const orgs = [...this.picture.orgs.values()].filter((o) => !o.detained);
      if (orgs.length) parts.push(`организатор ${this.whereText(orgs[0].pos)}`);
      const inj = this.squad.members.filter((m) => m.injury > 0.2);
      parts.push(inj.length ? `пострадавшие: ${inj.map((m) => m.def.surname).join(', ')}` : 'пострадавших нет');
      const tired = this.squad.members.filter((m) => m.fatigue > 0.6);
      if (tired.length > 2) parts.push('люди устают');
    }
    if (!this.objectives.length && !crowds.length) return D.pick(D.STATUS_EMPTY);
    return parts.map((x) => D.cap(x)).join('. ') + '.';
  }

  private moraleAll(d: number) { for (const m of this.squad.members) m.morale = clamp(m.morale + d, 0, 1); }
}

// ------------------------------------------------------------------ помощники

const mid = (g: { a: Vec2; b: Vec2 }) => ({ x: (g.a.x + g.b.x) / 2, z: (g.a.z + g.b.z) / 2 });
const uniq = <T>(a: T[]) => [...new Set(a)];
const avgDist = (ms: Member[], p: Vec2) => ms.reduce((s, m) => s + dist(m.pos, p), 0) / Math.max(1, ms.length);
const roleRank = (m: Member) => ({ leader: 0, deputy: 1, operator: 2, observer: 3, medic: 4, driver: 5, commander: 6 }[m.def.role] ?? 3);

function clampLine(l: Line, c: Vec2, maxW: number) {
  if (l.width <= maxW) return;
  const ux = (l.b.x - l.a.x) / l.width, uz = (l.b.z - l.a.z) / l.width;
  const cl = closestOnSegment(c, l.a, l.b).pt;
  l.a = { x: cl.x - ux * maxW / 2, z: cl.z - uz * maxW / 2 };
  l.b = { x: cl.x + ux * maxW / 2, z: cl.z + uz * maxW / 2 };
  l.width = maxW;
  l.need = slotsFor(maxW);
}

/** Пригодность бойца для поста (0 — нельзя). */
function suit(m: Member, p: Post): number {
  const r = m.def.role;
  switch (p.kind) {
    case 'command': return r === 'deputy' ? 1 : 0;
    case 'medic': return r === 'medic' ? 1 : 0;
    case 'driver': return r === 'driver' ? 1 : 0;
    case 'watch': return r === 'observer' ? 1.3 : r === 'operator' ? 0.5 + m.def.p.attention * 0.4 : r === 'leader' ? 0.3 : r === 'medic' ? 0.15 : 0;
    case 'lock': return r === 'operator' ? 0.9 : r === 'leader' ? 0.4 : r === 'observer' ? 0.2 : 0;
    case 'entry': return r === 'operator' ? 0.7 + m.def.p.experience * 0.4 : r === 'leader' ? 0.8 : 0;
    case 'guide': return r === 'operator' ? 0.6 : r === 'leader' ? 0.4 : r === 'observer' ? 0.3 : 0;
    case 'snatch': return r === 'operator' ? 0.6 + m.def.p.experience * 0.3 + m.def.p.restraint * 0.2 : r === 'leader' ? 0.5 : 0;
    case 'escort': return r === 'leader' ? 1 : r === 'operator' ? 0.85 : r === 'deputy' ? 0.5 : r === 'observer' ? 0.4 : r === 'medic' ? 0.3 : 0;
    case 'perimeter': return r === 'operator' ? 0.9 : r === 'leader' ? 0.8 : r === 'observer' ? 0.3 : 0;
    case 'patrol': case 'search': return r === 'operator' ? 0.9 : r === 'leader' ? 0.6 : 0;
    case 'line': return m.hasShield ? 1 : 0;
    case 'reserve': case 'standby': return r === 'deputy' ? 0.1 : r === 'driver' ? 0.05 : 0.5;
  }
  return 0.3;
}

/** Винительный падеж фамилии: «Костина», «Белову», «Кравца», «Сидоренко». */
export function accName(surname: string, female: boolean) {
  if (female) return surname.endsWith('ова') || surname.endsWith('ева') || surname.endsWith('ина') ? surname.slice(0, -1) + 'у' : surname;
  if (/(ко|о|е|и|у|ых|их)$/.test(surname)) return surname;
  if (surname.endsWith('ец')) return surname.slice(0, -2) + 'ца';
  if (/[бвгджзклмнпрстфхцчшщ]$/.test(surname)) return surname + 'а';
  return surname;
}

function describeTrigger(t: Trigger): string {
  const c: Record<string, string> = { breach: 'при прорыве', organizers: 'при появлении организаторов', crowd_moves: 'если толпа двинется', danger: 'если станет опасно', flank: 'при попытке обхода', injury: 'при пострадавших', change: 'при изменениях' };
  const a = t.acts.map((x) => ({ report: 'доклад', discretion: 'действуем по ситуации', detain: 'задержание', fallback: 'отход', hold: 'держим', reinforce: 'запрос помощи' }[x])).join(' и ');
  return `${c[t.cond]} — ${a}`;
}
function describeUntil(u: NonNullable<Order['until']>): string {
  return u.kind === 'stable' ? 'до стабилизации обстановки' : u.kind === 'return' ? 'до вашего возвращения' : u.kind === 'order' ? 'до вашего приказа' : `${Math.round(u.sec / 60)} мин`;
}

/** «главный проход и обе калитки» */
function summarizeLines(lines: Line[], sim: Sim): string {
  const names: string[] = [];
  const wick = lines.filter((l) => l.lockable);
  for (const l of lines) if (!l.lockable) names.push(l.name.acc);
  if (wick.length === 2) names.push('обе калитки');
  else for (const l of wick) names.push(l.name.acc);
  void sim;
  if (names.length <= 1) return names[0] ?? '';
  return names.slice(0, -1).join(', ') + ' и ' + names[names.length - 1];
}
