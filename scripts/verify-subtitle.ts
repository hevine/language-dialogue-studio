/**
 * 字幕渲染自测：用一个假的 2D context 记录 fillText / fillStyle，
 * 验证「逐词点亮 + 标点回填 + 长句折行」在时间推进下确实发生。
 * 不依赖浏览器，npx tsx scripts/verify-subtitle.ts 即可跑。
 */
import { createProject, getProject } from '../server/src/services/store';
import { drawSubtitleLayer, type FrameContext } from '../web/src/engine/scene2d';
import { estimateWords, nativeWordsUsable } from '../server/src/services/voiceWords';
import type { Shot, VoiceWord } from '../server/src/domain/types';

interface Drawn { text: string; color: string; x: number; y: number }

function stubCtx() {
  const drawn: Drawn[] = [];
  const rects: Array<{ x: number; y: number; w: number; h: number; color: string }> = [];
  const ctx = {
    font: '30px sans',
    fillStyle: '#000',
    textAlign: 'left' as CanvasTextAlign,
    measureText: (text: string) => ({ width: text.length * 15 }),
    fillText(text: string, x: number, y: number) {
      drawn.push({ text, color: String(this.fillStyle), x, y });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, color: String(this.fillStyle) });
    },
    clearRect() {},
    beginPath() {},
    roundRect() {},
    fill() {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn, rects };
}

const shot: Shot = {
  id: 's1', turnId: 't1', shotType: 'two-shot', background: 'street', timeOfDay: 'day',
  characters: [], cameraMove: 'static', transition: 'cut',
};

function frame(text: string, translation: string, words: VoiceWord[], elapsedMs: number): FrameContext {
  return {
    shot,
    turn: { id: 't1', speaker: 'c1', text, translation, emotion: 'neutral' },
    alt: { title: 't', logline: '', setting: '', timeOfDay: 'day', characters: [], goal: '', conflict: '', tone: '', targetStructures: [], vocabulary: [] },
    timeMs: elapsedMs,
    talking: true,
    mouthOpen: 0,
    elapsedMs,
    words,
  };
}

function assert(condition: boolean, message: string) {
  if (!condition) { console.error(`✗ ${message}`); process.exitCode = 1; } else { console.log(`✓ ${message}`); }
}

const words: VoiceWord[] = [
  { text: '先ほど', startMs: 128, endMs: 701 },
  { text: 'の', startMs: 714, endMs: 831 },
  { text: '進捗', startMs: 844, endMs: 1391 },
  { text: 'を', startMs: 1404, endMs: 1521 },
  { text: '報告', startMs: 1534, endMs: 2003 },
  { text: 'し', startMs: 2016, endMs: 2159 },
  { text: 'ます', startMs: 2172, endMs: 2550 },
];
const TEXT = '先ほどの進捗を報告します。';

// 1) 起点：全部未念，字幕应带句号（words 里没有标点）
{
  const { ctx, drawn, rects } = stubCtx();
  drawSubtitleLayer(ctx, frame(TEXT, '我汇报一下刚才的进度。', words, 0), 1280, 720);
  const joined = drawn.map((item) => item.text).join('');
  assert(joined.includes('。'), `起点字幕补回标点：${joined}`);
  const white = drawn.filter((item) => item.color === '#FFFFFF').length;
  assert(white === 0, '起点没有任何词被点亮');
  const pending = drawn.filter((item) => item.color.includes('0.46')).length;
  assert(pending === words.length, `起点 ${pending}/${words.length} 个词是暗色`);
  assert(rects.length === 0, '起点没有高亮底色');
}

// 2) 中途：应有一个词点亮 + 一条高亮底色，之前的词已亮
{
  const { ctx, drawn, rects } = stubCtx();
  drawSubtitleLayer(ctx, frame(TEXT, '我汇报一下刚才的进度。', words, 1000), 1280, 720);
  const white = drawn.filter((item) => item.color === '#FFFFFF').length;
  assert(white >= 2, `1000ms 时至少 2 个词已念（实际 ${white}）`);
  assert(rects.length === 1, `1000ms 时有 1 条当前词高亮（实际 ${rects.length}）`);
  const active = drawn.find((item) => Math.abs(item.x - rects[0].x - 2) < 1);
  assert(Boolean(active) && active!.text.includes('進捗'), `高亮落在「進捗」上（实际 ${active?.text ?? '无'}）`);
}

// 3) 结尾：整句点亮
{
  const { ctx, drawn } = stubCtx();
  drawSubtitleLayer(ctx, frame(TEXT, '我汇报一下刚才的进度。', words, 3000), 1280, 720);
  const dim = drawn.filter((item) => item.color.includes('0.46')).length;
  assert(dim === 0, '结尾时没有暗色词');
}

// 4) 长句：折两行且只显示当前词附近的窗口
{
  const longWords: VoiceWord[] = Array.from({ length: 40 }, (_, i) => ({
    text: `词${i}`, startMs: i * 200, endMs: i * 200 + 180,
  }));
  const longText = longWords.map((word) => word.text).join('');
  const { ctx, drawn } = stubCtx();
  drawSubtitleLayer(ctx, frame(longText, '长句测试', longWords, 4000), 1280, 720);
  const rows = new Set(drawn.filter((item) => item.text.startsWith('词')).map((item) => Math.round(item.y)));
  assert(rows.size <= 2 && rows.size >= 1, `长句最多两行（实际 ${rows.size} 行）`);
}

