// Процедурная анимация человека. Ноги — аналитическая IK с фазой шага, синхронизированной
// с пройденным расстоянием (ступни не скользят), руки — противоход, корпус — наклон при разгоне,
// стойки (щит, упор, колено), позы ожидания, жесты поверх и взгляд головой.

import * as THREE from 'three';
import { B, BONE_COUNT, REST, type Character } from './humanoid';
import type { AnimState, Gesture, Stance } from '../sim/agents';

const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth01 = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const damp = (cur: number, target: number, rate: number, dt: number) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrap = (a: number) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

const L1 = REST[B.thL][1] - REST[B.shinL][1];   // бедро
const L2 = REST[B.shinL][1] - REST[B.ftL][1];   // голень
const HIP_Y = REST[B.thL][1];
const ANKLE_Y = REST[B.ftL][1];

export interface AnimInput {
  t: number;
  dt: number;
  /** Скорость в системе тела: вперёд и вбок, м/с. */
  fwd: number;
  side: number;
  yawRate: number;
  anim: AnimState;
  /** Мировые данные для взгляда/жестов. */
  pos: { x: number; z: number };
  yaw: number;
  height: number;
  shield: boolean;
  /** Пройденный путь (для фазы шага). */
  odo: number;
}

const STANCES: Stance[] = ['relaxed', 'ready', 'shield', 'brace', 'kneel', 'crouch'];

export class AnimController {
  private rot = new Float32Array(BONE_COUNT * 3);
  private phase = Math.random();
  private lastOdo = -1;
  private spd = 0;
  private fwdS = 0;
  private sideS = 0;
  private accLean = 0;
  private prevSpd = 0;
  private stW: Record<Stance, number> = { relaxed: 1, ready: 0, shield: 0, brace: 0, kneel: 0, crouch: 0 };
  private idleW: Record<string, number> = { neutral: 1 };
  private headY = 0; private headP = 0;
  private gW = 0;
  private gCur: Gesture | null = null;
  private gStart = 0;
  private gDur = 1;
  private gTarget: { x: number; z: number } | null = null;
  private stepSide = [false, false];
  private seed = Math.random() * 100;
  private turnPhase = 0;
  onStep: ((foot: number, strength: number) => void) | null = null;

