// Район «Площадь Единства» — семантическое описание мира.
// Координаты в метрах: X — на восток, Z — на юг (север = -Z). Всё, что знает ИИ о городе,
// берётся отсюда: здания, ограды, зоны, проходы, точки обзора, выходы.

import type { Rect, Vec2 } from '../types';

export const MAP = { x0: -100, x1: 100, z0: -90, z1: 100 };

export type BuildingKind = 'admin' | 'residential' | 'office' | 'ministry' | 'shops';

export interface BuildingDef {
  id: string;
  rect: Rect;
  height: number;
  kind: BuildingKind;
  floors: number;
  /** Сторона главного фасада, для витрин/входов. */
  front: 'n' | 's' | 'e' | 'w';
  shopFront?: boolean;
}

export const BUILDINGS: BuildingDef[] = [
  { id: 'admin', rect: { x0: -26, z0: -80, x1: 26, z1: -34 }, height: 24, floors: 6, kind: 'admin', front: 's' },
  { id: 'nw', rect: { x0: -100, z0: -90, x1: -42, z1: -22 }, height: 19, floors: 6, kind: 'office', front: 'e' },
  { id: 'ne', rect: { x0: 42, z0: -90, x1: 100, z1: -22 }, height: 22, floors: 7, kind: 'ministry', front: 'w' },
  { id: 'w2', rect: { x0: -100, z0: -14, x1: -42, z1: 26 }, height: 16, floors: 5, kind: 'shops', front: 'e', shopFront: true },
  { id: 'e2', rect: { x0: 42, z0: -14, x1: 100, z1: 26 }, height: 15, floors: 5, kind: 'shops', front: 'w', shopFront: true },
  { id: 'res', rect: { x0: -30, z0: 40, x1: 12, z1: 64 }, height: 21, floors: 7, kind: 'residential', front: 'n', shopFront: true },
  { id: 'sw', rect: { x0: -100, z0: 40, x1: -42, z1: 100 }, height: 14, floors: 5, kind: 'residential', front: 'n' },
  { id: 'se', rect: { x0: 20, z0: 40, x1: 100, z1: 100 }, height: 17, floors: 6, kind: 'residential', front: 'n', shopFront: true },
];

export type LowKind = 'fence' | 'garden' | 'monument' | 'kiosk' | 'car' | 'bus' | 'barrier' | 'wall' | 'busstop';

export interface LowObstacle { id: string; rect: Rect; kind: LowKind; height: number; blocksSight: boolean; yaw?: number }

const fence = (id: string, x0: number, z0: number, x1: number, z1: number): LowObstacle =>
  ({ id, rect: { x0, z0, x1, z1 }, kind: 'fence', height: 1.6, blocksSight: false });

