// Связь: радиосеть отряда (одна волна — говорит один, остальные ждут) и голос вблизи.
// Доклады подчинённых доходят до заместителя только по рации — с задержкой и иногда с помехами.

import type { Agent } from './agents';
import type { Voice } from './squad/roster';
import { dist, type Vec2 } from './types';

export interface Speaker {
  id: string;
  /** Как подписать в субтитрах. */
  label: string;
  voice: Voice;
  agent?: Agent;
}

export type Channel = 'radio' | 'voice';
export type MsgKind = 'ack' | 'report' | 'proposal' | 'chatter' | 'hq' | 'order' | 'internal' | 'warning' | 'question' | 'player';

export interface Msg {
  id: number;
  from: Speaker;
  text: string;
  channel: Channel;
  kind: MsgKind;
  prio: number;
  t: number;
  dur: number;
  /** 0..1 — доля потерянного при приёме командиром. */
  garble: number;
  /** Услышал ли командир (голос вне слышимости — нет). */
  heard: boolean;
  proposalId?: number;
  onDone?: () => void;
  pos?: Vec2;
  /** Время постановки в очередь. */
  queuedAt: number;
  /** Устаревает, если не успели передать. */
  ttl: number;
}

let MSG_ID = 1;

export const speechDur = (text: string, rate = 1) => Math.max(1.1, (text.length / 15) / rate + 0.35);

export class Comms {
  queue: Msg[] = [];
  current: Msg | null = null;
  currentEnd = 0;
  log: Msg[] = [];
  private listeners: ((m: Msg) => void)[] = [];
  private endListeners: ((m: Msg) => void)[] = [];
  /** Голосовые фразы, которые сейчас звучат. */
  voices: Msg[] = [];
  /** Позиция командира — для слышимости и помех. */
  listenerPos: Vec2 = { x: 0, z: 0 };
  /** Функция прямой видимости (помехи сильнее за зданиями). */
  los: (a: Vec2, b: Vec2) => boolean = () => true;
  /** Время, когда командир сам говорил в эфир — эфир занят. */
  playerTalkingUntil = 0;

  on(fn: (m: Msg) => void) { this.listeners.push(fn); }
  onEnd(fn: (m: Msg) => void) { this.endListeners.push(fn); }

  radio(from: Speaker, text: string, t: number, opts: Partial<Pick<Msg, 'kind' | 'prio' | 'onDone' | 'proposalId' | 'ttl'>> = {}) {
    const m: Msg = {
      id: MSG_ID++, from, text, channel: 'radio', kind: opts.kind ?? 'report', prio: opts.prio ?? 1,
      t, dur: speechDur(text, from.voice.rate), garble: 0, heard: true, onDone: opts.onDone,
      proposalId: opts.proposalId, queuedAt: t, ttl: opts.ttl ?? 25,
    };
    // не дублируем одинаковые фразы в очереди
    if (this.queue.some((q) => q.from.id === from.id && q.text === text)) return m;
    this.queue.push(m);
    return m;
  }

  voice(from: Speaker, text: string, t: number, pos: Vec2, opts: Partial<Pick<Msg, 'kind' | 'onDone' | 'proposalId'>> = {}) {
    const d = dist(pos, this.listenerPos);
    const m: Msg = {
      id: MSG_ID++, from, text, channel: 'voice', kind: opts.kind ?? 'chatter', prio: 0, t,
      dur: speechDur(text, from.voice.rate), garble: 0, heard: d < 16, pos: { ...pos }, onDone: opts.onDone,
      proposalId: opts.proposalId, queuedAt: t, ttl: 5,
    };
    if (this.voices.some((v) => v.from.id === from.id)) {
      // человек уже говорит — фраза пойдёт следом
      const last = this.voices.filter((v) => v.from.id === from.id).pop()!;
      m.t = Math.max(t, last.t + last.dur + 0.25);
    }
    this.voices.push(m);
    if (m.t <= t) this.emit(m);
    return m;
  }

  busy(t: number) { return !!this.current || t < this.playerTalkingUntil; }

  /** Командир говорит в эфир сам. */
  playerTransmit(text: string, t: number) {
    this.playerTalkingUntil = Math.max(this.playerTalkingUntil, t + speechDur(text) * 0.6);
  }

  update(t: number) {
    // голос
    for (const v of this.voices) {
      if (!(v as any)._emitted && v.t <= t) this.emit(v);
    }
    const doneVoices = this.voices.filter((v) => (v as any)._emitted && t >= v.t + v.dur);
    for (const v of doneVoices) { v.onDone?.(); this.endListeners.forEach((f) => f(v)); }
    this.voices = this.voices.filter((v) => !doneVoices.includes(v));

    // рация
    if (this.current && t >= this.currentEnd) {
      const m = this.current;
      this.current = null;
      m.onDone?.();
      this.endListeners.forEach((f) => f(m));
    }
    if (!this.current && t >= this.playerTalkingUntil && this.queue.length) {
      this.queue = this.queue.filter((q) => t - q.queuedAt < q.ttl);
      if (!this.queue.length) return;
      this.queue.sort((a, b) => b.prio - a.prio || a.queuedAt - b.queuedAt);
      const m = this.queue.shift()!;
      m.t = t + 0.25;
      // помехи: далеко и за домами
      if (m.from.agent) {
        const d = dist(m.from.agent.pos, this.listenerPos);
        const blocked = !this.los(m.from.agent.pos, this.listenerPos);
        m.garble = Math.max(0, Math.min(0.5, (d - 90) / 160 + (blocked && d > 50 ? 0.08 : 0)));
      }
      this.current = m;
      this.currentEnd = m.t + m.dur;
      this.emit(m);
    }
  }

  private emit(m: Msg) {
    (m as any)._emitted = true;
    if (m.from.agent) m.from.agent.say(m.t, m.dur);
    this.log.push(m);
    if (this.log.length > 80) this.log.shift();
    this.listeners.forEach((f) => f(m));
  }

  /** Сколько сообщений этого источника ждёт эфира (чтобы не спамить). */
  pendingFrom(id: string) { return this.queue.filter((q) => q.from.id === id).length + (this.current?.from.id === id ? 1 : 0); }
}

/** Искажение текста помехами. */
export function garbleText(text: string, g: number, rnd: () => number): string {
  if (g <= 0.02) return text;
  const words = text.split(' ');
  return words.map((w) => (rnd() < g ? '…' : w)).join(' ').replace(/(… )+…/g, '…');
}
