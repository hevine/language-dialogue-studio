/**
 * 一次性排查：把项目里「被判为估算」的句子重新合成，打印原生词轴真实指标，
 * 用来区分「豆包没给」和「门限误杀」。
 * 跑法：npx tsx scripts/probe-rejected.ts <projectId> [language]
 */
import fs from 'node:fs';
import { doubaoSynthesize } from '../server/src/services/doubaoVoice';
import { mp3DurationMs } from '../server/src/lib/mp3';
import { getProject, voiceRuntime } from '../server/src/services/store';
import { nativeWordsUsable, normalizeWords } from '../server/src/services/voiceWords';
import type { Language } from '../server/src/domain/types';

async function main() {
  const projectId = process.argv[2];
  const project = getProject(projectId);
  const language = (process.argv[3] ?? project.language) as Language;
  const runtime = voiceRuntime();
  if (!runtime) throw new Error('还没有配置豆包 key');
  const turns = new Map((project.script?.turns ?? []).map((turn) => [turn.id, turn.text]));
  const rejected = (project.voice?.lines ?? []).filter((line) => line.estimatedWords);
  console.log(`${projectId} · ${language} · 被估算了 ${rejected.length} 句\n`);
  for (const line of rejected) {
    const text = turns.get(line.turnId) ?? '';
    const voiceId = line.voiceId ?? '';
    const result = await doubaoSynthesize({
      text, speaker: voiceId, language, baseUrl: runtime.baseUrl, apiKey: runtime.apiKey, speed: runtime.speed,
    });
    const durationMs = mp3DurationMs(result.mp3);
    const words = normalizeWords(result.words, durationMs);
    const span = words.length ? words[words.length - 1].endMs - words[0].startMs : 0;
    let gap = 0;
    for (let i = 1; i < words.length; i += 1) gap = Math.max(gap, words[i].startMs - words[i - 1].endMs);
    console.log(JSON.stringify(text));
    console.log(`  dur ${durationMs} · 词 ${words.length} · 覆盖 ${((span / durationMs) * 100).toFixed(0)}% · 断档 ${gap}ms · 采纳 ${nativeWordsUsable(words, durationMs)}`);
    if (words.length) console.log(`  ${words.map((word) => `${word.text}@${word.startMs}-${word.endMs}`).join(' ').slice(0, 260)}`);
    fs.writeFileSync(`/tmp/rej-${line.turnId}.mp3`, result.mp3);
    console.log('');
  }
}

void main();
