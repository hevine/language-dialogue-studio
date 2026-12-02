import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { AppError } from '../lib/errors';

/**
 * WebM → MP4 的本地转码。
 *
 * 浏览器能不能直接录 MP4 取决于内核（Chrome 130+ / Safari 可以），
 * 不能的时候就把 WebM 传上来，用本机 ffmpeg 出一份 H.264 + AAC 的 MP4，
 * 这样任何平台都能拿到「能直接发出去」的文件。
 */

export interface FfmpegInfo {
  ok: boolean;
  version: string;
  path: string;
}

let cached: FfmpegInfo | null = null;

function run(bin: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString().slice(-4000); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

/** 探测本机 ffmpeg，结果缓存（重启服务才会重新探测） */
export async function ffmpegInfo(): Promise<FfmpegInfo> {
  if (cached) return cached;
  const bin = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    const result = await run(bin, ['-version'], 8000);
    const first = result.stdout.split('\n')[0]?.trim() ?? '';
    cached = { ok: result.code === 0, version: first.replace(/^ffmpeg version\s*/i, ''), path: bin };
  } catch {
    cached = { ok: false, version: '', path: bin };
  }
  return cached;
}

function tmpDir(): string {
  const dir = path.join(env.dataDir, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export interface TranscodeResult {
  mp4: Buffer;
  ms: number;
  width: number;
  height: number;
}

/**
 * @param input 浏览器录出来的 WebM（VP8/VP9 + Opus）
 * @param fps 目标帧率，浏览器录制固定 30
 */
export async function webmToMp4(input: Buffer, fps = 30): Promise<TranscodeResult> {
  const info = await ffmpegInfo();
  if (!info.ok) {
    throw new AppError('本机没有找到 ffmpeg，无法转成 MP4。装一个（brew install ffmpeg）或在设置里把 FFMPEG_PATH 指过去；也可以直接导出 WebM。', {
      code: 'FFMPEG_MISSING', status: 501, expose: true,
    });
  }
  if (!input.length) throw new AppError('上传的视频是空的', { code: 'EMPTY_UPLOAD', status: 400, expose: true });
  if (input.length > 800 * 1024 * 1024) throw new AppError('视频超过 800MB，请分成几段导出', { code: 'TOO_LARGE', status: 413, expose: true });

  const id = randomUUID();
  const dir = tmpDir();
  const src = path.join(dir, `${id}.webm`);
  const dst = path.join(dir, `${id}.mp4`);
  const started = Date.now();
  try {
    fs.writeFileSync(src, input, { mode: 0o600 });
    // yuv420p + faststart：iOS/微信/剪辑软件都能直接播；crf 20 肉眼无损但文件不大
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', src,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(fps),
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
      '-movflags', '+faststart',
      dst,
    ];
    const result = await run(info.path, args, 10 * 60_000);
    if (result.code !== 0 || !fs.existsSync(dst)) {
      throw new AppError(`转码失败：${result.stderr.trim().slice(-300) || `ffmpeg 退出码 ${result.code}`}`, {
        code: 'TRANSCODE_FAILED', status: 502, expose: true,
      });
    }
    const mp4 = fs.readFileSync(dst);
    return { mp4, ms: Date.now() - started, width: 1280, height: 720 };
  } finally {
    for (const file of [src, dst]) { try { fs.unlinkSync(file); } catch { /* 清理失败不影响结果 */ } }
  }
}
