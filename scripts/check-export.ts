/**
 * 成片音频体检：把导出的视频和项目里的原始配音逐句对齐，量三件事
 *
 *   1. 速率 —— 音频有没有被变速（= 变调）。做法是同一句的开头与结尾各找一次最佳对齐，
 *      两处偏移之差除以时间就是速率误差，精度到 0.01%，比听感可靠。
 *   2. 音高 —— 速率直接换算成半音（Web Audio 变速必然变调，两者是同一个数）。
 *   3. 起点 —— 这一句在成片里的位置 vs 时间轴上的位置，偏差超过 80ms 就是音画不同步。
 *
 * 用法：
 *   npx tsx scripts/check-export.ts ~/Downloads/成片.mp4 a85667ad58c3
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SR = 8000;          // 8kHz 足够做对齐，快十倍
const ENV_HOP = 0.01;     // 包络粒度 10ms

interface Line {
  file: string;
  durationMs: number;
  atMs: number;          // 时间轴上的起点
}

function decode(file: string): Float32Array {
  const result = spawnSync('ffmpeg', [
    '-v', 'error', '-i', file, '-vn', '-f', 's16le', '-ac', '1', '-ar', String(SR), '-',
  ], { maxBuffer: 512 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`解码失败：${file}\n${result.stderr}`);
  const buf = result.stdout as Buffer;
  const out = new Float32Array(buf.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

function envelope(x: Float32Array): Float32Array {
  const hop = Math.round(ENV_HOP * SR);
  const n = Math.floor(x.length / hop);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    for (let j = 0; j < hop; j += 1) { const v = x[i * hop + j]; sum += v * v; }
    out[i] = Math.sqrt(sum / hop);
  }
  return out;
}

function normalize(a: Float32Array, from: number, len: number): Float32Array {
  let mean = 0;
  for (let i = 0; i < len; i += 1) mean += a[from + i];
  mean /= len;
  const out = new Float32Array(len);
  let norm = 0;
  for (let i = 0; i < len; i += 1) { const v = a[from + i] - mean; out[i] = v; norm += v * v; }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < len; i += 1) out[i] /= norm;
  return out;
}

/** 在 hay 里找 needle（按包络）最像的位置，返回包络下标 */
function locateByEnvelope(hay: Float32Array, needle: Float32Array): number {
  const len = Math.min(needle.length, hay.length);
  const probe = normalize(needle, 0, Math.min(len, 100));  // 拿前 1 秒当指纹
  let best = -1;
  let bestScore = -2;
  for (let i = 0; i + probe.length <= hay.length; i += 1) {
    const seg = normalize(hay, i, probe.length);
    let score = 0;
    for (let j = 0; j < probe.length; j += 1) score += seg[j] * probe[j];
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}

/** 在 [from, to] 的样本区间内，用波形相关找 needle 的最佳偏移 */
function refineLag(pcm: Float32Array, needle: Float32Array, from: number, to: number, win: number): { lag: number; score: number } {
  const w = Math.min(win, needle.length);
  let best = { lag: -1, score: -2 };
  for (let lag = from; lag <= to; lag += 1) {
    if (lag < 0 || lag + w > pcm.length) continue;
    let dot = 0, na = 0, nb = 0;
    for (let j = 0; j < w; j += 1) {
      const a = pcm[lag + j];
      const b = needle[j];
      dot += a * b; na += a * a; nb += b * b;
    }
    const score = dot / (Math.sqrt(na * nb) + 1e-9);
    if (score > best.score) best = { lag, score };
  }
  return best;
}

const [, , video, projectId] = process.argv;
if (!video || !projectId) {
  console.error('用法：npx tsx scripts/check-export.ts <成片.mp4|webm> <projectId>');
  process.exit(1);
}
const projectFile = path.join('.data/projects', projectId, 'project.json');
const raw = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
const project = raw.project ?? raw;
const audioDir = path.join('.data/projects', projectId, 'audio');

const lines: Line[] = [];
let cursor = 0;
for (const line of project.voice?.lines ?? []) {
  const file = line.url?.split('/').pop();
  if (!file || !fs.existsSync(path.join(audioDir, file))) continue;
  lines.push({ file, durationMs: line.durationMs ?? 0, atMs: cursor });
  cursor += (line.durationMs ?? 0) + 260;
}
if (!lines.length) { console.error('这个项目没有配音，没什么可查的'); process.exit(1); }

console.log(`成片 ${path.basename(video)}`);
const pcm = decode(video);
const env = envelope(pcm);
console.log(`音轨 ${(pcm.length / SR).toFixed(2)}s，时间轴共 ${((cursor - 260) / 1000).toFixed(2)}s，逐句比对：\n`);

let worstRate = 1;
let worstOffset = 0;
let matched = 0;
const results: { index: number; file: string; rate: number; startMs: number; atMs: number }[] = [];
for (const [index, line] of lines.entries()) {
  const needle = decode(path.join(audioDir, line.file));
  const needleEnv = envelope(needle);
  const at = locateByEnvelope(env, needleEnv);
  if (at < 0) { console.log(`  ${line.file.padEnd(9)} 成片里找不到`); continue; }

  // 取句子的 15% 与 75% 两处各对齐一次，看偏移有没有随时间长出来
  const aOff = Math.round(needle.length * 0.15);
  const bOff = Math.round(needle.length * 0.75);
  const base = at * Math.round(ENV_HOP * SR);
  const spread = Math.round(0.35 * SR);
  const win = Math.round(0.10 * SR);
  const first = refineLag(pcm, needle.subarray(aOff, aOff + win), base + aOff - spread, base + aOff + spread, win);
  const second = refineLag(pcm, needle.subarray(bOff, bOff + win), base + bOff - spread, base + bOff + spread, win);
  if (first.score < 0.35 || second.score < 0.35) {
    console.log(`  ${line.file.padEnd(9)} 对不上（相关 ${first.score.toFixed(2)} / ${second.score.toFixed(2)}），可能这句没进成片`);
    continue;
  }
  const span = bOff - aOff;
  // 偏移随时间的「增量」才是变速：原速时增量恰好等于两处取样点的间隔
  const rate = 1 + ((second.lag - first.lag) - span) / span;
  results.push({ index, file: line.file, rate, startMs: (first.lag - aOff) / SR * 1000, atMs: line.atMs });
}

// 以第一句为基准扣掉固定的预热偏移（导出时画面与音频一起延后 150ms 起步）
const origin = results[0];
for (const item of results) {
  const semitone = 12 * Math.log2(item.rate);
  const offset = (item.startMs - origin.startMs) - (item.atMs - origin.atMs);
  matched += 1;
  if (Math.abs(semitone) > Math.abs(12 * Math.log2(worstRate))) worstRate = item.rate;
  worstOffset = Math.max(worstOffset, Math.abs(offset));
  const flags = [
    Math.abs(item.rate - 1) > 0.004 ? `变速 ${item.rate.toFixed(4)}（${semitone >= 0 ? '+' : ''}${semitone.toFixed(2)} 半音）` : '原速',
    Math.abs(offset) > 80 ? `起点偏 ${offset >= 0 ? '+' : ''}${offset.toFixed(0)}ms` : '',
  ].filter(Boolean).join(' · ');
  console.log(`  ${String(item.index + 1).padStart(2)}. ${item.file.padEnd(9)} ${flags}`);
}

console.log('');
if (!matched) {
  console.error('✗ 一句都没对上：这条成片不是用这个项目的这批配音导出的（旧音频，或换了项目的成片）');
  process.exit(1);
}
const worstSemitone = 12 * Math.log2(worstRate);
const okRate = Math.abs(worstSemitone) < 0.15;
const okSync = worstOffset < 120;
console.log(`${okRate ? '✓' : '✗'} 音高：最大偏移 ${worstSemitone >= 0 ? '+' : ''}${worstSemitone.toFixed(2)} 半音（<0.15 听不出来）`);
console.log(`${okSync ? '✓' : '✗'} 音画同步：最大起点偏差 ${worstOffset.toFixed(0)}ms（<120ms 看不出来）`);
if (!okRate || !okSync) process.exit(1);
