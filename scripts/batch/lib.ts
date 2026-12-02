/**
 * 离线数据批处理底座。
 *
 * 为什么放在工作台里而不是每个项目各写一份：
 *   1. 只有这里有「多线路 + 额度池 + 真 usage 记账」，批量生成必须和在线生成烧同一本账，
 *      否则资源池的剩余额度就是假的；
 *   2. 批处理的失败模式是「跑到一半某条线路挂了」，多线路自动切换已经在这里验证过；
 *   3. 目标项目（宝典 / 工作台）只负责「把 JSON 导进自己的库」，不碰模型通道。
 *
 * 用法见 scripts/batch/README.md。所有任务都支持 --dry / --limit / 断点续跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chatJsonWithFallback, requireLlmRoutes } from '../../server/src/services/llm';
import { publicSettings } from '../../server/src/services/store';

export const OUT_DIR = path.join(process.cwd(), 'scripts', 'batch', 'out');

export interface BatchUsage {
  routeId: string;
  routeName: string;
  model: string;
  tokens: number;
}

export interface BatchReport {
  job: string;
  startedAt: string;
  finishedAt: string;
  units: number;
  ok: number;
  failed: number;
  tokens: number;
  byRoute: BatchUsage[];
  errors: Array<{ unit: string; message: string }>;
  ms: number;
}

/** 读取命令行开关：--limit 5 / --dry / --lang ja / --out xxx */
export function cli() {
  const argv = process.argv.slice(2);
  const flag = (name: string) => argv.includes(`--${name}`);
  const value = (name: string, fallback = '') => {
    const hit = argv.find((item) => item.startsWith(`--${name}=`));
    if (hit) return hit.slice(name.length + 3);
    const index = argv.indexOf(`--${name}`);
    if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--')) return argv[index + 1];
    return fallback;
  };
  return {
    dry: flag('dry'),
    limit: Number(value('limit', '0')) || 0,
    lang: value('lang'),
    out: value('out'),
    resume: !flag('no-resume'),
  };
}

/** 资源池快照：任务前后各拍一张，差值就是这次批处理真实烧掉的额度 */
export function usageSnapshot(): Record<string, { used: number; name: string; model: string }> {
  const settings = publicSettings();
  const map: Record<string, { used: number; name: string; model: string }> = {};
  for (const route of settings.llmRoutes) {
    map[route.id] = { used: route.quotaUsedTokens ?? 0, name: route.name, model: route.model };
  }
  return map;
}

export function usageDelta(
  before: Record<string, { used: number; name: string; model: string }>,
): BatchUsage[] {
  const after = usageSnapshot();
  const rows: BatchUsage[] = [];
  for (const [id, now] of Object.entries(after)) {
    const was = before[id]?.used ?? 0;
    const tokens = now.used - was;
    if (tokens > 0) rows.push({ routeId: id, routeName: now.name, model: now.model, tokens });
  }
  return rows.sort((a, b) => b.tokens - a.tokens);
}

/**
 * 指定优先模型：批量任务要按「难度分通道」，否则到期优先策略会先烧光最强也最贵的那一档，
 * 等到要跑讲解/样片这种真要质量的活时就没得用了。
 * 传空字符串 = 完全按资源池顺序。
 */
let preferredModel = '';

export function preferModel(model: string): void {
  preferredModel = model.trim();
}

/** 结构化调用：走多线路故障转移，usage 由 llm.ts 记进资源池 */
export async function runJson<T = unknown>(system: string, user: string): Promise<T> {
  const routes = requireLlmRoutes();
  const ordered = preferredModel
    ? [...routes].sort((a, b) => Number(b.model === preferredModel) - Number(a.model === preferredModel))
    : routes;
  const { value } = await chatJsonWithFallback(ordered, system, user, () => {});
  return value as T;
}

/** 并发池：默认 3，服务端单进程，太高反而互相抢模型限流 */
export async function pMap<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: Error }>> {
  const results: Array<{ ok: true; value: R } | { ok: false; error: Error }> = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      try {
        results[index] = { ok: true, value: await worker(items[index], index) };
      } catch (error) {
        results[index] = { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

export function ensureOutDir(): string {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  return OUT_DIR;
}

/** 断点续跑：已存在且能解析的文件直接跳过 */
export function readIfExists<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function report(job: string, startedAt: number, rows: BatchReport['errors'], units: number, tokens: number, byRoute: BatchUsage[]): BatchReport {
  const payload: BatchReport = {
    job,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    units,
    ok: units - rows.length,
    failed: rows.length,
    tokens,
    byRoute,
    errors: rows,
    ms: Date.now() - startedAt,
  };
  const file = path.join(ensureOutDir(), `${job}-report.json`);
  writeJson(file, payload);
  console.log(`\n[${job}] ${payload.ok}/${units} 成功 · ${tokens} tokens · ${(payload.ms / 1000).toFixed(1)}s`);
  for (const item of byRoute) console.log(`  ${item.routeName} (${item.model}): ${item.tokens}`);
  if (rows.length) console.log(`  失败 ${rows.length}：${rows.slice(0, 5).map((r) => r.unit).join(', ')}`);
  console.log(`  报告：${file}`);
  return payload;
}

/** 文本里取第一个 JSON 对象/数组（模型偶尔会包一层 ```json） */
export function pickJson(raw: string): string {
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) return fence[1].trim();
  const start = raw.search(/[{[]/);
  if (start < 0) return raw;
  const close = raw[start] === '{' ? raw.lastIndexOf('}') : raw.lastIndexOf(']');
  return close > start ? raw.slice(start, close + 1) : raw;
}
