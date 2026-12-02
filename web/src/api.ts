import type { NodeKind, Project, RunEvent } from '@server/domain/types';
import type { PresetCharacter } from '@server/resources/characters';
import type { VoiceOption } from '@server/resources/catalog';

export type RouteStatus = 'ready' | 'disabled' | 'expired' | 'exhausted' | 'blocked';

export interface LlmRouteView {
  id: string; name: string; baseUrl: string; model: string; timeoutMs: number;
  jsonMode: boolean; priority: number; enabled: boolean; configured: boolean; hasKey: boolean;
  /** 资源包额度；null = 不限额（免费档 / 按量计费） */
  quotaTokens: number | null;
  quotaUsedTokens: number;
  remaining: number | null;
  daysLeft: number | null;
  perDay: number | null;
  expiresAt: string | null;
  quotaKind: 'inference' | 'recommend' | 'other';
  quotaUsable: boolean;
  note: string;
  calls: number;
  lastUsedAt: string | null;
  status: RouteStatus;
  statusReason: string;
  /** 实际调度顺位（1 = 第一个被调用）；0 = 当前不参与调用 */
  order: number;
}
export interface ImageModelView {
  id: string; label: string; price: number; note: string; sizes: string[];
  billing: 'payg' | 'plan'; afp: number;
}
export interface ImageStyleView { id: string; label: string }
export interface ImageGenView {
  enabled: boolean; baseUrl: string; model: string; size: string; style: string;
  watermark: boolean; maxShots: number; referenceSheet: boolean; hasKey: boolean; configured: boolean;
}
export interface ImageGenDraft {
  enabled?: boolean; baseUrl?: string; apiKey?: string; clearKey?: boolean; model?: string; size?: string;
  style?: string; watermark?: boolean; maxShots?: number; referenceSheet?: boolean;
}
export interface VoiceSettingsView {
  engine: 'edge' | 'doubao';
  baseUrl: string;
  /** own = 语音专用 Key；image = 临时复用图像那把 */
  keySource: 'own' | 'image';
  speed: number;
  fallbackEdge: boolean;
  hasKey: boolean;
  ownKey: boolean;
  configured: boolean;
}
export interface VoiceSettingsDraft {
  engine?: 'edge' | 'doubao';
  baseUrl?: string;
  apiKey?: string;
  clearKey?: boolean;
  keySource?: 'own' | 'image';
  speed?: number;
  fallbackEdge?: boolean;
}
export interface PublicSettings {
  poolStrategy: 'expiry' | 'quality';
  llmRoutes: LlmRouteView[];
  llm: { baseUrl: string; model: string; timeoutMs: number; jsonMode: boolean; configured: boolean };
  defaultVoices: Partial<Record<'en' | 'ja' | 'ko', string>>;
  edgeTtsPython: string;
  baodianApiBase: string;
  imageGen: ImageGenView;
  voice: VoiceSettingsView;
}
export interface LlmRouteDraft {
  id?: string; name?: string; baseUrl?: string; apiKey?: string; model?: string;
  timeoutMs?: number; jsonMode?: boolean; priority?: number; enabled?: boolean;
  quotaTokens?: number | null; quotaUsedTokens?: number; expiresAt?: string | null;
  quotaKind?: 'inference' | 'recommend' | 'other'; quotaUsable?: boolean; note?: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { error?: { message?: string } }).error?.message || `请求失败 ${response.status}`);
  }
  return body as T;
}

