// Интерпретатор приказов: свободный русский текст → намерение командира (Order).
//
// Не ищет «ключевую фразу». Разбирает текст на предложения и клаузы, в каждой определяет
// адресата, намерение (по совокупности смыслов слов), места (по названиям, типам и указанию
// «эту/здесь/справа/соседнюю» с учётом взгляда командира), условия («если…— …»),
// длительность («пока…», «до приказа») и манеру действий. Недостающее достраивает по
// контексту задачи (что охраняем, где ЧС), а неуверенность честно отражает в confidence.

import { NUMBER_WORDS, STOPWORDS, tagsOf, prefixMatch, type Tag } from './lexicon';
import {
  emptyOrder, type Act, type Addressee, type Cond, type Order, type OrderPart, type PlaceRef,
  type TargetKind, type TaskKind, type TaskSpec, type Trigger, type Until,
} from './order';
import type { WorldMap } from '../world/worldmap';
import { GATES, PLACES, ZONES } from '../world/layout';
import { dirOfYaw, dist, type Vec2 } from '../types';

export interface InterpretCtx {
  world: WorldMap;
  player: { pos: Vec2; yaw: number };
  /** Точка на земле, куда смотрит командир (или null). */
  gaze: Vec2 | null;
  /** Что охраняем по задаче штаба (id места). */
  protectDefault?: string;
  /** Здание с ЧС (id места). */
  incidentBuilding?: string;
  pendingProposal: boolean;
  members: { id: string; aliases: string[] }[];
}

interface Tok { w: string; tags: Set<Tag>; punct: string | null; i: number }

const has = (t: Tok | undefined, tag: Tag) => !!t && t.tags.has(tag);

// ------------------------------------------------------------------ токенизация

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/гранит[\s\-–—]*(\d)/g, 'гранит$1')
    .replace(/[«»"'`()]/g, ' ')
    .replace(/\s+[-–—]+\s+|\s*[–—]+\s*/g, ' — ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  const re = /([а-яa-z0-9]+(?:-[а-яa-z0-9]+)*)|([.,!?;:\n—…])/g;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m[1]) out.push({ w: m[1], tags: tagsOf(m[1]), punct: null, i: i++ });
    else out.push({ w: m[2], tags: new Set(), punct: m[2], i: i++ });
  }
  return out;
}

// ------------------------------------------------------------------ места

type MentionRole = 'at' | 'to' | 'from' | 'around' | 'via' | 'behind';
interface Mention { start: number; end: number; ref: PlaceRef; role: MentionRole; typeNoun?: string; plural: boolean }

type TypeNoun = 'street' | 'alley' | 'square' | 'gate' | 'wicket' | 'entrance' | 'building' | 'yard' | 'area' | 'position';

const TYPE_TAGS: [Tag, TypeNoun][] = [
  ['N_STREET', 'street'], ['N_ALLEY', 'alley'], ['N_SQUARE', 'square'], ['N_WICKET', 'wicket'], ['N_GATE', 'gate'],
  ['N_ENTRANCE', 'entrance'], ['N_BUILDING', 'building'], ['N_YARD', 'yard'], ['N_POSITION', 'position'], ['N_AREA', 'area'],
];

const PLURAL_ENDINGS = /(ы|и|ам|ами|ах|ов|ей)$/;
function isPlural(w: string, type: TypeNoun): boolean {
  if (type === 'square' || type === 'area' || type === 'position') return /(ами|ах|ям|ями)$/.test(w) || w === 'позиции' && false;
  if (type === 'wicket') return /(ками|кам|ки)$/.test(w) && !/ке$/.test(w);
  if (type === 'gate') return /(ходы|ходам|ходами|ходов)$/.test(w);
  if (type === 'entrance') return /(ходы|ходам|ходами|ходов|двери|дверям|дверями|подъезды)$/.test(w);
  if (type === 'street') return /(улицы|улицам|улицами|улиц)$/.test(w);
  if (type === 'alley') return /(улки|улкам|улками|улков)$/.test(w);
  return PLURAL_ENDINGS.test(w) && w.length > 6;
}

interface Cand { ref: PlaceRef; pos: Vec2; region: (p: Vec2) => number; side?: string }

function zoneCand(ctx: InterpretCtx, id: string, how: PlaceRef['kind'] extends never ? never : any): Cand {
  const z = ZONES.find((q) => q.id === id)!;
  return {
    ref: { kind: 'zone', id, how },
    pos: ctx.world.zoneCenter(z),
    region: (p) => Math.min(...z.rects.map((r) => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.z0 - p.z, 0, p.z - r.z1)))),
    side: z.side,
  };
}
function gateCand(id: string, how: any): Cand {
  const g = GATES.find((q) => q.id === id)!;
  const m = { x: (g.a.x + g.b.x) / 2, z: (g.a.z + g.b.z) / 2 };
  return { ref: { kind: 'gate', id, how }, pos: m, region: (p) => Math.max(0, dist(p, m) - 2), side: sideOf(m) };
}
function placeCand(id: string, how: any): Cand {
  const p0 = PLACES.find((q) => q.id === id)!;
  return { ref: { kind: 'place', id, how }, pos: p0.pos, region: (p) => Math.max(0, dist(p, p0.pos) - (p0.kind === 'building' ? 15 : 2)), side: sideOf(p0.pos) };
}
function sideOf(p: Vec2): string {
  if (p.x > 12) return 'east';
  if (p.x < -12) return 'west';
  if (p.z < -20) return 'north';
  if (p.z > 28) return 'south';
  return 'center';
}

function candidatesFor(type: TypeNoun, ctx: InterpretCtx, how: any): Cand[] {
  switch (type) {
    case 'street': return ['lit', 'zav', 'ave', 'sad'].map((id) => zoneCand(ctx, id, how));
    case 'alley': return ['walley', 'ealley'].map((id) => zoneCand(ctx, id, how));
    case 'square': return [zoneCand(ctx, 'square', how)];
    case 'gate': return ['g_main', 'g_east', 'g_west'].map((id) => gateCand(id, how));
    case 'wicket': return ['g_east', 'g_west'].map((id) => gateCand(id, how));
    case 'entrance': return ['admin_entrance', 'res_entrance'].map((id) => placeCand(id, how));
    case 'building': return ['admin', 'res'].map((id) => placeCand(id, how));
    case 'yard': return ['forecourt', 'yard'].map((id) => zoneCand(ctx, id, how));
    default: return ZONES.map((z) => zoneCand(ctx, z.id, how));
  }
}

