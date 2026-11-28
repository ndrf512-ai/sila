// Речь отряда. Фразы собираются из ситуации и зависят от характера говорящего:
// опытный заместитель — коротко и по делу, молодой — по-уставному, циник — с подколкой.

import type { MemberDef } from './roster';
import type { Line, Objective, Post } from './planner';
import type { Order, TaskSpec, Trigger } from '../command/order';
import type { RuName } from '../world/layout';
import { Rng } from '../types';

const rng = new Rng(9177);
export const pick = <T>(a: readonly T[]): T => a[Math.floor(rng.next() * a.length)];
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function count(n: number): string {
  if (n <= 0) return 'никого';
  if (n < 5) return `${n} ${n === 1 ? 'человек' : 'человека'}`;
  if (n < 12) return `около ${n === 5 ? 'пяти' : n < 8 ? 'семи' : 'десяти'}`;
  if (n < 25) return 'человек двадцать';
  if (n < 40) return 'человек тридцать';
  if (n < 60) return 'около пятидесяти';
  if (n < 85) return 'человек семьдесят';
  if (n < 120) return 'под сотню';
  return 'больше сотни';
}

const UNIT_NAME: Record<string, string> = { g1: 'Первая', g2: 'Вторая', cmd: 'управление', spec: 'специалисты', ally: 'Кедр' };
export const unitName = (u: string) => UNIT_NAME[u] ?? u;

export function ack(def: MemberDef, formal: boolean): string {
  if (def.role === 'deputy') return pick(['Принял.', 'Понял, командир.', 'Есть.', 'Понял.']);
  if (def.p.discipline > 0.8 && def.p.experience < 0.4) return pick(['Есть!', 'Так точно!', 'Есть, товарищ капитан!']);
  if (def.p.loyalty < 0.5) return pick(['Понял.', 'Ну, понял.', 'Есть.']);
  if (def.role === 'leader') return pick([`${def.radioName} понял.`, `${def.radioName} принял.`, 'Принял, выполняем.']);
  return formal ? pick(['Есть.', 'Так точно.']) : pick(['Понял.', 'Есть.', 'Принял.']);
}

export function placeAcc(n: RuName) { return n.acc; }

function trigText(tr: Trigger): string {
  const c: Record<string, string> = {
    breach: 'при попытке прорыва', organizers: 'организаторов увидим', crowd_moves: 'толпа двинется',
    danger: 'станет опасно', flank: 'пойдут в обход', injury: 'будут пострадавшие', change: 'обстановка изменится',
  };
  const a = tr.acts.map((x) => ({ report: 'доложу', discretion: 'действуем по обстановке', detain: 'берём', fallback: 'отходим', hold: 'держим', reinforce: 'запрошу помощь' }[x])).join(' и ');
  const cond = c[tr.cond];
  if (tr.cond === 'breach') return `${cond} — ${a}`;
  return `${cond.startsWith('при') ? cond : 'если ' + cond} — ${a}`;
}

/** Как заместитель понял задачу (одной фразой). */
export function describeTask(t: TaskSpec, names: { place?: string; protect?: string; from?: string }): string {
  const P = names.place, Pr = names.protect;
  switch (t.kind) {
    case 'block': return Pr ? `перекрываем ${P ?? 'подходы'}, к ${dative(Pr)} никого не пускаем` : `перекрываем ${P ?? 'проход'}`;
    case 'deny': return `не пускаем толпу к ${dative(Pr ?? 'объекту')}${P ? `, заслоны — ${P}` : ''}`;
    case 'hold': return `держим ${P ?? 'район'}`;
    case 'guard': return `охраняем ${P ?? 'объект'}`;
    case 'cordon': return `оцепляем ${P ?? 'район'}`;
    case 'follow': return 'идём с вами';
    case 'move': return `выдвигаемся ${P ? 'на ' + P : ''}`.trim();
    case 'observe': return `наблюдаем за ${instr(P ?? 'направлением')}`;
    case 'detain': return t.target === 'suspect' ? 'берём подозреваемого' : 'берём организаторов';
    case 'evacuate': return `выводим людей${names.from ? ' из ' + names.from : ''}`;
    case 'disperse': return `вытесняем толпу${P ? ' с ' + gen(P) : ''}`;
    case 'patrol': return `патрулируем ${P ?? 'район'}`;
    case 'search': return `ищем${P ? ' — ' + P : ''}`;
    case 'standby': return P ? `сбор ${P}` : 'отходим в резерв';
    case 'lock': return `запираем ${P ?? 'калитки'}`;
    case 'reinforce': return 'запрашиваю подкрепление';
  }
}

