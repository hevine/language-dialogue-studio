import { useEffect, useRef, useState } from 'react';
import type { Language } from '@server/domain/types';
import { api, type ImageGenDraft, type LlmRouteDraft, type LlmRouteView, type RouteStatus, type VoiceSettingsDraft } from '../api';
import { setState, toast, useStudio } from '../store';
import { Button } from '../ui/common';

interface RouteDraft extends LlmRouteDraft {
  hasKey?: boolean;
  configured?: boolean;
  /** 只读：服务端算好的状态与顺位 */
  status?: RouteStatus;
  statusReason?: string;
  order?: number;
  daysLeft?: number | null;
  calls?: number;
}

const PRESETS = [
  { name: '智谱 GLM（免费）', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash', jsonMode: true },
  { name: '腾讯混元（免费）', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-lite', jsonMode: false },
  { name: '魔搭（每天 2000 次免费）', baseUrl: 'https://api-inference.modelscope.cn/v1', model: 'Qwen/Qwen3-8B-Instruct', jsonMode: false },
];

type TabId = 'routes' | 'voices' | 'tts' | 'assets';

const TABS: Array<{ id: TabId; label: string; hint: string }> = [
  { id: 'routes', label: '资源池', hint: '额度 · 到期 · 顺位' },
  { id: 'voices', label: '音色', hint: '音色库 · 默认音色' },
  { id: 'tts', label: '配音引擎', hint: '豆包 TTS · Edge TTS' },
  { id: 'assets', label: '资源', hint: '分镜关键帧 · 资源桥' },
];

const STATUS_LABEL: Record<RouteStatus, string> = {
  ready: '可用', disabled: '已停用', expired: '已过期', exhausted: '额度用尽', blocked: '推荐类未放开',
};

/** 一个资源包 = 一条线路；这里把服务端视图整成可编辑草稿 */
function toDraft(route: LlmRouteView): RouteDraft {
  return {
    id: route.id, name: route.name, baseUrl: route.baseUrl, model: route.model,
    timeoutMs: route.timeoutMs, jsonMode: route.jsonMode, priority: route.priority,
    enabled: route.enabled, apiKey: '', hasKey: route.hasKey, configured: route.configured,
    quotaTokens: route.quotaTokens, quotaUsedTokens: route.quotaUsedTokens,
    expiresAt: route.expiresAt, quotaKind: route.quotaKind, quotaUsable: route.quotaUsable,
    note: route.note, status: route.status, statusReason: route.statusReason,
    order: route.order, daysLeft: route.daysLeft, calls: route.calls,
  };
}

/** 10,000 → 1.0 万；12,345,678 → 1234.6 万 */
function fmtTokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return '不限额';
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(1)} 万`;
  return String(Math.round(value));
}

export function SettingsPanel() {
  const settings = useStudio((s) => s.settings);
  const catalog = useStudio((s) => s.catalog);
  const [routes, setRoutes] = useState<RouteDraft[]>([]);
  const [python, setPython] = useState('');
  const [bridge, setBridge] = useState('');
  const [tts, setTts] = useState<{ ok: boolean; message: string } | null>(null);
  const [voiceLang, setVoiceLang] = useState<Language>('ja');
  const [defaults, setDefaults] = useState<Partial<Record<Language, string>>>({});
  const [sample, setSample] = useState<string | null>(null);
  const [image, setImage] = useState<ImageGenDraft>({});
  const [imageHasKey, setImageHasKey] = useState(false);
  const selectedModel = (catalog?.imageModels ?? []).find((model) => model.id === image.model);
  const usesPlan = selectedModel?.billing === 'plan' || /\/api\/plan(\/|$)/.test(image.baseUrl ?? '');
  const [imageTest, setImageTest] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [testingImage, setTestingImage] = useState(false);
  const [voice, setVoice] = useState<VoiceSettingsDraft>({});
  const [voiceHasKey, setVoiceHasKey] = useState(false);
  const [voiceTest, setVoiceTest] = useState<{ url: string; provider: string; ms: number; words: number; durationMs: number } | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [testingVoice, setTestingVoice] = useState(false);
  const [customVoice, setCustomVoice] = useState('');
  const [tab, setTab] = useState<TabId>('routes');
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [poolStrategy, setPoolStrategy] = useState<'expiry' | 'quality'>('expiry');
  const enabledRoutes = routes.filter((route) => route.enabled !== false).length;
  const readyRoutes = routes.filter((route) => route.enabled !== false && route.status !== 'expired' && route.status !== 'exhausted' && route.status !== 'blocked');
  const remainingOf = (route: RouteDraft) => (route.quotaTokens === null || route.quotaTokens === undefined
    ? 0
    : Math.max(0, route.quotaTokens - (route.quotaUsedTokens ?? 0)));
  /** 只统计真正在用的线路；被推荐类/停用/过期挡住的额度单独提示，不混进可用数字 */
  const totalRemaining = readyRoutes.reduce((sum, route) => sum + remainingOf(route), 0);
  const idleRemaining = routes
    .filter((route) => !readyRoutes.includes(route))
    .reduce((sum, route) => sum + remainingOf(route), 0);
  const nearestExpiry = routes
    .filter((route) => route.enabled !== false && route.expiresAt && (route.daysLeft ?? 99) >= 0)
    .sort((a, b) => String(a.expiresAt).localeCompare(String(b.expiresAt)))[0];
  /** 卡片按服务端给的实际顺位显示，一眼看出「先烧哪个」 */
  const orderedRoutes = routes
    .map((route, index) => ({ route, index }))
    .sort((a, b) => (a.route.order || 999) - (b.route.order || 999));

  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [tab]);

  useEffect(() => {
    if (!settings) return;
    setRoutes(settings.llmRoutes.map(toDraft));
    setPoolStrategy(settings.poolStrategy ?? 'expiry');
    setPython(settings.edgeTtsPython);
    setBridge(settings.baodianApiBase);
    setDefaults(settings.defaultVoices);
    setImage({
      enabled: settings.imageGen.enabled, baseUrl: settings.imageGen.baseUrl, model: settings.imageGen.model,
      size: settings.imageGen.size, style: settings.imageGen.style, watermark: settings.imageGen.watermark,
      maxShots: settings.imageGen.maxShots, referenceSheet: settings.imageGen.referenceSheet, apiKey: '',
    });
    setImageHasKey(settings.imageGen.hasKey);
    setImageTest(null);
    setVoice({
      engine: settings.voice.engine, baseUrl: settings.voice.baseUrl, keySource: settings.voice.keySource,
      speed: settings.voice.speed, fallbackEdge: settings.voice.fallbackEdge, apiKey: '',
    });
    setVoiceHasKey(settings.voice.ownKey);
    setVoiceTest(null);
  }, [settings]);

  const update = (index: number, patch: Partial<RouteDraft>) =>
    setRoutes((current) => current.map((route, i) => (i === index ? { ...route, ...patch } : route)));
  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= routes.length) return;
    const next = [...routes];
    [next[index], next[target]] = [next[target], next[index]];
    setRoutes(next);
  };
  const addRoute = () => {
    const preset = PRESETS[routes.length % PRESETS.length];
    setRoutes([...routes, {
      name: `资源包 ${routes.length + 1}`, baseUrl: preset.baseUrl, model: preset.model,
      jsonMode: preset.jsonMode, timeoutMs: 120_000, enabled: true, apiKey: '',
      quotaTokens: null, quotaUsedTokens: 0, expiresAt: null, quotaKind: 'inference', quotaUsable: false,
    }]);
  };

  /** 把「手排优先级」对齐成到期顺序：到期早的排前面，不限额的垫底 */
  const reorderByExpiry = () => {
    const next = [...routes].sort((a, b) => {
      const ae = a.expiresAt || '9999-12-31';
      const be = b.expiresAt || '9999-12-31';
      return ae.localeCompare(be) || (a.priority ?? 99) - (b.priority ?? 99);
    });
    setRoutes(next.map((route, index) => ({ ...route, priority: index + 1 })));
    toast('已按到期先后重排（保存后生效）');
  };

  const persist = async (strategy: 'expiry' | 'quality' = poolStrategy) => {
    const next = await api.saveSettings({
      poolStrategy: strategy,
      llmRoutes: routes.map((route, index) => ({
        ...route, priority: index + 1, apiKey: route.apiKey || undefined,
        expiresAt: route.expiresAt || null,
      })),
      edgeTtsPython: python,
      baodianApiBase: bridge,
      imageGen: { ...image, apiKey: image.apiKey || undefined },
      voice: { ...voice, apiKey: voice.apiKey || undefined },
    });
    setState({ settings: next });
    setRoutes(next.llmRoutes.map(toDraft));
    setPoolStrategy(next.poolStrategy ?? strategy);
    setImageHasKey(next.imageGen.hasKey);
    setVoiceHasKey(next.voice.ownKey);
    return next;
  };

  const save = async () => {
    try {
      await persist();
      toast('设置已保存：资源池顺位、图像模型、配音引擎均已落盘（Key 加密存储）');
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
  };

  const switchStrategy = async (strategy: 'expiry' | 'quality') => {
    setPoolStrategy(strategy);
    try {
      await persist(strategy);
      toast(strategy === 'expiry' ? '已切换为「到期优先」：快到期的额度先烧' : '已切换为「按我的顺序」：完全按你排的优先级');
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
  };

  const clearVoiceKey = async () => {
    try {
      const next = await api.saveSettings({ voice: { clearKey: true } });
      setState({ settings: next });
      setVoiceHasKey(next.voice.ownKey);
      setVoice((current: VoiceSettingsDraft) => ({ ...current, apiKey: '' }));
      toast('已清除语音专用 Key（若勾了「临时复用图像 Key」，仍会借用图像那把）');
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
  };

  const testVoice = async (voiceId?: string) => {
    setTestingVoice(true);
    setVoiceError(null);
    try {
      const result = await api.testVoice({ language: voiceLang, voiceId });
      setVoiceTest(result);
      setSample(result.url);
      toast(`${result.provider === 'doubao' ? '豆包' : 'Edge'} 试听成功：${(result.durationMs / 1000).toFixed(1)}s · ${result.words} 词时间轴 · ${result.ms}ms`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setVoiceError(message);
      setVoiceTest(null);
    } finally { setTestingVoice(false); }
  };

  const clearImageKey = async () => {
    try {
      const next = await api.saveSettings({ imageGen: { clearKey: true } });
      setState({ settings: next });
      setImageHasKey(next.imageGen.hasKey);
      setImage((current) => ({ ...current, apiKey: '' }));
      toast('已清除火山方舟 API Key');
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
  };

  const testImage = async () => {
    setTestingImage(true);
    setImageError(null);
    try {
      const result = await api.testImage({ style: image.style });
      setImageTest(result.dataUrl);
      toast(`出图成功：${result.model}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setImageError(message);
      setImageTest(null);
      toast(`出图失败：${message}`);
    } finally { setTestingImage(false); }
  };

  const testRoute = async (route: RouteDraft, index: number) => {
    try {
      const result = route.apiKey
        ? await api.testLlm({ baseUrl: route.baseUrl, apiKey: route.apiKey, model: route.model, jsonMode: route.jsonMode, timeoutMs: route.timeoutMs })
        : route.id
          ? await api.testLlm(undefined, route.id)
          : await api.testLlm();
      toast(`线路 ${index + 1} 连通成功：${result.reply}`);
    } catch (error) { toast(`线路 ${index + 1} 失败：${error instanceof Error ? error.message : String(error)}`); }
  };

  const setDefaultVoice = async (id: string) => {
    try {
      const nextDefaults = { ...defaults, [voiceLang]: id };
      const next = await api.saveSettings({ defaultVoices: nextDefaults });
      setState({ settings: next });
      setDefaults(nextDefaults);
      toast('默认音色已更新；重新运行配音节点即可生效');
    } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
  };

  const voices = catalog?.voiceLibrary[voiceLang] ?? [];
  const languages: Array<{ id: Language; label: string }> = [
    { id: 'en', label: '英语' }, { id: 'ja', label: '日语' }, { id: 'ko', label: '韩语' },
  ];

  return (
    <div className="modal-backdrop" onClick={() => setState({ settingsOpen: false })}>
      <div className="modal settings-modal" onClick={(event) => event.stopPropagation()}>
        <div className="settings-head">
          <div>
            <strong>设置</strong>
            <p className="muted tiny">线路优先级、音色与配音引擎、图像与资源桥，Key 均本地加密存储</p>
          </div>
          <Button kind="ghost" onClick={() => setState({ settingsOpen: false })}>关闭</Button>
        </div>
        <div className="settings-tabs" role="tablist">
          {TABS.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              className={tab === item.id ? 'active' : ''}
              onClick={() => setTab(item.id)}
            >
              <span>{item.label}</span>
              <small>{item.hint}</small>
            </button>
          ))}
        </div>
        <div className="settings-body" ref={bodyRef}>
          {tab === 'routes' && (
          <section>
            <h3>模型资源池</h3>
            <p className="muted tiny">
              一个资源包 = 一条线路。默认「到期优先」：快到期的额度先烧（智谱控制台也是按到期先后扣减），
              同一天到期时先用能力强的模型；额度用尽或过期就自动顺延下一条，不会卡在注定失败的请求上。
            </p>

            <div className="pool-summary">
              <div>
                <span className="muted tiny">可用额度</span>
                <strong>{fmtTokens(totalRemaining)}</strong>
              </div>
              <div>
                <span className="muted tiny">可用线路</span>
                <strong>{readyRoutes.length}<small> / {routes.length}</small></strong>
              </div>
              <div>
                <span className="muted tiny">最近到期</span>
                <strong>{nearestExpiry ? `${nearestExpiry.expiresAt}（${nearestExpiry.daysLeft} 天）` : '无'}</strong>
              </div>
              <div className="row pool-strategy">
                <Button kind={poolStrategy === 'expiry' ? 'primary' : 'default'} onClick={() => void switchStrategy('expiry')}>到期优先</Button>
                <Button kind={poolStrategy === 'quality' ? 'primary' : 'default'} onClick={() => void switchStrategy('quality')}>按我的顺序</Button>
              </div>
            </div>
            {(idleRemaining > 0 || enabledRoutes < routes.length) && (
              <p className="muted tiny">
                {idleRemaining > 0 ? `另有 ${fmtTokens(idleRemaining)} 暂不参与调度（推荐类未放开 / 已停用 / 已过期），在对应卡片里处理。` : ''}
                {enabledRoutes < routes.length ? ` ${routes.length - enabledRoutes} 条线路已停用。` : ''}
              </p>
            )}

            {orderedRoutes.map(({ route, index }) => {
              const total = route.quotaTokens ?? null;
              const used = route.quotaUsedTokens ?? 0;
              const remaining = total === null ? null : Math.max(0, total - used);
              const pct = total === null || total === 0 ? 0 : Math.min(100, Math.round((used / total) * 100));
              const status = route.status ?? 'ready';
              return (
                <div className={`route-card ${route.enabled === false ? 'route-off' : ''}`} key={route.id ?? `new-${index}`}>
                  <div className="route-head">
                    <span className={`route-no ${status === 'ready' ? '' : 'dim'}`} title={status === 'ready' ? `第 ${route.order} 顺位` : route.statusReason}>
                      {status === 'ready' ? `#${route.order}` : '—'}
                    </span>
                    <input value={route.name ?? ''} onChange={(e) => update(index, { name: e.target.value })} placeholder="资源包名称" />
                    <span className={`pool-chip pool-${status}`} title={route.statusReason}>{STATUS_LABEL[status]}</span>
                    <span className="row">
                      <button onClick={() => move(index, -1)} title="提高优先级">↑</button>
                      <button onClick={() => move(index, 1)} title="降低优先级">↓</button>
                      <button onClick={() => setRoutes(routes.filter((_, i) => i !== index))} title="删除线路">×</button>
                    </span>
                  </div>

                  {total !== null && (
                    <div className="pool-meter">
                      <div className="pool-track"><div className={`pool-fill ${pct > 85 ? 'hot' : ''}`} style={{ width: `${pct}%` }} /></div>
                      <span className="muted tiny">
                        剩 {fmtTokens(remaining)} / 共 {fmtTokens(total)}（已用 {pct}%）
                        {route.calls ? ` · ${route.calls} 次调用` : ''}
                      </span>
                    </div>
                  )}
                  {total === null && <p className="muted tiny">不限额（免费档 / 按量计费），永远排在有额度的包之后。</p>}
                  {route.expiresAt && (
                    <p className="muted tiny">
                      到期 {route.expiresAt}
                      {route.daysLeft === null || route.daysLeft === undefined ? '' : route.daysLeft < 0 ? '（已过期）' : `（剩 ${route.daysLeft} 天）`}
                      {remaining !== null && route.daysLeft !== null && route.daysLeft !== undefined && route.daysLeft > 0
                        ? ` · 到期前每天要烧 ${fmtTokens(Math.round(remaining / route.daysLeft))} 才不浪费`
                        : ''}
                    </p>
                  )}
                  {route.statusReason && status !== 'ready' && <p className="muted tiny pool-reason">{route.statusReason}</p>}

                  <div className="route-fields pool-fields">
                    <div>
                      <label className="field-label">模型</label>
                      <input value={route.model ?? ''} onChange={(e) => update(index, { model: e.target.value })} placeholder="glm-5.3-flash" />
                    </div>
                    <div>
                      <label className="field-label">总额度 tokens（留空 = 不限额）</label>
                      <input
                        type="number" min={0} value={route.quotaTokens ?? ''} placeholder="留空 = 不限额"
                        onChange={(e) => update(index, { quotaTokens: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })}
                      />
                    </div>
                    <div>
                      <label className="field-label">已用 tokens</label>
                      <input
                        type="number" min={0} value={route.quotaUsedTokens ?? 0}
                        onChange={(e) => update(index, { quotaUsedTokens: Math.max(0, Number(e.target.value)) })}
                      />
                    </div>
                    <div>
                      <label className="field-label">到期日</label>
                      <input
                        type="date" value={route.expiresAt ?? ''}
                        onChange={(e) => update(index, { expiresAt: e.target.value || null })}
                      />
                    </div>
                  </div>

                  <details className="pool-detail">
                    <summary>端点 / Key / 资源类型</summary>
                    <label className="field-label">Base URL</label>
                    <input value={route.baseUrl ?? ''} onChange={(e) => update(index, { baseUrl: e.target.value })} placeholder="https://open.bigmodel.cn/api/paas/v4" />
                    <div className="route-fields">
                      <div>
                        <label className="field-label">API Key{route.hasKey ? '（已配置，留空不改）' : ''}</label>
                        <input type="password" value={route.apiKey ?? ''} onChange={(e) => update(index, { apiKey: e.target.value })} placeholder="sk-..." />
                      </div>
                      <div>
                        <label className="field-label">资源类型</label>
                        <select value={route.quotaKind ?? 'inference'} onChange={(e) => update(index, { quotaKind: e.target.value as RouteDraft['quotaKind'] })}>
                          <option value="inference">模型推理（对话可用）</option>
                          <option value="recommend">推荐（默认不接对话）</option>
                          <option value="other">其它工具</option>
                        </select>
                      </div>
                    </div>
                    {route.quotaKind === 'recommend' && (
                      <label className="checkbox">
                        <input type="checkbox" checked={route.quotaUsable === true} onChange={(e) => update(index, { quotaUsable: e.target.checked })} />
                        确认这个推荐类资源包也能抵扣对话（控制台写着可用于 GLM 对话时再勾）
                      </label>
                    )}
                    <label className="field-label">备注</label>
                    <input value={route.note ?? ''} onChange={(e) => update(index, { note: e.target.value })} placeholder="如：新人礼包 / 通用基础模型" />
                    <div className="pool-actions">
                      <label className="checkbox"><input type="checkbox" checked={route.jsonMode !== false} onChange={(e) => update(index, { jsonMode: e.target.checked })} />JSON 模式</label>
                      <span className="muted tiny">超时 {((route.timeoutMs ?? 60_000) / 1000).toFixed(0)}s</span>
                      <label className="checkbox"><input type="checkbox" checked={route.enabled !== false} onChange={(e) => update(index, { enabled: e.target.checked })} />启用</label>
                      <Button onClick={() => void testRoute(route, index)}>测试这条</Button>
                    </div>
                  </details>
                </div>
              );
            })}
            <div className="row" style={{ marginTop: 8 }}>
              <Button onClick={addRoute}>+ 添加资源包</Button>
              <Button onClick={reorderByExpiry}>按到期日重排</Button>
            </div>
          </section>
          )}

          {tab === 'voices' && (
          <section>
            <h3>音色库与默认音色</h3>
            <p className="muted tiny">全部音色 ID 已用本机 edge-tts 核对。点击「试听」生成一句例句；「默认」用于新角色的配音，也可在配音节点单独改。</p>
            <div className="asset-tabs">
              {languages.map((lang) => (
                <button key={lang.id} className={voiceLang === lang.id ? 'active' : ''} onClick={() => { setVoiceLang(lang.id); setSample(null); }}>{lang.label}</button>
              ))}
            </div>
            <div className="voice-library">
              {voices.map((voice) => (
                <div className={`voice-lib-row ${defaults[voiceLang] === voice.id ? 'selected' : ''}`} key={voice.id}>
                  <div className="voice-lib-main">
                    <strong>
                      {voice.label}
                      {voice.provider === 'doubao' && <span className="voice-provider">豆包</span>}
                    </strong>
                    <small>{voice.persona} · {voice.tags.join(' / ')}</small>
                  </div>
                  <div className="row">
                    <Button onClick={() => void testVoice(voice.id)} disabled={testingVoice}>试听</Button>
                    <Button kind={defaults[voiceLang] === voice.id ? 'primary' : 'ghost'} onClick={() => void setDefaultVoice(voice.id)}>
                      {defaults[voiceLang] === voice.id ? '默认' : '设为默认'}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            {sample && <audio autoPlay controls src={sample} style={{ width: '100%', marginTop: 8 }} />}
            <div className="row" style={{ gap: 8, marginTop: 10 }}>
              <input
                value={customVoice}
                onChange={(e) => setCustomVoice(e.target.value.trim())}
                placeholder="任意豆包音色 ID，如 zh_male_xxx_bigtts"
                style={{ flex: 1, padding: '5px 7px', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11 }}
              />
              <Button
                onClick={() => { setSample(null); void testVoice(customVoice); }}
                disabled={testingVoice || !/_bigtts$/i.test(customVoice)}
              >
                试听这个 ID
              </Button>
            </div>
            <p className="muted tiny">豆包控制台里看到喜欢的音色，把 ID 粘进来试听；满意后再到配音节点选「自定义豆包音色 ID…」填同一个值。</p>
            {voiceError && <div className="inline-error">{voiceError}</div>}
            {voiceTest && !voiceError && (
              <p className="muted tiny">
                试听产物：{voiceTest.provider === 'doubao' ? '豆包 seed-tts-2.0' : 'Edge TTS'} · {(voiceTest.durationMs / 1000).toFixed(2)}s · {voiceTest.words} 个词级时间戳 · 耗时 {voiceTest.ms}ms
              </p>
            )}
          </section>
          )}

          {tab === 'tts' && (
          <section>
            <h3>配音引擎</h3>
            <p className="muted tiny">
              Edge TTS 免费、装好即用；豆包语音合成 2.0 音色更接近真人配音，用自己的语音 Key（不复用图像那把）。
              日韩语没有原生字幕时间戳时，句级起点仍然精确，只有句内逐词高亮是估算。
            </p>
            <div className="row" style={{ gap: 8, marginBottom: 8 }}>
              <Button
                kind={(voice.engine ?? 'edge') === 'edge' ? 'primary' : 'default'}
                onClick={() => setVoice({ ...voice, engine: 'edge' })}
              >Edge TTS（免费）</Button>
              <Button
                kind={voice.engine === 'doubao' ? 'primary' : 'default'}
                onClick={() => setVoice({
                  ...voice, engine: 'doubao',
                  baseUrl: voice.baseUrl && voice.baseUrl.includes('openspeech') ? voice.baseUrl : 'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional',
                  keySource: voice.keySource ?? 'own',
                })}
              >豆包 TTS 2.0（需 Agent Plan）</Button>
            </div>

            {voice.engine === 'doubao' && (
              <>
                <label className="field-label">接入方式</label>
                <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                  <Button
                    kind={voice.baseUrl?.includes('/plan/') ? 'primary' : 'default'}
                    onClick={() => setVoice({ ...voice, baseUrl: 'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional' })}
                  >Agent Plan 包月</Button>
                  <Button
                    kind={voice.baseUrl?.includes('/plan/') ? 'default' : 'primary'}
                    onClick={() => setVoice({ ...voice, baseUrl: 'https://openspeech.bytedance.com/api/v3/tts/unidirectional' })}
                  >按量计费</Button>
                </div>
                <input value={voice.baseUrl ?? ''} onChange={(e) => setVoice({ ...voice, baseUrl: e.target.value })} />
                <label className="field-label" style={{ marginTop: 10 }}>
                  语音专用 Key{voiceHasKey ? '（已配置，留空不改）' : ''}
                </label>
                {voice.keySource === 'image' ? (
                  <div className="banner banner-warn">
                    正在复用「分镜关键帧」那把 Key。图像 Key 建议只用于出图，语音请单独填一把。
                  </div>
                ) : (
                  <div>
                    <input type="password" value={voice.apiKey ?? ''} placeholder="豆包语音的 API Key（与图像 Key 分开）"
                      onChange={(e) => setVoice({ ...voice, apiKey: e.target.value })} />
                    {voiceHasKey && <button type="button" className="link-btn" onClick={() => void clearVoiceKey()}>清除已保存的 Key</button>}
                  </div>
                )}
                <label className="checkbox" style={{ marginTop: 8 }}>
                  <input
                    type="checkbox"
                    checked={voice.keySource === 'image'}
                    onChange={(e) => setVoice({ ...voice, keySource: e.target.checked ? 'image' : 'own' })}
                  />
                  临时复用「分镜关键帧」那把 Key（没单独 Key 时应急，不建议长期共用）
                </label>
                <label className="field-label" style={{ marginTop: 10 }}>全局语速 {voice.speed ?? 0}（-50 慢 / 0 原速 / 100 两倍）</label>
                <input type="range" min={-50} max={100} value={voice.speed ?? 0}
                  onChange={(e) => setVoice({ ...voice, speed: Number(e.target.value) })} />
                <label className="checkbox">
                  <input type="checkbox" checked={voice.fallbackEdge ?? true}
                    onChange={(e) => setVoice({ ...voice, fallbackEdge: e.target.checked })} />
                  豆包失败时单句自动退回 Edge（推荐，避免整条流程中断）
                </label>
                <p className="muted tiny" style={{ marginTop: 6 }}>
                  若提示「Agent Plan 抵扣未开启」：去 <a href="https://ark.volcengine.com/region:cn-beijing/openManagement?advancedActiveKey=agentPlan" target="_blank" rel="noreferrer">方舟控制台 → 订阅管理</a> 把语音模型（doubao-seed-tts-2.0）的抵扣开关打开。
                  计费口径：字符数 ÷ 10000 × 抵扣系数，16 句日语对话约 500 字符，成本约 0.03 元。
                </p>
              </>
            )}
            <div className="row" style={{ marginTop: 8 }}>
              <Button onClick={() => { setSample(null); void testVoice(); }} disabled={testingVoice}>{testingVoice ? '合成中…' : '试听当前引擎'}</Button>
              <span className="muted tiny">保存后「配音」节点按此引擎合成</span>
            </div>
            {sample && <audio autoPlay controls src={sample} style={{ width: '100%', marginTop: 8 }} />}
            {voiceError && <div className="inline-error">{voiceError}</div>}

            <h3>配音 / Edge TTS</h3>
            <p className="muted tiny">走本机 Python 子进程（edge-tts），需要联网访问微软语音服务。三选一：<br />
              ① 点「借用主项目环境」（已验证）；② 执行 <code>npm run voice:setup</code> 自建 <code>.voice-venv</code>；③ 手填任意装了 edge-tts 的 Python 路径。</p>
            <div className="preset-row">
              <button className="preset" onClick={() => setPython('/Users/zhua/WorkBuddy/2026-11-04-12-41-53/waiyu-baodian/.voice-venv/bin/python')}>借用主项目环境</button>
              <button className="preset" onClick={() => setPython('')}>留空自动探测</button>
            </div>
            <label className="field-label">Edge TTS Python 路径</label>
            <input value={python} onChange={(e) => setPython(e.target.value)} placeholder="留空自动探测 .voice-venv → python3" />
            <div className="row" style={{ marginTop: 8 }}>
              <Button onClick={async () => {
                try { const result = await api.ttsProbe(); setTts(result); toast(result.message); }
                catch (error) { toast(error instanceof Error ? error.message : String(error)); }
              }}>检测配音环境</Button>
            </div>
            {tts && <div className={tts.ok ? 'banner banner-info' : 'banner banner-warn'}>{tts.ok ? '✓ 可用' : '✗ 不可用'}：{tts.message}</div>}
          </section>
          )}

          {tab === 'assets' && (
          <section>
            <h3>分镜关键帧 · 火山方舟 Seedream</h3>
            <p className="muted tiny">
              开启后，「分镜」节点在生成镜头表的同时，为每一镜出一张画面；失败自动保留 Canvas 绘制兜底。
              去 <a href="https://console.volcengine.com/ark" target="_blank" rel="noreferrer">火山方舟控制台</a> 开通模型并创建 API Key，粘贴到下面即可。
              这把 Key <strong>只用于关键帧出图</strong>，文本线路和配音各用各的 Key，互不借用。
            </p>
            <label className="checkbox" style={{ marginBottom: 8 }}>
              <input type="checkbox" checked={Boolean(image.enabled)} onChange={(e) => setImage({ ...image, enabled: e.target.checked })} />
              生成分镜关键帧（关闭时只用 Canvas 造型）
            </label>
            <label className="field-label">接入方式</label>
            <div className="row" style={{ gap: 8, marginBottom: 6 }}>
              <Button
                kind={usesPlan ? 'default' : 'primary'}
                onClick={() => setImage({ ...image, model: 'doubao-seedream-5-0-flash-260915', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })}
              >
                按量计费（元/张）
              </Button>
              <Button
                kind={usesPlan ? 'primary' : 'default'}
                onClick={() => setImage({ ...image, model: 'doubao-seedream-5.0-flash', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3' })}
              >
                Agent Plan 包月（AFP）
              </Button>
            </div>
            <label className="field-label">模型</label>
            <select value={image.model ?? ''} onChange={(e) => setImage({ ...image, model: e.target.value })}>
              <optgroup label="Agent Plan 包月（用专属 Key）">
                {(catalog?.imageModels ?? []).filter((model) => model.billing === 'plan').map((model) => (
                  <option key={model.id} value={model.id}>{model.label}</option>
                ))}
              </optgroup>
              <optgroup label="按量计费（元/张）">
                {(catalog?.imageModels ?? []).filter((model) => model.billing === 'payg').map((model) => (
                  <option key={model.id} value={model.id}>{model.label}</option>
                ))}
              </optgroup>
            </select>
            <p className="muted tiny" style={{ marginTop: 4 }}>
              {selectedModel?.note ?? '先选一种接入方式'}
            </p>
            <p className="muted tiny" style={{ marginTop: 2 }}>
              {usesPlan
                ? 'Agent Plan 必须用套餐「专属 API Key」，普通方舟 API Key 用不了；Base URL 固定 /api/plan/v3，切模型时我会自动对齐。'
                : '按量计费用普通方舟 API Key，模型需在控制台「开通管理」逐个子开通，按张扣费。'}
            </p>
            <div className="route-fields">
              <div>
                <label className="field-label">画风</label>
                <select value={image.style ?? ''} onChange={(e) => setImage({ ...image, style: e.target.value })}>
                  {(catalog?.imageStyles ?? []).map((style) => (
                    <option key={style.id} value={style.id}>{style.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label">分辨率</label>
                <select value={image.size ?? '1K'} onChange={(e) => setImage({ ...image, size: e.target.value })}>
                  <option value="1K">1K（最便宜，约 1280 长边）</option>
                  <option value="1280x720">16:9 · 1280×720（模型支持宽高比时用这个）</option>
                  <option value="1.5K">1.5K</option>
                  <option value="2K">2K（单价更高）</option>
                </select>
              </div>
            </div>
            <div className="route-fields">
              <div>
                <label className="field-label">每项目最多出图</label>
                <input type="number" min={1} max={48} value={image.maxShots ?? 16}
                  onChange={(e) => setImage({ ...image, maxShots: Number(e.target.value) })} />
              </div>
            </div>
            <label className="field-label">API Key{imageHasKey ? '（已配置，留空不改）' : ''}</label>
            <input type="password" value={image.apiKey ?? ''}
              placeholder={usesPlan ? 'Agent Plan 专属 API Key' : '方舟按量计费 API Key'}
              onChange={(e) => setImage({ ...image, apiKey: e.target.value })} />
            {imageHasKey && (
              <button type="button" className="link-btn" onClick={() => void clearImageKey()}>清除已保存的 Key</button>
            )}
            {usesPlan && (
              <p className="muted tiny" style={{ marginTop: 4 }}>
                专属 Key 在 <a href="https://ark.volcengine.com/region:cn-beijing/openManagement?LLM=%7B%7D&OpenModelVisible=false&advancedActiveKey=agentPlan" target="_blank" rel="noreferrer">Agent Plan 页面 → 获取专属 API Key</a>，不是「API Key 管理」里那把。
              </p>
            )}
            <label className="field-label">Base URL（切换接入方式时自动对齐）</label>
            <input value={image.baseUrl ?? ''} onChange={(e) => setImage({ ...image, baseUrl: e.target.value })} />
            <div className="row" style={{ marginTop: 8, gap: 12, flexWrap: 'wrap' }}>
              <label className="checkbox">
                <input type="checkbox" checked={image.referenceSheet !== false} onChange={(e) => setImage({ ...image, referenceSheet: e.target.checked })} />
                先生成角色设定图锁定长相（推荐）
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={Boolean(image.watermark)} onChange={(e) => setImage({ ...image, watermark: e.target.checked })} />
                加「AI 生成」水印
              </label>
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <Button kind="primary" onClick={() => void save()}>保存图像设置</Button>
              <Button onClick={() => void testImage()} disabled={testingImage}>
                {testingImage
                  ? '出图中…'
                  : usesPlan
                    ? `测试出图（约 ${selectedModel?.afp ?? 60} AFP）`
                    : `测试出图（约 ${selectedModel?.price ?? 0.12} 元）`}
              </Button>
            </div>
            {imageTest && <img src={imageTest} alt="测试出图" style={{ width: '100%', borderRadius: 8, marginTop: 10 }} />}
            {imageError && (
              <div className="inline-error" role="alert">
                <strong>出图失败</strong>
                <p>{imageError.replace(/^火山方舟出图失败：/, '')}</p>
                <p className="muted tiny">
                  常见原因：模型未开通（去
                  <a href="https://console.volcengine.com/ark" target="_blank" rel="noreferrer">方舟控制台 →「开通管理」</a>
                  勾选模型）、账号「安全体验模式」额度用完、Key 复制带了空格。
                </p>
              </div>
            )}
            <p className="muted tiny" style={{ marginTop: 8 }}>
              {usesPlan
                ? 'Agent Plan 按 AFP 扣套餐额度，1 AFP ≈ 0.0005 元。9.9 元 Small 是 20000 AFP：5.0 flash 60 AFP/张 ≈ 330 张，够跑 20+ 个项目；5.5 每镜 65 AFP + 参考图 25 AFP/张，约 15 个项目。额度用完不会转成扣钱，直接停到下个周期。'
                : '按量计费模型要在控制台「开通管理」逐个子开通；参考图输入 5.0 flash / 4.0 免费、5.5 为 0.05 元/张，16 镜约 2 元。老账号的免费额度（4.0 每模型 200 张）已在 2026-11-30 收口，先用「测试出图」确认。'}
            </p>

            <h3>主项目资源桥（可选）</h3>
            <p className="muted tiny">只读使用外语考证宝典的分级词库/语法，给脚本提示词补充本级别词汇句型；留空则完全独立运行。</p>
            <input value={bridge} onChange={(e) => setBridge(e.target.value)} placeholder="http://127.0.0.1:4399" />
          </section>
          )}
        </div>
        <div className="settings-foot">
          <span className="muted tiny">
            {routes.length} 条线路（{enabledRoutes} 条启用） · 图像{image.enabled ? '开' : '关'} ·{' '}
            {voice.engine === 'doubao'
              ? `豆包 TTS${voiceHasKey || voice.keySource === 'image' ? '' : ' · 缺 Key'}`
              : 'Edge TTS'}
          </span>
          <div className="row">
            <Button kind="ghost" onClick={() => setState({ settingsOpen: false })}>关闭</Button>
            <Button kind="primary" onClick={() => void save()}>保存全部设置</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
