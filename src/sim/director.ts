// Сценарий смены: штаб ставит задачи, город живёт, обстановка меняется.
// Директор управляет только миром (толпа, ЧС, штаб). Отряд не заскриптован —
// он реагирует своей логикой на то, что происходит.

import { EXITS } from './world/layout';
import { HQ_VOICE } from './squad/roster';
import type { Speaker } from './comms';
import type { Sim } from './sim';

export type Phase = 'start' | 'brief' | 'gathering' | 'rally' | 'pressure' | 'emergency' | 'calming' | 'end' | 'debrief';

export const HQ: Speaker = { id: 'hq', label: 'Центральная', voice: HQ_VOICE };

interface Beat { at: number; done?: boolean; when?: (s: Sim) => boolean; run: (s: Sim) => void }

export class Director {
  phase: Phase = 'start';
  private beats: Beat[] = [];
  private nextPasser = 2;
  reinforcementGranted = false;
  emergencyAt = -1;
  fireDeadline = -1;
  endAt = -1;
  objectiveText = 'Прибыть на площадь Единства. Ждать указаний Центральной.';
  private firstGather = false;
  ended = false;

  constructor(private sim: Sim) {
    const hq = (text: string, prio = 3) => sim.comms.radio(HQ, text, sim.t, { kind: 'hq', prio, ttl: 60 });
    this.beats = [
      { at: 5, run: () => {
        this.phase = 'brief';
        hq('Гранит-1, Центральной. На площади Единства собирается несанкционированный митинг, ожидаем до сотни человек. Задача — не допустить прохода к Дому Администрации. Силу — только при прямой угрозе. Как поняли?');
        this.objectiveText = 'Не допустить прохода толпы к Дому Администрации. Силу — только при прямой угрозе.';
        sim.mission.protect = 'admin';
      } },
      { at: 19, run: () => {
        const dep = sim.squad.byId.get('deputy')!;
        if (sim.stats.orders === 0) sim.squad.command.tell(dep, 'Командир, отряд построен, люди готовы. Ждём ваших указаний.', 'report');
      } },
      { at: 26, run: () => {
        this.phase = 'gathering';
        sim.crowd.spawnGroup(sim, { from: EXITS.find((e) => e.id === 'x_sad')!.pos, n: 34, rally: { x: -3, z: -7 }, goal: { x: 0, z: -34.5 }, agit: 0.32, rallyDur: 95, organizers: 2, spread: 4 });
      } },
      { at: 48, run: () => {
        sim.crowd.spawnGroup(sim, { from: EXITS.find((e) => e.id === 'x_walley')!.pos, n: 26, rally: { x: 7, z: -5 }, goal: { x: 0, z: -34.5 }, agit: 0.36, rallyDur: 75, organizers: 1, spread: 3.5 });
      } },
      { at: 80, run: () => {
        sim.crowd.spawnGroup(sim, { from: EXITS.find((e) => e.id === 'x_ave_w')!.pos, n: 20, rally: { x: 1, z: 3 }, goal: { x: 0, z: -34.5 }, agit: 0.3, rallyDur: 60, organizers: 0, spread: 3 });
      } },
      { at: 0, when: (s) => s.crowd.groups.some((g) => g.mode === 'rally') && !this.firstGather, run: () => {
        this.firstGather = true;
        this.phase = 'rally';
        hq('Гранит-1, Центральная: по камерам на площади уже человек шестьдесят, подходят ещё. К администрации не допускать. Доклад по обстановке — каждые десять минут.', 2);
      } },
      { at: 0, when: (s) => s.crowd.groups.some((g) => g.mode === 'march' || g.mode === 'press'), run: () => {
        this.phase = 'pressure';
      } },
      // ЧС: задымление в жилом доме
      { at: 0, when: (s) => s.t > 300 || (this.phase === 'pressure' && s.crowd.groups.some((g) => g.mode === 'press' && s.t - g.modeT > 55)), run: () => {
        if (this.emergencyAt > 0) return;
        this.emergencyAt = sim.t;
        this.phase = 'emergency';
        sim.mission.incident = 'res';
        sim.crowd.residentsInside = 14;
        this.fireDeadline = sim.t + 260;
        sim.emit('smoke', { x: -9, z: 44 });
        sim.emit('alarm', { x: -9, z: 40 });
        hq('Гранит-1, Центральной! Проспект Труда, дом двенадцать — задымление в подъезде, в квартирах люди. Пожарные задерживаются, проспект перекрыт. Обеспечьте эвакуацию жильцов.', 4);
        this.objectiveText = 'Не допустить прохода к Дому Администрации. Эвакуировать жильцов дома №12 на проспекте Труда.';
      } },
      { at: 0, when: () => this.fireDeadline > 0 && sim.t > this.fireDeadline - 120 && sim.crowd.residentsInside > 8 && !sim.crowd.evacOpen, run: () => {
        hq('Гранит-1, что с эвакуацией на Труда, двенадцать? Люди звонят, задыхаются.', 4);
      } },
      { at: 0, when: () => this.fireDeadline > 0 && sim.t > this.fireDeadline, run: () => {
        const left = sim.crowd.residentsInside;
        sim.stats.residentsTrapped = left;
        sim.crowd.residentsInside = 0;
        sim.emit('siren', { x: -60, z: 33 });
        hq(left > 0 ? `Пожарные на месте, Труда, двенадцать. Из подъезда выносят ${left} человек — надышались.` : 'Пожарные на месте, Труда, двенадцать. Спасибо за эвакуацию, Гранит.', 2);
        this.objectiveText = 'Не допустить прохода к Дому Администрации. Восстановить порядок на площади.';
      } },
      // успокоение и конец
      { at: 0, when: (s) => s.t > 200 && s.crowd.groups.every((g) => g.mode === 'disperse' || g.mode === 'leave' || g.active().length < 6), run: () => {
        this.phase = 'calming';
        hq('Гранит-1, Центральная: по камерам площадь пустеет. Работайте до полного расхода.', 1);
      } },
      { at: 0, when: (s) => (this.phase === 'calming' && s.crowd.civs.filter((c) => c.state === 'crowd').length < 4) || s.t > 960, run: () => {
        this.phase = 'end';
        this.endAt = sim.t;
        hq('Гранит-1, обстановка нормализовалась. Отряду — сбор у машины, доклад по итогам.', 2);
        this.objectiveText = 'Сбор отряда у автобуса.';
      } },
      { at: 0, when: (s) => this.phase === 'end' && (s.t - this.endAt > 75 || Math.hypot(s.player.pos.x - 60, s.player.pos.z - 35) < 9), run: () => {
        this.phase = 'debrief';
        this.ended = true;
        sim.emit('debrief', { x: 0, z: 0 });
      } },
    ];
  }

