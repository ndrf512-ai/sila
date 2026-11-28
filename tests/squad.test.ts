import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim';

function run(sim: Sim, sec: number, onStep?: () => void) {
  const end = sim.t + sec;
  while (sim.t < end) { sim.step(); onStep?.(); }
}

describe('ИИ отряда', () => {
  it('одна фраза → отряд сам распределяется, запирает калитки, держит проход', () => {
    const sim = new Sim(11);
    const log: string[] = [];
    sim.comms.on((m) => log.push(`${m.from.id}: ${m.text}`));
    run(sim, 9);
    const r = sim.issueOrder('Не дайте толпе пройти к зданию администрации.');
    expect(r.via).toBe('voice');
    run(sim, 70);
    // заместитель подтвердил и распределил группы
    expect(log.some((l) => l.startsWith('deputy:') && l.includes('Первая'))).toBe(true);
    // калитки заперты без отдельного приказа
    expect(sim.world.isLocked('lock_e')).toBe(true);
    expect(sim.world.isLocked('lock_w')).toBe(true);
    // на главном проходе цепь
    const onLine = sim.squad.members.filter((m) => m.post?.kind === 'line' && m.arrived);
    expect(onLine.length).toBeGreaterThanOrEqual(4);
    expect(onLine.every((m) => Math.abs(m.pos.z + 22.6) < 1.5 && Math.abs(m.pos.x) < 4.5)).toBe(true);
    // водитель остался у машины
    expect(sim.squad.byId.get('driver')!.post?.kind).toBe('driver');
  }, 60000);

  it('целая смена: объект удержан, эвакуация, без ложных тревог', () => {
    const sim = new Sim(5);
    const proposals: string[] = [];
    sim.comms.on((m) => { if (m.kind === 'proposal') proposals.push(m.text); });
    run(sim, 9);
    sim.issueOrder('Не дайте толпе пройти к зданию администрации. Если кто-то попытается прорваться — сообщите мне и действуйте по ситуации.');
    let evac = false;
    const t0 = performance.now();
    run(sim, 500, () => {
      const p = sim.squad.command.pendingProposal();
      if (p && sim.t - p.created > 5) sim.answerProposal(true);
      if (!evac && sim.director.emergencyAt > 0 && sim.t > sim.director.emergencyAt + 6) { evac = true; sim.issueOrder('Вторая группа — эвакуируйте жилой дом.'); }
    });
    const msPerStep = (performance.now() - t0) / (500 * 30);
    expect(msPerStep).toBeLessThan(3);
    expect(sim.crowd.residentsOut).toBeGreaterThan(10);
    expect(sim.stats.residentsTrapped).toBe(0);
    // до давления толпы не должно быть предложений снять людей с главного прохода
    expect(proposals.filter((p) => p.includes('снять') && p.includes('с главного прохода')).length).toBe(0);
    // отряд в разумном состоянии
    expect(sim.stats.squadInjuries).toBeLessThan(8);
  }, 120000);

  it('уточнение при неясном приказе', () => {
    const sim = new Sim(3);
    const log: string[] = [];
    sim.comms.on((m) => log.push(m.text));
    run(sim, 3);
    sim.issueOrder('ну это самое, туда давай');
    run(sim, 4);
    expect(log.some((l) => /уточн|не понял|не разобрал|правильно понял|Что делать/i.test(l))).toBe(true);
  }, 30000);
});
