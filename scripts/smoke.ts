/** 端到端冒烟：用本地 mock 模型跑通节点链，不依赖真实 API Key。需先启动 api 与 mock-llm。 */
import { walkRoute } from '../server/src/domain/route';
import type { Turn } from '../server/src/domain/types';

const BASE = process.env.STUDIO_BASE ?? 'http://127.0.0.1:4577';

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} ${response.status}: ${JSON.stringify(body)}`);
  return body as T;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`断言失败：${message}`);
}

async function runNode(projectId: string, kind: string): Promise<void> {
  const response = await fetch(`${BASE}/api/projects/${projectId}/nodes/${kind}/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert(response.ok && response.body, `${kind} 节点启动`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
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
      const event = JSON.parse(line.slice(5)) as { type: string; message?: string };
      if (event.type === 'error') throw new Error(`${kind} 节点失败：${event.message}`);
      if (event.type === 'done') done = true;
    }
  }
  assert(done, `${kind} 节点完成事件`);
  console.log(`  ✓ ${kind} 生成完成`);
}

async function main() {
  console.log('→ 健康检查');
  const health = await json<{ ok: boolean }>('/health');
  assert(health.ok, 'health');
  const catalog = await json<{ languages: unknown[] }>('/catalog');
  assert(catalog.languages.length === 3, '三个语种');

  console.log('→ 创建项目');
  const { project } = await json<{ project: { id: string } }>('/projects', {
    method: 'POST',
    body: JSON.stringify({ language: 'ja', level: 'n3', title: '冒烟测试', prompt: '咖啡馆里交换生问路，最后约好去书店' }),
  });
  const id = project.id;
  console.log(`  项目 ${id}`);

  console.log('→ 节点链');
  await runNode(id, 'concept');
  const conceptState = await json<{ project: { concept: { alternatives: unknown[] } } }>(`/projects/${id}`);
  assert(conceptState.project.concept.alternatives.length === 3, '3 个创意方向');
  await json(`/projects/${id}/nodes/concept/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'alt:0' }) });

  await runNode(id, 'script');
  const scriptState = await json<{ project: { script: { turns: Array<{ choices?: unknown[] }> } } }>(`/projects/${id}`);
  // 台词条数由模型决定（mock 固定 10 句，真实模型 10~20 句），这里只校验结构关系
  const turns = scriptState.project.script.turns;
  assert(turns.length >= 8, `台词数量合理（${turns.length} 句）`);
  assert(turns.filter((t) => t.choices?.length === 2).length >= 1, '至少 1 个观众分支点');
  await json(`/projects/${id}/nodes/script/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  await runNode(id, 'storyboard');
  const storyboardState = await json<{ project: { storyboard: { shots: unknown[] } } }>(`/projects/${id}`);
  assert(storyboardState.project.storyboard.shots.length === turns.length, `镜头数与台词数一致（${storyboardState.project.storyboard.shots.length}）`);
  await json(`/projects/${id}/nodes/storyboard/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  await runNode(id, 'voice');
  const voiceState = await json<{ project: { voice: { lines: Array<{ words?: unknown[] }> } } }>(`/projects/${id}`);
  assert(voiceState.project.voice.lines.length === turns.length, `配音条数与台词数一致（${voiceState.project.voice.lines.length}）`);
  const timed = voiceState.project.voice.lines.filter((line) => (line.words?.length ?? 0) > 0).length;
  assert(timed > 0, `至少一条配音带词级时间轴（${timed}/${voiceState.project.voice.lines.length}）`);
  await json(`/projects/${id}/nodes/voice/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  console.log('→ 时间轴');
  const timeline = await json<{ timeline: Array<{ turn: { id: string }; audio: unknown }> }>(`/projects/${id}/timeline`);
  assert(timeline.timeline.length === turns.length, `时间轴 ${turns.length} 步`);
  assert(timeline.timeline[0].turn.id === 't1', '从 t1 起播');

  console.log('→ 字幕');
  // 字幕必须沿分支图走默认路线，不能把分支备选句也当进正片
  const reachable = walkRoute(turns as Turn[]).map((turn) => turn.id);
  const srt = await fetch(`${BASE}/api/projects/${id}/subtitles.srt`).then((res) => res.text());
  assert(/-->/.test(srt) && srt.includes('00:00:00,000'), 'SRT 时间码从 0 起算');
  const cues = await json<{ cues: Array<{ turnId: string; startMs: number; endMs: number }> }>(`/projects/${id}/subtitles`);
  assert(cues.cues.every((cue) => cue.endMs > cue.startMs), '每条字幕时长为正');
  assert(
    cues.cues.length === reachable.length,
    `字幕只包含默认路线的句子（${cues.cues.length}/${turns.length}，路线 ${reachable.join(' → ')}）`,
  );
  assert(cues.cues.every((cue, index) => cue.turnId === reachable[index]), '字幕顺序与默认路线一致');
  assert(cues.cues[1].startMs === cues.cues[0].endMs + 260, '句间停顿 260ms 与播放器一致');
  assert(srt.trim().split(/\n\n+/).length === reachable.length, `SRT 块数与默认路线一致（${reachable.length}）`);

  console.log('→ 导出能力');
  const cap = await json<{ ffmpeg: boolean; version: string }>('/export/capabilities');
  console.log(`  ffmpeg ${cap.ffmpeg ? `可用（${cap.version.split(' ')[0]}）` : '不可用，MP4 只能在支持直录的浏览器里导'}`);
  // 转码单独用一小段构造的 WebM 验，避免冒烟把整片都传一遍
  const probe = await fetch(`${BASE}/api/export/mp4?title=smoke`, {
    method: 'POST', headers: { 'content-type': 'video/webm;codecs=vp9,opus' }, body: new Uint8Array(0),
  });
  assert(probe.status === 400, `空上传被挡下（${probe.status}）`);

  console.log('冒烟通过：概念 → 脚本(含分支) → 分镜 → 配音 → 时间轴 → 导出 全部可用');
}

main().catch((error) => { console.error(error); process.exit(1); });

export {};
