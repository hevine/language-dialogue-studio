/**
 * 远端模型池客户端（lingua-ops 服务治理台，协同模式）。
 *
 * 治理台是模型池的数据权威，Tokens 总量最全；LanguageTv 本地「资源池」里的
 * 其它平台线路全部保留。这里只做三件事：
 * 1. 按 balanced 画像向治理台要一次「有序候选线路」，缓存 30s；
 * 2. 把真实调用的用量与失败尽力上报（fire-and-forget），治理台据此记账/冷却；
 * 3. 任何网络问题都不抛错——dispatch 失败返回 null，调用方回落本地线路，
 *    生成不因治理台而中断。
 *
 * 是否允许某个调用方使用池子由治理台面板的「允许调用」开关决定；关闭后
 * dispatch 返回 403，这里同样按失联处理并回落本地。
 */
import { env } from '../config/env';
import { logger } from '../lib/logger';
import type { LlmConfig } from './llm';

/** 缓存新鲜度上限：治理台 ttlMs=60s，这里压到 30s，失联后最多 30s 回落本地 */
const CACHE_TTL_CAP_MS = 30_000;
/** dispatch 失败后的熔断窗口：期间不再撞失联的治理台，直接走本地 */
const DOWN_BACKOFF_MS = 30_000;
/** dispatch / 上报的单次超时；上报尽力而为，超时即丢 */
const FETCH_TIMEOUT_MS = 3_000;

interface RemoteLine {
  keyId: string;
  label: string;
  providerId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  jsonMode: boolean;
  timeoutMs: number;
  lastError?: string;
}

interface DispatchData {
  lines?: RemoteLine[];
  stoppedModels?: string[];
  leaseId?: string;
  ttlMs?: number;
}

interface CacheEntry {
  candidates: LlmConfig[];
  expiresAt: number;
}

let cache: CacheEntry | null = null;
/** 治理台失联的熔断截止时间（epoch ms）；0 表示正常 */
let downUntil = 0;

export function remoteEnabled(): boolean {
  return env.poolRemote.enabled;
}

function toCandidate(line: RemoteLine): LlmConfig {
  return {
    id: line.keyId,
    name: line.label,
    providerId: line.providerId,
    baseUrl: line.baseUrl,
    apiKey: line.apiKey,
    model: line.model,
    jsonMode: line.jsonMode,
    timeoutMs: line.timeoutMs > 0 ? line.timeoutMs : env.llm.timeoutMs,
    source: 'remote',
  };
}

/**
 * 当前 bot 的候选线路。缓存期内直接复用；过期后向治理台刷新，
 * 刷新失败即熔断一段时间并返回 null（调用方回落本地线路）。
 */
export async function remoteCandidates(): Promise<LlmConfig[] | null> {
  if (!remoteEnabled()) return null;

  if (cache && cache.expiresAt > Date.now()) return cache.candidates;
  if (Date.now() < downUntil) return null;

  try {
    const query = `project=${encodeURIComponent(env.poolRemote.project)}&profile=balanced`;
    const response = await fetch(`${env.poolRemote.url}/api/pool/dispatch?${query}`, {
      headers: { authorization: `Bearer ${env.poolRemote.token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`dispatch 返回 ${response.status}`);
    const body = (await response.json()) as { data?: DispatchData };
    const lines = body.data?.lines ?? [];
    if (lines.length === 0) throw new Error('dispatch 返回空线路列表');
    const candidates = lines.map(toCandidate);
    const ttl = Math.min(
      body.data?.ttlMs && body.data.ttlMs > 0 ? body.data.ttlMs : CACHE_TTL_CAP_MS,
      CACHE_TTL_CAP_MS,
    );
    cache = { candidates, expiresAt: Date.now() + ttl };
    if (downUntil > 0) logger.info('远端模型池恢复，重新接管线路调度');
    downUntil = 0;
    return candidates;
  } catch (err) {
    downUntil = Date.now() + DOWN_BACKOFF_MS;
    logger.warn('远端模型池不可用，回落本地资源池', {
      message: (err as Error).message,
      retryInSec: Math.round(DOWN_BACKOFF_MS / 1000),
    });
    return null;
  }
}

export interface RemoteUsageInput {
  keyId: string | null;
  providerId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}

/** 用量上报（尽力而为）。治理台据此记 token 账本并清该线路冷却 */
export function reportUsage(input: RemoteUsageInput): void {
  if (!remoteEnabled()) return;
  void post('/api/pool/usage', {
    keyId: input.keyId ?? '',
    providerId: input.providerId,
    model: input.model,
    promptTokens: Math.max(0, Math.round(input.promptTokens)),
    completionTokens: Math.max(0, Math.round(input.completionTokens)),
    latencyMs: Math.max(0, Math.round(input.latencyMs)),
    ok: true,
  });
}

export interface RemoteFailureInput {
  keyId: string | null;
  model: string;
  /** 上游 HTTP 状态；连接失败/超时为 0 */
  status: number;
  message: string;
}

/** 失败上报（尽力而为）。kind 留空，由治理台用同一套规则分类并挂冷却 */
export function reportFailure(input: RemoteFailureInput): void {
  if (!remoteEnabled()) return;
  void post('/api/pool/failure', {
    keyId: input.keyId ?? '',
    model: input.model,
    status: input.status,
    message: input.message.slice(0, 400),
  });
}

async function post(path: string, body: Record<string, unknown>): Promise<void> {
  try {
    const query = `project=${encodeURIComponent(env.poolRemote.project)}`;
    const response = await fetch(`${env.poolRemote.url}${path}?${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.poolRemote.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`返回 ${response.status}`);
  } catch (err) {
    logger.warn('模型池上报失败（不影响调用，治理台账本可能少一笔）', {
      path,
      message: (err as Error).message,
    });
  }
}
