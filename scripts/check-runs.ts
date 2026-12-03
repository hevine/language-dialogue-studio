/**
 * 并发与存储断言：npx tsx scripts/check-runs.ts
 *
 * 背景：生成节点在 LLM/TTS/出图期间持有整份项目快照，结束时整份写回，
 * 会把期间用户改的场景、改的标题一起覆盖掉；重跑更少台词/镜头后旧媒体也无人清理。
 * 这里验证三件事：
 * 1. 同一项目同一时刻只有一个生成任务；
 * 2. 提交只合并本次节点与产物，节点版本变了就整批丢弃，项目删了就放弃；
 * 3. 媒体清理只删不再被引用的音频/关键帧，cast-* 缓存保留，dryRun 不落盘。
 *
 * 纯本地，临时 DATA_DIR，不连网。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Project, Shot, Storyboard, VoiceArtifact } from '../server/src/domain/types';

let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

function throws(fn: () => void): string | null {
  try { fn(); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-check-runs-'));
process.env.DATA_DIR = tmpDir;

const store = await import('../server/src/services/store');
const runs = await import('../server/src/services/projectRun');

const shot = (id: string, turnId: string, withKeyframe = true): Shot => ({
  id, turnId, shotType: 'wide', background: 'street', timeOfDay: 'day', characters: [],
  cameraMove: 'static', transition: 'cut',
  keyframe: withKeyframe ? { url: `/api/media/x/${id}.png?v=abc`, model: 'm', at: '2026-01-01T00:00:00.000Z' } : undefined,
});

console.log('单项目生成锁');
const a = store.createProject({ language: 'ja', level: 'n3', prompt: '便利店问路' });
ok('初始空闲', runs.runningKind(a.id) === null);
runs.beginRun(a.id, 'voice');
ok('开始后占用', runs.runningKind(a.id) === 'voice');
const busy = throws(() => runs.beginRun(a.id, 'script'));
ok('第二个生成被拒', Boolean(busy) && busy!.includes('配音'), busy ?? '没有抛错');
ok('空闲检查抛错', Boolean(throws(() => runs.assertProjectIdle(a.id))));
runs.endRun(a.id, 'script');
ok('错的 kind 不会释放锁', runs.runningKind(a.id) === 'voice');
runs.endRun(a.id, 'voice');
ok('结束后释放', runs.runningKind(a.id) === null);
ok('释放后可再次开始', throws(() => runs.beginRun(a.id, 'script')) === null);
runs.endRun(a.id, 'script');

console.log('提交只合并本次产物');
const base = store.getProject(a.id).nodes.storyboard.version;
const snapshot = store.getProject(a.id);
snapshot.storyboard = { shots: [shot('s1', 't1')] } as Storyboard;
snapshot.nodes.storyboard.status = 'awaiting';
snapshot.nodes.storyboard.version = base + 1;
// 生成期间用户改了标题和等级
const edited = store.getProject(a.id);
edited.title = '并发改名';
edited.scene.level = 'n2';
store.saveProject(edited);
ok('提交成功', runs.commitProjectRun(snapshot, 'storyboard', base) === 'ok');
const merged = store.getProject(a.id);
ok('标题用磁盘最新值', merged.title === '并发改名', merged.title);
ok('等级用磁盘最新值', merged.scene.level === 'n2', merged.scene.level);
ok('分镜写入本次结果', merged.storyboard?.shots[0]?.id === 's1');
ok('节点版本采用本次提交', merged.nodes.storyboard.version === base + 1);

console.log('版本被重置就丢弃');
const base2 = merged.nodes.storyboard.version;
const staleSnapshot = JSON.parse(JSON.stringify(merged)) as Project;
staleSnapshot.storyboard = { shots: [shot('s9', 't1')] } as Storyboard;
staleSnapshot.nodes.storyboard.version = base2 + 1;
// 改场景会重置全部节点（版本 +1）并删掉分镜
const reset = store.getProject(a.id);
delete reset.storyboard;
reset.scene.prompt = '新场景';
reset.nodes.storyboard.version += 1;
store.saveProject(reset);
ok('返回 stale', runs.commitProjectRun(staleSnapshot, 'storyboard', base2) === 'stale');
const afterReset = store.getProject(a.id);
ok('新场景没被覆盖', afterReset.scene.prompt === '新场景');
ok('旧分镜没复活', afterReset.storyboard === undefined);

console.log('项目被删除就放弃');
const goneSnapshot = store.getProject(a.id);
store.deleteProject(a.id);
ok('返回 gone', runs.commitProjectRun(goneSnapshot, 'storyboard', goneSnapshot.nodes.storyboard.version) === 'gone');
ok('项目确实不存在', store.tryGetProject(a.id) === null);

console.log('媒体清理');
const b = store.createProject({ language: 'ja', level: 'n3', prompt: '清理测试' });
store.writeAudio(b.id, 't1', Buffer.from('1'));
store.writeAudio(b.id, 't2', Buffer.from('2'));
store.writeAudio(b.id, 'orphan', Buffer.from('3'));
store.writeKeyframe(b.id, 's1', Buffer.from('1'));
store.writeKeyframe(b.id, 's2', Buffer.from('2'));
store.writeKeyframe(b.id, 'cast-abcdef0123456789', Buffer.from('3'));
const withArtifacts = store.getProject(b.id);
withArtifacts.voice = { lines: [{ turnId: 't1', voiceId: 'ja-x', url: '', durationMs: 1000, boundaries: [] }], assignments: {}, totalMs: 0, fallback: false } as VoiceArtifact;
withArtifacts.storyboard = { shots: [shot('s1', 't1')] } as Storyboard;
store.saveProject(withArtifacts);

const dry = store.pruneProjectMedia(withArtifacts, { dryRun: true });
const audioDir = path.join(tmpDir, 'projects', b.id, 'audio');
const framesDir = path.join(tmpDir, 'projects', b.id, 'keyframes');
ok('dryRun 统计音频 2 个', dry.audio === 2, String(dry.audio));
ok('dryRun 统计关键帧 1 张', dry.keyframes === 1, String(dry.keyframes));
ok('dryRun 不删文件', fs.existsSync(path.join(audioDir, 't2.mp3')) && fs.existsSync(path.join(framesDir, 's2.png')));

const real = store.pruneProjectMedia(withArtifacts);
ok('实际删除音频 2 个', real.audio === 2, String(real.audio));
ok('实际删除关键帧 1 张', real.keyframes === 1, String(real.keyframes));
ok('保留被引用音频', fs.existsSync(path.join(audioDir, 't1.mp3')));
ok('保留被引用关键帧', fs.existsSync(path.join(framesDir, 's1.png')));
ok('保留 cast 设定图缓存', fs.existsSync(path.join(framesDir, 'cast-abcdef0123456789.png')));
ok('删掉无主音频', !fs.existsSync(path.join(audioDir, 't2.mp3')) && !fs.existsSync(path.join(audioDir, 'orphan.mp3')));
ok('删掉无主关键帧', !fs.existsSync(path.join(framesDir, 's2.png')));
ok('再清一次为空操作', JSON.stringify(store.pruneProjectMedia(withArtifacts)) === JSON.stringify({ audio: 0, keyframes: 0 }));
ok('媒体写入不留 .tmp', fs.readdirSync(audioDir).every((file) => !file.endsWith('.tmp')));

console.log('HTTP 层生成锁');
const { createApp } = await import('../server/src/app');
const server = createApp().listen(0);
await new Promise<void>((resolve) => server.once('listening', resolve));
const port = (server.address() as { port: number }).port;
const apiBase = `http://127.0.0.1:${port}/api`;
try {
  runs.beginRun(b.id, 'voice');
  const busy = await fetch(`${apiBase}/projects/${b.id}/nodes/script/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  ok('生成中运行节点返回 409', busy.status === 409, String(busy.status));
  const payload = await busy.json() as { error?: { code?: string } };
  ok('错误码是 PROJECT_BUSY', payload.error?.code === 'PROJECT_BUSY', JSON.stringify(payload));
  const del = await fetch(`${apiBase}/projects/${b.id}`, { method: 'DELETE' });
  ok('生成中删项目返回 409', del.status === 409, String(del.status));
  const rename = await fetch(`${apiBase}/projects/${b.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '生成中改标题' }),
  });
  ok('生成中改标题仍允许', rename.status === 200, String(rename.status));
  ok('标题已写入磁盘', store.getProject(b.id).title === '生成中改标题');
  runs.endRun(b.id, 'voice');
  ok('释放后恢复空闲', runs.runningKind(b.id) === null);
} finally {
  server.close();
}

if (failures.length) {
  console.error(`\n${failures.length} 条失败：\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`\n全部通过：${passed} 条断言`);
