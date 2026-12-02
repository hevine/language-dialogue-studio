/**
 * 词级时间轴质量体检：同一句话分别用当前引擎合成，看原生词轴能不能用。
 *
 * 判定标准（server/src/services/voiceWords.ts 的 nativeWordsUsable）：
 *   - 句首静音 <= 800ms、句尾静音 <= 800ms（末尾丢半句会字幕卡住）
 *   - 句中断档 <= min(900ms, 40% 时长)
 *
 * 跑法：npx tsx scripts/check-word-axis.ts
 */
import { env } from '../server/src/config/env';
import { doubaoSynthesize, subtitleSupported } from '../server/src/services/doubaoVoice';
import { mp3DurationMs } from '../server/src/lib/mp3';
import { voiceRuntime } from '../server/src/services/store';
import { estimateWords, nativeWordsUsable, normalizeWords } from '../server/src/services/voiceWords';
import type { Language } from '../server/src/domain/types';

void env;

const CASES: Array<{ language: Language; voiceId: string; text: string }> = [
  { language: 'en', voiceId: 'en_female_allison_uranus_bigtts', text: 'Excuse me, where is the station? I need to catch the last train.' },
  { language: 'ja', voiceId: 'zh_female_vv_uranus_bigtts', text: '先ほどの進捗を報告します。' },
  { language: 'ja', voiceId: 'zh_female_vv_uranus_bigtts', text: 'この機能は来週の水曜日までに完成させますので、ご安心ください。' },
  { language: 'ko', voiceId: 'zh_female_vv_uranus_bigtts', text: '어제 작업한 내용을 보고드리겠습니다.' },
];

function stats(words: Array<{ startMs: number; endMs: number }>, durationMs: number) {
  if (!words.length) return { cover: '0%', gap: 0 };
  const span = words[words.length - 1].endMs - words[0].startMs;
  let gap = 0;
  for (let i = 1; i < words.length; i += 1) gap = Math.max(gap, words[i].startMs - words[i - 1].endMs);
  return { cover: `${((span / durationMs) * 100).toFixed(0)}%`, gap };
}

const runtime = voiceRuntime();
if (!runtime || runtime.engine !== 'doubao') {
  console.log('当前引擎不是豆包，跳过（先在设置里切到豆包 TTS 2.0）');
  process.exit(0);
}

console.log(`引擎 ${runtime.engine} · ${runtime.baseUrl}\n`);
for (const item of CASES) {
  const started = Date.now();
  try {
    const result = await doubaoSynthesize({
      text: item.text, speaker: item.voiceId, language: item.language,
      baseUrl: runtime.baseUrl, apiKey: runtime.apiKey, speed: runtime.speed,
    });
    const durationMs = mp3DurationMs(result.mp3);
    const raw = normalizeWords(result.words, durationMs);
    const ok = nativeWordsUsable(raw, durationMs);
    const nativeStats = stats(raw, durationMs);
    const estimated = estimateWords(item.text, item.language, durationMs, 100);
    const estStats = stats(estimated, durationMs);
    console.log(`[${item.language}] ${item.text}`);
    console.log(`  音频 ${durationMs}ms · 原生词 ${raw.length} 个 · 覆盖 ${nativeStats.cover} · 最大断档 ${nativeStats.gap}ms · 字幕 ${subtitleSupported(item.language) ? '请求了词级' : '未请求'} · ${Date.now() - started}ms`);
    console.log(`  采纳：${ok ? '原生词轴（逐词高亮）' : '估算轴'}${ok ? '' : `  ← 原生覆盖 ${nativeStats.cover} / 断档 ${nativeStats.gap}ms 不合格`}`);
    if (!ok) console.log(`  估算词 ${estimated.length} 个 · 覆盖 ${estStats.cover} · 最大断档 ${estStats.gap}ms`);
    console.log('');
  } catch (error) {
    console.log(`[${item.language}] 失败：${error instanceof Error ? error.message : String(error)}\n`);
  }
}