const TYPE_LABEL: Record<TypeNoun, string> = {
  street: 'улицы', alley: 'переулки', square: 'площадь', gate: 'проходы', wicket: 'калитки',
  entrance: 'входы', building: 'здания', yard: 'дворы', area: 'район', position: 'позиции',
};

function resolveType(type: TypeNoun, mods: Set<Tag>, plural: boolean, ctx: InterpretCtx, intentHint: TaskKind | null): PlaceRef | null {
  const ref = ctx.gaze ?? ctx.player.pos;
  if (type === 'area' || type === 'position') {
    if (mods.has('D_HERE') || (!mods.has('D_THIS') && !mods.has('D_THAT'))) {
      const z = ctx.world.zoneAt(ctx.player.pos.x, ctx.player.pos.z);
      if (type === 'position' && !mods.has('D_HERE')) return null; // «держите позиции» — текущие позиции
      return z ? { kind: 'zone', id: z.id, how: 'here' } : { kind: 'point', pos: { ...ctx.player.pos }, how: 'here' };
    }
    const z = ctx.world.zoneAt(ref.x, ref.z);
    return z ? { kind: 'zone', id: z.id, how: 'gaze' } : { kind: 'point', pos: { ...ref }, how: 'gaze' };
  }
  const deictic = mods.has('D_THIS') || mods.has('D_THAT');
  let cands = candidatesFor(type, ctx, deictic ? 'gaze' : mods.has('D_HERE') ? 'here' : 'type');
  // стороны света
  const sideMods: [Tag, string][] = [['D_EAST', 'east'], ['D_WEST', 'west'], ['D_NORTH', 'north'], ['D_SOUTH', 'south']];
  for (const [t, s] of sideMods) if (mods.has(t)) {
    const f = cands.filter((c) => c.side === s);
    if (f.length) { cands = f.map((c) => ({ ...c, ref: { ...c.ref, how: 'direction' } as PlaceRef })); break; }
  }
  if (mods.has('D_MAIN')) {
    const f = cands.filter((c) => (c.ref as any).id === 'g_main' || (c.ref as any).id === 'admin_entrance' || (c.ref as any).id === 'ave');
    if (f.length) cands = f;
  }
  // справа/слева — относительно взгляда командира
  if (mods.has('D_RIGHT') || mods.has('D_LEFT')) {
    const f = dirOfYaw(ctx.player.yaw);
    const right = { x: -f.z, z: f.x };
    const sign = mods.has('D_RIGHT') ? 1 : -1;
    const filt = cands.filter((c) => ((c.pos.x - ctx.player.pos.x) * right.x + (c.pos.z - ctx.player.pos.z) * right.z) * sign > 2);
    if (filt.length) cands = filt.map((c) => ({ ...c, ref: { ...c.ref, how: 'direction' } as PlaceRef }));
  }
  if (mods.has('D_SIDE') && (type === 'street' || type === 'wicket' || type === 'alley')) {
    const ids = type === 'street' ? ['lit', 'zav'] : type === 'wicket' ? ['g_east', 'g_west'] : ['walley', 'ealley'];
    const f = cands.filter((c) => ids.includes((c.ref as any).id));
    if (!plural && f.length > 1) {
      // «боковую улицу» — ближайшую к взгляду
      f.sort((a, b) => a.region(ref) - b.region(ref));
      return f[0].ref;
    }
    return { kind: 'multi', refs: f.map((c) => c.ref), how: 'direction', label: 'боковые ' + TYPE_LABEL[type] };
  }
  if (mods.has('D_NEIGHBOR')) {
    const f = cands.filter((c) => c.region(ctx.player.pos) > 1);
    if (f.length) { f.sort((a, b) => a.region(ctx.player.pos) - b.region(ctx.player.pos)); return { ...f[0].ref, how: 'here' } as PlaceRef; }
  }
  if (plural && !deictic && cands.length > 1) {
    return { kind: 'multi', refs: cands.map((c) => c.ref), how: 'type', label: TYPE_LABEL[type] };
  }
  if (cands.length === 1) return cands[0].ref;
  // контекстные умолчания
  if (!deictic && !mods.has('D_HERE')) {
    if (type === 'building') {
      const pref = intentHint === 'evacuate' ? ctx.incidentBuilding : ctx.protectDefault;
      const c = cands.find((q) => (q.ref as any).id === pref);
      if (c) return { ...c.ref, how: 'context' } as PlaceRef;
    }
    if (type === 'entrance') {
      const pref = intentHint === 'evacuate' ? 'res_entrance' : ctx.protectDefault === 'admin' ? 'admin_entrance' : null;
      const c = cands.find((q) => (q.ref as any).id === pref);
      if (c) return { ...c.ref, how: 'context' } as PlaceRef;
    }
    if (type === 'gate') return gateCand('g_main', 'context').ref;
    // взгляд, если он «попал» в объект этого типа
    if (ctx.gaze) {
      const hit = cands.filter((c) => c.region(ctx.gaze!) < 4).sort((a, b) => a.region(ctx.gaze!) - b.region(ctx.gaze!));
      if (hit.length) return { ...hit[0].ref, how: 'gaze' } as PlaceRef;
    }
  }
  const base = mods.has('D_HERE') ? ctx.player.pos : ref;
  cands.sort((a, b) => a.region(base) - b.region(base));
  return cands[0]?.ref ?? null;
}

interface AliasEntry { words: string[]; ref: PlaceRef; type?: TypeNoun }
let ALIASES: AliasEntry[] | null = null;
function aliasTable(): AliasEntry[] {
  if (ALIASES) return ALIASES;
  const out: AliasEntry[] = [];
  for (const z of ZONES) for (const a of z.aliases) out.push({ words: a.split(' '), ref: { kind: 'zone', id: z.id, how: 'named' } });
  for (const g of GATES) for (const a of g.aliases) out.push({ words: a.split(' '), ref: { kind: 'gate', id: g.id, how: 'named' } });
  for (const p of PLACES) for (const a of p.aliases) out.push({ words: a.split(' '), ref: { kind: 'place', id: p.id, how: 'named' } });
  out.sort((a, b) => b.words.length - a.words.length || b.words.join('').length - a.words.join('').length);
  ALIASES = out;
  return out;
}

