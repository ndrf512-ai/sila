// Состав отряда «Гранит». Разные люди: опыт, выдержка, отношение к командиру, манера речи.

export type Role = 'commander' | 'deputy' | 'observer' | 'leader' | 'operator' | 'medic' | 'driver';
export type Unit = 'cmd' | 'g1' | 'g2' | 'spec' | 'ally';

export interface Personality {
  /** Опыт: качество оценки обстановки, скорость реакции. */
  experience: number;
  /** Дисциплина: держит ли позицию под давлением, выполняет ли буквально. */
  discipline: number;
  /** Инициатива: как часто сам предлагает и действует. */
  initiative: number;
  /** Стрессоустойчивость. */
  stress: number;
  /** Внимательность: шанс заметить. */
  attention: number;
  /** Сдержанность: 1 — никогда не сорвётся, 0 — горяч. */
  restraint: number;
  /** Отношение к командиру. */
  loyalty: number;
  /** Разговорчивость. */
  talk: number;
  /** Юмор. */
  humor: number;
  /** Выносливость. */
  endurance: number;
}

export interface Voice { pitch: number; rate: number; idx: number }

export interface Look {
  height: number;   // множитель роста
  build: number;    // комплекция 0..1
  skin: number;     // 0..1 светлый→смуглый
  hair: number;     // 0..1 цвет
  mustache: boolean;
  beard: boolean;
  /** Оттенок формы (лёгкая разница выцветания). */
  wear: number;
}

export interface MemberDef {
  id: string;
  surname: string;
  name: string;
  rank: string;
  rankShort: string;
  callsign: string;
  /** Как зовут в эфире коротко. */
  radioName: string;
  role: Role;
  unit: Unit;
  p: Personality;
  voice: Voice;
  look: Look;
  aliases: string[];
  bio: string;
  /** Обращение к командиру. */
  address: string;
  female?: boolean;
}

const P = (o: Partial<Personality>): Personality => ({
  experience: 0.5, discipline: 0.7, initiative: 0.5, stress: 0.6, attention: 0.55, restraint: 0.7,
  loyalty: 0.7, talk: 0.4, humor: 0.3, endurance: 0.6, ...o,
});
const L = (o: Partial<Look>): Look => ({ height: 1, build: 0.5, skin: 0.25, hair: 0.3, mustache: false, beard: false, wear: 0.3, ...o });

