/**
 * 手工编辑产物的字段保留断言：npx tsx scripts/check-patch.ts
 *
 * 背景：节点上的「编辑 JSON」保存后走 parseArtifact 整份写回。zod 默认 strip
 * 未声明字段，schema 少声明一个字段，用户保存一次就会把它从 project.json 删掉。
 * 这里把最容易误伤的几类字段钉死：角色模型/性别、分镜关键帧、配音词级轴/引擎。
 *
 * 后半段还会在临时 DATA_DIR 里真跑一遍 decideNode，确认「局部 patch」不会把
 * 顶层兄弟字段（chosen / keyframeNote / engine）冲掉。不连网、不碰真实 .data。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArtifact } from '../server/src/domain/validate';
import type { Concept, Storyboard, VoiceArtifact } from '../server/src/domain/types';

let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const character = (id: string) => ({
  id, name: '太郎', nameNative: '太郎', role: '学生', traits: '开朗',
  model: 'cat-orange', gender: 'animal' as const, voiceId: 'ja-JP-NanamiNeural',
});

const alternative = (title: string) => ({
  title, logline: '一句梗概', setting: '便利店', timeOfDay: 'day' as const,
  characters: [character('c1'), character('c2')],
  goal: '买咖啡', conflict: '排错队', tone: '轻松', targetStructures: [], vocabulary: [],
});

console.log('创意：角色模型 / 性别');
const concept = parseArtifact('concept', {
  alternatives: [alternative('A'), alternative('B')], chosen: 0,
}) as Concept;
ok('model 保留', concept.alternatives[0].characters[0].model === 'cat-orange', String(concept.alternatives[0].characters[0].model));
ok('gender 保留', concept.alternatives[0].characters[0].gender === 'animal', String(concept.alternatives[0].characters[0].gender));
ok('voiceId 保留', concept.alternatives[0].characters[0].voiceId === 'ja-JP-NanamiNeural');
ok('chosen 保留', concept.chosen === 0);

const shot = (index: number) => ({
  id: `s${index}`, turnId: `t${index}`, shotType: 'two-shot' as const,
  background: 'street' as const, timeOfDay: 'day' as const,
  characters: [{ id: 'c1', x: 0.32, pose: 'stand' as const, expression: 'happy' as const, facing: 'left' as const }],
  cameraMove: 'push-in' as const, transition: 'dissolve' as const,
  ...(index === 1 ? {
    keyframe: {
      url: '/api/media/p/s1.png?v=abcd1234', model: 'doubao-seedream-5.0-flash',
      prompt: '便利店门口', width: 1280, height: 720, at: '2026-12-02T10:00:00.000Z',
    },
  } : {}),
});

console.log('\n分镜：关键帧');
const storyboard = parseArtifact('storyboard', {
  shots: [1, 2, 3, 4].map(shot), keyframeNote: '4/4 张关键帧 · Seedream',
}) as Storyboard;
ok('keyframe.url 保留', storyboard.shots[0].keyframe?.url === '/api/media/p/s1.png?v=abcd1234');
ok('keyframe.model 保留', storyboard.shots[0].keyframe?.model === 'doubao-seedream-5.0-flash');
ok('keyframe.at 保留', storyboard.shots[0].keyframe?.at === '2026-12-02T10:00:00.000Z');
ok('keyframeNote 保留', storyboard.keyframeNote === '4/4 张关键帧 · Seedream');

console.log('\n配音：词级轴 / 引擎');
const voice = parseArtifact('voice', {
  lines: [{
    turnId: 't1', voiceId: 'ja-JP-NanamiNeural', url: '/api/audio/p/t1.mp3', durationMs: 1200,
    boundaries: [{ text: 'こんにちは', offsetMs: 0, durationMs: 1200 }],
    words: [{ text: 'こんにちは', startMs: 0, endMs: 900 }],
    estimatedWords: false, speechStartMs: 0, provider: 'doubao', speakerLabel: 'c1',
  }],
  assignments: { c1: 'ja-JP-NanamiNeural' }, totalMs: 1460, fallback: false,
  engine: 'doubao', engineNote: '豆包 TTS 2.0',
}) as VoiceArtifact;
ok('words 保留', voice.lines[0].words?.[0]?.text === 'こんにちは', JSON.stringify(voice.lines[0].words));
ok('estimatedWords 保留', voice.lines[0].estimatedWords === false);
ok('provider 保留', voice.lines[0].provider === 'doubao');
ok('speechStartMs 保留', voice.lines[0].speechStartMs === 0);
ok('engine 保留', voice.engine === 'doubao');
ok('engineNote 保留', voice.engineNote === '豆包 TTS 2.0');

// —— 端到端：decideNode 的局部 patch 必须与当前产物合并，不能冲掉顶层兄弟字段 ——
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-check-patch-'));
process.env.DATA_DIR = tmpDir;
console.log('\n端到端：decideNode 编辑保存（临时 DATA_DIR）');
try {
  const store = await import('../server/src/services/store');
  const { decideNode } = await import('../server/src/services/workflow');

  const project = store.createProject({ language: 'ja', level: 'N5' });
  project.concept = concept;
  project.nodes.concept.status = 'awaiting';
  store.saveProject(project);
  // 模拟外部 API 只发改动项：patch 里没有 chosen
  decideNode(project.id, 'concept', { optionId: 'approve', patch: { alternatives: concept.alternatives } });
  const afterConcept = store.getProject(project.id);
  ok('局部 patch 后 chosen 仍在', afterConcept.concept?.chosen === 0, String(afterConcept.concept?.chosen));
  ok('局部 patch 后 model 仍在', afterConcept.concept?.alternatives[0].characters[0].model === 'cat-orange');

  const withBoard = store.getProject(project.id);
  withBoard.storyboard = storyboard;
  withBoard.nodes.storyboard.status = 'awaiting';
  store.saveProject(withBoard);
  // patch 只带 shots，顶层 keyframeNote 靠合并保留
  decideNode(withBoard.id, 'storyboard', { optionId: 'approve', patch: { shots: storyboard.shots } });
  const afterBoard = store.getProject(withBoard.id);
  ok('局部 patch 后 keyframeNote 仍在', afterBoard.storyboard?.keyframeNote === '4/4 张关键帧 · Seedream');
  ok('局部 patch 后关键帧仍在', afterBoard.storyboard?.shots[0].keyframe?.url === '/api/media/p/s1.png?v=abcd1234');

  const withVoice = store.getProject(withBoard.id);
  withVoice.voice = voice;
  withVoice.nodes.voice.status = 'awaiting';
  store.saveProject(withVoice);
  // patch 只带 lines，顶层 engine / engineNote 靠合并保留
  decideNode(withVoice.id, 'voice', { optionId: 'approve', patch: { lines: voice.lines } });
  const afterVoice = store.getProject(withVoice.id);
  ok('局部 patch 后 engine 仍在', afterVoice.voice?.engine === 'doubao');
  ok('局部 patch 后 engineNote 仍在', afterVoice.voice?.engineNote === '豆包 TTS 2.0');
  ok('局部 patch 后词级轴仍在', afterVoice.voice?.lines[0].words?.[0]?.text === 'こんにちは');
} catch (error) {
  ok('端到端流程未抛错', false, error instanceof Error ? error.message : String(error));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} 条失败：\n${failures.map((item) => `  · ${item}`).join('\n')}`);
  process.exit(1);
}
console.log(`\n${passed} 条断言全部通过`);
