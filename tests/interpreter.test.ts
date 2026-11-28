import { describe, expect, it } from 'vitest';
import { WorldMap } from '../src/sim/world/worldmap';
import { interpret, type InterpretCtx } from '../src/sim/command/interpreter';

const world = new WorldMap();
const ctx = (over: Partial<InterpretCtx> = {}): InterpretCtx => ({
  world, player: { pos: { x: 10, z: 10 }, yaw: 0 }, gaze: null, protectDefault: 'admin', incidentBuilding: 'res',
  pendingProposal: false, members: [{ id: 'deputy', aliases: ['волков', 'гранит2'] }, { id: 'g1_kostin', aliases: ['костин'] }], ...over,
});
const tasks = (o: ReturnType<typeof interpret>) => o.parts.flatMap((p) => p.tasks);

describe('интерпретатор приказов', () => {
  it('перекрыть улицу по взгляду + не пускать к зданию', () => {
    const o = interpret('Перекройте эту улицу и не пропускайте толпу к административному зданию.', ctx({ gaze: { x: 37, z: -10 } }), 1);
    const t = tasks(o)[0];
    expect(t.kind).toBe('block');
    expect(t.place).toMatchObject({ kind: 'zone', id: 'lit', how: 'gaze' });
    expect(t.protect).toMatchObject({ kind: 'place', id: 'admin' });
    expect(o.confidence).toBeGreaterThan(0.5);
  });
  it('оставаться здесь до стабилизации', () => {
    const t = tasks(interpret('Оставайтесь здесь, пока ситуация не стабилизируется.', ctx(), 1))[0];
    expect(t.kind).toBe('hold');
    expect(t.until).toEqual({ kind: 'stable' });
  });
  it('разделение: основная группа со мной, остальные — площадь', () => {
    const o = interpret('Разделитесь. Основная группа идёт со мной, остальные контролируют площадь.', ctx(), 1);
    expect(o.parts[0].to).toEqual({ kind: 'main' });
    expect(o.parts[0].tasks[0].kind).toBe('follow');
    expect(o.parts[1].to).toEqual({ kind: 'rest' });
    expect(o.parts[1].tasks[0]).toMatchObject({ kind: 'hold', place: { kind: 'zone', id: 'square' } });
  });
  it('не дать пройти к администрации', () => {
    const t = tasks(interpret('Не дайте толпе пройти к зданию администрации.', ctx(), 1))[0];
    expect(t.kind).toBe('deny');
    expect(t.protect).toMatchObject({ id: 'admin' });
  });
  it('наблюдение за переулками с условием', () => {
    const t = tasks(interpret('Следите за переулками. Если заметите организаторов — сообщите мне.', ctx(), 1))[0];
    expect(t.kind).toBe('observe');
    expect(t.place?.kind).toBe('multi');
    expect(t.triggers).toEqual([{ cond: 'organizers', acts: ['report'] }]);
  });
  it('держать вход: прорыв — доклад и действовать по ситуации', () => {
    const o = interpret('Держите вход. Если кто-то попытается прорваться — сообщите мне и действуйте по ситуации.', ctx(), 1);
    const t = tasks(o)[0];
    expect(t.kind).toBe('guard');
    expect(t.place).toMatchObject({ id: 'admin_entrance' });
    expect(t.triggers[0].cond).toBe('breach');
    expect(t.triggers[0].acts).toEqual(expect.arrayContaining(['report', 'discretion']));
  });
  it('задача: вывести людей из здания и восстановить порядок', () => {
    const ks = tasks(interpret('Наша задача — вывести людей из здания и восстановить порядок.', ctx(), 1)).map((t) => t.kind);
    expect(ks).toContain('evacuate');
  });
  it('держите район, я ухожу', () => {
    const o = interpret('Держите этот район. Я ухожу на соседнюю улицу.', ctx({ gaze: { x: 0, z: 0 } }), 1);
    expect(tasks(o)[0]).toMatchObject({ kind: 'hold', place: { id: 'square' } });
    expect(o.commanderLeaving).toBe(true);
  });
  it('оцепление вокруг площади', () => {
    expect(tasks(interpret('Организуйте оцепление вокруг площади.', ctx(), 1))[0]).toMatchObject({ kind: 'cordon', place: { id: 'square' } });
  });
  it('ответы, отмена, запрос обстановки', () => {
    expect(interpret('Да, выполняй', ctx({ pendingProposal: true }), 1).answer).toBe('yes');
    const no = interpret('Нет, держите позиции', ctx({ pendingProposal: true }), 1);
    expect(no.answer).toBe('no');
    expect(no.keep).toBe(true);
    expect(interpret('Отставить!', ctx(), 1).cancel).toBe(true);
    expect(interpret('Доложите обстановку', ctx(), 1).query).toBe('status');
  });
  it('адресаты и количество', () => {
    const o = interpret('Двое со мной, остальные держат проход', ctx(), 1);
    expect(o.parts[0]).toMatchObject({ to: { kind: 'count', n: 2 } });
    expect(o.parts[1].tasks[0]).toMatchObject({ kind: 'block', place: { id: 'g_main' } });
    const g = interpret('Вторая группа, закройте калитки', ctx(), 1);
    expect(g.parts[0].to).toEqual({ kind: 'group', id: 'g2' });
    expect(g.parts[0].tasks[0].kind).toBe('lock');
  });
  it('манера и опечатки', () => {
    const o = interpret('Задержите организаторов, но аккуратно, без силы', ctx(), 1);
    expect(tasks(o)[0].kind).toBe('detain');
    expect(o.posture).toBe('calm');
    expect(tasks(interpret('перекройте литейнию', ctx(), 1))[0]).toMatchObject({ kind: 'block', place: { id: 'lit' } });
  });
  it('до моего приказа — охрана, а не «ко мне»', () => {
    const t = tasks(interpret('Держите вход до моего приказа', ctx(), 1))[0];
    expect(t.kind).toBe('guard');
    expect(t.until).toEqual({ kind: 'order' });
  });
  it('справа/слева — относительно взгляда командира', () => {
    // командир на площади смотрит на север: справа Литейная
    const t = tasks(interpret('Перекройте улицу справа', ctx({ player: { pos: { x: 0, z: 0 }, yaw: 0 } }), 1))[0];
    expect(t.place).toMatchObject({ id: 'lit' });
    const t2 = tasks(interpret('Перекройте улицу справа', ctx({ player: { pos: { x: 0, z: 0 }, yaw: Math.PI } }), 1))[0];
    expect(t2.place).toMatchObject({ id: 'zav' });
  });
});
