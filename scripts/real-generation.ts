/**
 * 真实生成：调用已配置的真实模型线路，跑完整节点链并打印真实产物。
 * 前置：API 已启动、设置里已配置可用线路（含真实 Key）、Edge TTS 可用。
 * 用法：npx tsx scripts/real-generation.ts
 */
const BASE = process.env.STUDIO_BASE ?? 'http://127.0.0.1:4577';
const LANG = process.env.REAL_LANG ?? 'ja';
const LEVEL = process.env.REAL_LEVEL ?? 'n3';
const TITLE = process.env.REAL_TITLE ?? '真实生成 · 咖啡馆问路';
const PROMPT = process.env.REAL_PROMPT ?? '两名学生在咖啡馆偶遇，一人问去书店的路，最后约好一起去。对话自然、有来有回，结尾给观众一个选择下一句的选项。';

type Any = Record<string, any>;

async function json<T = Any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} ${response.status}: ${JSON.stringify(body)}`);
  return body as T;
}

async function runNode(projectId: string, kind: string): Promise<{ model: string; reasoning: string }> {
  const response = await fetch(`${BASE}/api/projects/${projectId}/nodes/${kind}/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  if (!response.ok || !response.body) throw new Error(`${kind} 启动失败 ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  let reasoning = '';
  let error = '';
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
      if (event.type === 'delta' && (event.channel === 'reasoning' || !event.channel)) reasoning += event.text ?? '';
      if (event.type === 'error') error += (event.message ?? '') + '\n';
      if (event.type === 'done') done = true;
    }
  }
  if (error) throw new Error(`${kind} 节点失败：${error}`);
  if (!done) throw new Error(`${kind} 未收到完成事件`);
  const state = await json<Any>(`/projects/${projectId}`);
  const node = state.project.nodes?.[kind] ?? {};
  return { model: node.model ?? '?', reasoning: reasoning.trim() };
}

function short(text: string, n = 150) { return text.length > n ? text.slice(0, n) + '…' : text; }

async function main() {
  console.log('=== 真实生成开始 ===');
  const health = await json<Any>('/health');
  if (!health.ok) throw new Error('服务不可用');
  const settings = await json<Any>('/settings');
  const active = settings.llmRoutes.filter((r: Any) => r.enabled).sort((a: Any, b: Any) => a.priority - b.priority);
  console.log(`线路：${active.map((r: Any) => `${r.name}(${r.model})`).join(' → ')}`);
  const probe = await json<Any>('/tts/probe');
  console.log(`配音：${probe.ok ? 'Edge TTS 可用' : '浏览器兜底'}`);

  const created = await json<Any>('/projects', {
    method: 'POST',
    body: JSON.stringify({ language: LANG, level: LEVEL, title: TITLE, prompt: PROMPT }),
  });
  const id = created.project.id;
  console.log(`项目：${id}  (${LANG}/${LEVEL})`);

  // 1. 创意方向
  const concept = await runNode(id, 'concept');
  let state = await json<Any>(`/projects/${id}`);
  const alts = state.project.concept?.alternatives ?? [];
  console.log(`\n[1/5 创意] 模型=${concept.model} 方向数=${alts.length}`);
  alts.forEach((a: Any, i: number) => console.log(`  ${i + 1}. ${a.title ?? a.name ?? ''} — ${short(a.summary ?? a.description ?? '', 90)}`));
  await json(`/projects/${id}/nodes/concept/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'alt:0' }) });

  // 2. 脚本
  const script = await runNode(id, 'script');
  state = await json<Any>(`/projects/${id}`);
  const turns = state.project.script?.turns ?? [];
  console.log(`\n[2/5 脚本] 模型=${script.model} 台词数=${turns.length}`);
  turns.slice(0, 6).forEach((t: Any) => console.log(`  ${t.speaker}: ${t.text}  (${t.translation ?? ''})`));
  if (turns.length > 6) console.log(`  ... 还有 ${turns.length - 6} 句`);
  const branches = turns.filter((t: Any) => t.choices?.length);
  console.log(`  分支点 ${branches.length} 个：${branches.map((t: Any) => t.choices.map((c: Any) => c.hint ?? c.text).join(' / ')).join('; ')}`);
  await json(`/projects/${id}/nodes/script/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  // 3. 分镜
  const storyboard = await runNode(id, 'storyboard');
  state = await json<Any>(`/projects/${id}`);
  const shots = state.project.storyboard?.shots ?? [];
  console.log(`\n[3/5 分镜] 模型=${storyboard.model} 镜头数=${shots.length}`);
  shots.slice(0, 4).forEach((s: Any, i: number) => console.log(`  #${i + 1} ${s.background ?? ''}/${s.timeOfDay ?? ''} 机位=${s.camera ?? ''} 转场=${s.transition ?? ''}`));
  await json(`/projects/${id}/nodes/storyboard/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  // 4. 配音
  const voice = await runNode(id, 'voice');
  state = await json<Any>(`/projects/${id}`);
  const lines = state.project.voice?.lines ?? [];
  console.log(`\n[4/5 配音] 时间轴=${lines.length} 条 降级=${state.project.voice?.fallback ?? '?'}`);
  console.log(`  音色分配：${JSON.stringify(state.project.voice?.assignments ?? {})}`);
  await json(`/projects/${id}/nodes/voice/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  // 5. 时间轴
  const timeline = await json<Any>(`/projects/${id}/timeline`);
  const totalMs = state.project.voice?.totalMs ?? 0;
  console.log(`\n[5/5 时间轴] ${timeline.timeline?.length ?? 0} 步，总时长 ${Math.round(totalMs / 1000)}s`);

  console.log(`\n=== 真实生成完成 ===`);
  console.log(`项目 ID：${id}`);
  console.log(`预览：http://127.0.0.1:5277/?player=1`);
  console.log(`推理摘要（脚本节点）：\n${short(script.reasoning, 400)}`);
}

main().catch((error) => { console.error('真实生成失败：', error); process.exit(1); });

export {};