export const LOW_OBSTACLES: LowObstacle[] = [
  // Ограда перед Домом Администрации с главным проходом x∈[-4,4]
  fence('fence_n_w', -32, -22.2, -4, -21.8),
  fence('fence_n_e', 4, -22.2, 32, -21.8),
  // Боковые ограды двора с калитками z∈[-29.5,-26.5]
  fence('fence_e_n', 31.8, -34, 32.2, -29.5),
  fence('fence_e_s', 31.8, -26.5, 32.2, -22),
  fence('fence_w_n', -32.2, -34, -31.8, -29.5),
  fence('fence_w_s', -32.2, -26.5, -31.8, -22),
  // Сады по бокам здания и задняя стена
  { id: 'garden_e', rect: { x0: 26, z0: -80, x1: 32, z1: -34 }, kind: 'garden', height: 1.2, blocksSight: false },
  { id: 'garden_w', rect: { x0: -32, z0: -80, x1: -26, z1: -34 }, kind: 'garden', height: 1.2, blocksSight: false },
  { id: 'wall_back', rect: { x0: -32, z0: -90, x1: 32, z1: -80 }, kind: 'wall', height: 2.5, blocksSight: true },
  // Памятник в центре площади
  { id: 'monument', rect: { x0: -3.5, z0: -5.5, x1: 3.5, z1: 1.5 }, kind: 'monument', height: 9, blocksSight: true },
  // Киоски и остановка на проспекте
  { id: 'kiosk1', rect: { x0: -60, z0: 36.5, x1: -57, z1: 39 }, kind: 'kiosk', height: 2.6, blocksSight: true },
  { id: 'kiosk2', rect: { x0: 24, z0: 36.5, x1: 27, z1: 39 }, kind: 'kiosk', height: 2.6, blocksSight: true },
  { id: 'busstop', rect: { x0: -27, z0: 37.6, x1: -19, z1: 39.4 }, kind: 'busstop', height: 2.6, blocksSight: false },
  // Припаркованные машины
  { id: 'car1', rect: { x0: 39.2, z0: -62, x1: 41.2, z1: -57.5 }, kind: 'car', height: 1.5, blocksSight: false },
  { id: 'car2', rect: { x0: 39.2, z0: -48, x1: 41.2, z1: -43.5 }, kind: 'car', height: 1.5, blocksSight: false },
  { id: 'car3', rect: { x0: 39.2, z0: 2, x1: 41.2, z1: 6.5 }, kind: 'car', height: 1.5, blocksSight: false },
  { id: 'car4', rect: { x0: -41.2, z0: -56, x1: -39.2, z1: -51.5 }, kind: 'car', height: 1.5, blocksSight: false },
  { id: 'car5', rect: { x0: -41.2, z0: 10, x1: -39.2, z1: 14.5 }, kind: 'car', height: 1.5, blocksSight: false },
  { id: 'car6', rect: { x0: -74, z0: 37.6, x1: -69.5, z1: 39.6 }, kind: 'car', height: 1.5, blocksSight: false },
  { id: 'car7', rect: { x0: 36, z0: 37.6, x1: 40.5, z1: 39.6 }, kind: 'car', height: 1.5, blocksSight: false },
  // Транспорт отряда на проспекте
  { id: 'bus', rect: { x0: 56, z0: 31.2, x1: 67.5, z1: 34 }, kind: 'bus', height: 3.1, blocksSight: true },
  { id: 'patrolcar', rect: { x0: 71, z0: 31.4, x1: 75.6, z1: 33.4 }, kind: 'car', height: 1.6, blocksSight: false },
];

/** Калитки, которые можно запереть. */
export interface LockableGate { id: string; rect: Rect; gateId: string }
export const LOCKABLE: LockableGate[] = [
  { id: 'lock_e', rect: { x0: 31.8, z0: -29.5, x1: 32.2, z1: -26.5 }, gateId: 'g_east' },
  { id: 'lock_w', rect: { x0: -32.2, z0: -29.5, x1: -31.8, z1: -26.5 }, gateId: 'g_west' },
];

// ---------------------------------------------------------------- Семантика

export type ZoneType = 'square' | 'forecourt' | 'street' | 'alley' | 'avenue' | 'yard';

export interface RuName { nom: string; acc: string; loc: string; gen: string }

export interface ZoneDef {
  id: string;
  type: ZoneType;
  rects: Rect[];
  name: RuName;
  /** Префиксы слов, которыми игрок может назвать место. */
  aliases: string[];
  /** Чем выше — тем приоритетнее при пересечении зон. */
  prio: number;
  /** Ось улицы для поперечных сечений. */
  axis?: 'x' | 'z';
  side?: 'east' | 'west' | 'north' | 'south' | 'center';
}

