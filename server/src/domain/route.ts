import type { Turn } from './types';

/**
 * 沿分支图走一条可播放路线：观众选了分支就走选中项，没选就走 turn.nextTurnId，
 * 再退回 turns 数组里的下一句。播放器、导出、字幕共用这一份判断。
 */
export function walkRoute(turns: Turn[], choices: Record<string, string> = {}, limit = 60): Turn[] {
  if (!turns.length) return [];
  const byId = new Map(turns.map((turn, index) => [turn.id, index]));
  const route: Turn[] = [];
  const seen = new Set<string>();
  let index = 0;

  while (index >= 0 && index < turns.length && route.length < limit) {
    const turn = turns[index];
    if (seen.has(turn.id)) break;
    seen.add(turn.id);
    route.push(turn);

    const selected = turn.choices?.find((choice) => choice.id === choices[turn.id]);
    const nextId = selected?.nextTurnId ?? turn.nextTurnId ?? turns[index + 1]?.id ?? '';
    index = nextId ? byId.get(nextId) ?? -1 : -1;
  }

  return route;
}