// 5) 英文：空格不能丢
{
  const enWords: VoiceWord[] = [
    { text: 'Excuse', startMs: 100, endMs: 700 }, { text: 'me', startMs: 725, endMs: 900 },
    { text: 'where', startMs: 1288, endMs: 1450 }, { text: 'is', startMs: 1462, endMs: 1560 },
    { text: 'the', startMs: 1575, endMs: 1650 }, { text: 'station', startMs: 1660, endMs: 2100 },
  ];
  const { ctx, drawn } = stubCtx();
  drawSubtitleLayer(ctx, frame('Excuse me, where is the station?', '请问车站在哪里？', enWords, 0), 1280, 720);
  const line = drawn.filter((item) => item.color.includes('0.46')).map((item) => item.text).join('');
  assert(/Excuse\s+me/.test(line), `英文词间保留空格：${JSON.stringify(line)}`);
  assert(line.includes(','), '英文标点回填');
}

// 6) 原生词轴质量闸门：只挡住会「卡住再猛跳」的轴，不能误杀正常句
{
  const dense: VoiceWord[] = [
    { text: 'Excuse', startMs: 120, endMs: 700 }, { text: 'me', startMs: 725, endMs: 900 },
    { text: 'where', startMs: 1288, endMs: 1450 }, { text: 'is', startMs: 1462, endMs: 1560 },
    { text: 'the', startMs: 1575, endMs: 1650 }, { text: 'station', startMs: 1660, endMs: 4200 },
  ];
  assert(nativeWordsUsable(dense, 4400), '英文式紧致词轴被采纳');

  // 英文实测「Thank you so much!」：音频 1632ms 但词 1255ms 就念完了，
  // 覆盖率只有 62%，这是句尾静音造成的，词轴本身是对的，必须采纳（曾经的误杀点）
  const tailSilence: VoiceWord[] = [
    { text: 'Thank', startMs: 245, endMs: 505 }, { text: 'you', startMs: 505, endMs: 605 },
    { text: 'so', startMs: 605, endMs: 795 }, { text: 'much!', startMs: 795, endMs: 1255 },
  ];
  assert(nativeWordsUsable(tailSilence, 1632), '句尾静音但词轴正确的句子仍被采纳');

  // 日文实测：整句 2832ms，词轴 1345ms 就断了，后面 1.5s 没有任何时间戳
  const sparseJa: VoiceWord[] = [
    { text: '先', startMs: 265, endMs: 345 }, { text: 'ほ', startMs: 345, endMs: 375 },
    { text: '進', startMs: 435, endMs: 495 }, { text: '捗', startMs: 495, endMs: 555 },
    { text: 'す', startMs: 1315, endMs: 1345 },
  ];
  assert(!nativeWordsUsable(sparseJa, 2832), '末尾半句丢时间戳的轴被拒（改走估算）');

  // 韩文实测：时长 3048ms、词轴 1500ms 结束
  const cutKo: VoiceWord[] = [
    { text: '어제', startMs: 200, endMs: 600 }, { text: '작업한', startMs: 1100, endMs: 1500 },
  ];
  assert(!nativeWordsUsable(cutKo, 3048), '尾部大段缺失的轴被拒（改走估算）');

  // 英文实测「You need to take the train to Platform 5.」：Platform 与 5. 之间有 760ms 停顿
  const midGap: VoiceWord[] = [
    { text: 'You', startMs: 265, endMs: 505 }, { text: 'need', startMs: 505, endMs: 695 },
    { text: 'to', startMs: 695, endMs: 785 }, { text: 'take', startMs: 785, endMs: 1045 },
    { text: 'the', startMs: 1045, endMs: 1125 }, { text: 'train', startMs: 1125, endMs: 1535 },
    { text: 'to', startMs: 1535, endMs: 1645 }, { text: 'Platform', startMs: 1645, endMs: 2335 },
    { text: '5.', startMs: 3095, endMs: 3125 },
  ];
  assert(nativeWordsUsable(midGap, 3264), '句中有停顿但覆盖完整的轴仍被采纳');

  const estimated = estimateWords('先ほどの進捗を報告します。', 'ja', 2832, 100);
  const span = estimated[estimated.length - 1].endMs - estimated[0].startMs;
  assert(span / 2832 > 0.9, `估算轴铺满整句（覆盖 ${((span / 2832) * 100).toFixed(0)}%）`);
}

// 7) 真实项目数据：把落库的 words 跑一遍
try {
  const projectId = process.argv[2];
  if (projectId) {
    const project = getProject(projectId);
    const line = project.voice?.lines[0];
    const turn = project.script?.turns[0];
    if (line?.words?.length && turn) {
      const { ctx, drawn, rects } = stubCtx();
      drawSubtitleLayer(ctx, frame(turn.text, turn.translation, line.words, 1200), 1280, 720);
      console.log(`\n真实项目 ${projectId} 第一句：${turn.text}`);
      console.log(`  画出的字幕：${drawn.map((item) => item.text).join('')}`);
      console.log(`  高亮底色 ${rects.length} 条 · 词 ${line.words.length} 个 · 音频 ${line.durationMs}ms`);
      assert(drawn.map((item) => item.text).join('').replace(/\s/g, '').length > 0, '真实数据能画出字幕');
    }
  }
} catch (error) {
  console.log(`跳过真实项目检查：${error instanceof Error ? error.message : String(error)}`);
}

void createProject;
