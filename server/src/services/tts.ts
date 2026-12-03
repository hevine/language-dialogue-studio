import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { env } from '../config/env';
import { UpstreamError, ValidationError } from '../lib/errors';
import { mp3DurationMs } from '../lib/mp3';
import type { Language, TtsEngine, VoiceBoundary, VoiceWord } from '../domain/types';
import { findVoice, VOICE_SAMPLES } from '../resources/catalog';
import { getSettings, sampleAudioPath, voiceRuntime, writeAudio } from './store';
import { doubaoSynthesize, subtitleSupported } from './doubaoVoice';
import { estimateWords, nativeWordsUsable, normalizeWords, sentencesFromWords } from './voiceWords';

const scriptPath = path.join(env.rootDir, 'scripts', 'edge_tts_timeline.py');

/** 同级宝典项目的配音环境：六个项目平铺时它就在 ../waiyu-baodian */
const SIBLING_PYTHON = '../waiyu-baodian/.voice-venv/bin/python';

/** 配置里的相对路径以本项目根目录为基准，这样 settings.json 可以存换机器不用改的写法 */
function resolveConfigured(p: string): string {
  const trimmed = p.trim();
  return trimmed && !path.isAbsolute(trimmed) ? path.resolve(env.rootDir, trimmed) : trimmed;
}

/**
 * 配音解释器的查找顺序：设置里填的（支持相对路径）→ 本项目 .voice-venv
 * → 同级宝典的 .voice-venv → PATH 上的 python3。
 * 平铺目录下后两者都不需要任何配置。
 */
export function resolvePython(): string {
  const configured = resolveConfigured(getSettings().edgeTtsPython);
  if (configured) return configured;
  const local = path.join(env.rootDir, '.voice-venv', 'bin', 'python');
  if (fs.existsSync(local)) return local;
  const sibling = path.resolve(env.rootDir, SIBLING_PYTHON);
  if (fs.existsSync(sibling)) return sibling;
  return 'python3';
}

function runPython(args: string[], payload?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolvePython(), args, { cwd: env.rootDir });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(stderr.trim().slice(0, 500) || `python 退出码 ${code}`));
      else resolve(stdout);
    });
    if (payload) child.stdin.write(payload, 'utf8');
    child.stdin.end();
  });
}

export async function ttsProbe(): Promise<{ ok: boolean; python: string; message: string }> {
  const python = resolvePython();
  try {
    const version = (await runPython([scriptPath, '--probe'])).trim();
    return { ok: true, python, message: `edge-tts ${version} 可用` };
  } catch (error) {
    return { ok: false, python, message: error instanceof Error ? error.message : String(error) };
  }
}

export interface SynthResult {
  url: string;
  /** 音频真实时长（mp3 帧解析），时间轴以它为准 */
  durationMs: number;
  boundaries: VoiceBoundary[];
  words: VoiceWord[];
  estimatedWords: boolean;
  speechStartMs: number;
  provider: TtsEngine;
}

export interface SynthOptions {
  text: string;
  voiceId: string;
  language: Language;
  /** Edge 参数：带符号百分比 / 赫兹 */
  edgeRate?: string;
  edgePitch?: string;
  /** 豆包参数：-50..100 */
  speed?: number;
  /** 情绪会额外叠一点豆包语速 */
  emotion?: string;
  /** 试听场景：拿到 mp3 但不落进项目目录 */
  capture?: (mp3: Buffer) => void;
}

interface EdgePayload {
  audioBase64?: string;
  boundaries?: Array<{ text: string; offsetMs: number; durationMs: number }>;
  words?: Array<{ text: string; offsetMs: number; durationMs: number }>;
}

