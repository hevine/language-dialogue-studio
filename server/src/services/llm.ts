import { ConfigError, UpstreamError, ValidationError } from '../lib/errors';
import { repairJson } from '../lib/jsonRepair';
import { llmRuntimeConfig, llmRuntimeConfigs, recordLlmUsage } from './store';
import { estimateTokens } from '../domain/pool';
import type { RunEvent } from '../domain/types';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  jsonMode: boolean;
  id?: string;
  name?: string;
  priority?: number;
  quotaTokens?: number | null;
  quotaUsedTokens?: number;
  expiresAt?: string | null;
}

interface StreamUsage { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

function notConfigured(): never {
  throw new ConfigError('还没配置大模型：请在「设置 → 模型线路」里添加线路（Base URL / 模型 / API Key），或写 .env', undefined, true);
}

export function requireLlm(): LlmConfig {
  return llmRuntimeConfig() ?? notConfigured();
}

/** 多线路：按优先级返回所有可用线路 */
export function requireLlmRoutes(): LlmConfig[] {
  const configs = llmRuntimeConfigs();
  if (!configs.length) notConfigured();
  return configs;
}

/**
 * 依次尝试各线路：某条线路报网络/上游/结构错误就自动切下一条。
 * 已流到画布的推理文字会保留，并插入一条切换提示，方便追溯是哪条线路出的结果。
 */
export async function chatJsonWithFallback(
  configs: LlmConfig[],
  system: string,
  user: string,
  emit: (event: RunEvent) => void,
): Promise<{ value: unknown; config: LlmConfig }> {
  const routes = configs.length ? configs : requireLlmRoutes();
  let last: Error | null = null;
  for (let i = 0; i < routes.length; i += 1) {
    const config = routes[i];
    if (i > 0) emit({ type: 'delta', text: `\n[线路 ${config.name || config.model} 失败，自动切换到下一条…]\n`, channel: 'reasoning' });
    try {
      emit({ type: 'delta', text: `[${config.name || '线路'} · ${config.model}] 开始推演…\n`, channel: 'reasoning' });
      const value = await chatJson(config, system, user, emit);
      return { value, config };
    } catch (error) {
      last = error instanceof Error ? error : new Error(String(error));
      emit({ type: 'delta', text: `\n[线路失败：${last.message.slice(0, 160)}]\n`, channel: 'reasoning' });
    }
  }
  throw last ?? new ConfigError('所有模型线路都不可用', undefined, true);
}

async function postChat(config: LlmConfig, messages: ChatMessage[], jsonMode: boolean, onDelta: (text: string, channel: 'reasoning' | 'content') => void) {
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({
      model: config.model,
      messages,
      stream: true,
      temperature: 0.7,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    const detail = raw.slice(0, 400);
    // 部分国内平台不支持 response_format，去掉后重发一次（与外语考证宝典同款降级）
    if (jsonMode && response.status === 400 && /response_format|json_object|json mode/i.test(detail)) {
      return postChat(config, messages, false, onDelta);
    }
    throw new UpstreamError(`模型接口返回 ${response.status}：${detail}`);
  }
  if (!response.body) throw new UpstreamError('模型接口没有返回流式内容');

  let text = '';
  let reasoning = '';
  let usage: StreamUsage | null = null;
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let body: { choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>; usage?: StreamUsage };
      try { body = JSON.parse(payload); } catch { continue; }
      // 智谱/OpenAI 兼容流式都会在最后一块带上 usage，有它就按真实的记
      if (body.usage) usage = body.usage;
      const delta = body.choices?.[0]?.delta;
      if (delta?.reasoning_content) {
        reasoning += delta.reasoning_content;
        onDelta(delta.reasoning_content, 'reasoning');
      }
      if (delta?.content) {
        text += delta.content;
        onDelta(delta.content, 'content');
      }
    }
  }
  return { text, reasoning, usage };
}

/** 流式调用；onDelta 由路由层转成 SSE 事件推给画布节点 */
export async function chatStream(
  config: LlmConfig,
  system: string,
  user: string,
  emit: (event: RunEvent) => void,
): Promise<string> {
  const { text, reasoning, usage } = await postChat(config, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], config.jsonMode, (chunk, channel) => emit({ type: 'delta', text: chunk, channel }));
  // 资源池记账：优先用上游真实 usage，拿不到就按字数估（中英日韩混合都算过）
  const tokens = usage?.total_tokens ?? estimateTokens(`${system}${user}${text}${reasoning}`);
  recordLlmUsage(config.id, tokens);
  return text;
}

/**
 * 结构化输出：先按 JSON 模式请求，再做本地修复；实在不行带原文回炉一次。
 * 模型名的免费档常常截断，修复逻辑直接复用主项目的 jsonRepair。
 */
export async function chatJson(
  config: LlmConfig,
  system: string,
  user: string,
  emit: (event: RunEvent) => void,
): Promise<unknown> {
  const raw = await chatStream(config, system, user, emit);
  const first = repairJson(raw);
  if (first.ok) return first.value;
  emit({ type: 'delta', text: '\n[结构校验失败，让模型重写一次…]\n', channel: 'reasoning' });
  const retry = await chatStream(config, system, `${user}\n\n上一次输出不是合法 JSON，请严格只输出一个 JSON 对象，不要解释。\n上次输出片段：${raw.slice(-800)}`, emit);
  const second = repairJson(retry);
  if (second.ok) return second.value;
  throw new ValidationError('模型连续两次都没有返回合法 JSON，请换个模型或重试');
}

/** 设置页的连通性测试：一次极小的流式请求 */
export async function testConnection(config: LlmConfig): Promise<string> {
  const { text, usage } = await postChat(config, [
    { role: 'system', content: '只回答 OK 两个字母。' },
    { role: 'user', content: 'ping' },
  ], false, () => {});
  recordLlmUsage(config.id, usage?.total_tokens ?? estimateTokens(`ping${text}`));
  return text.trim().slice(0, 80) || '(模型未返回内容，但连接成功)';
}