export const ROSTER: MemberDef[] = [
  {
    id: 'deputy', surname: 'Волков', name: 'Андрей', rank: 'старший лейтенант', rankShort: 'ст. лейтенант',
    callsign: 'Гранит-2', radioName: 'Гранит-2', role: 'deputy', unit: 'cmd',
    p: P({ experience: 0.85, discipline: 0.9, initiative: 0.72, stress: 0.85, attention: 0.7, restraint: 0.75, loyalty: 0.82, talk: 0.45, humor: 0.25, endurance: 0.7 }),
    voice: { pitch: 0.82, rate: 1.0, idx: 0 },
    look: L({ height: 1.03, build: 0.6, skin: 0.2, hair: 0.25, wear: 0.2 }),
    aliases: ['волков', 'гранит2', 'андре'], address: 'командир',
    bio: 'Заместитель. Двенадцать лет в отряде. Спокоен, немногословен, видит площадь целиком.',
  },
  {
    id: 'observer', surname: 'Лебедев', name: 'Илья', rank: 'сержант', rankShort: 'сержант',
    callsign: 'Гранит-3', radioName: 'Третий', role: 'observer', unit: 'cmd',
    p: P({ experience: 0.6, discipline: 0.75, initiative: 0.55, stress: 0.7, attention: 0.92, restraint: 0.85, loyalty: 0.7, talk: 0.35, endurance: 0.55 }),
    voice: { pitch: 1.05, rate: 1.08, idx: 1 },
    look: L({ height: 0.98, build: 0.35, skin: 0.15, hair: 0.65 }),
    aliases: ['лебедев', 'гранит3', 'третий', 'ильй', 'илья'], address: 'командир',
    bio: 'Наблюдатель. Бинокль, блокнот, память на лица. Замечает то, что остальные пропускают.',
  },
  {
    id: 'g1_lead', surname: 'Гордеев', name: 'Пётр', rank: 'старший сержант', rankShort: 'ст. сержант',
    callsign: 'Первый', radioName: 'Первый', role: 'leader', unit: 'g1',
    p: P({ experience: 0.8, discipline: 0.88, initiative: 0.6, stress: 0.82, attention: 0.62, restraint: 0.7, loyalty: 0.8, talk: 0.4, endurance: 0.8 }),
    voice: { pitch: 0.78, rate: 0.95, idx: 2 },
    look: L({ height: 1.06, build: 0.8, skin: 0.3, hair: 0.15, mustache: true }),
    aliases: ['гордеев', 'первый', 'петр', 'петя'], address: 'командир',
    bio: 'Старший первой группы. Строгий, громкий, держит людей в кулаке.',
  },
  {
    id: 'g1_kostin', surname: 'Костин', name: 'Роман', rank: 'младший сержант', rankShort: 'мл. сержант',
    callsign: 'Первый-2', radioName: 'Костин', role: 'operator', unit: 'g1',
    p: P({ experience: 0.55, discipline: 0.55, initiative: 0.65, stress: 0.6, attention: 0.5, restraint: 0.32, loyalty: 0.65, talk: 0.55, humor: 0.4, endurance: 0.75 }),
    voice: { pitch: 0.95, rate: 1.12, idx: 3 },
    look: L({ height: 1.04, build: 0.75, skin: 0.35, hair: 0.05 }),
    aliases: ['костин', 'роман', 'рома'], address: 'командир',
    bio: 'Резкий, смелый, вспыльчивый. Под давлением может сорваться.',
  },
  {
    id: 'g1_sidorenko', surname: 'Сидоренко', name: 'Артём', rank: 'рядовой', rankShort: 'рядовой',
    callsign: 'Первый-3', radioName: 'Сидоренко', role: 'operator', unit: 'g1',
    p: P({ experience: 0.18, discipline: 0.82, initiative: 0.35, stress: 0.38, attention: 0.6, restraint: 0.8, loyalty: 0.9, talk: 0.7, humor: 0.2, endurance: 0.55 }),
    voice: { pitch: 1.14, rate: 1.15, idx: 4 },
    look: L({ height: 0.97, build: 0.35, skin: 0.1, hair: 0.75 }),
    aliases: ['сидоренко', 'артем', 'тема'], address: 'товарищ капитан',
    bio: 'Первый год в отряде. Старательный, боится подвести. В толпе нервничает.',
  },
  {
    id: 'g1_bayramov', surname: 'Байрамов', name: 'Тимур', rank: 'ефрейтор', rankShort: 'ефрейтор',
    callsign: 'Первый-4', radioName: 'Байрамов', role: 'operator', unit: 'g1',
    p: P({ experience: 0.65, discipline: 0.72, initiative: 0.5, stress: 0.78, attention: 0.6, restraint: 0.78, loyalty: 0.72, talk: 0.6, humor: 0.85, endurance: 0.7 }),
    voice: { pitch: 0.9, rate: 1.02, idx: 5 },
    look: L({ height: 1.0, build: 0.6, skin: 0.6, hair: 0.05, beard: false, mustache: false }),
    aliases: ['байрамов', 'тимур'], address: 'командир',
    bio: 'Невозмутимый шутник. Снимает напряжение в группе.',
  },
  {
    id: 'g2_lead', surname: 'Ершов', name: 'Николай', rank: 'прапорщик', rankShort: 'прапорщик',
    callsign: 'Второй', radioName: 'Второй', role: 'leader', unit: 'g2',
    p: P({ experience: 0.92, discipline: 0.85, initiative: 0.45, stress: 0.9, attention: 0.65, restraint: 0.88, loyalty: 0.68, talk: 0.3, humor: 0.35, endurance: 0.6 }),
    voice: { pitch: 0.72, rate: 0.9, idx: 6 },
    look: L({ height: 1.0, build: 0.7, skin: 0.25, hair: 0.55, mustache: true, wear: 0.6 }),
    aliases: ['ершов', 'второй', 'никола', 'коля'], address: 'командир',
    bio: 'Старший второй группы, ветеран. Осторожный и надёжный, лишнего не делает.',
  },
  {
    id: 'g2_melnik', surname: 'Мельник', name: 'Олег', rank: 'сержант', rankShort: 'сержант',
    callsign: 'Второй-2', radioName: 'Мельник', role: 'operator', unit: 'g2',
    p: P({ experience: 0.62, discipline: 0.58, initiative: 0.55, stress: 0.72, attention: 0.55, restraint: 0.62, loyalty: 0.42, talk: 0.65, humor: 0.55, endurance: 0.65 }),
    voice: { pitch: 0.88, rate: 1.05, idx: 7 },
    look: L({ height: 1.02, build: 0.55, skin: 0.2, hair: 0.4, beard: true }),
    aliases: ['мельник', 'олег'], address: 'командир',
    bio: 'Циник. К новому командиру присматривается, но дело знает.',
  },
  {
    id: 'g2_zaytsev', surname: 'Зайцев', name: 'Денис', rank: 'рядовой', rankShort: 'рядовой',
    callsign: 'Второй-3', radioName: 'Зайцев', role: 'operator', unit: 'g2',
    p: P({ experience: 0.28, discipline: 0.75, initiative: 0.4, stress: 0.5, attention: 0.72, restraint: 0.82, loyalty: 0.78, talk: 0.45, endurance: 0.5 }),
    voice: { pitch: 1.1, rate: 1.1, idx: 8 },
    look: L({ height: 0.96, build: 0.3, skin: 0.12, hair: 0.85 }),
    aliases: ['зайцев', 'денис'], address: 'товарищ капитан',
    bio: 'Молодой, глазастый, но неуверенный.',
  },
  {
    id: 'g2_tarasov', surname: 'Тарасов', name: 'Глеб', rank: 'ефрейтор', rankShort: 'ефрейтор',
    callsign: 'Второй-4', radioName: 'Тарасов', role: 'operator', unit: 'g2',
    p: P({ experience: 0.55, discipline: 0.8, initiative: 0.3, stress: 0.8, attention: 0.45, restraint: 0.75, loyalty: 0.72, talk: 0.15, endurance: 0.95 }),
    voice: { pitch: 0.75, rate: 0.92, idx: 9 },
    look: L({ height: 1.09, build: 0.95, skin: 0.3, hair: 0.2 }),
    aliases: ['тарасов', 'глеб'], address: 'командир',
    bio: 'Молчаливый здоровяк. Устаёт последним.',
  },
  {
    id: 'medic', surname: 'Белова', name: 'Ирина', rank: 'старшина', rankShort: 'старшина',
    callsign: 'Гранит-5', radioName: 'Медик', role: 'medic', unit: 'spec', female: true,
    p: P({ experience: 0.8, discipline: 0.8, initiative: 0.62, stress: 0.84, attention: 0.68, restraint: 0.95, loyalty: 0.75, talk: 0.45, humor: 0.4, endurance: 0.6 }),
    voice: { pitch: 1.32, rate: 1.02, idx: 10 },
    look: L({ height: 0.93, build: 0.35, skin: 0.12, hair: 0.45 }),
    aliases: ['белова', 'ирин', 'медик', 'гранит5'], address: 'командир',
    bio: 'Медик отряда. Спокойная, точная, не терпит суеты.',
  },
  {
    id: 'driver', surname: 'Кравец', name: 'Степан', rank: 'сержант', rankShort: 'сержант',
    callsign: 'Гранит-6', radioName: 'Водитель', role: 'driver', unit: 'spec',
    p: P({ experience: 0.7, discipline: 0.6, initiative: 0.5, stress: 0.7, attention: 0.6, restraint: 0.8, loyalty: 0.75, talk: 0.8, humor: 0.8, endurance: 0.5 }),
    voice: { pitch: 0.86, rate: 1.0, idx: 11 },
    look: L({ height: 0.99, build: 0.7, skin: 0.28, hair: 0.5, mustache: true, wear: 0.7 }),
    aliases: ['кравец', 'степан', 'водитель', 'гранит6'], address: 'командир',
    bio: 'Водитель. Знает город, всегда при автобусе, болтлив.',
  },
];