function matchAliasAt(toks: Tok[], i: number): { end: number; ref: PlaceRef } | null {
  return matchAliasPass(toks, i, false) ?? matchAliasPass(toks, i, true);
}

function matchAliasPass(toks: Tok[], i: number, fuzzy: boolean): { end: number; ref: PlaceRef } | null {
  for (const a of aliasTable()) {
    let j = i, ok = true;
    for (let k = 0; k < a.words.length; k++) {
      // допускаем одно промежуточное слово между частями многословного названия
      let found = false;
      for (let skip = 0; skip <= (k === 0 ? 0 : 1); skip++) {
        const t = toks[j + skip];
        if (t && !t.punct && prefixMatch(t.w, a.words[k], fuzzy && a.words[k].length >= 6)) { j = j + skip + 1; found = true; break; }
      }
      if (!found) { ok = false; break; }
    }
    if (ok) return { end: j - 1, ref: { ...a.ref } };
  }
  return null;
}

function roleBefore(toks: Tok[], start: number): MentionRole {
  for (let k = start - 1; k >= Math.max(0, start - 3); k--) {
    const t = toks[k];
    if (t.punct) break;
    if (has(t, 'P_AROUND')) return 'around';
    if (has(t, 'P_TO')) return 'to';
    if (has(t, 'P_FROM')) return 'from';
    if (has(t, 'P_VIA') && t.w === 'через') return 'via';
    if (has(t, 'P_BEHIND')) return 'behind';
    if (has(t, 'P_AT') || has(t, 'P_ON')) return t.w === 'в' || t.w === 'во' || t.w === 'на' ? 'to' : 'at';
  }
  return 'at';
}

const MODIFIER_TAGS: Tag[] = ['D_THIS', 'D_THAT', 'D_HERE', 'D_RIGHT', 'D_LEFT', 'D_NORTH', 'D_SOUTH', 'D_EAST', 'D_WEST', 'D_SIDE', 'D_NEIGHBOR', 'D_MAIN', 'D_BACK_SIDE'];

