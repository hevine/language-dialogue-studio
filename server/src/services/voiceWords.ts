import type { Language, VoiceBoundary, VoiceWord } from '../domain/types';

const SENTENCE_END = /[。．.!?！？…♪]+$/;
const CLAUSE_END = /[、，,；;：:—]+$/;

/** 从词级时间轴聚合出句级边界：字幕按句分块、按词高亮都要用 */
export function sentencesFromWords(words: VoiceWord[]): VoiceBoundary[] {
  const out: VoiceBoundary[] = [];
  let buffer: VoiceWord[] = [];
  const flush = () => {
    if (!buffer.length) return;
    const text = buffer.map((word) => word.text).join('').trim();
    if (text) {
      out.push({
        text,
        offsetMs: buffer[0].startMs,
        durationMs: Math.max(1, buffer[buffer.length - 1].endMs - buffer[0].startMs),
      });
    }
    buffer = [];
  };
  for (const word of words) {
    buffer.push(word);
    if (SENTENCE_END.test(word.text)) flush();
  }
  flush();
  return out;
}

/** 词尾是否是分句点（前端字幕换行优先在这些位置断） */
export function isClauseBreak(text: string): boolean {
  return CLAUSE_END.test(text) || SENTENCE_END.test(text);
}

function tokenize(text: string, language: Language): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (language === 'ja') {
    // 日文没有分词空格：按 1~2 字一块切，标点单独成块，逐块高亮看起来才像卡拉OK
    const chunks: string[] = [];
    const chars = [...trimmed];
    let buffer = '';
    for (const char of chars) {
      if (/[\s]/.test(char)) { if (buffer) { chunks.push(buffer); buffer = ''; } continue; }
      if (/[、。，．.!?！？…ー〜~]/.test(char)) {
        if (buffer) { chunks.push(buffer); buffer = ''; }
        chunks.push(char);
        continue;
      }
      buffer += char;
      if (buffer.length >= 2) { chunks.push(buffer); buffer = ''; }
    }
    if (buffer) chunks.push(buffer);
    return chunks;
  }
  return trimmed.split(/\s+/).filter(Boolean);
}

/**
 * 引擎没有原生词级时间戳时的估算：
 * 句级起点是绝对准确的（每句独立音频），只有句内逐词分配是近似的。
 */
export function estimateWords(text: string, language: Language, durationMs: number, leadMs = 0): VoiceWord[] {
  const tokens = tokenize(text, language);
  if (!tokens.length) return [];
  const start = Math.max(0, Math.min(leadMs, durationMs * 0.4));
  const span = Math.max(120, durationMs - start);
  // 标点不吃时间，实词按字符数加权，尽量贴近真实语速分布
  const weights = tokens.map((token) => {
    if (/^[、。，．.!?！？…ー〜~]+$/.test(token)) return 0.15;
    return language === 'ja' ? Math.max(1, [...token].length) : Math.max(1, token.length * 0.55);
  });
  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  let cursor = start;
  return tokens.map((token, index) => {
    const share = (weights[index] / total) * span;
    const word = { text: token, startMs: Math.round(cursor), endMs: Math.round(cursor + share) };
    cursor += share;
    return word;
  });
}

/** 把任意来源的词级数组规整成升序、无重叠、落在音频范围内的序列 */
export function normalizeWords(words: VoiceWord[], durationMs: number): VoiceWord[] {
  const sorted = words
    .filter((word) => word && typeof word.text === 'string' && word.text.trim())
    .map((word) => ({ text: word.text, startMs: Math.max(0, Math.round(word.startMs)), endMs: Math.max(1, Math.round(word.endMs)) }))
    .sort((a, b) => a.startMs - b.startMs);
  return sorted.map((word, index) => {
    const next = sorted[index + 1];
    const end = next ? Math.min(word.endMs, next.startMs) : word.endMs;
    return { ...word, endMs: Math.max(word.startMs + 30, Math.min(end, durationMs || end)) };
  });
}

/**
 * 原生词级时间轴质量判定。
 *
 * 实测（scripts/check-word-axis.ts、scripts/probe-rejected.ts）：
 *   - 英文给的是真正的单词轴，位置准；只是 MP3 句尾常带 250~400ms 静音，
 *     用「词轴跨度 / 音频时长」去卡会把好句误杀（"Thank you so much!" 只有 62%）。
 *   - 日语、韩语按音节切碎，并且经常整段丢掉尾部时间戳
 *     （日文尾部静音 1.5s 起、长句覆盖只剩 26%；韩文同理），直接用会让字幕停住再猛跳。
 *
 * 所以判据是「轴有没有盖住说话区间」，而不是「有没有铺满音频」：
 * 首尾静音各放宽到 800ms，句中断档不超过 900ms 且不超过整句的 40%。
 */
export function nativeWordsUsable(words: VoiceWord[], durationMs: number): boolean {
  if (words.length < 2 || durationMs <= 0) return false;
  const first = words[0];
  const last = words[words.length - 1];
  if (first.startMs > 800) return false;
  // 这一条挡住的就是「末尾半句没时间戳」：字幕会停在半句话上不动
  if (durationMs - last.endMs > 800) return false;
  let maxGap = 0;
  for (let i = 1; i < words.length; i += 1) {
    maxGap = Math.max(maxGap, words[i].startMs - words[i - 1].endMs);
  }
  return maxGap <= Math.min(900, durationMs * 0.4);
}
