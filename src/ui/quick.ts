// Быстрые приказы — по контексту: куда смотрит командир, что происходит, что предлагает
// заместитель. Это готовые фразы, они идут через тот же интерпретатор, что и свободный текст.

import type { Sim } from '../sim/sim';
import { GATES, ZONES } from '../sim/world/layout';
import { dist, type Vec2 } from '../sim/types';

export interface GazeInfo { point: Vec2 | null; label: string | null; zoneId?: string; gateId?: string }

export function gazeInfo(sim: Sim, p: Vec2 | null): GazeInfo {
  if (!p) return { point: null, label: null };
  const g = GATES.filter((q) => q.aliases.length || q.lockable || q.id === 'g_main').map((q) => ({ q, d: dist(p, { x: (q.a.x + q.b.x) / 2, z: (q.a.z + q.b.z) / 2 }) })).sort((a, b) => a.d - b.d)[0];
  if (g && g.d < 6) return { point: p, label: g.q.name.nom, gateId: g.q.id };
  const z = sim.world.zoneAt(p.x, p.z);
  if (z) return { point: p, label: z.name.nom, zoneId: z.id };
  return { point: p, label: null };
}

export function quickOrders(sim: Sim, gaze: GazeInfo): string[] {
  const out: string[] = [];
  const cmd = sim.squad.command;
  const prop = cmd.pendingProposal();
  if (prop) { out.push(prop.yesLabel === 'Да' ? 'Да, выполняй' : `Да — ${prop.yesLabel.toLowerCase()}`); out.push(prop.noLabel === 'Нет' ? 'Нет' : `Нет — ${prop.noLabel.toLowerCase()}`); }
  const hasPlan = cmd.objectives.some((o) => o.kind !== 'standby');
  if (sim.mission.protect && !hasPlan) out.push('Не пропускайте толпу к администрации');
  if (gaze.gateId) {
    const g = GATES.find((q) => q.id === gaze.gateId)!;
    out.push(g.lockable ? `Заприте ${g.name.acc}` : `Держите ${g.name.acc}`);
  } else if (gaze.zoneId) {
    const z = ZONES.find((q) => q.id === gaze.zoneId)!;
    if (z.type === 'street' || z.type === 'alley' || z.type === 'avenue') out.push('Перекройте эту улицу');
    else if (z.type === 'square') out.push('Контролируйте площадь');
  }
  if (sim.mission.incident && !cmd.objectives.some((o) => o.kind === 'evacuate') && sim.crowd.residentsInside > 0) out.push('Вторая группа — эвакуируйте жилой дом');
  const orgs = [...cmd.picture.orgs.values()].filter((o) => !o.detained && sim.t - o.seen < 60);
  if (orgs.length && !cmd.objectives.some((o) => o.kind === 'detain')) out.push('Задержите организатора, аккуратно');
  if (!cmd.objectives.some((o) => o.kind === 'follow')) out.push('Двое со мной');
  else out.push('Возвращайтесь к своим');
  out.push('Доложите обстановку');
  if (sim.squad.command.alert > 0.5 && sim.posture !== 'calm') out.push('Без силы, не провоцировать');
  if (!cmd.reinforcementRequested && cmd.alert > 0.45) out.push('Запросите подкрепление');
  if (hasPlan && !cmd.objectives.some((o) => o.triggers.some((t) => t.cond === 'breach'))) out.push('Если полезут — докладывать и действовать по ситуации');
  return [...new Set(out)].slice(0, 7);
}

export const EXAMPLES = [
  'Перекройте эту улицу и не пропускайте толпу к административному зданию.',
  'Разделитесь. Основная группа идёт со мной, остальные контролируют площадь.',
  'Следите за переулками. Если заметите организаторов — сообщите мне.',
  'Держите вход. Если кто-то попытается прорваться — сообщите мне и действуйте по ситуации.',
  'Наша задача — вывести людей из здания и восстановить порядок.',
  'Оставайтесь здесь, пока ситуация не стабилизируется.',
];