// грубые падежные формы для типовых названий
function dative(s: string) {
  const m: Record<string, string> = {
    'Дом Администрации': 'Дому Администрации', 'главный вход': 'главному входу', 'жилой дом': 'жилому дому',
    'площадь': 'площади', 'памятник': 'памятнику', 'автобус': 'автобусу', 'объекту': 'объекту',
  };
  return m[s] ?? s;
}
function instr(s: string) {
  const m: Record<string, string> = {
    'переулки': 'переулками', 'улицы': 'улицами', 'боковые улицы': 'боковыми улицами', 'калитки': 'калитками', 'проходы': 'проходами',
    'Литейную': 'Литейной', 'Заводскую': 'Заводской', 'площадь': 'площадью', 'проспект': 'проспектом', 'Садовую': 'Садовой',
    'Восточный переулок': 'Восточным переулком', 'Западный переулок': 'Западным переулком', 'главный проход': 'главным проходом',
    'направлением': 'направлением', 'двор': 'двором', 'Восточный переулок и Западный переулок': 'обоими переулками',
    'Западный переулок и Восточный переулок': 'обоими переулками',
  };
  return m[s] ?? s;
}
function gen(s: string) {
  const m: Record<string, string> = { 'жилой дом': 'жилого дома', 'Дом Администрации': 'Дома Администрации', 'площадь': 'площади', 'подъезд': 'подъезда' };
  return m[s] ?? s;
}

/** Подтверждение приказа заместителем: что понял + как распределил. */
export function planAck(def: MemberDef, order: Order, understood: string[], assignments: string[], notes: string[], lowConf: boolean, viaRadio: boolean): string {
  const head = lowConf ? pick(['Понял так:', 'Если правильно понял —', 'Уточняю на ходу:']) : viaRadio ? pick(['Гранит-1, принял.', 'Принял.', 'Понял.']) : pick(['Понял, командир.', 'Есть.', 'Принял.']);
  const what = understood.length ? cap(understood.join('; ')) + '.' : '';
  const trig = order.parts.flatMap((p) => p.tasks.flatMap((t) => t.triggers)).concat(order.triggers);
  const trigS = trig.length ? ' ' + cap(uniq(trig.map(trigText)).join('; ')) + '.' : '';
  const who = assignments.length ? ' ' + assignments.join(', ') + '.' : '';
  const n = notes.length ? ' ' + notes.join(' ') : '';
  const away = order.commanderLeaving ? ' ' + pick(['Работаем без вас, доклад по рации.', 'Связь по рации, держим.']) : '';
  return `${head} ${what}${trigS}${who}${n}${away}`.replace(/\s+/g, ' ').trim();
}

const uniq = <T>(a: T[]) => [...new Set(a)];

export function assignmentPhrase(unit: string, what: string) { return `${unitName(unit)} — ${what}`; }

export function lineShort(l: Line): string { return l.name.acc; }

export function sightingNew(def: MemberDef, est: number, where: string, heading: string | null): string {
  const c = count(est);
  const to = heading ? `, идут ${heading}` : '';
  if (def.role === 'observer') return pick([`Вижу группу ${where}, ${c}${to}.`, `${cap(where)} — ${c}${to}.`]);
  return pick([`${cap(where)} люди, ${c}${to}.`, `Движение ${where}, ${c}${to}.`]);
}

export function sightingHeading(def: MemberDef, est: number, heading: string, flank: boolean): string {
  if (!flank) return pick([`Толпа пошла ${heading}, ${count(est)}.`, `Внимание: ${count(est)} двинулись ${heading}.`, `Двинулись ${heading}! ${cap(count(est))}.`]);
  return pick([
    `Часть толпы уходит ${heading}, ${count(est)}.`,
    `Внимание: ${count(est)} пошли ${heading}. Похоже, в обход.`,
    `Группа ${count(est)} отделилась, идут ${heading}.`,
  ]);
}

export function sightingGrow(est: number): string {
  return pick([`Народу прибавилось, уже ${count(est)}.`, `Толпа растёт — ${count(est)}.`]);
}

export function orgSpotted(where: string): string {
  return pick([
    `Вижу организатора: мегафон, яркий шарф, ${where}.`,
    `Есть организатор — с мегафоном, ${where}. Заводит людей.`,
    `Опознал заводилу: ${where}, с мегафоном.`,
  ]);
}

export function breachReport(where: string, n: number): string {
  return n > 3 ? pick([`Прорыв ${where}! Человек ${n}.`, `${cap(where)} прорвались! ${n} человек.`]) : pick([`${cap(where)} проскочили ${n === 1 ? 'один' : n === 2 ? 'двое' : 'трое'}.`, `Просочились ${where}, ${n}.`]);
}

