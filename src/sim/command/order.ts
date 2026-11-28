// Структура приказа после интерпретации. Это «намерение командира», а не список точек:
// планировщик отряда сам решает, кто, где и как его выполняет.

import type { Vec2 } from '../types';

export type TaskKind =
  | 'block'      // перекрыть линию/улицу/проход
  | 'deny'       // не допустить прохода к объекту (общая цель — планировщик сам найдёт подходы)
  | 'hold'       // контролировать район/зону
  | 'guard'      // охранять вход/объект
  | 'cordon'     // оцепить объект/зону по периметру
  | 'follow'     // со мной / за мной
  | 'move'       // выдвинуться в район
  | 'observe'    // наблюдать за направлением
  | 'detain'     // задержать (организаторов, подозреваемого)
  | 'evacuate'   // вывести людей из здания
  | 'disperse'   // вытеснить/рассеять толпу
  | 'patrol'     // патрулировать
  | 'search'     // искать
  | 'standby'    // сбор/отдых/ожидание
  | 'lock'       // запереть калитки/ворота
  | 'reinforce'; // запросить подкрепление

export type PlaceHow = 'named' | 'gaze' | 'here' | 'context' | 'type' | 'direction';

export type PlaceRef =
  | { kind: 'zone'; id: string; how: PlaceHow }
  | { kind: 'gate'; id: string; how: PlaceHow }
  | { kind: 'place'; id: string; how: PlaceHow }
  | { kind: 'point'; pos: Vec2; how: PlaceHow }
  | { kind: 'commander' }
  | { kind: 'multi'; refs: PlaceRef[]; how: PlaceHow; label: string };

export type Cond = 'breach' | 'organizers' | 'crowd_moves' | 'danger' | 'flank' | 'injury' | 'change';
export type Act = 'report' | 'discretion' | 'detain' | 'fallback' | 'hold' | 'reinforce';

export interface Trigger { cond: Cond; acts: Act[] }

export type Until =
  | { kind: 'stable' }
  | { kind: 'return' }
  | { kind: 'order' }
  | { kind: 'timer'; sec: number };

export type GroupId = 'g1' | 'g2' | 'cmd';

export type Addressee =
  | { kind: 'all' }
  | { kind: 'group'; id: GroupId }
  | { kind: 'member'; id: string }
  | { kind: 'rest' }
  | { kind: 'main' }
  | { kind: 'count'; n: number };

export type TargetKind = 'crowd' | 'organizers' | 'civilians' | 'residents' | 'suspect';

export interface TaskSpec {
  kind: TaskKind;
  place?: PlaceRef;
  protect?: PlaceRef;
  from?: PlaceRef;
  target?: TargetKind;
  triggers: Trigger[];
  until?: Until;
  /** Явно сказано (не выведено по умолчанию). */
  explicitPlace: boolean;
}

export interface OrderPart { to: Addressee; tasks: TaskSpec[]; text: string }

export type Posture = 'calm' | 'firm';

export interface Order {
  id: number;
  text: string;
  parts: OrderPart[];
  triggers: Trigger[];
  until?: Until;
  posture?: Posture;
  discretion: boolean;
  commanderLeaving: boolean;
  commanderDest?: PlaceRef;
  answer?: 'yes' | 'no';
  query?: 'status' | 'count' | 'where';
  cancel: boolean;
  /** «Держите позиции» — продолжать текущий план. */
  keep?: boolean;
  confidence: number;
  /** Что не удалось разрешить — повод для уточняющего вопроса. */
  unresolved: string[];
  /** Альтернативная трактовка (для уточнения). */
  alternatives: string[];
  /** Получено по рации с помехами — часть слов потеряна. */
  garbled: boolean;
}

export const emptyOrder = (id: number, text: string): Order => ({
  id, text, parts: [], triggers: [], discretion: false, commanderLeaving: false, cancel: false,
  confidence: 0, unresolved: [], alternatives: [], garbled: false,
});