  update(c: Character, inp: AnimInput) {
    const dt = Math.min(inp.dt, 0.1);
    const a = inp.anim;
    const r = this.rot;
    r.fill(0);
    const t = inp.t;

    // --- сглаженные скорости
    this.fwdS = damp(this.fwdS, inp.fwd, 8, dt);
    this.sideS = damp(this.sideS, inp.side, 8, dt);
    const spd = Math.hypot(this.fwdS, this.sideS);
    this.spd = spd;
    const accel = (spd - this.prevSpd) / Math.max(dt, 1e-3);
    this.prevSpd = spd;
    this.accLean = damp(this.accLean, clamp(accel * 0.05, -0.12, 0.16), 4, dt);

    // --- веса стоек
    for (const s of STANCES) this.stW[s] = damp(this.stW[s], a.stance === s ? 1 : 0, s === 'shield' || s === 'brace' ? 7 : 4, dt);
    const shieldW = this.stW.shield + this.stW.brace;
    const kneelW = this.stW.kneel + this.stW.crouch * 0.6;
    for (const k of Object.keys(this.idleW)) this.idleW[k] = damp(this.idleW[k], a.idle === k ? 1 : 0, 2.5, dt);
    if (this.idleW[a.idle] === undefined) this.idleW[a.idle] = 0;

    // --- фаза шага: продвигаем по пройденному пути (ноги не скользят)
    const runW = smooth01((spd - 2.1) / 1.5);
    const cadence = 1.7 + 0.45 * spd; // шагов в секунду
    const stepLen = Math.max(0.05, spd / cadence);
    if (this.lastOdo < 0) this.lastOdo = inp.odo;
    const dOdo = Math.max(0, inp.odo - this.lastOdo);
    this.lastOdo = inp.odo;
    const moving = smooth01((spd - 0.08) / 0.35);
    if (spd > 0.08) this.phase = (this.phase + dOdo / (2 * stepLen)) % 1;
    // разворот на месте: переступание
    const turning = Math.abs(inp.yawRate) > 0.9 && spd < 0.4 ? 1 : 0;
    if (turning) this.turnPhase = (this.turnPhase + dt * 1.6) % 1;
    else this.turnPhase = damp(this.turnPhase, Math.round(this.turnPhase), 6, dt);

    const stanceFrac = 0.62 - 0.24 * runW;
    const halfStride = (spd * stanceFrac * (2 / cadence)) / 2 * Math.sign(this.fwdS || 1);
    const lift = 0.07 + 0.16 * runW;

    // --- таз
    const crouch = 0.012 + this.stW.ready * 0.02 + this.stW.shield * 0.06 + this.stW.brace * 0.12 + kneelW * 0.42 + (a.restrained ? 0.01 : 0);
    const bob = moving * (0.018 + runW * 0.03) * Math.cos(this.phase * TAU * 2) - moving * runW * 0.02;
    const breath = Math.sin(t * (1.4 + a.fatigue * 1.2) + this.seed) * (1 + a.fatigue);
    // перенос веса в покое
    const shift = (1 - moving) * Math.sin(t * 0.23 + this.seed) * 0.018;
    const hipsY = REST[B.hips][1] - crouch + bob;
    c.bones[B.hips].position.set(shift + moving * 0.012 * Math.sin(this.phase * TAU), hipsY, 0);
    r[B.hips * 3 + 1] = moving * 0.08 * Math.cos(this.phase * TAU) * (1 - runW * 0.3);
    r[B.hips * 3 + 2] = moving * 0.035 * Math.sin(this.phase * TAU) + shift * 0.6;

    // --- ноги
    const legs: [number, number, number, number][] = [[B.thL, B.shinL, B.ftL, 0], [B.thR, B.shinR, B.ftR, 0.5]];
    const stag = this.stW.shield * 0.12 + this.stW.brace * 0.24;
    for (let i = 0; i < 2; i++) {
      const [th, sn, ft, off] = legs[i];
      const ph = (this.phase + off) % 1;
      let fz: number, fy: number, fpitch = 0;
      if (ph < stanceFrac) {
        const u = ph / stanceFrac;
        fz = halfStride * (1 - 2 * u);
        fy = 0;
        fpitch = u > 0.75 ? -(u - 0.75) * 1.6 * moving : u < 0.12 ? (0.12 - u) * 1.2 * moving : 0;
        if (!this.stepSide[i] && moving > 0.5) { this.stepSide[i] = true; this.onStep?.(i, clamp(spd / 3, 0.25, 1)); }
      } else {
        const u = (ph - stanceFrac) / (1 - stanceFrac);
        const e = u * u * (3 - 2 * u);
        fz = -halfStride + e * 2 * halfStride;
        fy = Math.sin(Math.PI * u) * lift;
        fpitch = Math.sin(Math.PI * u) * 0.3 * moving;
        this.stepSide[i] = false;
      }
      fz *= moving; fy *= moving;
      // переступание при развороте
      if (this.turnPhase > 0.01 || turning) {
        const tp = (this.turnPhase + off) % 1;
        fy += turning * Math.max(0, Math.sin(tp * TAU)) * 0.05;
        if (turning && tp < 0.5 && !this.stepSide[i]) { this.stepSide[i] = true; this.onStep?.(i, 0.2); }
        if (tp >= 0.5) this.stepSide[i] = false;
      }
      // стойка: левая вперёд, правая назад
      fz += (i === 0 ? stag : -stag) * (1 - moving);
      // сбоку — небольшой вынос
      const side = this.sideS * 0.06 * moving;
      // IK
      const hipY = HIP_Y - crouch + bob;
      const dy = (ANKLE_Y + fy) - hipY;
      const dz = fz;
      let D = Math.hypot(dy, dz);
      D = Math.min(D, L1 + L2 - 0.002);
      const cosK = clamp((L1 * L1 + L2 * L2 - D * D) / (2 * L1 * L2), -1, 1);
      const knee = Math.PI - Math.acos(cosK);
      const cosA = clamp((L1 * L1 + D * D - L2 * L2) / (2 * L1 * D), -1, 1);
      const legAng = Math.atan2(dz, -dy);
      const thighFwd = legAng + Math.acos(cosA);
      r[th * 3] = -thighFwd;
      r[th * 3 + 2] = (i === 0 ? 1 : -1) * 0.02 + side;
      r[sn * 3] = knee;
      r[ft * 3] = thighFwd - knee + fpitch;
    }
    // колено (оверрайд ног)
    if (kneelW > 0.01) {
      const w = kneelW;
      lerp3(r, B.thL, 0.1, 0, 0.05, w); lerp3(r, B.shinL, 1.75, 0, 0, w); lerp3(r, B.ftL, -0.3, 0, 0, w);
      lerp3(r, B.thR, -1.45, 0, -0.05, w); lerp3(r, B.shinR, 1.45, 0, 0, w); lerp3(r, B.ftR, 0.0, 0, 0, w);
    }

    // --- корпус
    const lean = this.accLean + runW * 0.14 + moving * 0.03 + this.stW.shield * 0.12 + this.stW.brace * 0.26 + kneelW * 0.15 + (a.restrained ? 0.2 : 0);
    r[B.spine * 3] = lean * 0.55 + breath * 0.006;
    r[B.chest * 3] = lean * 0.35 - breath * 0.012;
    r[B.spine * 3 + 1] = -r[B.hips * 3 + 1] * 0.5;
    r[B.chest * 3 + 1] = -r[B.hips * 3 + 1] * 0.6;
    r[B.neck * 3] = -lean * 0.4;
    r[B.head * 3] = -lean * 0.3;
    // усталость: плечи и голова ниже
    r[B.chest * 3] += a.fatigue * 0.06;
    r[B.head * 3] += a.fatigue * 0.08;

    // --- руки: базовая поза по стилю ожидания
    const idle = this.idleW;
    const arms = new Float32Array(8 * 3); // uaL faL hL uaR faR hR shL shR
    const addArms = (w: number, uaL: number[], faL: number[], uaR: number[], faR: number[], hL = [0, 0, 0], hR = [0, 0, 0]) => {
      if (w < 0.001) return;
      for (let k = 0; k < 3; k++) {
        arms[k] += uaL[k] * w; arms[3 + k] += faL[k] * w; arms[6 + k] += hL[k] * w;
        arms[9 + k] += uaR[k] * w; arms[12 + k] += faR[k] * w; arms[15 + k] += hR[k] * w;
      }
    };
    const relaxW = this.stW.relaxed;
    addArms(relaxW * (idle.neutral ?? 0), [0.02, 0, 0.1], [-0.15, 0, 0], [0.02, 0, -0.1], [-0.15, 0, 0]);
    addArms(relaxW * (idle.hands_belt ?? 0), [0.12, -0.25, 0.32], [-1.35, 0.25, 0], [0.12, 0.25, -0.32], [-1.35, -0.25, 0], [0, 0, -0.3], [0, 0, 0.3]);
    addArms(relaxW * (idle.arms_crossed ?? 0), [-0.42, -0.45, 0.12], [-1.95, 0.55, 0], [-0.36, 0.45, -0.12], [-1.95, -0.6, 0]);
    addArms(relaxW * (idle.hands_back ?? 0), [0.42, 0.25, 0.16], [-1.15, -0.4, 0], [0.42, -0.25, -0.16], [-1.15, 0.4, 0]);
    addArms(relaxW * (idle.hands_pockets ?? 0), [0.18, 0, 0.12], [-0.6, 0.15, 0], [0.18, 0, -0.12], [-0.6, -0.15, 0]);
    addArms(relaxW * (idle.shield_rest ?? 0), [-0.18, 0.1, 0.22], [-0.65, 0, 0], [0.05, 0, -0.12], [-0.25, 0, 0]);
    // стойки
    if (inp.shield) {
      addArms(this.stW.ready, [-0.62, 0.1, 0.18], [-1.25, 0.1, 0], [-0.2, 0, -0.15], [-0.65, 0, 0]);
      addArms(this.stW.shield + this.stW.brace, [-1.0, 0.15, 0.12], [-1.4, 0.2, 0], [-0.78, -0.3, -0.25], [-1.25, 0, 0]);
    } else {
      addArms(this.stW.ready + this.stW.shield + this.stW.brace, [-0.25, 0, 0.14], [-0.7, 0, 0], [-0.25, 0, -0.14], [-0.7, 0, 0]);
    }
    addArms(kneelW, [-0.7, 0, 0.1], [-0.6, 0, 0], [-0.7, 0, -0.1], [-0.6, 0, 0]);
    // руки за спиной у задержанного
    if (a.restrained) { arms.fill(0); addArms(1, [0.55, 0.3, 0.12], [-1.3, -0.5, 0], [0.55, -0.3, -0.12], [-1.3, 0.5, 0]); }

    // маятник рук при ходьбе (меньше, если руки заняты)
    const busy = clamp(shieldW + this.stW.ready * 0.6 + (a.restrained ? 1 : 0), 0, 1);
    const swing = moving * (0.16 + spd * 0.16) * (1 - busy * 0.8) * Math.cos(this.phase * TAU);
    arms[0] += swing; arms[9] -= swing;
    const flexRun = moving * (0.12 + runW * 0.95);
    arms[3] -= flexRun + Math.max(0, -swing) * 0.25; arms[12] -= flexRun + Math.max(0, swing) * 0.25;
    // дыхание в плечах
    arms[18 + 2] = breath * 0.008; arms[21 + 2] = -breath * 0.008;

    // --- жест
    this.updateGesture(a, t, dt);
    if (this.gCur && this.gW > 0.001) this.gesturePose(arms, r, this.gCur, (t - this.gStart) / this.gDur, t - this.gStart, this.gW, inp);

    // вздрагивание
    const fl = t - a.flinchAt;
    if (fl >= 0 && fl < 0.7) {
      const w = Math.sin((fl / 0.7) * Math.PI);
      r[B.spine * 3] += 0.18 * w; r[B.head * 3] += 0.25 * w;
      arms[0] -= 0.9 * w; arms[3] -= 1.0 * w; arms[9] -= 0.9 * w; arms[12] -= 1.0 * w;
      c.bones[B.hips].position.y -= 0.05 * w;
    }

    // запись рук
    setv(r, B.uaL, arms, 0); setv(r, B.faL, arms, 3); setv(r, B.hL, arms, 6);
    setv(r, B.uaR, arms, 9); setv(r, B.faR, arms, 12); setv(r, B.hR, arms, 15);
    setv(r, B.shL, arms, 18); setv(r, B.shR, arms, 21);

    // --- взгляд
    let tY = 0, tP = 0;
    const la = a.lookAt;
    if (la) {
      const dx = la.x - inp.pos.x, dz = la.z - inp.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const wy = Math.atan2(dx, -dz);
        const rel = wrap(wy - inp.yaw);
        tY = clamp(-rel, -1.25, 1.25);
        tP = clamp(-Math.atan2(a.lookHeight - 1.62 * inp.height, d), -0.5, 0.6);
      }
    } else {
      // естественные движения головы
      tY = Math.sin(t * 0.31 + this.seed) * 0.12 * (1 - moving * 0.6);
      tP = Math.sin(t * 0.21 + this.seed * 2) * 0.05;
    }
    if (a.talking && t < a.talkUntil) { tP += Math.sin(t * 7.1) * 0.03; tY += Math.sin(t * 3.3) * 0.04; }
    this.headY = damp(this.headY, tY, 5, dt);
    this.headP = damp(this.headP, tP, 5, dt);
    r[B.chest * 3 + 1] += this.headY * 0.22;
    r[B.neck * 3 + 1] += this.headY * 0.33;
    r[B.head * 3 + 1] += this.headY * 0.45;
    r[B.neck * 3] += this.headP * 0.4;
    r[B.head * 3] += this.headP * 0.6;

