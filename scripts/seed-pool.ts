/**
 * 一次性把智谱的 4 个资源包写进资源池。
 *
 * 用法：npx tsx scripts/seed-pool.ts [--dry]
 *
 * 说明：
 * - 一个资源包 = 一条线路，Key 从现有智谱线路复制（同一账号同一把 Key，控制台按到期先后扣减）。
 * - 「推荐」类资源默认不接对话（quotaUsable=false）：本系统没有推荐/召回调用点，
 *   真能抵扣对话时，在设置里勾一下「确认可抵扣对话」即可放开。
 * - 额度按控制台显示录入；本地按上游 usage 继续累加，和智谱的扣减口径一致（到期早的先扣）。
 */
import { decryptSecret } from '../server/src/lib/secret';
import { getSettings, publicSettings, saveSettings, type LlmRouteInput } from '../server/src/services/store';

const DRY = process.argv.includes('--dry');

interface SeedPackage {
  id: string; name: string; model: string; quotaTokens: number;
  expiresAt: string; quotaKind: 'inference' | 'recommend'; note: string; quotaUsable?: boolean;
}

const PACKAGES: SeedPackage[] = [
  {
    id: 'pool-glm53-flashx', name: 'GLM-5.3-FlashX · 推理包', model: 'glm-5.3-flashx',
    quotaTokens: 2_891_096, expiresAt: '2026-12-05', quotaKind: 'inference',
    note: '12/5 到期 · 同天到期里能力最强，先烧',
  },
  {
    id: 'pool-glm53-flash', name: 'GLM-5.3-Flash · 推理包', model: 'glm-5.3-flash',
    quotaTokens: 5_000_000, expiresAt: '2026-12-05', quotaKind: 'inference',
    note: '12/5 到期 · 日常主力',
  },
  {
    id: 'pool-generic-inference', name: '通用基础模型 · 推理包', model: 'glm-5.3-flash',
    quotaTokens: 772_610, expiresAt: '2027-02-28', quotaKind: 'inference',
    note: '适用所有按 tokens 计费的基础模型，预计 2 月到期 · 留作长期兜底',
  },
  {
    id: 'pool-glm53-flash-rec', name: 'GLM-5.3-Flash · 推荐包', model: 'glm-5.3-flash',
    quotaTokens: 13_420_123, expiresAt: '2026-12-05', quotaKind: 'recommend',
    note: '推荐类资源，默认不接对话；确认能抵扣对话再勾选',
  },
];

function main() {
  const current = getSettings();
  const source = current.llmRoutes.find((route) => /bigmodel\.cn/.test(route.baseUrl))
    ?? current.llmRoutes.find((route) => route.apiKeyCipher);
  if (!source) throw new Error('没有找到智谱线路，先在设置里填一把智谱 Key');
  const apiKey = source.apiKeyCipher ? decryptSecret(source.apiKeyCipher) ?? '' : '';
  if (!apiKey) throw new Error('智谱线路没有可用的 Key（.env 兜底不算，请先在设置里保存一次）');

  const baseUrl = 'https://open.bigmodel.cn/api/paas/v4';
  const seeded: LlmRouteInput[] = PACKAGES.map((pkg, index) => {
    const old = current.llmRoutes.find((route) => route.id === pkg.id);
    return {
      id: pkg.id, name: pkg.name, baseUrl, model: pkg.model,
      timeoutMs: 120_000, jsonMode: true, priority: index + 1, enabled: true,
      quotaTokens: pkg.quotaTokens,
      // 已有用量保留，避免重复跑脚本把账清零
      quotaUsedTokens: old?.quotaUsedTokens ?? 0,
      expiresAt: pkg.expiresAt, quotaKind: pkg.quotaKind,
      quotaUsable: pkg.quotaUsable ?? false, note: pkg.note,
      apiKey,
    };
  });

  // 原有线路原样保留，排在资源包之后（免费档/按量），保证额度烧完后还有兜底
  const rest: LlmRouteInput[] = current.llmRoutes
    .filter((route) => !PACKAGES.some((pkg) => pkg.id === route.id))
    .map((route, index) => ({
      id: route.id, name: route.name, baseUrl: route.baseUrl, model: route.model,
      timeoutMs: route.timeoutMs, jsonMode: route.jsonMode,
      priority: seeded.length + index + 1, enabled: route.enabled,
      quotaTokens: route.quotaTokens ?? null,
      quotaUsedTokens: route.quotaUsedTokens ?? 0,
      expiresAt: route.expiresAt ?? null,
      quotaKind: route.quotaKind ?? 'inference',
      quotaUsable: route.quotaUsable === true, note: route.note,
      apiKey: route.apiKeyCipher ? decryptSecret(route.apiKeyCipher) ?? '' : undefined,
    }));

  const llmRoutes = [...seeded, ...rest];
  if (DRY) {
    console.log(JSON.stringify({ poolStrategy: 'expiry', llmRoutes: llmRoutes.map((r) => ({ ...r, apiKey: r.apiKey ? '***' : undefined })) }, null, 2));
    return;
  }

  const saved = saveSettings({ poolStrategy: 'expiry', llmRoutes });
  const total = saved.llmRoutes.reduce((sum, route) => sum + (route.quotaTokens ?? 0), 0);
  console.log(`已写入 ${saved.llmRoutes.length} 条线路，资源包总额度 ${(total / 1e4).toFixed(1)} 万 tokens`);
  for (const route of [...saved.llmRoutes].sort((a, b) => a.order - b.order)) {
    const mark = route.order ? `#${route.order}` : ' —';
    const quota = route.quotaTokens === null ? '不限额' : `剩 ${((route.remaining ?? 0) / 1e4).toFixed(1)} 万 / ${(route.quotaTokens / 1e4).toFixed(1)} 万`;
    console.log(`  ${mark}  ${route.name}  (${route.model})  ${quota}  到期 ${route.expiresAt ?? '—'}  ${route.statusReason || ''}`);
  }
  void publicSettings;
}

main();
