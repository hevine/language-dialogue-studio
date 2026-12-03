import { cuesFromSteps, srtFromCues, vttFromCues } from '@server/domain/subtitles';
import { downloadBlob } from './exporter';
import type { RouteStep } from './timeline';

export type SubtitleFormat = 'srt' | 'vtt';

/**
 * 用播放器/导出同一条 route 生成字幕：分支选择、剪辑器的顺序/停用、
 * 画面停留倍率都已经体现在 route 的 startMs 里。
 *
 * 单条字幕仍按「音频真实时长」结束、句间留 260ms 空白，与服务端默认路线
 * 的旧约定保持一致；画面停留倍率只会推迟下一句的起点。
 */
export function subtitleText(route: RouteStep[], format: SubtitleFormat): string {
  const cues = cuesFromSteps(route.map((step) => ({
    turnId: step.turn.id,
    text: step.turn.text,
    translation: step.turn.translation,
    startMs: step.startMs,
    durationMs: step.audio?.durationMs ?? step.durationMs,
  })));
  return format === 'vtt' ? vttFromCues(cues) : srtFromCues(cues);
}

export function downloadRouteSubtitles(route: RouteStep[], title: string | undefined, format: SubtitleFormat): void {
  const type = format === 'vtt' ? 'text/vtt;charset=utf-8' : 'application/x-subrip;charset=utf-8';
  const name = `${(title || 'dialogue').replace(/[\\/:*?"<>|]/g, '_')}.${format}`;
  downloadBlob(new Blob([subtitleText(route, format)], { type }), name);
}
