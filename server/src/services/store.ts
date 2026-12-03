import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { NotFoundError } from '../lib/errors';
import { decryptSecret, encryptSecret } from '../lib/secret';
import { NODE_ORDER, type ImageGenSettings, type Language, type LlmRoute, type NodeKind, type NodeState, type Project, type Settings, type TtsEngine, type VoiceSettings } from '../domain/types';
import { DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_STYLE, ARK_PAYG_BASE_URL, ARK_PLAN_BASE_URL, modelById } from '../resources/imageStyles';
import { DOUBAO_PLAN_URL } from './doubaoVoice';
import { burnBudget, routeStatus, sortRoutes } from '../domain/pool';

const projectsDir = path.join(env.dataDir, 'projects');
const settingsFile = path.join(env.dataDir, 'settings.json');
fs.mkdirSync(projectsDir, { recursive: true });

function projectDir(id: string): string {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) throw new NotFoundError('项目不存在');
  return path.join(projectsDir, id);
}

function projectFile(id: string): string {
  return path.join(projectDir(id), 'project.json');
}

function atomicWrite(file: string, data: string | Buffer): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch {
    // 某些环境（agent 沙箱 / 部分容器）禁止「写临时文件再 rename」的两段式原子写，
    // 会静默吞掉资源池记账（.data/*.tmp 文件堆积就是这里的证据）。
    // 退化为原地重写：失去毫秒级的原子性，但保住「账本写得进去」。
    fs.writeFileSync(file, data, { mode: 0o600 });
    try { fs.unlinkSync(tmp); } catch { /* 清不掉就留着，不阻塞主流程 */ }
  }
}

export function newState(kind: NodeKind): NodeState {
  return { kind, status: 'idle', version: 0, updatedAt: new Date().toISOString(), decision: null };
}

export function freshNodes(): Record<NodeKind, NodeState> {
  return Object.fromEntries(NODE_ORDER.map((kind) => [kind, newState(kind)])) as Record<NodeKind, NodeState>;
}

export function createProject(input: { title?: string; language: Project['language']; prompt?: string; level: string; kind?: Project['kind'] }): Project {
  const id = crypto.randomBytes(6).toString('hex');
  const now = new Date().toISOString();
  const kind = input.kind ?? 'project';
  const project: Project = {
    id,
    title: input.title?.trim() || (kind === 'canvas' ? '未命名画布' : '未命名场景'),
    language: input.language,
    scene: { prompt: (input.prompt ?? '').trim(), level: input.level },
    kind,
    createdAt: now,
    updatedAt: now,
    nodes: freshNodes(),
  };
  fs.mkdirSync(path.join(projectDir(id), 'audio'), { recursive: true });
  atomicWrite(projectFile(id), JSON.stringify(project, null, 2));
  return project;
}

export function getProject(id: string): Project {
  const file = projectFile(id);
  if (!fs.existsSync(file)) throw new NotFoundError('项目不存在');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Project;
}

export function tryGetProject(id: string): Project | null {
  try { return getProject(id); } catch { return null; }
}

export function saveProject(project: Project): Project {
  project.updatedAt = new Date().toISOString();
  atomicWrite(projectFile(project.id), JSON.stringify(project, null, 2));
  return project;
}