export const ZONES: ZoneDef[] = [
  {
    id: 'square', type: 'square', prio: 5, side: 'center',
    rects: [{ x0: -32, z0: -22, x1: 32, z1: 26 }],
    name: { nom: 'площадь Единства', acc: 'площадь', loc: 'на площади', gen: 'площади' },
    aliases: ['площад', 'единств', 'центр'],
  },
  {
    id: 'forecourt', type: 'forecourt', prio: 6, side: 'north',
    rects: [{ x0: -32, z0: -34, x1: 32, z1: -22 }],
    name: { nom: 'двор администрации', acc: 'двор администрации', loc: 'во дворе администрации', gen: 'двора администрации' },
    aliases: ['двор админ', 'площадк'],
  },
  {
    id: 'lit', type: 'street', prio: 4, axis: 'z', side: 'east',
    rects: [{ x0: 32, z0: -90, x1: 42, z1: 40 }],
    name: { nom: 'Литейная', acc: 'Литейную', loc: 'на Литейной', gen: 'Литейной' },
    aliases: ['литейн', 'восточн улиц'],
  },
  {
    id: 'zav', type: 'street', prio: 4, axis: 'z', side: 'west',
    rects: [{ x0: -42, z0: -90, x1: -32, z1: 40 }],
    name: { nom: 'Заводская', acc: 'Заводскую', loc: 'на Заводской', gen: 'Заводской' },
    aliases: ['заводск', 'западн улиц'],
  },
  {
    id: 'ave', type: 'avenue', prio: 3, axis: 'x', side: 'south',
    rects: [{ x0: -100, z0: 26, x1: 100, z1: 40 }],
    name: { nom: 'проспект Труда', acc: 'проспект', loc: 'на проспекте', gen: 'проспекта' },
    aliases: ['проспект', 'труд', 'главн улиц', 'трасс'],
  },
  {
    id: 'ealley', type: 'alley', prio: 4, axis: 'x', side: 'east',
    rects: [{ x0: 42, z0: -22, x1: 100, z1: -14 }],
    name: { nom: 'Восточный переулок', acc: 'Восточный переулок', loc: 'в Восточном переулке', gen: 'Восточного переулка' },
    aliases: ['восточн переул'],
  },
  {
    id: 'walley', type: 'alley', prio: 4, axis: 'x', side: 'west',
    rects: [{ x0: -100, z0: -22, x1: -42, z1: -14 }],
    name: { nom: 'Западный переулок', acc: 'Западный переулок', loc: 'в Западном переулке', gen: 'Западного переулка' },
    aliases: ['западн переул'],
  },
  {
    id: 'sad', type: 'street', prio: 4, axis: 'z', side: 'south',
    rects: [{ x0: -42, z0: 40, x1: -30, z1: 100 }],
    name: { nom: 'Садовая', acc: 'Садовую', loc: 'на Садовой', gen: 'Садовой' },
    aliases: ['садов', 'южн улиц'],
  },
  {
    id: 'yard', type: 'yard', prio: 2, side: 'south',
    rects: [{ x0: -30, z0: 64, x1: 20, z1: 100 }, { x0: 12, z0: 40, x1: 20, z1: 64 }],
    name: { nom: 'двор жилого дома', acc: 'двор', loc: 'во дворе', gen: 'двора' },
    aliases: ['жил двор', 'двор жил', 'задн двор'],
  },
];

export type PlaceKind = 'building' | 'entrance' | 'monument' | 'vehicle' | 'gate';

export interface PlaceDef {
  id: string;
  kind: PlaceKind;
  pos: Vec2;
  /** Куда «смотрит» вход/объект (наружу). */
  facing?: Vec2;
  name: RuName;
  aliases: string[];
  buildingId?: string;
  zoneId?: string;
}

export const PLACES: PlaceDef[] = [
  {
    id: 'admin', kind: 'building', pos: { x: 0, z: -57 }, buildingId: 'admin', zoneId: 'forecourt',
    name: { nom: 'Дом Администрации', acc: 'Дом Администрации', loc: 'у Дома Администрации', gen: 'Дома Администрации' },
    aliases: ['администрац', 'административн', 'админ', 'мэри', 'управ', 'дом администрац', 'правительств', 'здани администрац'],
  },
  {
    id: 'admin_entrance', kind: 'entrance', pos: { x: 0, z: -34.6 }, facing: { x: 0, z: 1 }, buildingId: 'admin', zoneId: 'forecourt',
    name: { nom: 'главный вход', acc: 'главный вход', loc: 'у главного входа', gen: 'главного входа' },
    aliases: ['главн вход', 'парадн вход'],
  },
  {
    id: 'res', kind: 'building', pos: { x: -9, z: 52 }, buildingId: 'res', zoneId: 'ave',
    name: { nom: 'жилой дом №12', acc: 'жилой дом', loc: 'у жилого дома', gen: 'жилого дома' },
    aliases: ['жил', 'двенадцат', '12', 'многоэтаж'],
  },
  {
    id: 'res_entrance', kind: 'entrance', pos: { x: -9, z: 39.4 }, facing: { x: 0, z: -1 }, buildingId: 'res', zoneId: 'ave',
    name: { nom: 'подъезд', acc: 'подъезд', loc: 'у подъезда', gen: 'подъезда' },
    aliases: [],
  },
  {
    id: 'monument', kind: 'monument', pos: { x: 0, z: -2 }, zoneId: 'square',
    name: { nom: 'памятник', acc: 'памятник', loc: 'у памятника', gen: 'памятника' },
    aliases: ['памятник', 'монумент', 'стату', 'постамент'],
  },
  {
    id: 'bus', kind: 'vehicle', pos: { x: 61.5, z: 35.4 }, zoneId: 'ave',
    name: { nom: 'автобус', acc: 'автобус', loc: 'у автобуса', gen: 'автобуса' },
    aliases: ['автобус', 'машин', 'транспорт', 'базу'],
  },
];

