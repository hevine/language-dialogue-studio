/**
 * 字幕轨的纯格式层：服务端默认路线与前端当前路线共用，
 * 时间码写法、双语排版只有这一份实现。
 */
export interface CueStep {
  turnId: string;
  text: string;
  translation: string;
  startMs: number;
  durationMs: number;
}

export interface SubtitleCue extends CueStep {
  index: number;
  endMs: number;
}

export function stamp(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function cuesFromSteps(steps: CueStep[]): SubtitleCue[] {
  return steps.map((step, index) => ({
    index: index + 1,
    ...step,
    endMs: step.startMs + step.durationMs,
  }));
}

/** 第一行目标语言，第二行中文译文（双语字幕，方便对照跟读） */
export function srtFromCues(cues: SubtitleCue[]): string {
  return cues
    .map((cue) => {
      const body = cue.translation.trim() ? `${cue.text}\n${cue.translation}` : cue.text;
      return `${cue.index}\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${body}`;
    })
    .join('\n\n') + '\n';
}

/** 浏览器 <track> 直接可用 */
export function vttFromCues(cues: SubtitleCue[]): string {
  const body = cues
    .map((cue) => {
      const line = cue.translation.trim() ? `${cue.text}\n${cue.translation}` : cue.text;
      return `${stamp(cue.startMs).replace(',', '.')} --> ${stamp(cue.endMs).replace(',', '.')}\n${line}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}
