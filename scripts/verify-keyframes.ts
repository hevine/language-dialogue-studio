/**
 * 关键帧端到端验证（走 HTTP，和前端同一套接口）：
 * 建项目 → 概念/脚本/分镜节点 → 检查故事板镜头是否带上 AI 关键帧 → 校验图片可访问 → 单镜重画。
 * 前置：API 已启动，设置里 imageGen 指向 mock 方舟（scripts/mock-ark.ts）。
 */
const BASE = process.env.STUDIO_BASE ?? 'http://127.0.0.1:4577';

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}/api${path}`, {
    ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} ${response.status}: ${JSON.stringify(body)}`);
  return body as T;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`断言失败：${message}`);
}

async function runNode(projectId: string, kind: string): Promise<string[]> {
  const response = await fetch(`${BASE}/api/projects/${projectId}/nodes/${kind}/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert(response.ok && response.body, `${kind} 节点启动`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  const notes: string[] = [];
  while (true) {
    const { done: ended, value } = await reader.read();
    if (ended) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const line = block.split('\n').find((item) => item.startsWith('data:'));
      if (!line) continue;
      const event = JSON.parse(line.slice(5)) as { type: string; message?: string; text?: string };
      if (event.type === 'error') throw new Error(`${kind} 节点失败：${event.message}`);
      if (event.type === 'delta' && event.text) notes.push(event.text.trim());
      if (event.type === 'done') done = true;
    }
  }
  assert(done, `${kind} 节点完成事件`);
  return notes;
}

interface ShotView {
  id: string;
  keyframe?: { url: string; model: string; prompt: string; at: string; width?: number; height?: number };
}

async function main() {
  const settings = await json<{ imageGen: { enabled: boolean; configured: boolean; model: string } }>('/settings');
  assert(settings.imageGen.configured && settings.imageGen.enabled, '设置里图像生成需为已启用且有 Key');
  console.log(`→ 出图模型：${settings.imageGen.model}`);

  const { project } = await json<{ project: { id: string } }>('/projects', {
    method: 'POST',
    body: JSON.stringify({ language: 'ja', level: 'n3', title: '关键帧联调', prompt: '便利店门口问路，下着小雨，最后一起撑伞走' }),
  });
  const id = project.id;
  console.log(`→ 项目 ${id}`);

  await runNode(id, 'concept');
  await json(`/projects/${id}/nodes/concept/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'alt:0' }) });
  await runNode(id, 'script');
  await json(`/projects/${id}/nodes/script/decide`, { method: 'POST', body: JSON.stringify({ optionId: 'approve' }) });

  const notes = await runNode(id, 'storyboard');
  const keyframeNotes = notes.filter((note) => note.includes('[关键帧]'));
  console.log('→ 分镜节点关键帧日志：');
  for (const note of keyframeNotes.slice(0, 4)) console.log(`   ${note}`);
  if (keyframeNotes.length > 4) console.log(`   …共 ${keyframeNotes.length} 条`);

  const state = await json<{ project: { storyboard: { shots: ShotView[]; keyframeNote?: string } } }>(`/projects/${id}`);
  const shots = state.project.storyboard.shots;
  const withFrame = shots.filter((shot) => shot.keyframe);
  console.log(`→ 镜头 ${shots.length} 个，带关键帧 ${withFrame.length} 个`);
  console.log(`→ 备注：${state.project.storyboard.keyframeNote ?? '(无)'}`);
  assert(withFrame.length > 0, '至少有一张关键帧');

  // 校验文件真的能取到，且是 PNG
  const first = withFrame[0].keyframe!;
  const image = await fetch(`${BASE}${first.url}`);
  assert(image.ok, `关键帧可访问 ${first.url}`);
  const type = image.headers.get('content-type') ?? '';
  const bytes = Buffer.from(await image.arrayBuffer());
  assert(type.includes('image/png'), `返回 PNG，实际 ${type}`);
  assert(bytes.length > 5000, `图片不是占位空文件（${bytes.length} 字节）`);
  console.log(`→ ${first.url} ${type} ${(bytes.length / 1024).toFixed(1)}KB`);
  console.log(`→ 提示词片段：${first.prompt.split('\n')[1] ?? first.prompt.slice(0, 60)}`);

  // 单镜重画：时间戳必须更新；mock 出图对同 prompt 是确定性的，所以不强求指纹变化
  const before = first.url;
  const retaken = await json<{ project: { storyboard: { shots: ShotView[] } } }>(`/projects/${id}/keyframes/${withFrame[0].id}`, {
    method: 'POST', body: '{}',
  });
  const redone = retaken.project.storyboard.shots.find((shot) => shot.id === withFrame[0].id)?.keyframe;
  assert(redone, '重画后仍有 keyframe');
  assert(redone.at > (withFrame[0].keyframe!.at ?? ''), '重画后时间戳更新');
  const reload = await fetch(`${BASE}${redone.url}`);
  assert(reload.ok, '重画后的图片可访问');
  console.log(`→ 单镜重画 ${withFrame[0].id}: ${before} → ${redone.url} @ ${redone.at}`);

  // 镜头节点缩略图要能读到 keyframe 字段
  console.log(`\n[verify] PASS 项目 ${id}`);
  console.log(`[verify] 打开 http://localhost:5277/?view=storyboard 查看故事板`);
}

main().catch((error) => { console.error('[verify] FAIL', error); process.exitCode = 1; });
export {};