function extractMentions(toks: Tok[], ctx: InterpretCtx, intentHint: TaskKind | null): Mention[] {
  const out: Mention[] = [];
  const used = new Set<number>();
  // 1) названия
  for (let i = 0; i < toks.length; i++) {
    if (used.has(i) || toks[i].punct) continue;
    const m = matchAliasAt(toks, i);
    if (!m) continue;
    let end = m.end;
    // поглощаем тип-существительное рядом («Литейную улицу», «у Дома администрации»)
    const nxt = toks[end + 1];
    if (nxt && TYPE_TAGS.some(([t]) => nxt.tags.has(t))) end++;
    const prev = toks[i - 1];
    let start = i;
    if (prev && TYPE_TAGS.some(([t]) => prev.tags.has(t)) && !used.has(i - 1)) start = i - 1;
    for (let k = start; k <= end; k++) used.add(k);
    out.push({ start, end, ref: m.ref, role: roleBefore(toks, start), plural: false });
  }
  // 2) тип + указание
  for (let i = 0; i < toks.length; i++) {
    if (used.has(i) || toks[i].punct) continue;
    const t = toks[i];
    const tt = TYPE_TAGS.find(([tag]) => t.tags.has(tag));
    if (!tt) continue;
    // «позиции» без указания — это текущие позиции, не место
    const mods = new Set<Tag>();
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      const q = toks[k];
      if (q.punct) break;
      for (const mt of MODIFIER_TAGS) if (q.tags.has(mt)) mods.add(mt);
    }
    const n2 = toks[i + 1];
    if (n2 && !n2.punct) for (const mt of ['D_HERE', 'D_RIGHT', 'D_LEFT', 'D_NEIGHBOR'] as Tag[]) if (n2.tags.has(mt)) mods.add(mt);
    const plural = isPlural(t.w, tt[1]);
    const ref = resolveType(tt[1], mods, plural, ctx, intentHint);
    used.add(i);
    if (!ref) continue;
    out.push({ start: i, end: i, ref, role: roleBefore(toks, i), typeNoun: tt[1], plural });
  }
  // 3) голые указатели: «здесь», «туда»
  for (let i = 0; i < toks.length; i++) {
    if (used.has(i) || toks[i].punct) continue;
    const t = toks[i];
    if (t.tags.has('D_HERE') && t.w !== 'отсюда') {
      const z = ctx.world.zoneAt(ctx.player.pos.x, ctx.player.pos.z);
      out.push({ start: i, end: i, ref: { kind: 'point', pos: { ...ctx.player.pos }, how: 'here' }, role: 'at', plural: false, typeNoun: z ? undefined : 'area' });
    } else if ((t.w === 'туда' || t.w === 'там') && ctx.gaze) {
      out.push({ start: i, end: i, ref: { kind: 'point', pos: { ...ctx.gaze }, how: 'gaze' }, role: t.w === 'туда' ? 'to' : 'at', plural: false });
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

// ------------------------------------------------------------------ разбор клауз

interface Clause {
  toks: Tok[];
  main: Tok[];
  conds: { cond: Tok[]; cons: Tok[] }[];
  until: Tok[] | null;
  question: boolean;
}

const ADDR_TAGS: Tag[] = ['A_REST', 'A_FIRST', 'A_SECOND', 'A_MAIN', 'A_MEDIC', 'A_DRIVER', 'A_OBSERVER', 'A_DEPUTY'];

function isAddrTok(t: Tok | undefined, ctx: InterpretCtx) {
  if (!t || t.punct) return false;
  if (ADDR_TAGS.some((a) => t.tags.has(a))) return true;
  return memberOf(t, ctx) !== null;
}

function memberOf(t: Tok, ctx: InterpretCtx): string | null {
  for (const m of ctx.members) for (const a of m.aliases) if (t.w.startsWith(a) || (a.length >= 6 && prefixMatch(t.w, a))) return m.id;
  return null;
}

function splitSentences(toks: Tok[]): { toks: Tok[]; question: boolean }[] {
  const out: { toks: Tok[]; question: boolean }[] = [];
  let cur: Tok[] = [];
  for (const t of toks) {
    if (t.punct && '.!?;\n'.includes(t.punct)) {
      if (cur.length) out.push({ toks: cur, question: t.punct === '?' });
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) out.push({ toks: cur, question: false });
  return out;
}

function splitClauses(sent: Tok[], ctx: InterpretCtx): Tok[][] {
  const out: Tok[][] = [];
  let cur: Tok[] = [];
  for (let i = 0; i < sent.length; i++) {
    const t = sent[i];
    const n = sent[i + 1], n2 = sent[i + 2];
    let boundary = false;
    if (cur.length > 0) {
      if (has(t, 'A_REST') && !has(sent[i - 1], 'P_WITH')) boundary = true;
      else if (t.punct === ',' && (isAddrTok(n, ctx) || (has(n, 'BUT') && isAddrTok(n2, ctx)))) boundary = true;
      else if (has(t, 'BUT') && (isAddrTok(n, ctx) || hasVerb(n))) boundary = true;
      else if (has(t, 'AND') && isAddrTok(n, ctx)) boundary = true;
      else if (t.w === 'потом' || t.w === 'затем') boundary = true;
      else if (t.punct === ',' && hasVerb(n) && hasAnyVerb(cur) && !inCondition(cur) && !has(n, 'V_REPORT') && !has(n, 'V_ACT')) boundary = true;
    }
    if (boundary) {
      if (cur.length) out.push(cur);
      cur = [];
      if (t.punct === ',' || has(t, 'AND') || has(t, 'BUT') || t.w === 'потом' || t.w === 'затем') continue;
    }
    cur.push(t);
  }
  if (cur.length) out.push(cur);
  return out;
}

const VERB_TAGS: Tag[] = ['V_BLOCK', 'V_HOLD', 'V_STAY', 'V_GUARD', 'V_CORDON', 'V_FOLLOW', 'V_MOVE', 'V_WATCH', 'V_DETAIN', 'V_EVAC', 'V_DISPERSE', 'V_PATROL', 'V_SEARCH', 'V_REGROUP', 'V_REST', 'V_RETURN', 'V_LOCK', 'V_CLOSE', 'V_REQUEST', 'V_CHECK'];
function hasVerb(t: Tok | undefined) { return !!t && VERB_TAGS.some((v) => t.tags.has(v)); }
function hasAnyVerb(ts: Tok[]) { return ts.some((t) => hasVerb(t)); }
function inCondition(ts: Tok[]) {
  const ci = ts.findIndex((t) => isCondStart(ts, t));
  if (ci < 0) return false;
  return !ts.slice(ci).some((t) => t.punct === '—');
}
function isCondStart(ts: Tok[], t: Tok): boolean {
  if (!has(t, 'C_IF')) return false;
  if (t.w === 'при') {
    const n = ts[ts.indexOf(t) + 1];
    return !!n && (n.w.startsWith('попытк') || has(n, 'V_BREAK') || has(n, 'V_ATTACK') || has(n, 'V_FLANK') || has(n, 'N_INJURED') || has(n, 'V_SPOT') || has(n, 'DANGER_W') || n.w.startsWith('появлен') || n.w.startsWith('обнаруж') || n.w.startsWith('ухудш') || n.w.startsWith('изменен'));
  }
  if (t.w === 'раз') return false;
  if (t.w === 'случае') return true;
  return true;
}

function parseClause(toks: Tok[], question: boolean): Clause {
  const c: Clause = { toks, main: [], conds: [], until: null, question };
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (isCondStart(toks, t)) {
      // условие до «—», «то» или запятой; следствие — до следующего условия/конца
      let j = i + 1;
      while (j < toks.length && toks[j].punct !== '—' && !has(toks[j], 'C_THEN') && !(toks[j].punct === ',' && j > i + 1)) j++;
      const cond = toks.slice(i + 1, j);
      let k = j + 1;
      while (k < toks.length && !isCondStart(toks, toks[k]) && !has(toks[k], 'C_UNTIL')) k++;
      const cons = toks.slice(j + 1, k);
      c.conds.push({ cond, cons });
      i = k;
      continue;
    }
    if (has(t, 'C_UNTIL')) {
      let j = i + 1;
      while (j < toks.length && toks[j].punct !== ',' && !isCondStart(toks, toks[j])) j++;
      c.until = toks.slice(i + 1, j);
      i = j;
      continue;
    }
    c.main.push(t);
    i++;
  }
  return c;
}

function classifyCond(ts: Tok[]): Cond {
  const any = (tag: Tag) => ts.some((t) => t.tags.has(tag));
  const neg = any('NEG');
  if (any('N_ORGS')) return 'organizers';
  if (any('V_FLANK') || any('D_SIDE')) return 'flank';
  if (any('V_BREAK') || (any('V_PASS') && !neg) || ts.some((t) => t.w.startsWith('попытк') || t.w.startsWith('попыта'))) return 'breach';
  if (any('V_INJURE') || any('N_INJURED')) return 'injury';
  if (any('V_ATTACK') || any('DANGER_W')) return 'danger';
  if (any('N_CROWD') && (any('V_MOVE') || any('V_GO_AWAY') || any('V_FOLLOW') || ts.some((t) => t.w.startsWith('пойд') || t.w.startsWith('двин')))) return 'crowd_moves';
  if (any('V_GO_AWAY') || ts.some((t) => t.w.startsWith('двин') || t.w.startsWith('пойд'))) return 'crowd_moves';
  return 'change';
}

function classifyActs(ts: Tok[]): Act[] {
  const acts = new Set<Act>();
  const any = (tag: Tag) => ts.some((t) => t.tags.has(tag));
  if (any('V_REPORT') || ts.some((t) => t.w === 'мне' || t.w === 'меня')) acts.add('report');
  if (isDiscretion(ts) || (any('V_ACT') && !any('NEG'))) acts.add('discretion');
  if (any('V_DETAIN') || any('V_TAKE')) acts.add('detain');
  if (ts.some((t) => t.w.startsWith('отход') || t.w.startsWith('отступ') || t.w.startsWith('отойд'))) acts.add('fallback');
  if (any('V_HOLD') || any('V_BLOCK') || (any('NEG') && any('V_PASS'))) acts.add('hold');
  if (any('N_HELP') || any('V_REQUEST')) acts.add('reinforce');
  if (!acts.size) acts.add('report');
  return [...acts];
}

function isDiscretion(ts: Tok[]): boolean {
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    if (t.w.startsWith('усмотрен')) return true;
    if (has(t, 'DISCRETION_W') && i > 0 && (ts[i - 1].w === 'по' || ts[i - 1].w === 'исходя')) return true;
    if ((t.w.startsWith('счита') || t.w.startsWith('сочт') || t.w.startsWith('посчита')) && ts.some((q) => q.w.startsWith('нужн'))) return true;
    if (has(t, 'OWN') && ts.some((q) => has(q, 'V_DECIDE') || has(q, 'V_ACT'))) return true;
    if (t.w.startsWith('обстановк') && i > 0 && ts[i - 1].w === 'по') return true;
  }
  return false;
}

function parseUntil(ts: Tok[]): Until | undefined {
  const any = (tag: Tag) => ts.some((t) => t.tags.has(tag));
  if (any('SELF') && (any('V_RETURN') || ts.some((t) => t.w.startsWith('верн') || t.w.startsWith('приду') || t.w.startsWith('подойд')))) return { kind: 'return' };
  if (any('V_STABILIZE') || ts.some((t) => t.w.startsWith('спокойн') || t.w.startsWith('разойд') || t.w.startsWith('уйдут'))) return { kind: 'stable' };
  if (any('N_ORDER') || ts.some((t) => t.w.startsWith('скаж') || t.w.startsWith('приказ') || t.w.startsWith('прикаж') || t.w.startsWith('отмен'))) return { kind: 'order' };
  const n = numberIn(ts);
  if (n !== null && any('N_MINUTE')) return { kind: 'timer', sec: n * 60 };
  if (n !== null && any('N_SECOND')) return { kind: 'timer', sec: n };
  if (any('N_SITUATION')) return { kind: 'stable' };
  return undefined;
}

function numberIn(ts: Tok[]): number | null {
  for (const t of ts) {
    if (/^\d+$/.test(t.w)) return parseInt(t.w, 10);
    if (NUMBER_WORDS[t.w] !== undefined) return NUMBER_WORDS[t.w];
  }
  return null;
}

function inlineUntil(ts: Tok[]): Until | undefined {
  // «до моего приказа», «до команды», «до моего возвращения», «пять минут»
  for (let i = 0; i < ts.length; i++) {
    if (ts[i].w !== 'до') continue;
    const rest = ts.slice(i + 1, i + 4);
    if (rest.some((t) => t.w.startsWith('возвращ') || t.w.startsWith('прихода'))) return { kind: 'return' };
    if (rest.some((t) => has(t, 'N_ORDER'))) return { kind: 'order' };
    if (rest.some((t) => t.w.startsWith('стабилиз') || t.w.startsWith('успокоен'))) return { kind: 'stable' };
  }
  const idx = ts.findIndex((t) => has(t, 'N_MINUTE'));
  if (idx > 0) {
    const n = numberIn(ts.slice(Math.max(0, idx - 2), idx));
    if (n !== null) return { kind: 'timer', sec: n * 60 };
  }
  return undefined;
}

// ------------------------------------------------------------------ намерение

interface IntentScore { kind: TaskKind; score: number }

function scoreIntents(ts: Tok[], mentions: Mention[]): IntentScore[] {
  const s = new Map<TaskKind, number>();
  const addS = (k: TaskKind, v: number) => s.set(k, (s.get(k) ?? 0) + v);
  const any = (tag: Tag) => ts.some((t) => t.tags.has(tag));
  const types = new Set(mentions.map((m) => m.typeNoun ?? refType(m.ref)));
  const negBefore = (i: number) => ts.slice(Math.max(0, i - 3), i).some((q) => has(q, 'NEG') || has(q, 'NOBODY'));

  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const n = ts[i + 1];
    if (has(t, 'V_BLOCK')) addS('block', 3);
    if (has(t, 'V_PASS') && negBefore(i)) addS('deny', 3.2);
    if (has(t, 'V_PASS') && !negBefore(i) && has(ts[i - 1], 'V_GIVE')) addS('move', 0.5);
    if (has(t, 'V_CLOSE')) {
      if (types.has('wicket') || ts.some((q) => q.w.startsWith('ворот') || q.w.startsWith('калит'))) addS('lock', 3.2);
      else addS('block', 2.6);
    }
    if (has(t, 'V_LOCK')) addS('lock', 3.5);
    if (has(t, 'V_HOLD')) {
      if (types.has('entrance') || types.has('building')) addS('guard', 2.8);
      else if ((types.has('gate') || types.has('wicket')) && !types.has('square') && !types.has('area')) addS('block', 2.4);
      else if (types.has('street') && !types.has('square') && !types.has('area')) addS('block', 1.2), addS('hold', 1.6);
      else addS('hold', 2.8);
      if (n && (n.w === 'их' || has(n, 'N_CROWD')) && !mentions.length) addS('deny', 1.5);
    }
    if (has(t, 'V_STAY')) {
      if (has(n, 'SELF') || has(ts[i + 2], 'SELF')) addS('follow', 1);
      else addS('hold', 2.2);
    }
    if (has(t, 'V_GUARD')) addS('guard', 3);
    if (has(t, 'V_CORDON')) addS('cordon', 3.2);
    if (has(t, 'P_AROUND') && mentions.length) addS('cordon', 1.5);
    if (has(t, 'N_PERIMETER')) addS('cordon', 1.2);
    if ((has(t, 'P_WITH') || has(t, 'P_BEHIND')) && n && (n.w === 'мной' || n.w === 'меня' || n.w === 'командиром')) addS('follow', 4);
    if ((t.w === 'ко' || t.w === 'к') && n && (n.w === 'мне' || n.w === 'командиру')) addS('follow', 3.2);
    if (has(t, 'V_FOLLOW')) addS(ts.some((q) => q.w === 'меня' || q.w === 'мной' || q.w === 'командира') || !mentions.length ? 'follow' : 'move', 2.4);
    if (has(t, 'V_MOVE')) addS('move', mentions.length ? 2 : 1);
    if (has(t, 'V_WATCH') || (has(t, 'V_KEEP_EYE') && negBefore(i))) addS('observe', 3);
    if (has(t, 'V_DETAIN')) addS('detain', 3.2);
    if (has(t, 'V_TAKE') && ts.some((q) => has(q, 'N_ORGS') || has(q, 'N_SUSPECT'))) addS('detain', 3);
    if (has(t, 'V_EVAC')) {
      if (ts.some((q) => has(q, 'N_ORGS'))) addS('detain', 2.5);
      else addS('evacuate', ts.some((q) => has(q, 'N_PEOPLE') || has(q, 'N_RESIDENTS') || has(q, 'P_FROM') || has(q, 'N_BUILDING')) || t.w.startsWith('эваку') ? 3.5 : 1.8);
    }
    if (has(t, 'V_DISPERSE')) addS('disperse', 3.2);
    if (has(t, 'V_RESTORE') && ts.some((q) => has(q, 'N_ORDERLY'))) addS('hold', 2);
    if (has(t, 'V_PATROL')) addS('patrol', 3.2);
    if (has(t, 'V_FLANK') && (types.has('area') || types.has('street') || types.has('square'))) addS('patrol', 1.6);
    if (has(t, 'V_SEARCH')) addS('search', 3);
    if (has(t, 'V_CHECK') && !mentions.length) addS('search', 1.2);
    if (has(t, 'V_REGROUP')) addS(ts.some((q) => has(q, 'SELF')) ? 'follow' : 'standby', 2.8);
    if (has(t, 'V_REST')) addS('standby', 3);
    if (has(t, 'V_RETURN')) addS(ts.some((q) => has(q, 'SELF')) ? 'follow' : 'standby', 2.4);
    if (has(t, 'V_REQUEST') && ts.some((q) => has(q, 'N_HELP'))) addS('reinforce', 4);
    if (has(t, 'N_HELP') && ts.some((q) => has(q, 'V_NEED'))) addS('reinforce', 3);
    if (has(t, 'V_CALM')) addS('hold', 0.8);
  }
  // «никого не пропускать» без глагола перекрытия
  if (any('NOBODY') && any('V_PASS')) addS('deny', 1);
  return [...s.entries()].map(([kind, score]) => ({ kind, score })).sort((a, b) => b.score - a.score);
}

