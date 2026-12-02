import type { TimelineItem } from '../store';
import type { CameraMove, Transition, Turn, Shot, VoiceLine } from '@server/domain/types';
import { isMonotone, rhythmCamera, rhythmTransition } from '@server/domain/rhythm';

/** 每个镜头的实际运镜与转场：分镜稿写死时以分镜稿为准，全片过于单一时按节奏补 */
export interface ShotMotion {
  transition: Transition;
  cameraMove: CameraMove;
  /** true = 分镜稿没给出变化，这一条是按节奏自动补的（播放器里可以关掉） */
  auto: boolean;
}

export interface RouteStep {
  turn: Turn;
  shot: Shot | null;
  audio: VoiceLine | null;
  startMs: number;
  durationMs: number;
  motion: ShotMotion;
}

/** 句间停顿：字幕/时间码/导出三处共用，改一处即全部一致 */
export const SHOT_GAP_MS = 260;

/**
 * 转场时长（毫秒）。以前所有转场共用一个 520ms 的线性混合，
 * 两端速度突变，看起来像「跳了一下」；现在按种类分档，并在着色器里缓入缓出。
 */
export const TRANSITION_MS: Record<Transition, number> = {
  cut: 0,
  dissolve: 560,
  wipe: 500,
  iris: 620,
};

/** 句尾至少留给音频的余量：剪辑器把画面压得再短，也不能把这句话切断 */
const MIN_TAIL_MS = 120;

export function stepDuration(item: TimelineItem): number {
  // durationMs 现在是音频真实时长（服务端解析 mp3 帧得出），加固定间隙做呼吸
  if (item.audio?.durationMs) {
    const base = item.audio.durationMs + SHOT_GAP_MS;
    const hold = item.holdScale && item.holdScale !== 1 ? Math.round(base * item.holdScale) : base;
    // 画面可以为了「多停一会儿」变长；但要压短时不能压到比音频还短，
    // 因为音频导出时恒速播放，画面短了只能截断声音（截断比多等一会儿难听得多）
    return Math.max(hold, item.audio.durationMs + MIN_TAIL_MS);
  }
  const text = item.turn.text.replace(/\s/g, '');
  return Math.max(1100, Math.min(6500, text.length * 180 + 500));
}

/** 当前镜头已经走过的转场比例：0 = 还在上一镜，1 = 完全是这一镜 */
export function transitionProgressFor(localMs: number, step: RouteStep): number {
  const span = TRANSITION_MS[step.motion.transition] ?? 0;
  if (!span) return 1;
  return Math.max(0, Math.min(1, localMs / span));
}

/** 按镜头类型与说话人位置挑运镜，避免整片一动不动（规则在 @server/domain/rhythm，服务端也在用） */
function cameraOf(route: RouteStep[], i: number): CameraMove {
  const step = route[i];
  const shot = step.shot;
  const speakerX = shot?.characters.find((c) => c.id === step.turn.speaker)?.x ?? 0.5;
  return rhythmCamera(i, shot?.shotType ?? 'two-shot', speakerX);
}

function transitionAt(route: RouteStep[], i: number): Transition {
  return rhythmTransition(i, route[i].shot, route[i - 1]?.shot ?? null);
}

/**
 * 分镜模型经常整片都返回 cut + static（实测两个真实项目 25/25 镜都是这样），
 * 导出的片子就成了一页页硬切的幻灯片。这里只在「整片确实单调」时补节奏：
 * 单条 shot 自己的写法正常时一律不动。
 */
export function applyRhythm(route: RouteStep[], enabled = true): RouteStep[] {
  if (!enabled || route.length < 2) return route;
  const flatTransition = isMonotone(route.map((s) => s.shot?.transition ?? 'dissolve'), 'cut');
  const flatCamera = isMonotone(route.map((s) => s.shot?.cameraMove ?? 'static'), 'static');
  route.forEach((step, i) => {
    const transition = flatTransition ? transitionAt(route, i) : (step.shot?.transition ?? 'dissolve');
    const cameraMove = flatCamera ? cameraOf(route, i) : (step.shot?.cameraMove ?? 'static');
    step.motion = {
      transition,
      cameraMove,
      auto: flatTransition || flatCamera,
    };
  });
  return route;
}

/** 根据观众已选分支构造一条可播放的路线 */
export function buildRoute(
  items: TimelineItem[],
  choices: Record<string, string>,
  options: { rhythm?: boolean } = {},
): RouteStep[] {
  if (!items.length) return [];
  const byId = new Map(items.map((item, index) => [item.turn.id, { item, index }]));
  const route: RouteStep[] = [];
  let current = items[0].turn.id;
  const seen = new Set<string>();
  let cursor = 0;
  let startMs = 0;
  while (current && !seen.has(current) && route.length < 60) {
    seen.add(current);
    const found = byId.get(current);
    if (!found) break;
    const { item, index } = found;
    const durationMs = stepDuration(item);
    route.push({
      turn: item.turn,
      shot: item.shot,
      audio: item.audio,
      startMs,
      durationMs,
      motion: { transition: item.shot?.transition ?? 'dissolve', cameraMove: item.shot?.cameraMove ?? 'static', auto: false },
    });
    startMs += durationMs;
    cursor = index;
    const choicesHere = item.turn.choices;
    const selected = choicesHere?.find((choice) => choice.id === choices[current]);
    current = selected?.nextTurnId
      ?? item.turn.nextTurnId
      ?? items[cursor + 1]?.turn.id
      ?? '';
  }
  return applyRhythm(route, options.rhythm ?? true);
}

export function totalDuration(route: RouteStep[]): number {
  return route.reduce((sum, step) => sum + step.durationMs, 0);
}

export function stepAt(route: RouteStep[], elapsedMs: number): { index: number; localMs: number } {
  if (!route.length) return { index: 0, localMs: 0 };
  let cursor = elapsedMs;
  for (let i = 0; i < route.length; i += 1) {
    if (cursor < route[i].durationMs) return { index: i, localMs: cursor };
    cursor -= route[i].durationMs;
  }
  return { index: route.length - 1, localMs: route[route.length - 1].durationMs };
}

export function transitionOf(step: RouteStep): Transition {
  return step.motion.transition;
}

/** 秒级时间码，故事板/剪辑器显示「这句占多长时间」 */
export function timecode(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const minutes = Math.floor(total / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

export function timeTint(time: string): { tint: [number, number, number]; amount: number } {
  if (time === 'night') return { tint: [0.82, 0.88, 1.12], amount: 0.2 };
  if (time === 'evening') return { tint: [1.14, 0.96, 0.86], amount: 0.16 };
  if (time === 'morning') return { tint: [1.06, 1.02, 0.94], amount: 0.1 };
  return { tint: [1, 1, 1], amount: 0 };
}