/** Отделение «Кедр» — смежное подразделение, может прийти по запросу. */
export const ALLY_ROSTER: MemberDef[] = [
  { id: 'ally_lead', surname: 'Рябов', name: 'Сергей', rank: 'лейтенант', rankShort: 'лейтенант', callsign: 'Кедр', radioName: 'Кедр', role: 'leader', unit: 'ally', p: P({ experience: 0.7, discipline: 0.8 }), voice: { pitch: 0.92, rate: 1.0, idx: 12 }, look: L({ height: 1.02, build: 0.6 }), aliases: ['кедр', 'рябов'], address: 'Гранит-1', bio: '' },
  { id: 'ally_2', surname: 'Ким', name: 'Павел', rank: 'сержант', rankShort: 'сержант', callsign: 'Кедр-2', radioName: 'Кедр-2', role: 'operator', unit: 'ally', p: P({}), voice: { pitch: 1.0, rate: 1.0, idx: 13 }, look: L({ build: 0.5, skin: 0.4 }), aliases: [], address: 'Гранит-1', bio: '' },
  { id: 'ally_3', surname: 'Носов', name: 'Илья', rank: 'рядовой', rankShort: 'рядовой', callsign: 'Кедр-3', radioName: 'Кедр-3', role: 'operator', unit: 'ally', p: P({}), voice: { pitch: 1.05, rate: 1.0, idx: 14 }, look: L({ build: 0.45 }), aliases: [], address: 'Гранит-1', bio: '' },
  { id: 'ally_4', surname: 'Дьячков', name: 'Олег', rank: 'рядовой', rankShort: 'рядовой', callsign: 'Кедр-4', radioName: 'Кедр-4', role: 'operator', unit: 'ally', p: P({}), voice: { pitch: 0.9, rate: 1.0, idx: 15 }, look: L({ build: 0.7 }), aliases: [], address: 'Гранит-1', bio: '' },
];

export const HQ_VOICE: Voice = { pitch: 0.95, rate: 1.06, idx: 16 };