function refType(r: PlaceRef): string {
  if (r.kind === 'zone') return ZONES.find((z) => z.id === r.id)?.type ?? 'area';
  if (r.kind === 'gate') return r.id === 'g_main' ? 'gate' : 'wicket';
  if (r.kind === 'place') return PLACES.find((p) => p.id === r.id)?.kind ?? 'place';
  return 'area';
}

function targetOf(ts: Tok[], kind: TaskKind): TargetKind | undefined {
  if (ts.some((t) => has(t, 'N_ORGS'))) return 'organizers';
  if (ts.some((t) => has(t, 'N_RESIDENTS'))) return 'residents';
  if (ts.some((t) => has(t, 'N_SUSPECT'))) return 'suspect';
  if (ts.some((t) => has(t, 'N_CROWD'))) return 'crowd';
  if (ts.some((t) => has(t, 'N_PEOPLE'))) return kind === 'evacuate' ? 'residents' : 'crowd';
  if (kind === 'detain') return 'organizers';
  if (kind === 'evacuate') return 'residents';
  if (kind === 'block' || kind === 'deny' || kind === 'disperse') return 'crowd';
  return undefined;
}

function multiOf(ms: Mention[]): PlaceRef | undefined {
  if (!ms.length) return undefined;
  if (ms.length === 1) return ms[0].ref;
  return { kind: 'multi', refs: ms.map((m) => m.ref), how: ms[0].ref.kind === 'multi' ? 'type' : (ms[0].ref as any).how ?? 'named', label: '' };
}