/** Узкие места: здесь можно поставить цепь. Для перекрытия улиц сечения строятся динамически. */
export interface GateDef {
  id: string;
  a: Vec2;
  b: Vec2;
  /** Зоны по обе стороны. */
  zones: [string, string];
  name: RuName;
  aliases: string[];
  lockable?: string;
}

export const GATES: GateDef[] = [
  {
    id: 'g_main', a: { x: -4, z: -22 }, b: { x: 4, z: -22 }, zones: ['square', 'forecourt'],
    name: { nom: 'главный проход', acc: 'главный проход', loc: 'на главном проходе', gen: 'главного прохода' },
    aliases: ['главн проход', 'центральн проход', 'главн ворот'],
  },
  {
    id: 'g_east', a: { x: 32, z: -29.5 }, b: { x: 32, z: -26.5 }, zones: ['lit', 'forecourt'], lockable: 'lock_e',
    name: { nom: 'восточная калитка', acc: 'восточную калитку', loc: 'у восточной калитки', gen: 'восточной калитки' },
    aliases: ['восточн калитк'],
  },
  {
    id: 'g_west', a: { x: -32, z: -29.5 }, b: { x: -32, z: -26.5 }, zones: ['zav', 'forecourt'], lockable: 'lock_w',
    name: { nom: 'западная калитка', acc: 'западную калитку', loc: 'у западной калитки', gen: 'западной калитки' },
    aliases: ['западн калитк'],
  },
  {
    id: 'g_ealley', a: { x: 42, z: -22 }, b: { x: 42, z: -14 }, zones: ['lit', 'ealley'],
    name: { nom: 'выход в Восточный переулок', acc: 'выход в Восточный переулок', loc: 'у Восточного переулка', gen: 'Восточного переулка' },
    aliases: [],
  },
  {
    id: 'g_walley', a: { x: -42, z: -22 }, b: { x: -42, z: -14 }, zones: ['zav', 'walley'],
    name: { nom: 'выход в Западный переулок', acc: 'выход в Западный переулок', loc: 'у Западного переулка', gen: 'Западного переулка' },
    aliases: [],
  },
  {
    id: 'g_sad', a: { x: -42, z: 40 }, b: { x: -30, z: 40 }, zones: ['ave', 'sad'],
    name: { nom: 'выход на Садовую', acc: 'выход на Садовую', loc: 'у Садовой', gen: 'Садовой' },
    aliases: [],
  },
  {
    id: 'g_yard', a: { x: 12, z: 40 }, b: { x: 20, z: 40 }, zones: ['ave', 'yard'],
    name: { nom: 'проезд во двор', acc: 'проезд во двор', loc: 'у проезда во двор', gen: 'проезда во двор' },
    aliases: [],
  },
  {
    id: 'g_lit_n', a: { x: 32, z: -34 }, b: { x: 42, z: -34 }, zones: ['lit', 'lit'],
    name: { nom: 'Литейная за калиткой', acc: 'Литейную севернее калитки', loc: 'на Литейной севернее калитки', gen: 'Литейной' },
    aliases: [],
  },
  {
    id: 'g_lit_s', a: { x: 32, z: -21 }, b: { x: 42, z: -21 }, zones: ['lit', 'lit'],
    name: { nom: 'Литейная у площади', acc: 'Литейную у площади', loc: 'на Литейной у площади', gen: 'Литейной' },
    aliases: [],
  },
  {
    id: 'g_zav_n', a: { x: -42, z: -34 }, b: { x: -32, z: -34 }, zones: ['zav', 'zav'],
    name: { nom: 'Заводская за калиткой', acc: 'Заводскую севернее калитки', loc: 'на Заводской севернее калитки', gen: 'Заводской' },
    aliases: [],
  },
  {
    id: 'g_zav_s', a: { x: -42, z: -21 }, b: { x: -32, z: -21 }, zones: ['zav', 'zav'],
    name: { nom: 'Заводская у площади', acc: 'Заводскую у площади', loc: 'на Заводской у площади', gen: 'Заводской' },
    aliases: [],
  },
];

