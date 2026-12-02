/**
 * 资源池调度规则的断言脚本：npx tsx scripts/check-pool.ts
 *
 * 覆盖：到期天数、状态判定、排序（到期优先 / 按我的顺序）、模型强弱、token 估算、每日预算。
 * 全是纯函数，不连网、不动 settings.json。
 */
import { burnBudget, daysLeft, estimateTokens, modelStrength, remainingTokens, routeStatus, sortRoutes } from '../server/src/domain/pool';
import type { LlmRoute } from '../server/src/domain/types';

const NOW = new Date('2026-12-02T10:00:00+08:00');
let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

function route(patch: Partial<LlmRoute> & { id: string }): LlmRoute {
  return {
    name: patch.id, baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKeyCipher: null,
    model: 'glm-5.3-flash', timeoutMs: 120_000, jsonMode: true, priority: 1, enabled: true,
    quotaTokens: null, quotaUsedTokens: 0, expiresAt: null, quotaKind: 'inference', quotaUsable: false,
    ...patch,
  };
}

const flashx = route({ id: 'flashx', model: 'glm-5.3-flashx', quotaTokens: 2_891_096, expiresAt: '2026-12-05', priority: 1 });
const flash = route({ id: 'flash', model: 'glm-5.3-flash', quotaTokens: 5_000_000, expiresAt: '2026-12-05', priority: 2 });
const generic = route({ id: 'generic', model: 'glm-5.3-flash', quotaTokens: 772_610, expiresAt: '2027-02-28', priority: 3 });
const free = route({ id: 'free', model: 'glm-4-flash', priority: 4 });
const recommend = route({ id: 'rec', model: 'glm-5.3-flash', quotaTokens: 13_420_123, expiresAt: '2026-12-05', quotaKind: 'recommend', priority: 5 });
const dead = route({ id: 'dead', model: 'glm-5.3-flash', quotaTokens: 1000, quotaUsedTokens: 1000, expiresAt: '2026-12-05' });
const expired = route({ id: 'expired', model: 'glm-5.3-flash', expiresAt: '2026-11-30', quotaTokens: 900 });
const off = route({ id: 'off', enabled: false, quotaTokens: 100 });

console.log('到期天数');
ok('今天到期 = 0', daysLeft('2026-12-02', NOW) === 0, String(daysLeft('2026-12-02', NOW)));
ok('12/5 还剩 3 天', daysLeft('2026-12-05', NOW) === 3, String(daysLeft('2026-12-05', NOW)));
ok('已过期返回负数', (daysLeft('2026-12-01', NOW) ?? 0) < 0);
ok('不填到期日 = null', daysLeft(null, NOW) === null);

console.log('状态判定');
ok('正常包 = ready', routeStatus(flash, NOW).status === 'ready');
ok('停用 = disabled', routeStatus(off, NOW).status === 'disabled');
ok('过期 = expired', routeStatus(expired, NOW).status === 'expired');
ok('用尽 = exhausted', routeStatus(dead, NOW).status === 'exhausted');
ok('推荐类未放开 = blocked', routeStatus(recommend, NOW).status === 'blocked');
ok('推荐类放开后 = ready', routeStatus({ ...recommend, quotaUsable: true }, NOW).status === 'ready');

console.log('剩余额度');
ok('不限额返回 null', remainingTokens(free) === null);
ok('超额不为负', remainingTokens(dead) === 0);
ok('正常相减', remainingTokens(flashx) === 2_891_096);

console.log('排序：到期优先');
const byExpiry = sortRoutes([free, generic, recommend, flash, flashx, dead, expired, off], 'expiry', NOW);
ok('同天到期时 FlashX 先于 Flash', byExpiry.findIndex((r) => r.id === 'flashx') < byExpiry.findIndex((r) => r.id === 'flash'),
  byExpiry.map((r) => r.id).join(' > '));
ok('12/5 的两个包都排在 2027-02 之前', byExpiry.findIndex((r) => r.id === 'flash') < byExpiry.findIndex((r) => r.id === 'generic'));
ok('不限额的免费档排在有额度的包之后', byExpiry.findIndex((r) => r.id === 'generic') < byExpiry.findIndex((r) => r.id === 'free'));
ok('用尽 / 过期 / 停用 / 推荐类都排在最后', byExpiry.slice(0, 4).every((r) => ['flashx', 'flash', 'generic', 'free'].includes(r.id)),
  byExpiry.map((r) => r.id).join(' > '));
ok('可用线路恰好 4 条', byExpiry.filter((r) => routeStatus(r, NOW).status === 'ready').length === 4);

console.log('排序：按我的顺序');
const byPriority = sortRoutes([usageOrder(free, 4), usageOrder(generic, 3), usageOrder(flash, 2), usageOrder(flashx, 1)], 'quality', NOW);
ok('quality 完全按 priority', byPriority.map((r) => r.id).join(',') === 'flashx,flash,generic,free', byPriority.map((r) => r.id).join(','));
function usageOrder(item: LlmRoute, priority: number): LlmRoute { return { ...item, priority }; }

console.log('模型强弱');
ok('5.3-flashx > 5.3-flash', modelStrength('glm-5.3-flashx') > modelStrength('glm-5.3-flash'));
ok('5.3 > 4.7', modelStrength('glm-5.3-flash') > modelStrength('glm-4.7-flash'));

console.log('token 估算与每日预算');
const cjk = estimateTokens('今天天气不错我们去公园吧');
ok('中文 1 字≈1 token', cjk >= 13 && cjk <= 16, String(cjk));
const ascii = estimateTokens('hello world this is a test');
ok('英文 4 字符≈1 token', ascii >= 5 && ascii <= 8, String(ascii));
const budget = burnBudget(flashx, NOW);
ok('每日预算 = 剩余 ÷ 天数', budget.perDay === Math.round(2_891_096 / 3), String(budget.perDay));
ok('今天到期时预算 = 全部剩余', burnBudget({ ...flashx, expiresAt: '2026-12-02' }, NOW).perDay === 2_891_096);

console.log(`\n${failures.length ? '✗' : '✓'} ${passed} 条通过${failures.length ? `，${failures.length} 条失败：\n  - ${failures.join('\n  - ')}` : ''}`);
if (failures.length) process.exit(1);
