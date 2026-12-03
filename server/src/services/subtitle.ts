import type { Project } from '../domain/types';
import { walkRoute } from '../domain/route';
import { cuesFromSteps, srtFromCues, vttFromCues, type CueStep, type SubtitleCue } from '../domain/subtitles';

export type { SubtitleCue } from '../domain/subtitles';

/** 句间停顿，与前端 timeline.stepDuration 的间隙保持一致 */
export const SHOT_GAP_MS = 260;

/**
 * 默认路线字幕：没有观众分支选择时，只包含沿 nextTurnId 真正会播到的句子，
 * 分支备选句不会混进来。播放器/导出按当前所选分支在浏览器端用同一套
 * walkRoute + 字幕格式层生成，两边不会各算各的。
 */
export function buildCues(project: Project): SubtitleCue[] {
  const lines = new Map((project.voice?.lines ?? []).map((line) => [line.turnId, line]));
  let cursor = 0;
  const steps: CueStep[] = walkRoute(project.script?.turns ?? []).map((turn) => {
    const line = lines.get(turn.id);
    const durationMs = line?.durationMs ?? fallbackDuration(turn.text);
    const step = {
      turnId: turn.id,
      text: turn.text,
      translation: turn.translation,
      startMs: cursor,
      durationMs,
    };
    cursor += durationMs + SHOT_GAP_MS;
    return step;
  });
  return cuesFromSteps(steps);
}

function fallbackDuration(text: string): number {
  return Math.max(1100, Math.min(6500, text.replace(/\s/g, '').length * 180 + 500));
}

export function buildSrt(project: Project): string {
  return srtFromCues(buildCues(project));
}

export function buildVtt(project: Project): string {
  return vttFromCues(buildCues(project));
}