  requestReinforcement() {
    const sim = this.sim;
    const dep = sim.squad.byId.get('deputy')!;
    sim.comms.radio(dep.speaker, 'Центральная, Гранит-2: прошу подкрепление к Дому Администрации, людей не хватает.', sim.t, { kind: 'internal', prio: 2 });
    if (this.reinforcementGranted) return;
    this.reinforcementGranted = true;
    sim.later(6, () => {
      sim.comms.radio(HQ, 'Гранит-2, Центральная: направляю «Кедр», четыре человека, подойдут с проспекта через полторы минуты.', sim.t, { kind: 'hq', prio: 3 });
      sim.squad.scheduleAllies({ x: -66, z: 33 }, 80);
    });
  }

  update() {
    const s = this.sim;
    for (const b of this.beats) {
      if (b.done) continue;
      if (s.t < b.at) continue;
      if (b.when && !b.when(s)) continue;
      b.done = true;
      b.run(s);
    }
    // прохожие — город живёт; когда на площади беспорядки, людей меньше
    if (s.t >= this.nextPasser) {
      const tense = s.crowd.groups.some((g) => g.agit > 0.5);
      this.nextPasser = s.t + (tense ? 22 : 9) + Math.random() * 8;
      if (s.crowd.civs.filter((c) => c.role === 'passerby' || c.role === 'onlooker').length < 14) s.crowd.spawnPasserby(s);
    }
  }
}