function buildTasks(main: Tok[], ctx: InterpretCtx): { tasks: TaskSpec[]; scores: IntentScore[]; mentions: Mention[] } {
  // первичная оценка намерения нужна для контекстного выбора здания/входа
  const prelim = scoreIntents(main, []);
  const hint = prelim[0]?.kind ?? null;
  const mentions = extractMentions(main, ctx, hint);
  let scores = scoreIntents(main, mentions);
  const tasks: TaskSpec[] = [];
  if (!scores.length) return { tasks, scores, mentions };

  const top = scores[0];
  const chosen = new Set<TaskKind>([top.kind]);
  // совместимые сочетания
  for (const s of scores.slice(1)) {
    if (s.score < 2) continue;
    const pair = [top.kind, s.kind].sort().join('+');
    const combos = ['block+deny', 'hold+observe', 'evacuate+hold', 'guard+observe', 'block+observe', 'deny+observe', 'cordon+deny', 'detain+observe', 'lock+deny', 'block+lock', 'deny+hold', 'deny+guard', 'disperse+detain', 'evacuate+standby', 'hold+lock', 'guard+lock', 'reinforce+hold', 'block+reinforce', 'deny+reinforce', 'evacuate+cordon'];
    if (combos.includes(pair)) chosen.add(s.kind);
  }
  // «держите проход» + «не пропускайте» — это одно перекрытие
  if (chosen.has('block') && chosen.has('deny')) chosen.delete('deny');
  if (chosen.has('move') && chosen.size > 1) chosen.delete('move');

  const at = mentions.filter((m) => m.role === 'at' || m.role === 'behind' || m.role === 'via' || m.role === 'around');
  const to = mentions.filter((m) => m.role === 'to');
  const from = mentions.filter((m) => m.role === 'from');

  for (const kind of chosen) {
    const t: TaskSpec = { kind, triggers: [], explicitPlace: false };
    t.target = targetOf(main, kind);
    switch (kind) {
      case 'block': {
        const lineRefs = at.length ? at : to.filter((m) => m.typeNoun === 'street' || m.typeNoun === 'gate' || m.typeNoun === 'wicket' || m.typeNoun === 'alley' || refType(m.ref) === 'street' || refType(m.ref) === 'alley');
        t.place = multiOf(lineRefs);
        const prot = to.filter((m) => !lineRefs.includes(m));
        t.protect = multiOf(prot);
        t.explicitPlace = !!t.place;
        break;
      }
      case 'deny': {
        const prot = to.length ? to : at.filter((m) => refType(m.ref) === 'building' || m.typeNoun === 'building' || m.typeNoun === 'entrance');
        t.protect = multiOf(prot);
        const line = at.filter((m) => !prot.includes(m));
        t.place = multiOf(line);
        t.explicitPlace = !!(t.protect || t.place);
        break;
      }
      case 'evacuate': {
        const src = from.length ? from : mentions.filter((m) => refType(m.ref) === 'building' || m.typeNoun === 'building' || m.typeNoun === 'entrance');
        t.from = multiOf(src);
        t.place = t.from;
        t.explicitPlace = !!t.from;
        break;
      }
      case 'follow':
        t.place = { kind: 'commander' };
        t.explicitPlace = true;
        break;
      case 'reinforce':
        t.place = multiOf(mentions);
        break;
      default: {
        const m = kind === 'move' ? (to.length ? to : mentions) : (at.length ? at : mentions);
        t.place = multiOf(m);
        t.explicitPlace = !!t.place;
      }
    }
    tasks.push(t);
  }
  scores = scores.filter((s) => s.score > 0);
  return { tasks, scores, mentions };
}

