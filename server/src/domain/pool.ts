/**
 * 模型资源池：把「一个智谱资源包」当成一条线路来管理。
 *
 * 智谱控制台自己就是按资源包到期先后扣减的，所以本系统只做两件事：
 * 1) 让调度顺序跟这个规则一致（快到期的先烧，避免过期作废）；
 * 2) 本地记账（按上游 usage 扣），在包用完/过期前就把线路摘掉，省掉一整轮 429/1309 报错。
 *
 * 这里是纯函数，没有任何 IO，方便 scripts/check-pool.ts 直接断言。
 */
import type { LlmRoute, PoolStrategy, QuotaKind } from './types';

export type RouteStatus = 'ready' | 'disabled' | 'expired' | 'exhausted' | 'blocked';

export const DAY_MS = 86_400_000;

/** 只取日期部分，避免时区把「今天到期」算成「昨天」 */
export function todayKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 到期还剩几天：今天到期 = 0，已过期 = 负数，不过期 = null */
export function daysLeft(expiresAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!expiresAt) return null;
  const target = Date.parse(`${expiresAt}T00:00:00`);
  if (Number.isNaN(target)) return null;
  const today = Date.parse(`${todayKey(now)}T00:00:00`);
  return Math.round((target - today) / DAY_MS);
}

/** 剩余额度：不限额返回 null */
export function remainingTokens(route: Pick<LlmRoute, 'quotaTokens' | 'quotaUsedTokens'>): number | null {
  if (route.quotaTokens === null || route.quotaTokens === undefined) return null;
  return Math.max(0, route.quotaTokens - (route.quotaUsedTokens ?? 0));
}

/** 线路当前能不能用；不能用的给一个能直接显示给用户的原因 */
export function routeStatus(route: LlmRoute, now: Date = new Date()): { status: RouteStatus; reason?: string } {
  if (route.enabled === false) return { status: 'disabled', reason: '已停用' };
  const left = daysLeft(route.expiresAt, now);
  if (left !== null && left < 0) return { status: 'expired', reason: `${route.expiresAt} 已过期` };
  if (route.quotaKind === 'recommend' && !route.quotaUsable) {
    return { status: 'blocked', reason: '推荐类资源，默认不接对话（确认可抵扣可手动放开）' };
  }
  const remaining = remainingTokens(route);
  if (remaining !== null && remaining <= 0) return { status: 'exhausted', reason: '额度已用尽' };
  return { status: 'ready' };
}

/** 模型强弱：glm-5.3 > glm-4.7；同版本 flashx > flash > 无后缀；用于「到期日相同」时的次序 */
export function modelStrength(model: string): number {
  const text = model.toLowerCase();
  const version = /glm-(\d+(?:\.\d+)?)/.exec(text);
  const base = version ? Number(version[1]) * 100 : 0;
  const tier = text.includes('flashx') ? 20 : text.includes('flash') ? 10 : text.includes('air') ? 5 : 0;
  const size = /(\d+)\s*b\b/.exec(text);
  return base + tier + (size ? Number(size[1]) / 1000 : 0);
}

/**
 * 调度顺序：
 * - expiry（默认）：快到期的先烧 → 同一天到期时能力强的先用 → 最后按手排优先级；无到期日（免费/按量）垫底
 * - quality：完全按手排优先级，额度用完自动顺延
 * 停用 / 过期 / 用尽 / 推荐类锁定的线路一律排到最后（不参与调用，但界面上仍要显示）。
 */
export function sortRoutes<T extends LlmRoute>(routes: T[], strategy: PoolStrategy = 'expiry', now: Date = new Date()): T[] {
  const rank = (route: T) => (routeStatus(route, now).status === 'ready' ? 0 : 1);
  return [...routes].sort((a, b) => {
    const readyDiff = rank(a) - rank(b);
    if (readyDiff !== 0) return readyDiff;
    const aExpiry = a.expiresAt || '9999-12-31';
    const bExpiry = b.expiresAt || '9999-12-31';
    if (strategy === 'quality') {
      return a.priority - b.priority || aExpiry.localeCompare(bExpiry);
    }
    return (
      aExpiry.localeCompare(bExpiry)
      || modelStrength(b.model) - modelStrength(a.model)
      || a.priority - b.priority
    );
  });
}

/** 拿不到上游 usage 时按字数估算：中日韩按 1 字≈1 token，其它按 4 字符≈1 token */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    if (/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(char)) cjk += 1;
    else other += 1;
  }
  return Math.round(cjk * 1.05 + other / 3.8);
}

/**
 * 按「到期优先」的消耗预算：还剩多少天、平均每天还能烧多少 tokens。
 * 用来在界面提示「这点额度在到期前正常烧不完」。
 */
export function burnBudget(route: LlmRoute, now: Date = new Date()): { remaining: number | null; days: number | null; perDay: number | null } {
  const remaining = remainingTokens(route);
  const days = daysLeft(route.expiresAt, now);
  if (remaining === null || days === null) return { remaining, days, perDay: null };
  return { remaining, days, perDay: days > 0 ? Math.round(remaining / days) : remaining };
}

/** 资源类型的中文说明，设置页与日志共用 */
export const QUOTA_KIND_LABEL: Record<QuotaKind, string> = {
  inference: '模型推理',
  recommend: '推荐',
  other: '其它工具',
};