export function throwReport(): string {
  return pick(['По нам бросают — бутылки, камни. Держим.', 'Летит всякое. Пострадавших нет.', 'Бросают в цепь. Щиты держат.']);
}

export function fatigueSwap(aAcc: string, b: string, bAcc: string): string {
  return pick([`Меняю ${aAcc} на ${bAcc} — выдохся.`, `${cap(b)} подменяет ${aAcc}, тот на пределе.`]);
}

export const STATUS_EMPTY = ['Обстановка спокойная, отряд в готовности.', 'Тихо. Стоим, ждём указаний.'];

// ------------------------------------------------------------------ бытовые разговоры

export type ChatTopic = 'wait' | 'calm' | 'tense' | 'after' | 'tired' | 'cold' | 'commander';

export const CHATTER: Record<ChatTopic, { a: string; b: string[] }[]> = {
  wait: [
    { a: 'Говорят, народу будет много.', b: ['Говорят, говорят… Посмотрим.', 'Лишь бы не до ночи.', 'Нам-то что. Постоим.'] },
    { a: 'У кого запасной аккумулятор к рации?', b: ['В автобусе, в синей сумке.', 'У Кравца спроси.', 'Опять свой не зарядил?'] },
    { a: 'Опять на площадь. Третий раз за месяц.', b: ['Работа такая.', 'Привыкай.', 'Зато не в казарме.'] },
    { a: 'Ремень на щите разболтался.', b: ['Подтяни, пока тихо.', 'Дай гляну.', 'Сам виноват, проверять надо.'] },
    { a: 'Есть что пожевать?', b: ['Сухпай в машине.', 'После смены.', 'Держи, сухарь.'] },
    { a: 'Холодает к вечеру.', b: ['Ничего, разогреемся скоро.', 'Под бронёй не замёрзнешь.', 'Терпи.'] },
  ],
  calm: [
    { a: 'Тихо пока.', b: ['Не накаркай.', 'Пусть так и будет.', 'Пока.'] },
    { a: 'Видишь того, с мегафоном?', b: ['Вижу. Заводила.', 'Давно его заметил.', 'Пусть орёт, лишь бы не лез.'] },
    { a: 'Долго ещё стоять?', b: ['Сколько скажут.', 'Пока не разойдутся.', 'Командир знает.'] },
  ],
  tense: [
    { a: 'Плотнее, плотнее!', b: ['Держу!', 'Стою.', 'Не дави, ровнее.'] },
    { a: 'Щит выше!', b: ['Понял!', 'Держу.', 'Есть!'] },
    { a: 'Не отвечать, не провоцировать.', b: ['Понял.', 'Знаю.', 'Стою.'] },
  ],
  after: [
    { a: 'Ну, вроде отбились.', b: ['Рано радуешься.', 'Пока да.', 'Нормально сработали.'] },
    { a: 'Видал, как они полезли?', b: ['Видал. Хорошо, калитку заперли.', 'Ещё бы чуть — и прошли.', 'Видал.'] },
  ],
  tired: [
    { a: 'Руки отваливаются.', b: ['Терпи, скоро сменят.', 'У всех отваливаются.', 'Опусти щит, пока тихо.'] },
    { a: 'Ноги гудят.', b: ['Переминайся, легче будет.', 'Ещё немного.', 'Не ной.'] },
  ],
  cold: [
    { a: 'Ветер какой.', b: ['Осень.', 'Да уж.', 'Лишь бы без дождя.'] },
  ],
  commander: [
    { a: 'Новый командир вроде толковый.', b: ['Посмотрим, как дальше.', 'Пока да.', 'Не каркай.'] },
    { a: 'Командир идёт.', b: ['Подтянись.', 'Вижу.', 'Тихо.'] },
  ],
};

export function greet(def: MemberDef): string {
  if (def.p.discipline > 0.8 && def.p.experience < 0.4) return pick(['Товарищ капитан!', 'Здравия желаю!']);
  if (def.p.loyalty < 0.5) return pick(['Командир.', '…']);
  return pick(['Командир.', 'Товарищ капитан.', 'Командир, всё в норме.']);
}

export function describePost(p: Post, obj: Objective | null): string {
  switch (p.kind) {
    case 'line': return 'в цепи';
    case 'watch': return 'наблюдает';
    case 'reserve': return 'в резерве';
    case 'escort': return 'с командиром';
    case 'command': return 'управляет';
    case 'medic': return 'на точке медпомощи';
    case 'driver': return 'у автобуса';
    default: return obj ? obj.name.nom : '';
  }
}