// ------------------------------------------------------------------ адресаты

function parseAddressee(ts: Tok[], ctx: InterpretCtx): Addressee | null {
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    if (t.punct) continue;
    const prev = ts[i - 1], next = ts[i + 1];
    const groupNear = has(prev, 'N_GROUP') || has(next, 'N_GROUP') || i === 0;
    const mem = memberOf(t, ctx);
    if (mem) return { kind: 'member', id: mem };
    if (has(t, 'A_DEPUTY')) return { kind: 'member', id: 'deputy' };
    if (has(t, 'A_MEDIC')) return { kind: 'member', id: 'medic' };
    if (has(t, 'A_DRIVER')) return { kind: 'member', id: 'driver' };
    if (has(t, 'A_OBSERVER')) return { kind: 'member', id: 'observer' };
    if (has(t, 'A_FIRST') && groupNear && !has(next, 'N_WICKET')) return { kind: 'group', id: 'g1' };
    if (has(t, 'A_SECOND') && groupNear && !has(next, 'N_WICKET')) return { kind: 'group', id: 'g2' };
    if (has(t, 'A_MAIN') && (has(next, 'N_GROUP') || has(next, 'N_MAN'))) return { kind: 'main' };
    if (has(t, 'A_REST')) return { kind: 'rest' };
    const q = has(t, 'Q2') ? 2 : has(t, 'Q3') ? 3 : has(t, 'Q4') ? 4 : (t.w === 'один' || t.w === 'одного') ? 1 : 0;
    if (q && !has(prev, 'P_TO') && !ts.slice(i + 1, i + 3).some((x) => has(x, 'N_MINUTE') || has(x, 'N_SECOND'))) return { kind: 'count', n: q };
  }
  if (ts.some((t) => has(t, 'A_ALL'))) return { kind: 'all' };
  return null;
}

// ------------------------------------------------------------------ главный вход