    // --- применить
    for (let i = 1; i < BONE_COUNT; i++) {
      c.bones[i].rotation.set(r[i * 3], r[i * 3 + 1], r[i * 3 + 2]);
    }
  }

  private updateGesture(a: AnimState, t: number, dt: number) {
    const active = a.gesture && t < a.gestureStart + a.gestureDur;
    if (active && (a.gesture !== this.gCur || a.gestureStart !== this.gStart)) {
      if (this.gW < 0.05 || a.gesture !== this.gCur) {
        this.gCur = a.gesture; this.gStart = a.gestureStart; this.gDur = Math.max(0.3, a.gestureDur); this.gTarget = a.gestureTarget;
      }
    }
    const want = this.gCur && t < this.gStart + this.gDur - 0.25 ? 1 : 0;
    this.gW = damp(this.gW, want, want ? 9 : 6, dt);
    if (this.gW < 0.01 && !want) this.gCur = null;
  }

  /** Жесты — поверх базовой позы (только верх тела). */
  private gesturePose(arms: Float32Array, r: Float32Array, g: Gesture, u: number, tt: number, w: number, inp: AnimInput) {
    const L = (ua: number[], fa: number[], h: number[] = [0, 0, 0]) => { blend(arms, 0, ua, w); blend(arms, 3, fa, w); blend(arms, 6, h, w); };
    const R = (ua: number[], fa: number[], h: number[] = [0, 0, 0]) => { blend(arms, 9, ua, w); blend(arms, 12, fa, w); blend(arms, 15, h, w); };
    const osc = (f: number) => Math.sin(tt * f * TAU);
    // относительное направление цели
    let relY = 0, relP = 0;
    if (this.gTarget) {
      const dx = this.gTarget.x - inp.pos.x, dz = this.gTarget.z - inp.pos.z;
      relY = clamp(-wrap(Math.atan2(dx, -dz) - inp.yaw), -1.4, 1.4);
      relP = clamp(Math.atan2(1.2, Math.hypot(dx, dz)), 0, 0.5);
    }
    switch (g) {
      case 'point':
        R([-1.45 + relP * 0.4, relY * 0.6 - 0.15, -0.2 + Math.min(0, relY) * 0.5], [-0.12, 0, 0], [0.1, 0, 0]);
        r[B.chest * 3 + 1] += relY * 0.3 * w;
        break;
      case 'radio':
        L([-0.35, -0.35, 0.3], [-2.25, 0.4, 0], [0.2, 0, 0]);
        r[B.head * 3 + 2] += 0.18 * w; r[B.head * 3] += 0.1 * w;
        break;
      case 'wave_on': {
        const s = osc(1.1);
        R([-1.0 - s * 0.35, -0.2, -0.5 + s * 0.3], [-0.6 - s * 0.3, 0, 0]);
        break;
      }
      case 'beckon':
        R([-0.9, 0.1, -0.2], [-1.2 - osc(1.6) * 0.5, 0, 0]);
        break;
      case 'halt':
        R([-1.45, 0, -0.1], [-0.2, 0, 0], [-1.2, 0, 0]);
        break;
      case 'nod':
        r[B.head * 3] += 0.22 * Math.max(0, osc(1.6)) * w;
        break;
      case 'shake':
        r[B.head * 3 + 1] += 0.3 * osc(1.8) * w;
        break;
      case 'check_gear':
        L([-0.5, -0.4, 0.15], [-1.8, 0.4, 0]); R([-0.5, 0.4, -0.15], [-1.8, -0.4, 0]);
        r[B.head * 3] += 0.45 * w; r[B.neck * 3] += 0.2 * w;
        break;
      case 'adjust_helmet':
        R([-2.0, 0.3, -0.7], [-1.9, 0, 0]);
        r[B.head * 3 + 2] -= 0.12 * w;
        break;
      case 'watch':
        L([-0.55, -0.3, 0.25], [-1.9, 0.7, 0], [0, 0, 1.2]);
        r[B.head * 3] += 0.4 * w; r[B.head * 3 + 1] += 0.2 * w;
        break;
      case 'binoculars':
        L([-1.3, -0.55, 0.2], [-2.0, 0.6, 0]); R([-1.3, 0.55, -0.2], [-2.0, -0.6, 0]);
        r[B.head * 3] -= 0.05 * w;
        break;
      case 'talk': {
        const s = osc(0.9), s2 = osc(1.3);
        R([-0.35 - s * 0.15, 0.1, -0.15], [-1.1 - s2 * 0.2, -0.3, 0], [0, 0, 0.6]);
        if (s > 0.3) L([-0.25, 0, 0.15], [-0.9 + s2 * 0.15, 0.3, 0], [0, 0, -0.6]);
        break;
      }
      case 'fist': {
        const s = Math.max(0, osc(1.4));
        R([-2.6 - s * 0.25, 0.1, -0.25], [-0.5 - s * 0.5, 0, 0]);
        break;
      }
      case 'clap': {
        const s = Math.abs(osc(1.6));
        L([-0.8, -0.5, -0.1 - s * 0.2], [-1.3, 0, 0]); R([-0.8, 0.5, 0.1 + s * 0.2], [-1.3, 0, 0]);
        break;
      }
      case 'phone':
        R([-1.2, 0.45, -0.2], [-1.6, -0.3, 0], [0.2, 0, 0]);
        r[B.head * 3] += 0.08 * w;
        break;
      case 'throw': {
        const k = u < 0.45 ? u / 0.45 : 1 - (u - 0.45) / 0.55;
        const fwd = u > 0.45 ? smooth01((u - 0.45) / 0.2) : 0;
        R([-2.4 + fwd * 1.6, 0, -0.3 - k * 0.3], [-1.6 + fwd * 1.4, 0, 0]);
        r[B.chest * 3 + 1] += (k - fwd) * 0.35 * w;
        break;
      }
      case 'shrug':
        L([0.1, 0, 0.35], [-1.3, 0.6, 0]); R([0.1, 0, -0.35], [-1.3, -0.6, 0]);
        arms[18 + 2] += 0.15 * w; arms[21 + 2] -= 0.15 * w;
        break;
      case 'stretch':
        L([-2.9, 0, 0.25], [-0.2, 0, 0]); R([-2.9, 0, -0.25], [-0.2, 0, 0]);
        r[B.spine * 3] -= 0.12 * w;
        break;
      case 'rub_neck':
        R([-2.3, -0.4, -0.9], [-2.2, 0, 0]);
        r[B.head * 3] += 0.25 * w;
        break;
      case 'salute':
        R([-1.4, 0.5, -1.2], [-2.3, 0, 0], [0, 0, 0.4]);
        break;
      case 'treat':
        L([-1.0, -0.2, 0.1], [-0.9, 0, 0]); R([-1.0, 0.2, -0.1], [-0.9, 0, 0]);
        r[B.head * 3] += 0.5 * w; r[B.spine * 3] += 0.25 * w;
        break;
      case 'grab':
      case 'shove':
        L([-1.35, 0, 0.1], [-0.4, 0, 0]); R([-1.35, 0, -0.1], [-0.4, 0, 0]);
        r[B.spine * 3] += 0.2 * w;
        break;
      case 'lock':
        L([-0.9, -0.2, 0.05], [-1.0 - osc(1.2) * 0.15, 0, 0]); R([-0.9, 0.2, -0.05], [-1.0 + osc(1.2) * 0.15, 0, 0]);
        r[B.head * 3] += 0.35 * w;
        break;
      case 'megaphone':
        R([-1.3, 0.45, -0.25], [-1.9, -0.2, 0]);
        L([-0.6 - Math.max(0, osc(0.8)) * 0.6, 0, 0.35], [-0.5, 0, 0]);
        break;
      case 'calm_down':
        L([-0.9, 0, 0.3], [-0.3, 0, 0], [0.6 + osc(1) * 0.3, 0, 0]); R([-0.9, 0, -0.3], [-0.3, 0, 0], [0.6 + osc(1) * 0.3, 0, 0]);
        break;
    }
  }
}

function lerp3(r: Float32Array, b: number, x: number, y: number, z: number, w: number) {
  r[b * 3] += (x - r[b * 3]) * w; r[b * 3 + 1] += (y - r[b * 3 + 1]) * w; r[b * 3 + 2] += (z - r[b * 3 + 2]) * w;
}
function setv(r: Float32Array, b: number, src: Float32Array, o: number) { r[b * 3] = src[o]; r[b * 3 + 1] = src[o + 1]; r[b * 3 + 2] = src[o + 2]; }
function blend(arr: Float32Array, o: number, v: number[], w: number) {
  arr[o] += (v[0] - arr[o]) * w; arr[o + 1] += (v[1] - arr[o + 1]) * w; arr[o + 2] += (v[2] - arr[o + 2]) * w;
}

// левая рука зеркальна по осям Y/Z: в позах указываем «как для левой», правую пишем явно
export const _unused = THREE;
