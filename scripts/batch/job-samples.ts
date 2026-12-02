/**
 * 离线数据 A2：官方样片库。
 *
 * 走本机 API 跑完整四节点（概念 → 脚本 → 分镜 → 配音），产物落在 .data/projects。
 * 为什么不直接调 llm：样片的台词、分镜、配音要跟线上完全同一条链路，
 * 否则演示时会出现「样片能播、自己生成的不对」这种最伤信任的偏差。
 *
 *   npx tsx scripts/batch/job-samples.ts --lang ja --limit 2
 *   npx tsx scripts/batch/job-samples.ts --keyframes   # 额外出关键帧（走 Seedream，另计费）
 *
 * 断点续跑：scripts/batch/out/samples-state.json 记录 scenario → projectId，
 * 已跑完配音的直接跳过，中途失败的会在下次重跑补齐。
 */
import fs from 'node:fs';
import path from 'node:path';
import { cli, ensureOutDir, pMap, readIfExists, report, usageDelta, usageSnapshot, writeJson } from './lib';
import { scenariosFor, type ScenarioBrief } from './scenarios';

const BASE = process.env.STUDIO_BASE ?? 'http://127.0.0.1:4577';
type Any = Record<string, any>;

interface State {
  [scenarioId: string]: { projectId: string; done: boolean; title: string; updatedAt: string };
}

const STATE_FILE = path.join(ensureOutDir(), 'samples-state.json');

async function call<T = Any>(pathname: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}/api${pathname}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${pathname} ${response.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body as T;
}

/** 跑一个节点并等 SSE 结束 */
async function runNode(projectId: string, kind: string): Promise<void> {
  const response = await fetch(`${BASE}/api/projects/${projectId}/nodes/${kind}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (!response.ok || !response.body) throw new Error(`${kind} 启动失败 ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let error = '';
  let done = false;
  while (true) {
    const { done: ended, value } = await reader.read();
    if (ended) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const line = block.split('\n').find((item) => item.startsWith('data:'));
      if (!line) continue;
      let event: Any;
      try { event = JSON.parse(line.slice(5)); } catch { continue; }
      if (event.type === 'error') error += `${event.message ?? ''}\n`;
      if (event.type === 'done') done = true;
    }
  }
  if (error) throw new Error(`${kind}: ${error.trim().slice(0, 200)}`);
  if (!done) throw new Error(`${kind}: 没收到完成事件（可能超时）`);
}

async function decide(projectId: string, kind: string): Promise<void> {
  await call(`/projects/${projectId}/nodes/${kind}/decide`, {
    method: 'POST',
    body: JSON.stringify({ optionId: kind === 'concept' ? 'alt:0' : 'approve' }),
  });
}

async function runScenario(brief: ScenarioBrief, keyframes: boolean): Promise<{ projectId: string; tokens: number; turns: number; shots: number }> {
  const before = usageSnapshot();
  const created = await call<{ project: Any }>('/projects', {
    method: 'POST',
    body: JSON.stringify({
      title: `样片｜${brief.title}`,
      language: brief.lang,
      level: brief.level,
      prompt: brief.scene,
      kind: 'project',
    }),
  });
  const projectId = created.project.id as string;

  for (const kind of ['concept', 'script', 'storyboard', 'voice']) {
    await runNode(projectId, kind);
    await decide(projectId, kind);
  }

  if (keyframes) {
    const state = await call<{ project: Any }>(`/projects/${projectId}`);
    const shots = state.project.storyboard?.shots ?? [];
    for (const shot of shots) {
      await call(`/projects/${projectId}/keyframes/${shot.id}`, { method: 'POST', body: '{}' }).catch(() => {});
    }
  }

  const state = await call<{ project: Any }>(`/projects/${projectId}`);
  const project = state.project;
  const turns = project.script?.turns?.length ?? 0;
  const shots = project.storyboard?.shots?.length ?? 0;
  const lines = project.voice?.lines?.length ?? 0;
  if (!turns) throw new Error('脚本为空');
  if (!shots) throw new Error('分镜为空');
  if (!lines) throw new Error('配音为空');

  const tokens = usageDelta(before).reduce((sum, row) => sum + row.tokens, 0);
  return { projectId, tokens, turns, shots };
}

async function main() {
  const args = cli();
  const keyframes = process.argv.includes('--keyframes');
  const state: State = readIfExists<State>(STATE_FILE) ?? {};
  let briefs = scenariosFor(args.lang);
  if (args.limit) briefs = briefs.slice(0, args.limit);

  const pending = briefs.filter((brief) => !(args.resume && state[brief.id]?.done));
  console.log(`样片任务：${briefs.length} 条，待跑 ${pending.length} 条${keyframes ? '（含关键帧）' : ''}`);
  if (args.dry) {
    for (const brief of briefs) console.log(`  [${brief.lang}/${brief.level}] ${brief.title} · ${state[brief.id]?.done ? '已完成' : '待跑'}`);
    return;
  }

  const before = usageSnapshot();
  const startedAt = Date.now();
  const errors: Array<{ unit: string; message: string }> = [];

  const results = await pMap(pending, 2, async (brief) => {
    console.log(`  → [${brief.lang}] ${brief.title}`);
    const result = await runScenario(brief, keyframes);
    state[brief.id] = { projectId: result.projectId, done: true, title: brief.title, updatedAt: new Date().toISOString() };
    writeJson(STATE_FILE, state);
    console.log(`    ✓ ${result.projectId} · ${result.turns} 句 / ${result.shots} 镜 · ${result.tokens} tokens`);
    return result;
  });

  results.forEach((result, index) => {
    if (!result.ok) errors.push({ unit: pending[index].id, message: result.error.message });
  });

  const byRoute = usageDelta(before);
  report('samples', startedAt, errors, pending.length, byRoute.reduce((sum, row) => sum + row.tokens, 0), byRoute);

  const ok = results.filter((item) => item.ok).map((item) => (item as { value: { tokens: number } }).value);
  if (ok.length) {
    const avg = Math.round(ok.reduce((sum, item) => sum + item.tokens, 0) / ok.length);
    console.log(`  单条样片均耗 ${avg} tokens（样本 ${ok.length} 条）`);
  }
  void fs;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