/** Точки обзора: возвышения и углы с хорошим сектором. h — превышение глаз. */
export interface VantageDef { id: string; pos: Vec2; h: number; name: string }
export const VANTAGE: VantageDef[] = [
  { id: 'v_steps', pos: { x: 6, z: -35.5 }, h: 1.8, name: 'ступени администрации' },
  { id: 'v_fc_e', pos: { x: 30, z: -32.5 }, h: 0, name: 'восточный угол двора' },
  { id: 'v_fc_w', pos: { x: -30, z: -32.5 }, h: 0, name: 'западный угол двора' },
  { id: 'v_monument', pos: { x: 4.2, z: 2.6 }, h: 1.2, name: 'постамент памятника' },
  { id: 'v_ne_corner', pos: { x: 30, z: -20.5 }, h: 0, name: 'северо-восточный угол площади' },
  { id: 'v_nw_corner', pos: { x: -30, z: -20.5 }, h: 0, name: 'северо-западный угол площади' },
  { id: 'v_bus', pos: { x: 54.5, z: 33 }, h: 0, name: 'у автобуса' },
  { id: 'v_ave_mid', pos: { x: 0, z: 30 }, h: 0, name: 'проспект у площади' },
];

/** Края карты, через которые приходят и уходят люди. */
export const EXITS: { id: string; pos: Vec2 }[] = [
  { id: 'x_ave_w', pos: { x: -98, z: 33 } },
  { id: 'x_ave_e', pos: { x: 98, z: 30 } },
  { id: 'x_sad', pos: { x: -36, z: 98 } },
  { id: 'x_walley', pos: { x: -98, z: -18 } },
  { id: 'x_ealley', pos: { x: 98, z: -18 } },
  { id: 'x_lit_n', pos: { x: 37, z: -88 } },
  { id: 'x_zav_n', pos: { x: -37, z: -88 } },
  { id: 'x_yard', pos: { x: 0, z: 98 } },
];

/** Точки, где сотрудники могут отдыхать и ждать (у транспорта). */
export const STAGING = { center: { x: 60, z: 37.2 }, facing: { x: -1, z: 0 } };

/** Фонари (для рендера и для освещённости в восприятии). */
export const LAMPS: Vec2[] = (() => {
  const out: Vec2[] = [];
  for (let z = -16; z <= 22; z += 12) { out.push({ x: -30.5, z }, { x: 30.5, z }); }
  for (let x = -90; x <= 90; x += 15) { out.push({ x, z: 26.8 }); out.push({ x: x + 7, z: 39.2 }); }
  for (let z = -84; z <= 20; z += 16) { out.push({ x: 41.3, z: z + 4 }); out.push({ x: -41.3, z }); }
  out.push({ x: -16, z: -24 }, { x: 16, z: -24 }, { x: -16, z: -32.5 }, { x: 16, z: -32.5 });
  for (let x = -90; x <= 90; x += 20) { out.push({ x, z: -15 }); }
  for (let z = 50; z <= 96; z += 14) out.push({ x: -31, z });
  return out;
})();

/** Деревья (декор, не препятствия для навигации, только ствол). */
export const TREES: Vec2[] = (() => {
  const out: Vec2[] = [];
  for (let z = -74; z <= -38; z += 6) { out.push({ x: 29, z }, { x: -29, z }); }
  for (let x = -24; x <= 24; x += 8) { if (Math.abs(x) > 6) { out.push({ x, z: 23.5 }); } }
  for (let i = 0; i < 16; i++) out.push({ x: -26 + (i % 8) * 6.5, z: 70 + Math.floor(i / 8) * 14 + (i % 2) * 3 });
  return out;
})();