export const api = {
  /** 导出能力：浏览器直录 MP4 由前端 MediaRecorder 判断，这里只问本机 ffmpeg */
  exportCapabilities: () => request<{ ffmpeg: boolean; version: string; path: string }>('/export/capabilities'),
  /** 把浏览器录出的 WebM 交给后端转成 H.264 的 MP4 */
  toMp4: async (blob: Blob, title: string): Promise<Blob> => {
    const response = await fetch(`/api/export/mp4?title=${encodeURIComponent(title)}`, {
      method: 'POST',
      headers: { 'content-type': blob.type || 'video/webm' },
      body: blob,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: { message?: string } };
      throw new Error(body.error?.message || `转码失败（HTTP ${response.status}）`);
    }
    return response.blob();
  },
  catalog: () => request<{
    languages: Array<{ id: string; label: string; native: string }>;
    levels: Record<string, Array<{ id: string; label: string }>>;
    voices: Record<string, VoiceOption[]>;
    voiceLibrary: Record<string, VoiceOption[]>;
    voiceSamples: Record<string, string>;
    characters: PresetCharacter[];
    backdrops: Array<{ id: string; label: string }>;
    times: Array<{ id: string; label: string }>;
    imageModels: ImageModelView[];
    imageStyles: ImageStyleView[];
  }>('/catalog'),
  settings: () => request<PublicSettings>('/settings'),
  saveSettings: (input: {
    llmRoutes?: LlmRouteDraft[];
    poolStrategy?: 'expiry' | 'quality';
    defaultVoices?: Partial<Record<'en' | 'ja' | 'ko', string>>;
    edgeTtsPython?: string;
    baodianApiBase?: string;
    imageGen?: ImageGenDraft;
    voice?: VoiceSettingsDraft;
  }) => request<PublicSettings>('/settings', { method: 'PUT', body: JSON.stringify(input) }),
  testImage: (input: { prompt?: string; style?: string }) =>
    request<{ ok: boolean; dataUrl: string; model: string }>('/settings/image/test', {
      method: 'POST', body: JSON.stringify(input),
    }),
  regenerateKeyframe: (projectId: string, shotId: string, style?: string) =>
    request<{ project: Project }>(`/projects/${projectId}/keyframes/${shotId}`, {
      method: 'POST', body: JSON.stringify({ style }),
    }),
  testLlm: (config?: LlmRouteDraft, routeId?: string) => request<{ ok: boolean; reply: string }>('/settings/test', {
    method: 'POST', body: JSON.stringify({ config, routeId }),
  }),
  ttsProbe: () => request<{
    ok: boolean; python: string; message: string;
    engine: 'edge' | 'doubao';
    doubao: { configured: boolean; baseUrl: string; plan: boolean; hasKey: boolean; keySource: 'own' | 'image' };
  }>('/tts/probe'),
  testVoice: (input: { language?: string; voiceId?: string }) =>
    request<{ ok: boolean; url: string; durationMs: number; provider: 'edge' | 'doubao'; words: number; ms: number }>('/tts/test', {
      method: 'POST', body: JSON.stringify(input),
    }),
  projects: () => request<{ projects: Array<Pick<Project, 'id' | 'title' | 'language' | 'updatedAt'>> }>('/projects'),
  project: (id: string) => request<{ project: Project; timeline?: unknown }>(`/projects/${id}`),
  timeline: (id: string) => request<{ project: Project; timeline: unknown[] }>(`/projects/${id}/timeline`),
  createProject: (input: { title?: string; language: string; level: string; prompt?: string; kind?: 'project' | 'canvas' }) =>
    request<{ project: Project }>('/projects', { method: 'POST', body: JSON.stringify(input) }),
  updateProject: (id: string, patch: { title?: string; prompt?: string; level?: string }) =>
    request<{ project: Project }>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteProject: (id: string) => request<void>(`/projects/${id}`, { method: 'DELETE' }),
  applyCharacter: (id: string, presetId: string, slot: number) =>
    request<{ project: Project }>(`/projects/${id}/characters`, {
      method: 'POST', body: JSON.stringify({ presetId, slot }),
    }),
  decide: (id: string, kind: NodeKind, input: { optionId: string; patch?: unknown; feedback?: string }) =>
    request<{ project: Project }>(`/projects/${id}/nodes/${kind}/decide`, { method: 'POST', body: JSON.stringify(input) }),
  completeVideo: (id: string, exported: boolean) =>
    request<{ project: Project }>(`/projects/${id}/nodes/video/complete`, { method: 'POST', body: JSON.stringify({ exported }) }),
};

/** 生成节点的 SSE 流：推理文字实时落到节点上 */
export async function runNode(
  projectId: string,
  kind: NodeKind,
  feedback: string | undefined,
  onEvent: (event: RunEvent) => void,
  assignments?: Record<string, string>,
): Promise<void> {
  const response = await fetch(`/api/projects/${projectId}/nodes/${kind}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ feedback, assignments }),
  });
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({}));
    throw new Error((body as { error?: { message?: string } }).error?.message || '生成请求失败');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const line = block.split('\n').find((item) => item.startsWith('data:'));
      if (!line) continue;
      try { onEvent(JSON.parse(line.slice(5).trim()) as RunEvent); } catch { /* 忽略半包 */ }
    }
  }
}
