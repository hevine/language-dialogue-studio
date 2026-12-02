import { stepAt, totalDuration, type RouteStep } from './timeline';
import type { GLStage } from './glStage';

export type ExportFormat = 'mp4' | 'webm';

export interface ExportOptions {
  route: RouteStep[];
  stage: GLStage;
  /** 录制时复用播放器的绘制函数，保证导出与预览完全一致（转场进度由它自己按时间算） */
  drawFrame: (index: number, localMs: number) => void;
  onProgress: (percent: number) => void;
  /** 目标容器：能原生录 MP4 就直出，否则先录 WebM 再转 */
  format?: ExportFormat;
}

export interface ExportResult {
  blob: Blob;
  mimeType: string;
  /** 实际录出来的容器，可能和请求的不同（浏览器不支持 MP4 录制时是 webm） */
  container: 'mp4' | 'webm';
}

const WEBM_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
// Chrome 130+ / Safari 支持在 MediaRecorder 里直接出 MP4（H.264 + AAC），命中就不用转码
const MP4_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1.4d0028,mp4a.40.2',
  'video/mp4;codecs=avc1',
  'video/mp4',
];

/** 起录前的预热：音频排程和画面计时都要从同一个时刻开始，否则音画会差出半秒 */
const LEAD_MS = 150;

function supported(candidates: string[]): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

/** 浏览器能不能不转码直接录 MP4 */
export function canRecordMp4(): boolean {
  return Boolean(supported(MP4_TYPES));
}

function pickMimeType(format: ExportFormat): { mimeType: string; container: 'mp4' | 'webm' } {
  if (format === 'mp4') {
    const mp4 = supported(MP4_TYPES);
    if (mp4) return { mimeType: mp4, container: 'mp4' };
  }
  return { mimeType: supported(WEBM_TYPES), container: 'webm' };
}

/**
 * 把整条路线的配音铺成一条完整音轨。
 *
 * 两个关键点：
 * 1. **恒速**。`AudioBufferSourceNode.playbackRate` 一变，声音就变调（Web Audio 没有时间伸缩），
 *    而浏览器 `<audio>` 播放默认 `preservesPitch`，所以以前会出现「预览正常、导出变调」。
 *    画面时长本来就是按音频真实长度算的，根本不需要变速，这里直接写死 1.0。
 * 2. **离线渲染**。用 `OfflineAudioContext` 一次性排好，位置精确到采样，
 *    不会因为主线程卡顿（边画 WebGL 边录）导致某一句被推迟几十毫秒。
 */
async function renderTrack(route: RouteStep[], sampleRate: number, totalMs: number): Promise<AudioBuffer> {
  const length = Math.max(1, Math.ceil(((totalMs + 400) / 1000) * sampleRate));
  const offline = new OfflineAudioContext(2, length, sampleRate);
  let cursorMs = 0;
  const placed: { at: number; buffer: AudioBuffer }[] = [];
  for (const step of route) {
    if (step.audio?.url) {
      try {
        const response = await fetch(step.audio.url);
        const buffer = await offline.decodeAudioData(await response.arrayBuffer());
        placed.push({ at: cursorMs, buffer });
      } catch { /* 单句音频坏了就跳过，不影响整条视频 */ }
    }
    cursorMs += step.durationMs;
  }
  for (const item of placed) {
    const source = offline.createBufferSource();
    source.buffer = item.buffer;
    source.playbackRate.value = 1;
    source.connect(offline.destination);
    source.start(item.at / 1000);
  }
  return offline.startRendering();
}

/** 浏览器端录制：WebGL 画布流 + WebAudio 混音，不需要 ffmpeg */
export async function exportRoute(options: ExportOptions): Promise<ExportResult> {
  const { route, stage, drawFrame, onProgress } = options;
  if (!route.length) throw new Error('还没有可导出的镜头');
  if (!('MediaRecorder' in window)) throw new Error('当前浏览器不支持 MediaRecorder，请用 Chrome 或 Edge');

  const canvasStream = stage.canvas.captureStream(30);
  const audioContext = new AudioContext();
  const destination = audioContext.createMediaStreamDestination();
  canvasStream.addTrack(destination.stream.getAudioTracks()[0]);
  const { mimeType, container } = pickMimeType(options.format ?? 'webm');
  const recorder = new MediaRecorder(canvasStream, mimeType ? { mimeType, videoBitsPerSecond: 3_200_000 } : undefined);
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };

  const total = totalDuration(route);
  // 先离线把整条音轨渲染好。以前是边录边用 source.start() 实时排 15 个节点，
  // 一旦主线程被绘制卡住，后面几句就会被推迟，越走越偏。
  const track = await renderTrack(route, audioContext.sampleRate, total);

  return new Promise((resolve, reject) => {
    let raf = 0;
    recorder.onerror = () => {
      cancelAnimationFrame(raf);
      audioContext.close().catch(() => {});
      reject(new Error('录制失败'));
    };
    recorder.onstop = () => {
      cancelAnimationFrame(raf);
      audioContext.close().catch(() => {});
      canvasStream.getTracks().forEach((track) => track.stop());
      const type = mimeType || (container === 'mp4' ? 'video/mp4' : 'video/webm');
      resolve({ blob: new Blob(chunks, { type }), mimeType: type, container });
    };

    // 音频和画面都从 now + LEAD_MS 这一时刻起步
    const startAt = audioContext.currentTime + LEAD_MS / 1000;
    const source = audioContext.createBufferSource();
    source.buffer = track;
    source.connect(destination);
    source.start(startAt);
    audioContext.resume().catch(() => {});

    // MP4 直录时切片要小一点，部分内核在 200ms 切片下会丢尾帧
    recorder.start(container === 'mp4' ? 100 : 200);
    // 先画第一帧，避免起录到第一帧之间是旧画面
    drawFrame(0, 0);
    const wallStart = performance.now() + LEAD_MS;
    const tick = () => {
      const elapsed = performance.now() - wallStart;
      if (elapsed >= total) {
        onProgress(100);
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      if (elapsed < 0) {
        // 预热期：画面停在第一帧，等音频一起走
        onProgress(0);
        raf = requestAnimationFrame(tick);
        return;
      }
      onProgress(Math.min(100, Math.round((elapsed / total) * 100)));
      const { index, localMs } = stepAt(route, elapsed);
      drawFrame(index, localMs);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
