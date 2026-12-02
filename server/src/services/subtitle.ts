import type { Project } from '../domain/types';

/** 句间停顿，与前端 timeline.stepDuration 的间隙保持一致 */
export const SHOT_GAP_MS = 260;

function stamp(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export interface SubtitleCue {
  index: number;
  turnId: string;
  startMs: number;
  endMs: number;
  text: string;
  translation: string;
}

/**
 * 字幕轨：每句一条，起止时间直接来自该句音频的真实时长，
 * 与播放器/导出用的是同一套累加规则，因此三者严格一致。
 */
export function buildCues(project: Project): SubtitleCue[] {
  const lines = new Map((project.voice?.lines ?? []).map((line) => [line.turnId, line]));
  let cursor = 0;
  const cues: SubtitleCue[] = [];
  for (const turn of project.script?.turns ?? []) {
    const line = lines.get(turn.id);
    const duration = line?.durationMs ?? fallbackDuration(turn.text);
    cues.push({
      index: cues.length + 1,
      turnId: turn.id,
      startMs: cursor,
      endMs: cursor + duration,
      text: turn.text,
      translation: turn.translation,
    });
    cursor += duration + SHOT_GAP_MS;
  }
  return cues;
}

function fallbackDuration(text: string): number {
  return Math.max(1100, Math.min(6500, text.replace(/\s/g, '').length * 180 + 500));
}

/** 导出 SRT：第一行目标语言，第二行中文译文（双语字幕，方便对照跟读） */
export function buildSrt(project: Project): string {
  return buildCues(project)
    .map((cue) => {
      const body = cue.translation.trim() ? `${cue.text}\n${cue.translation}` : cue.text;
      return `${cue.index}\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${body}`;
    })
    .join('\n\n') + '\n';
}

/** 导出 WebVTT：浏览器 <track> 直接可用 */
export function buildVtt(project: Project): string {
  const body = buildCues(project)
    .map((cue) => {
      const line = cue.translation.trim() ? `${cue.text}\n${cue.translation}` : cue.text;
      return `${stamp(cue.startMs).replace(',', '.')} --> ${stamp(cue.endMs).replace(',', '.')}\n${line}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}
