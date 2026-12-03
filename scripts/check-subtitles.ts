/**
 * 字幕/时间码按路线生成的断言：npx tsx scripts/check-subtitles.ts
 *
 * 背景：buildCues 以前遍历全部 turns，把分支备选句也当成正片，SRT 条数和时间码
 * 与播放器/导出对不上。现在统一走 walkRoute：默认路线跳过备选分支，
 * 观众选了分支则由前端用同一条 route 生成字幕。
 *
 * 纯函数，不连网、不读写 .data。
 */
import { walkRoute } from '../server/src/domain/route';
import { cuesFromSteps, srtFromCues, stamp, vttFromCues } from '../server/src/domain/subtitles';
import { buildCues, buildSrt, buildVtt, SHOT_GAP_MS } from '../server/src/services/subtitle';
import { NODE_ORDER, type NodeKind, type NodeState, type Project, type Turn } from '../server/src/domain/types';

let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const turn = (id: string, text: string, extra: Partial<Turn> = {}): Turn => ({
  id, speaker: 'c1', text, translation: `${text}（中）`, emotion: 'neutral', ...extra,
});

// t3 是分支点：默认沿 nextTurnId 汇到 t4，b1/b2 只有观众选了才播
const turns: Turn[] = [
  turn('t1', 'one'),
  turn('t2', 'two'),
  turn('t3', 'three', {
    choices: [
      { id: 'a', label: 'A', labelZh: '选 A', nextTurnId: 'b1' },
      { id: 'b', label: 'B', labelZh: '选 B', nextTurnId: 'b2' },
    ],
    nextTurnId: 't4',
  }),
  turn('b1', 'branch a', { nextTurnId: 't4' }),
  turn('b2', 'branch b', { nextTurnId: 't4' }),
  turn('t4', 'four'),
];
const durations: Record<string, number> = { t1: 1000, t2: 800, t3: 900, b1: 700, b2: 1100, t4: 1200 };

const node = (kind: NodeKind): NodeState => ({
  kind, status: 'approved', version: 1, updatedAt: '2026-12-02T00:00:00.000Z', decision: null,
});
const project: Project = {
  id: 'check-subtitles',
  title: '字幕检查',
  language: 'ja',
  scene: { prompt: '', level: 'n5' },
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  nodes: Object.fromEntries(NODE_ORDER.map((kind) => [kind, node(kind)])) as Record<NodeKind, NodeState>,
  script: { title: '检查', turns },
  voice: {
    lines: Object.entries(durations).map(([turnId, durationMs]) => ({
      turnId, voiceId: 'ja-JP-Test', url: `/audio/${turnId}.mp3`, durationMs, boundaries: [],
    })),
    assignments: { c1: 'ja-JP-Test' },
    totalMs: 0,
    fallback: false,
  },
};

console.log('分支路线');
ok('默认路线跳过分支备选', walkRoute(turns).map((item) => item.id).join(',') === 't1,t2,t3,t4');
ok('选 A 走 b1 再汇回 t4', walkRoute(turns, { t3: 'a' }).map((item) => item.id).join(',') === 't1,t2,t3,b1,t4');
ok('选 B 走 b2 再汇回 t4', walkRoute(turns, { t3: 'b' }).map((item) => item.id).join(',') === 't1,t2,t3,b2,t4');
const cycle: Turn[] = [turn('c1', 'x', { nextTurnId: 'c2' }), turn('c2', 'y', { nextTurnId: 'c1' })];
ok('环不会无限走', walkRoute(cycle).map((item) => item.id).join(',') === 'c1,c2');

console.log('\n默认路线字幕');
const cues = buildCues(project);
ok('字幕只含路线上的句子', cues.map((cue) => cue.turnId).join(',') === 't1,t2,t3,t4');
ok('第一句从 0 起算', cues[0].startMs === 0 && cues[0].endMs === 1000);
ok('句间停顿与播放器一致', cues[1].startMs === cues[0].endMs + SHOT_GAP_MS, `${cues[1].startMs} vs ${cues[0].endMs}+${SHOT_GAP_MS}`);
ok('末句累计时间正确', cues[3].startMs === 3480 && cues[3].endMs === 4680, `${cues[3].startMs}→${cues[3].endMs}`);

console.log('\nSRT / VTT');
const srt = buildSrt(project);
ok('SRT 条数=路线句数', srt.trim().split(/\n\n+/).length === 4);
ok('SRT 时间码正确', srt.includes('00:00:03,480 --> 00:00:04,680'));
ok('SRT 不含分支备选台词', !srt.includes('branch a') && !srt.includes('branch b'));
ok('SRT 双语两行', srt.includes('one\none（中）'));
const vtt = buildVtt(project);
ok('VTT 头与点号时间码', vtt.startsWith('WEBVTT\n\n') && vtt.includes('00:00:03.480 --> 00:00:04.680'));
ok('时间码跨小时', stamp(3_723_004) === '01:02:03,004', stamp(3_723_004));

console.log('\n纯格式层');
const built = cuesFromSteps([{ turnId: 'x', text: 'x', translation: ' ', startMs: 1000, durationMs: 500 }]);
ok('endMs 与序号由起点推导', built[0].index === 1 && built[0].endMs === 1500);
ok('无译文时只写一行', srtFromCues(built).trim().split('\n').length === 3);
ok('VTT 与 SRT 共用同一份 cue', vttFromCues(built).includes('00:00:01.000 --> 00:00:01.500'));

if (failures.length) {
  console.error(`\n${failures.length} 条失败：\n${failures.map((item) => `  · ${item}`).join('\n')}`);
  process.exit(1);
}
console.log(`\n${passed} 条断言全部通过`);