export function listProjects(): Array<Pick<Project, 'id' | 'title' | 'language' | 'kind' | 'createdAt' | 'updatedAt'>> {
  return fs.readdirSync(projectsDir)
    .filter((id) => fs.existsSync(path.join(projectDir(id), 'project.json')))
    .map((id) => {
      const project = tryGetProject(id)!;
      return {
        id, title: project.title, language: project.language,
        kind: project.kind ?? 'project',
        createdAt: project.createdAt, updatedAt: project.updatedAt,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteProject(id: string): void {
  const dir = projectDir(id);
  if (!fs.existsSync(path.join(dir, 'project.json'))) throw new NotFoundError('项目不存在');
  fs.rmSync(dir, { recursive: true, force: true });
}

export function audioPath(projectId: string, turnId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(turnId)) throw new NotFoundError('音频不存在');
  return path.join(projectDir(projectId), 'audio', `${turnId}.mp3`);
}

export function writeAudio(projectId: string, turnId: string, mp3: Buffer): string {
  const file = audioPath(projectId, turnId);
  atomicWrite(file, mp3);
  return `/api/audio/${projectId}/${encodeURIComponent(turnId)}.mp3`;
}

/** 分镜关键帧目录：与 audio 并列，便于整体随项目删除 */
export function keyframeDir(projectId: string): string {
  const dir = path.join(projectDir(projectId), 'keyframes');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeKeyframe(projectId: string, name: string, image: Buffer): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new NotFoundError('镜头不存在');
  const file = path.join(keyframeDir(projectId), `${name}.png`);
  atomicWrite(file, image);
  // 带一个内容指纹，重画同一镜时浏览器不会命中旧缓存
  const version = crypto.createHash('sha1').update(image).digest('hex').slice(0, 8);
  return `/api/media/${projectId}/${name}.png?v=${version}`;
}

export function readKeyframe(projectId: string, name: string): Buffer | null {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new NotFoundError('镜头不存在');
  const file = path.join(keyframeDir(projectId), `${name}.png`);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/**
 * 删掉不再被项目引用的媒体：重跑更少台词 / 更少镜头后留下的旧音频与关键帧。
 * cast-* 是角色设定图缓存，保留（A3 约定：旧图归档不删）。
 * dryRun 只统计不删，供 scripts/prune-media.ts 先看体量。
 */
export function pruneProjectMedia(
  project: Project,
  options: { dryRun?: boolean } = {},
): { audio: number; keyframes: number } {
  const dryRun = options.dryRun ?? false;
  const keepAudio = new Set((project.voice?.lines ?? []).map((line) => `${line.turnId}.mp3`));
  const keepFrames = new Set<string>();
  for (const shot of project.storyboard?.shots ?? []) {
    const name = shot.keyframe?.url?.split('?')[0]?.split('/').pop();
    if (name) keepFrames.add(name);
  }
  const removed = { audio: 0, keyframes: 0 };
  const audioDir = path.join(projectDir(project.id), 'audio');
  if (fs.existsSync(audioDir)) {
    for (const file of fs.readdirSync(audioDir)) {
      if (!file.endsWith('.mp3') || keepAudio.has(file)) continue;
      removed.audio += 1;
      if (dryRun) continue;
      try { fs.unlinkSync(path.join(audioDir, file)); } catch { /* 删不掉就留着，下次再清 */ }
    }
  }
  const framesDir = path.join(projectDir(project.id), 'keyframes');
  if (fs.existsSync(framesDir)) {
    for (const file of fs.readdirSync(framesDir)) {
      if (!file.endsWith('.png') || file.startsWith('cast') || keepFrames.has(file)) continue;
      removed.keyframes += 1;
      if (dryRun) continue;
      try { fs.unlinkSync(path.join(framesDir, file)); } catch { /* 删不掉就留着，下次再清 */ }
    }
  }
  return removed;
}

/** 分镜关键帧默认设置：默认关闭，配好 Key 后在设置里手动打开。默认走 Agent Plan（9.9 包月最划算） */
export function defaultImageGen(): ImageGenSettings {
  return {
    enabled: false,
    baseUrl: ARK_PLAN_BASE_URL,
    apiKeyCipher: null,
    model: DEFAULT_IMAGE_MODEL,
    size: '1K',
    style: DEFAULT_IMAGE_STYLE,
    watermark: false,
    maxShots: 16,
    referenceSheet: true,
  };
}

/**
 * 模型与端点必须配对：Agent Plan 模型只能走 /api/plan/v3，按量模型只能走 /api/v3。
 * 只在「官方地址」之间自动纠正，用户填了自建代理就原样保留。
 */
function alignImageBaseUrl(model: string, baseUrl: string): string {
  const billing = modelById(model).billing;
  const normalized = baseUrl.replace(/\/+$/, '');
  if (billing === 'plan' && normalized === ARK_PAYG_BASE_URL) return ARK_PLAN_BASE_URL;
  if (billing === 'payg' && normalized === ARK_PLAN_BASE_URL) return ARK_PAYG_BASE_URL;
  return baseUrl;
}

/** 配音默认设置：默认 Edge（免费、装好即用），配好独立 Key 后可一键切豆包 */
export function defaultVoiceSettings(): VoiceSettings {
  return {
    engine: 'edge',
    baseUrl: DOUBAO_PLAN_URL,
    apiKeyCipher: null,
    // 图像那把 Key 只给关键帧出图用，语音默认独立一把（用户明确要求各模型分开）
    keySource: 'own',
    speed: 0,
    fallbackEdge: true,
  };
}

/** 白名单读取语音设置，避免旧的无效字段被展开回来 */
function normalizeVoiceSettings(raw: unknown): VoiceSettings {
  const base = defaultVoiceSettings();
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Record<string, unknown>;
  return {
    engine: input.engine === 'doubao' ? 'doubao' : 'edge',
    baseUrl: typeof input.baseUrl === 'string' && input.baseUrl ? input.baseUrl : base.baseUrl,
    apiKeyCipher: typeof input.apiKeyCipher === 'string' && input.apiKeyCipher ? input.apiKeyCipher : null,
    // 老版本写的是 reuseImageKey，这里读不到 keySource 就落回 own，等于自动解耦
    keySource: input.keySource === 'image' ? 'image' : 'own',
    speed: typeof input.speed === 'number' && Number.isFinite(input.speed) ? Math.max(-50, Math.min(100, input.speed)) : base.speed,
    fallbackEdge: typeof input.fallbackEdge === 'boolean' ? input.fallbackEdge : base.fallbackEdge,
  };
}

function defaultRoute(): LlmRoute {
  return {
    id: 'route-1', name: '主线路', baseUrl: env.llm.baseUrl, apiKeyCipher: null,
    model: env.llm.model, timeoutMs: env.llm.timeoutMs, jsonMode: true, priority: 1, enabled: true,
  };
}

/** 旧版 settings.json 的单线路配置迁移为一条线路 */
function normalizeRoutes(plain: Partial<Settings>): LlmRoute[] {
  if (Array.isArray(plain.llmRoutes) && plain.llmRoutes.length) {
    return plain.llmRoutes.map((route, index) => ({
      ...defaultRoute(), ...route,
      id: route.id || `route-${index + 1}`,
      priority: Number.isFinite(route.priority) ? route.priority : index + 1,
      enabled: route.enabled !== false,
      quotaTokens: normalizeQuota(route.quotaTokens, null),
      quotaUsedTokens: normalizeCount(route.quotaUsedTokens),
      expiresAt: typeof route.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(route.expiresAt) ? route.expiresAt : null,
      quotaKind: route.quotaKind === 'recommend' || route.quotaKind === 'other' ? route.quotaKind : 'inference',
      quotaUsable: route.quotaUsable === true,
      calls: normalizeCount(route.calls),
      lastUsedAt: typeof route.lastUsedAt === 'string' ? route.lastUsedAt : null,
    }));
  }
  if (plain.llm) return [{ ...defaultRoute(), ...plain.llm, id: 'route-1', priority: 1, enabled: true }];
  return [defaultRoute()];
}

/** 额度只接受非负整数或 null（null = 不限额，按量计费/免费档） */
function normalizeQuota(value: unknown, fallback: number | null): number | null {
  if (value === null || value === undefined) return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : fallback;
}

function normalizeCount(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

/** 音色试听片段：只允许目录安全的 voiceId，避免路径穿越 */
export function sampleAudioPath(language: string, voiceId: string): string {
  if (!['en', 'ja', 'ko'].includes(language) || !/^[a-zA-Z0-9_-]{3,80}$/.test(voiceId)) {
    throw new NotFoundError('音色不存在');
  }
  const dir = path.join(env.dataDir, 'samples');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${language}-${voiceId}.mp3`);
}

/**
 * 白名单读取：只用 ImageGenSettings 定义内的字段。
 * 历史版本曾把明文 apiKey 写进 settings.json，这里顺手丢掉，避免继续传播到磁盘/接口。
 */
function normalizeImageGen(raw: unknown): ImageGenSettings {
  const base = defaultImageGen();
  if (!raw || typeof raw !== 'object') return base;
  const input = raw as Record<string, unknown>;
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : base.enabled,
    baseUrl: typeof input.baseUrl === 'string' && input.baseUrl ? input.baseUrl : base.baseUrl,
    apiKeyCipher: typeof input.apiKeyCipher === 'string' && input.apiKeyCipher ? input.apiKeyCipher : null,
    model: typeof input.model === 'string' && input.model ? input.model : base.model,
    size: typeof input.size === 'string' && input.size ? input.size : base.size,
    style: typeof input.style === 'string' && input.style ? input.style : base.style,
    watermark: typeof input.watermark === 'boolean' ? input.watermark : base.watermark,
    maxShots: typeof input.maxShots === 'number' && Number.isFinite(input.maxShots) ? input.maxShots : base.maxShots,
    referenceSheet: typeof input.referenceSheet === 'boolean' ? input.referenceSheet : base.referenceSheet,
  };
}

export function getSettings(): Settings {
  const plain = fs.existsSync(settingsFile) ? (JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Partial<Settings>) : {};
  const settings: Settings = {
    llmRoutes: normalizeRoutes(plain),
    poolStrategy: plain.poolStrategy === 'quality' ? 'quality' : 'expiry',
    defaultVoices: plain.defaultVoices ?? {},
    edgeTtsPython: plain.edgeTtsPython ?? env.edgeTtsPython ?? '',
    baodianApiBase: plain.baodianApiBase ?? env.baodianApiBase ?? '',
    imageGen: normalizeImageGen(plain.imageGen),
    voice: normalizeVoiceSettings(plain.voice),
  };
  // 文件里残留明文 Key 时立刻洗一遍，只留密文
  const rawImageGen = plain.imageGen as Record<string, unknown> | undefined;
  if (rawImageGen && 'apiKey' in rawImageGen) {
    const clean = { ...settings.imageGen };
    atomicWrite(settingsFile, JSON.stringify({ ...plain, imageGen: clean }, null, 2));
    logger.warn('settings.imageGen 明文 apiKey 已清除，只保留加密密文');
  }
  return settings;
}

export type PublicSettings = Omit<ReturnType<typeof publicSettings>, never>;

export interface LlmRouteInput {
  id?: string; name?: string; baseUrl?: string; apiKey?: string; model?: string;
  timeoutMs?: number; jsonMode?: boolean; priority?: number; enabled?: boolean;
  quotaTokens?: number | null; quotaUsedTokens?: number; expiresAt?: string | null;
  quotaKind?: 'inference' | 'recommend' | 'other'; quotaUsable?: boolean; note?: string;
}

export interface ImageGenInput {
  enabled?: boolean;
  baseUrl?: string;
  apiKey?: string;
  /** 显式清除已保存的 Key（apiKey 传空字符串表示「保留原 Key」） */
  clearKey?: boolean;
  model?: string;
  size?: string;
  style?: string;
  watermark?: boolean;
  maxShots?: number;
  referenceSheet?: boolean;
}

export interface VoiceSettingsInput {
  engine?: TtsEngine;
  baseUrl?: string;
  apiKey?: string;
  /** 显式清除语音专用 Key（apiKey 传空字符串表示「保留原 Key」） */
  clearKey?: boolean;
  keySource?: 'own' | 'image';
  speed?: number;
  fallbackEdge?: boolean;
}

export interface SettingsInput {
  llmRoutes?: LlmRouteInput[];
  poolStrategy?: 'expiry' | 'quality';
  defaultVoices?: Partial<Record<Language, string>>;
  edgeTtsPython?: string;
  baodianApiBase?: string;
  imageGen?: ImageGenInput;
  voice?: VoiceSettingsInput;
}

/** 保存设置时只允许这些字段进 settings.json，apiKey 必须走 apiKeyCipher 加密通道 */
function omitImageGenSecrets(input?: ImageGenInput): Partial<ImageGenSettings> {
  if (!input) return {};
  const { apiKey: _apiKey, clearKey: _clearKey, ...rest } = input;
  void _apiKey; void _clearKey;
  return rest;
}

export function saveSettings(input: SettingsInput): PublicSettings {
  const current = getSettings();
  const routes: LlmRoute[] = input.llmRoutes
    ? input.llmRoutes.map((route, index) => {
        const old = current.llmRoutes.find((item) => item.id === route.id);
        return {
          id: old?.id ?? route.id ?? `route-${Date.now()}-${index}`,
          name: route.name?.trim() || `线路 ${index + 1}`,
          baseUrl: (route.baseUrl ?? old?.baseUrl ?? '').trim().replace(/\/+$/, ''),
          model: (route.model ?? old?.model ?? '').trim(),
          timeoutMs: route.timeoutMs ?? old?.timeoutMs ?? env.llm.timeoutMs,
          jsonMode: route.jsonMode ?? old?.jsonMode ?? true,
          priority: route.priority ?? index + 1,
          enabled: route.enabled ?? true,
          // 空字符串表示「不修改已有 Key」；新线路留空则没有 Key
          apiKeyCipher: route.apiKey === undefined || route.apiKey === ''
            ? old?.apiKeyCipher ?? null
            : encryptSecret(route.apiKey.trim()),
          // 资源包字段：未传 = 保留原值（记账只在 recordLlmUsage 里改）
          quotaTokens: route.quotaTokens === undefined ? old?.quotaTokens ?? null : normalizeQuota(route.quotaTokens, old?.quotaTokens ?? null),
          quotaUsedTokens: route.quotaUsedTokens === undefined ? old?.quotaUsedTokens ?? 0 : normalizeCount(route.quotaUsedTokens),
          expiresAt: route.expiresAt === undefined
            ? old?.expiresAt ?? null
            : typeof route.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(route.expiresAt) ? route.expiresAt : null,
          quotaKind: route.quotaKind ?? old?.quotaKind ?? 'inference',
          quotaUsable: route.quotaUsable ?? old?.quotaUsable ?? false,
          note: route.note ?? old?.note,
          calls: old?.calls ?? 0,
          lastUsedAt: old?.lastUsedAt ?? null,
        };
      })
    : current.llmRoutes;
  const next: Settings = {
    llmRoutes: routes,
    poolStrategy: input.poolStrategy === 'quality' ? 'quality' : input.poolStrategy === 'expiry' ? 'expiry' : current.poolStrategy ?? 'expiry',
    defaultVoices: { ...current.defaultVoices, ...(input.defaultVoices ?? {}) },
    edgeTtsPython: input.edgeTtsPython ?? current.edgeTtsPython,
    baodianApiBase: input.baodianApiBase ?? current.baodianApiBase,
    imageGen: {
      ...current.imageGen,
      // 展开时剔除 apiKey / clearKey：前者只允许走加密写入，绝不能明文落盘
      ...omitImageGenSecrets(input.imageGen),
      // Key 为空字符串表示「保留原 Key」，clearKey=true 才真正清除
      apiKeyCipher: input.imageGen?.clearKey
        ? null
        : input.imageGen?.apiKey === undefined || input.imageGen.apiKey === ''
          ? current.imageGen.apiKeyCipher
          : encryptSecret(input.imageGen.apiKey.trim()),
      baseUrl: alignImageBaseUrl(
        (input.imageGen?.model ?? current.imageGen.model).trim(),
        (input.imageGen?.baseUrl ?? current.imageGen.baseUrl).trim().replace(/\/+$/, ''),
      ),
      model: (input.imageGen?.model ?? current.imageGen.model).trim(),
      maxShots: Math.min(48, Math.max(1, input.imageGen?.maxShots ?? current.imageGen.maxShots)),
    } as ImageGenSettings,
    voice: {
      ...current.voice,
      engine: input.voice?.engine === 'doubao' ? 'doubao' : input.voice?.engine === 'edge' ? 'edge' : current.voice.engine,
      baseUrl: (input.voice?.baseUrl ?? current.voice.baseUrl).trim().replace(/\/+$/, ''),
      apiKeyCipher: input.voice?.clearKey
        ? null
        : input.voice?.apiKey === undefined || input.voice.apiKey === ''
          ? current.voice.apiKeyCipher
          : encryptSecret(input.voice.apiKey.trim()),
      keySource: input.voice?.keySource === 'image' ? 'image' : input.voice?.keySource === 'own' ? 'own' : current.voice.keySource,
      speed: Math.max(-50, Math.min(100, Math.round(input.voice?.speed ?? current.voice.speed))),
      fallbackEdge: input.voice?.fallbackEdge ?? current.voice.fallbackEdge,
    },
  };
  atomicWrite(settingsFile, JSON.stringify(next, null, 2));
  return publicSettings(next);
}

/** 对外一律不回传密文，只回传「已配置」布尔 */
export function publicSettings(settings: Settings = getSettings()) {
  const routes = [...settings.llmRoutes].sort((a, b) => a.priority - b.priority);
  const ordered = sortRoutes(settings.llmRoutes, settings.poolStrategy ?? 'expiry');
  const first = ordered.find((route) => routeStatus(route).status === 'ready') ?? routes[0];
  return {
    poolStrategy: settings.poolStrategy ?? 'expiry',
    llmRoutes: routes.map((route) => {
      const { status, reason } = routeStatus(route);
      const quota = burnBudget(route);
      return {
        id: route.id, name: route.name, baseUrl: route.baseUrl, model: route.model,
        timeoutMs: route.timeoutMs, jsonMode: route.jsonMode, priority: route.priority, enabled: route.enabled,
        configured: Boolean(route.baseUrl && route.model && (route.apiKeyCipher || env.llm.apiKey)),
        hasKey: Boolean(route.apiKeyCipher || env.llm.apiKey),
        quotaTokens: route.quotaTokens ?? null,
        quotaUsedTokens: route.quotaUsedTokens ?? 0,
        remaining: quota.remaining,
        daysLeft: quota.days,
        perDay: quota.perDay,
        expiresAt: route.expiresAt ?? null,
        quotaKind: route.quotaKind ?? 'inference',
        quotaUsable: route.quotaUsable === true,
        note: route.note ?? '',
        calls: route.calls ?? 0,
        lastUsedAt: route.lastUsedAt ?? null,
        status, statusReason: reason ?? '',
        /** 实际调度顺位（1 = 第一个被调用），0 表示当前不参与调用 */
        order: status === 'ready' ? ordered.findIndex((item) => item.id === route.id) + 1 : 0,
      };
    }),
    // 保留旧字段，兼容还没升级的调用方
    llm: {
      baseUrl: first?.baseUrl ?? '', model: first?.model ?? '', timeoutMs: first?.timeoutMs ?? env.llm.timeoutMs,
      jsonMode: first?.jsonMode ?? true,
      configured: Boolean(first?.baseUrl && first?.model && (first?.apiKeyCipher || env.llm.apiKey)),
    },
    defaultVoices: settings.defaultVoices,
    edgeTtsPython: settings.edgeTtsPython,
    baodianApiBase: settings.baodianApiBase,
    imageGen: {
      enabled: settings.imageGen.enabled,
      baseUrl: settings.imageGen.baseUrl,
      model: settings.imageGen.model,
      size: settings.imageGen.size,
      style: settings.imageGen.style,
      watermark: settings.imageGen.watermark,
      maxShots: settings.imageGen.maxShots,
      referenceSheet: settings.imageGen.referenceSheet,
      hasKey: Boolean(settings.imageGen.apiKeyCipher),
      configured: Boolean(settings.imageGen.apiKeyCipher && settings.imageGen.model),
    },
    voice: {
      engine: settings.voice.engine,
      baseUrl: settings.voice.baseUrl,
      keySource: settings.voice.keySource,
      speed: settings.voice.speed,
      fallbackEdge: settings.voice.fallbackEdge,
      hasKey: Boolean(settings.voice.apiKeyCipher || (settings.voice.keySource === 'image' && settings.imageGen.apiKeyCipher)),
      ownKey: Boolean(settings.voice.apiKeyCipher),
      configured: Boolean(
        (settings.voice.apiKeyCipher || (settings.voice.keySource === 'image' && settings.imageGen.apiKeyCipher))
        && settings.voice.baseUrl,
      ),
    },
  };
}

/**
 * 按资源池策略返回所有可用线路；失败时由调用方依次切换。
 * 顺序不是简单的 priority：默认按「快到期的先烧」（智谱就是这么扣的），
 * 停用 / 过期 / 额度用尽 / 推荐类未放开的线路直接剔除，省掉一轮注定失败的请求。
 */
export function llmRuntimeConfigs(): Array<{
  id: string; name: string; priority: number; baseUrl: string; apiKey: string;
  model: string; timeoutMs: number; jsonMode: boolean;
  quotaTokens: number | null; quotaUsedTokens: number; expiresAt: string | null;
}> {
  const settings = getSettings();
  return sortRoutes(settings.llmRoutes, settings.poolStrategy ?? 'expiry')
    .filter((route) => routeStatus(route).status === 'ready' && route.baseUrl && route.model)
    .map((route) => ({
      id: route.id, name: route.name, priority: route.priority,
      baseUrl: route.baseUrl.replace(/\/+$/, ''),
      apiKey: route.apiKeyCipher ? (decryptSecret(route.apiKeyCipher) ?? '') : env.llm.apiKey,
      model: route.model, timeoutMs: route.timeoutMs, jsonMode: route.jsonMode,
      quotaTokens: route.quotaTokens ?? null,
      quotaUsedTokens: route.quotaUsedTokens ?? 0,
      expiresAt: route.expiresAt ?? null,
    }))
    .filter((route) => Boolean(route.apiKey));
}

/**
 * 记账：一次成功调用结束后，把上游返回的 token 数累加到该线路。
 * 只写 settings.json，不触发任何重排；写失败不影响主流程。
 */
export function recordLlmUsage(routeId: string | undefined, tokens: number): void {
  if (!routeId || !Number.isFinite(tokens) || tokens <= 0) return;
  try {
    const settings = getSettings();
    const route = settings.llmRoutes.find((item) => item.id === routeId);
    if (!route) return;
    const next: Settings = {
      ...settings,
      llmRoutes: settings.llmRoutes.map((item) => (item.id === routeId
        ? {
            ...item,
            quotaUsedTokens: (item.quotaUsedTokens ?? 0) + Math.round(tokens),
            calls: (item.calls ?? 0) + 1,
            lastUsedAt: new Date().toISOString(),
          }
        : item)),
    };
    atomicWrite(settingsFile, JSON.stringify(next, null, 2));
    // 记账后如果这个包刚用完，提示一句，免得后来人以为是模型坏了
    if (route.quotaTokens && (route.quotaUsedTokens ?? 0) + tokens >= route.quotaTokens) {
      logger.warn(`资源包「${route.name}」额度已用尽，后续自动顺延到下一条线路`);
    }
  } catch (error) {
    logger.warn(`资源池记账失败（不影响本次结果）：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 兼容旧调用方：取优先级最高的线路 */
export function llmRuntimeConfig() {
  return llmRuntimeConfigs()[0] ?? null;
}

/** 图像生成运行时配置；没启用或没 Key 时返回 null，调用方直接走 Canvas 兜底 */
export function imageGenRuntime() {
  const { imageGen } = getSettings();
  const apiKey = imageGen.apiKeyCipher ? (decryptSecret(imageGen.apiKeyCipher) ?? '') : '';
  if (!imageGen.enabled || !apiKey || !imageGen.model) return null;
  return { ...imageGen, apiKey, baseUrl: imageGen.baseUrl.replace(/\/+$/, '') };
}

/**
 * 语音合成运行时配置。
 * 默认用语音专用 Key（图像那把只给关键帧出图用）；
 * 只有在设置里显式选了「复用图像 Key」时才借用图像那把（应急用）。
 */
export function voiceRuntime(): { engine: TtsEngine; baseUrl: string; apiKey: string; speed: number; fallbackEdge: boolean } | null {
  const { voice, imageGen } = getSettings();
  const cipher = voice.keySource === 'image' ? imageGen.apiKeyCipher : voice.apiKeyCipher;
  const apiKey = cipher ? (decryptSecret(cipher) ?? '') : '';
  if (!apiKey) return null;
  return {
    engine: voice.engine,
    baseUrl: voice.baseUrl.replace(/\/+$/, ''),
    apiKey,
    speed: voice.speed,
    fallbackEdge: voice.fallbackEdge,
  };
}