/** 语音合成统一出口：按音色所属引擎走 Edge 或豆包，产物统一成「真实时长 + 词级时间轴」 */
export async function synthesizeLine(projectId: string, turnId: string, options: SynthOptions): Promise<SynthResult> {
  const voice = findVoice(options.language, options.voiceId);
  const provider: TtsEngine = voice?.provider ?? 'edge';
  const runtime = voiceRuntime();

  if (provider === 'doubao') {
    if (!runtime) {
      throw new ValidationError('豆包语音还没配 Key：去「设置 → 配音引擎」填「语音专用 Key」（图像那把 Key 只给关键帧出图用）');
    }
    if (runtime.engine !== 'doubao') {
      throw new ValidationError('这个音色属于豆包语音合成，请先在设置里把配音引擎切到「豆包 TTS 2.0」');
    }
    const result = await doubaoSynthesize({
      text: options.text,
      speaker: options.voiceId,
      language: options.language,
      baseUrl: runtime.baseUrl,
      apiKey: runtime.apiKey,
      speed: doubaoEmotionSpeed(options.speed ?? runtime.speed, options.emotion),
    });
    const durationMs = mp3DurationMs(result.mp3) || Math.max(600, Math.round(result.mp3.length / 6));
    const url = options.capture ? '' : writeAudio(projectId, turnId, result.mp3);
    options.capture?.(result.mp3);
    const rawDoubao = result.words.length ? normalizeWords(result.words, durationMs) : [];
    // 豆包日韩的原生轴经常只覆盖前 20%~60%，这种不如均匀估算，见 nativeWordsUsable 注释
    const words = nativeWordsUsable(rawDoubao, durationMs) ? rawDoubao : [];
    const estimated = !words.length;
    const finalWords = estimated ? estimateWords(options.text, options.language, durationMs, 100) : words;
    const boundaries = result.boundaries.length ? result.boundaries : sentencesFromWords(finalWords);
    return {
      url, durationMs, boundaries, words: finalWords,
      estimatedWords: estimated, speechStartMs: finalWords[0]?.startMs ?? 0, provider: 'doubao',
    };
  }

  const payload = JSON.stringify({
    input: options.text,
    voice: options.voiceId,
    rate: options.edgeRate ?? voice?.rate ?? '+0%',
    pitch: options.edgePitch ?? voice?.pitch ?? '+0Hz',
    // 词级时间轴：字幕逐词高亮、句级分块都由它推出来
    boundary: 'WordBoundary',
  });
  let raw: string;
  try {
    raw = await runPython([scriptPath], payload);
  } catch (error) {
    throw new UpstreamError(`Edge TTS 不可用：${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: EdgePayload;
  try { parsed = JSON.parse(raw) as EdgePayload; } catch { throw new UpstreamError('Edge TTS 返回了无法解析的结果'); }
  if (!parsed.audioBase64) throw new UpstreamError('Edge TTS 没有返回音频');
  const mp3 = Buffer.from(parsed.audioBase64, 'base64');
  if (mp3.length === 0) throw new UpstreamError('Edge TTS 返回了空音频');
  const url = options.capture ? '' : writeAudio(projectId, turnId, mp3);
  options.capture?.(mp3);

  // 关键修复：以前 durationMs 取 boundary 之和，漏掉句首句尾静音，导致字幕逐句越来越偏
  const durationMs = mp3DurationMs(mp3) || Math.max(600, Math.round(mp3.length / 14));
  const rawWords = (parsed.words ?? []).map((word) => ({
    text: word.text,
    startMs: word.offsetMs,
    endMs: word.offsetMs + word.durationMs,
  }));
  const words = rawWords.length ? normalizeWords(rawWords, durationMs) : [];
  const estimated = !words.length;
  const finalWords = estimated ? estimateWords(options.text, options.language, durationMs, 100) : words;
  const boundaries = parsed.boundaries?.length ? parsed.boundaries : sentencesFromWords(finalWords);
  return {
    url, durationMs, boundaries, words: finalWords,
    estimatedWords: estimated, speechStartMs: finalWords[0]?.startMs ?? 0, provider: 'edge',
  };
}

/** 情绪对豆包语速的轻微叠加（-50..100 口径） */
export function doubaoEmotionSpeed(base: number, emotion?: string): number {
  const delta = emotion === 'surprised' ? 12 : emotion === 'angry' ? 8
    : emotion === 'thinking' || emotion === 'sad' ? -10 : 0;
  return Math.max(-50, Math.min(100, Math.round(base + delta)));
}

/** 设置页试听：按音色所属引擎合成，写到 samples 目录由 /tts/sample 提供 */
export async function synthesizeSample(language: Language, voiceId: string): Promise<{ url: string; durationMs: number; provider: TtsEngine; words: number }> {
  const voice = findVoice(language, voiceId);
  if (!voice) throw new ValidationError('音色不存在');
  let mp3: Buffer | null = null;
  const result = await synthesizeLine('sample', 'sample', {
    text: VOICE_SAMPLES[language],
    voiceId,
    language,
    edgeRate: voice.rate,
    edgePitch: voice.pitch,
    capture: (buffer) => { mp3 = buffer; },
  });
  if (!mp3) throw new UpstreamError('试听没有拿到音频');
  fs.writeFileSync(sampleAudioPath(language, voiceId), mp3, { mode: 0o600 });
  return {
    url: `/api/tts/sample/${language}/${encodeURIComponent(voiceId)}.mp3`,
    durationMs: result.durationMs,
    provider: result.provider,
    words: result.words.length,
  };
}

/** 情绪对语速的轻微调节，让同一角色的不同台词不那么平 */
export function rateForEmotion(emotion: string): string {
  if (emotion === 'surprised') return '+12%';
  if (emotion === 'angry') return '+8%';
  if (emotion === 'thinking' || emotion === 'sad') return '-10%';
  return '+0%';
}

export { subtitleSupported };