export function interpret(text: string, ctx: InterpretCtx, id: number): Order {
  const order = emptyOrder(id, text);
  const norm = normalize(text);
  if (!norm) return order;
  const toks = tokenize(norm);
  const words = toks.filter((t) => !t.punct);
  order.garbled = toks.some((t) => t.punct === '…');

  // ответ на предложение подчинённого
  const first = words[0], second = words[1];
  const shortText = words.length <= 4;
  const yesStart = first && (first.tags.has('YES') && !(first.w === 'так' && second?.w !== 'точно') && !(first.w === 'есть' && words.length > 1));
  const noStart = first && (first.tags.has('NO') || (first.w === 'не' && second && (second.w.startsWith('надо') || second.w.startsWith('нужно') || second.w.startsWith('стоит') || second.w.startsWith('согл') || second.w.startsWith('разреш'))));
  if (ctx.pendingProposal || shortText) {
    if (noStart && first.w !== 'отставить') order.answer = 'no';
    else if (yesStart) order.answer = 'yes';
    else if (ctx.pendingProposal && shortText && words.some((w) => w.tags.has('YES')) && !words.some((w) => w.tags.has('NEG'))) order.answer = 'yes';
  }

  // отмена
  if (words.some((t, i) => has(t, 'V_CANCEL') && i < 2) || (words.length <= 2 && words.some((t) => has(t, 'V_STOP_FREEZE')))) {
    if (!(order.answer === 'no' && ctx.pendingProposal)) order.cancel = true;
  }

  // манера
  for (let i = 0; i < words.length; i++) {
    const t = words[i];
    const prev = words[i - 1], prev2 = words[i - 2];
    const negNear = has(prev, 'NEG') || has(prev2, 'NEG') || has(prev, 'P_WITHOUT');
    if (has(t, 'N_FORCE') && (has(prev, 'P_WITHOUT') || words.slice(Math.max(0, i - 3), i).some((q) => has(q, 'NEG')))) order.posture = 'calm';
    else if (has(t, 'CALM') && !(t.w.startsWith('провоцир') || t.w.startsWith('нагнета')) ) order.posture = order.posture ?? 'calm';
    else if ((t.w.startsWith('провоцир') || t.w.startsWith('нагнета')) && negNear) order.posture = 'calm';
    else if (has(t, 'FIRM') && !negNear) order.posture = 'firm';
    else if (has(t, 'N_FORCE') && words.slice(Math.max(0, i - 3), i).some((q) => has(q, 'V_APPLY') || has(q, 'V_ALLOW')) && !negNear) order.posture = 'firm';
  }

  // расширенное «по ситуации»
  order.discretion = isDiscretion(words);

  const sentences = splitSentences(toks);
  let lastAddr: Addressee = { kind: 'all' };
  let lastTasks: TaskSpec[] | null = null;
  let anyScore = 0, secondGap = 10, unknown = 0, total = 0;
  const parts: OrderPart[] = [];
  const partFor = (to: Addressee, txt: string) => {
    const key = JSON.stringify(to);
    let p = parts.find((q) => JSON.stringify(q.to) === key);
    if (!p) { p = { to, tasks: [], text: txt }; parts.push(p); }
    return p;
  };

  for (const sent of sentences) {
    const sentWords = sent.toks.filter((t) => !t.punct);
    // запрос обстановки
    const reportVerb = sentWords.some((t) => has(t, 'V_REPORT'));
    const situation = sentWords.some((t) => has(t, 'N_SITUATION'));
    const hasCond = sentWords.some((t) => isCondStart(sentWords, t));
    if (!hasCond && ((reportVerb && situation) || (sent.question && (situation || sentWords.some((t) => has(t, 'Q_WHAT')))) || (sentWords.length <= 3 && reportVerb && !hasAnyVerb(sentWords)))) {
      const askCount = sentWords.some((t) => t.w === 'сколько');
      const askWhere = sentWords.some((t) => t.w === 'где');
      order.query = askCount ? 'count' : askWhere ? 'where' : 'status';
      if (!hasAnyVerb(sentWords) || reportVerb) continue;
    }
    // «я ухожу на соседнюю улицу»
    const selfIdx = sentWords.findIndex((t) => t.w === 'я');
    if (selfIdx >= 0 && sentWords.slice(selfIdx, selfIdx + 4).some((t) => has(t, 'V_LEAVE') || has(t, 'V_MOVE') || t.w.startsWith('ухож') || t.w.startsWith('буду'))) {
      order.commanderLeaving = true;
      const ms = extractMentions(sentWords.slice(selfIdx), ctx, 'move');
      if (ms.length) order.commanderDest = ms[0].ref;
      const restToks = sentWords.slice(0, selfIdx);
      if (!hasAnyVerb(restToks)) continue;
    }
    if (sentWords.length === 1 && has(sentWords[0], 'V_SPLIT')) continue;

    for (const ctoks of splitClauses(sent.toks, ctx)) {
      const cl = parseClause(ctoks, sent.question);
      const mainWords = cl.main.filter((t) => !t.punct);
      // пропускаем слова «да/нет» в начале ответа
      let mw = mainWords;
      if (order.answer && mw.length && (mw[0].tags.has('YES') || mw[0].tags.has('NO'))) mw = mw.slice(mw[0].w === 'так' ? 2 : 1);
      if (order.cancel && mw.length && has(mw[0], 'V_CANCEL')) mw = mw.slice(1);
      const addr = parseAddressee(mw, ctx);
      let { tasks, scores } = buildTasks(mw, ctx);
      // «держите позиции» без места — продолжать текущее, нового задания нет
      if (tasks.length && tasks.every((t) => (t.kind === 'hold' || t.kind === 'block') && !t.place) && mw.some((t) => t.w.startsWith('позици') || t.w.startsWith('рубеж'))) {
        order.keep = true;
        tasks = [];
      }
      for (const t of mw) {
        if (t.punct) continue;
        total++;
        if (t.tags.size === 0 && !STOPWORDS.has(t.w) && t.w.length > 2 && !matchAliasAt([t], 0)) unknown++;
      }
      if (scores.length) {
        anyScore = Math.max(anyScore, scores[0].score);
        if (scores.length > 1) secondGap = Math.min(secondGap, scores[0].score - scores[1].score);
        if (scores.length > 1 && scores[0].score - scores[1].score < 0.6 && !['block+deny', 'hold+observe'].includes([scores[0].kind, scores[1].kind].sort().join('+'))) {
          order.alternatives.push(scores[1].kind);
        }
      }
      const triggers: Trigger[] = cl.conds.map((c) => ({ cond: classifyCond(c.cond), acts: classifyActs(c.cons) }));
      const until = (cl.until ? parseUntil(cl.until) : undefined) ?? inlineUntil(mw);
      if (tasks.length) {
        let to: Addressee = addr ?? lastAddr;
        // «Разделитесь. Основная группа идёт со мной, остальные…» — первая клауза без адресата = все
        const p = partFor(to, ctoks.map((t) => t.w).join(' '));
        for (const t of tasks) {
          t.triggers.push(...triggers);
          if (until) t.until = until;
          p.tasks.push(t);
        }
        lastAddr = to;
        lastTasks = tasks;
      } else {
        // условие/длительность без собственной задачи — относится к предыдущей или ко всему плану
        if (lastTasks && (triggers.length || until)) {
          for (const t of lastTasks) { t.triggers.push(...triggers); if (until && !t.until) t.until = until; }
        } else {
          order.triggers.push(...triggers);
          if (until) order.until = until;
        }
        if (addr && !triggers.length) lastAddr = addr;
      }
    }
  }
  order.parts = parts;

  // уверенность
  let conf = 0;
  const nTasks = parts.reduce((s, p) => s + p.tasks.length, 0);
  if (nTasks) {
    conf = anyScore / (anyScore + 1.4);
    if (secondGap < 0.6 && order.alternatives.length) conf -= 0.18;
    for (const p of parts) for (const t of p.tasks) {
      const needsPlace = ['block', 'hold', 'guard', 'cordon', 'move', 'patrol', 'search'].includes(t.kind);
      if (needsPlace && !t.place) {
        // для block/hold место можно вывести из обстановки — это не ошибка, но снижает уверенность
        conf -= t.kind === 'move' ? 0.3 : 0.08;
        order.unresolved.push(`place:${t.kind}`);
      }
      if (t.place && (t.place as any).how === 'gaze' && !ctx.gaze) conf -= 0.1;
    }
  } else if (order.answer || order.cancel || order.query || order.keep || order.triggers.length || order.until || order.posture || order.commanderLeaving) {
    conf = 0.85;
  }
  if (total > 0) conf -= 0.35 * (unknown / total);
  if (order.garbled) conf -= 0.2;
  order.confidence = Math.max(0, Math.min(1, conf));
  return order;
}
