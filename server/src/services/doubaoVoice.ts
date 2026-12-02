import { randomUUID } from 'node:crypto';
import { AppError, UpstreamError } from '../lib/errors';
import type { Language, VoiceBoundary, VoiceWord } from '../domain/types';
import { normalizeWords, sentencesFromWords } from './voiceWords';

export const DOUBAO_PLAN_URL = 'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional';
export const DOUBAO_PAYG_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
export const DOUBAO_RESOURCE_ID = 'seed-tts-2.0';

/**
 * 官方文档写「字幕时间戳仅支持中英」，但实测 seed-tts-2.0 对日语、韩语同样返回
 * sentence.words（日/韩是逐字切分）。这里一律请求，拿不到时上层会自动退回文本估算。
 */
export function subtitleSupported(language: Language): boolean {
  return language === 'en' || language === 'ja' || language === 'ko';
}

interface Frame {
  code?: number;
  message?: string;
  data?: string | null;
  sentence?: {
    text?: string;
    words?: Array<{ word?: string; startTime?: number; endTime?: number }>;
  };
  usage?: { text_words?: number };
}

export interface DoubaoOptions {
  text: string;
  speaker: string;
  language: Language;
  baseUrl: string;
  apiKey: string;
  /** 语速 -50..100，0 为原速 */
  speed?: number;
  timeoutMs?: number;
}

export interface DoubaoResult {
  mp3: Buffer;
  words: VoiceWord[];
  boundaries: VoiceBoundary[];
  usageChars: number;
}

/** 把火山返回的错误码翻成能直接照做的中文，避免用户对着英文报错猜 */
export function explainDoubaoError(status: number, raw: string): string {
  const code = /"code":\s*"?(\d+)/.exec(raw)?.[1] ?? '';
  if (/AgentPlanDeductNotEnabled|deduction is not enabled/i.test(raw)) {
    return 'Agent Plan 抵扣未开启：去方舟控制台 →「订阅管理 / 抵扣设置」把语音模型（doubao-seed-tts-2.0）的抵扣打开，再回来试听。';
  }
  if (/Invalid X-Api-Key|45000010/i.test(raw)) {
    return '这把 Key 打不通当前语音端点：豆包语音要「Agent Plan 专属 Key」配 /api/v3/plan/tts/unidirectional，按量 Key 配 /api/v3/tts/unidirectional。';
  }
  if (/speaker permission denied|45000000/i.test(raw)) {
    return '该音色没有权限：音色未开通，或与资源 id 版本不匹配（2.0 音色必须配 seed-tts-2.0）。';
  }
  if (/resource ID is mismatched|55000000/i.test(raw)) {
    return '这个音色不属于 seed-tts-2.0：音色 ID 要取自「语音合成 2.0」的音色列表（一般以 _bigtts 结尾），1.0 或其它模型的 ID 用不了。';
  }
  if (/quota exceeded|concurrency/i.test(raw)) {
    return '语音合成额度或并发用完了，稍后重试，或在控制台确认剩余额度。';
  }
  if (/TTSExceededTextLimit|40402003/i.test(raw)) {
    return '这句文本太长，超过语音合成单次上限，请拆成两句台词。';
  }
  if (status === 401 || status === 403) {
    return '语音合成鉴权失败：检查专属 API Key 是否已填、是否过期。';
  }
  return `豆包语音合成失败（HTTP ${status}${code ? ` / code ${code}` : ''}）：${raw.slice(0, 200)}`;
}

export async function doubaoSynthesize(options: DoubaoOptions): Promise<DoubaoResult> {
  const { text, speaker, language, baseUrl, apiKey } = options;
  const url = baseUrl.replace(/\/+$/, '');
  const body = {
    user: { uid: 'languagetv' },
    req_params: {
      text,
      speaker,
      audio_params: {
        format: 'mp3',
        sample_rate: 24000,
        speech_rate: Math.max(-50, Math.min(100, Math.round(options.speed ?? 0))),
        // 实测英/日/韩都会返回 sentence.words，拿不到时上层按文本估算
        enable_subtitle: subtitleSupported(language),
      },
      additions: JSON.stringify({ explicit_language: language === 'en' ? 'en' : language === 'ja' ? 'ja' : 'ko' }),
    },
  };

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Api-Key': apiKey,
        'X-Api-Resource-Id': DOUBAO_RESOURCE_ID,
        'X-Api-Request-Id': randomUUID(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 90_000),
    });
  } catch (error) {
    throw new UpstreamError(`豆包语音合成连接失败：${error instanceof Error ? error.message : String(error)}`);
  }

  const raw = await response.text();
  if (!response.ok) {
    throw new AppError(explainDoubaoError(response.status, raw), {
      code: 'TTS_DOUBAO_FAILED', status: 502, expose: true,
      details: { status: response.status, logid: response.headers.get('x-tt-logid') ?? '' },
    });
  }

  let audio = Buffer.alloc(0);
  const words: VoiceWord[] = [];
  let usageChars = 0;
  let failure = '';
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let frame: Frame;
    try { frame = JSON.parse(trimmed) as Frame; } catch { continue; }
    if (typeof frame.code === 'number' && frame.code !== 0 && frame.code !== 20000000) {
      failure = explainDoubaoError(200, trimmed);
      break;
    }
    if (frame.data) audio = Buffer.concat([audio, Buffer.from(frame.data, 'base64')]);
    if (frame.sentence?.words?.length) {
      for (const word of frame.sentence.words) {
        const label = (word.word ?? '').trim();
        if (!label) continue;
        words.push({
          text: label,
          startMs: Math.round((word.startTime ?? 0) * 1000),
          endMs: Math.round((word.endTime ?? 0) * 1000),
        });
      }
    }
    if (frame.usage?.text_words) usageChars = frame.usage.text_words;
  }

  if (failure) {
    throw new AppError(failure, { code: 'TTS_DOUBAO_FAILED', status: 502, expose: true, details: { raw: raw.slice(0, 400) } });
  }
  if (!audio.length) {
    // 自定义音色 ID 打错或未开通时，火山就是回一串空帧，这里给出能照做的解释
    throw new AppError('豆包没有返回音频：多半是这个音色 ID 在当前资源下不存在或未开通（自定义音色请先在控制台开通并核对拼写），也可能这句文本里没有可朗读的内容。', {
      code: 'TTS_DOUBAO_EMPTY', status: 502, expose: true, details: { raw: raw.slice(0, 400) },
    });
  }

  const normalized = normalizeWords(words, 0);
  return {
    mp3: audio,
    words: normalized,
    boundaries: sentencesFromWords(normalized),
    usageChars: usageChars || text.length,
  };
}
