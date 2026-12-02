/**
 * 验证「新建画布 → 全能生成」的完整用户路径：
 * 1) 空白画布上点全能生成 → 应提示先写场景
 * 2) 在场景节点填场景并保存
 * 3) 再点全能生成 → 跑完并打开播放器
 */
const CDP = process.env.CDP_BASE ?? 'http://127.0.0.1:9333';
const PAGE_URL = process.env.PAGE_URL ?? 'http://127.0.0.1:5277/';
const SCENE = process.env.SCENE ?? '在东京的便利店门口，一位中国留学生向店员打听去最近地铁站的路，店员热情指路并提醒末班车时间，最后两人约好下次再来。';

type Any = Record<string, any>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let targets: Any[] = [];
  for (let i = 0; i < 20; i += 1) {
    try {
      const res = await fetch(`${CDP}/json/list`);
      targets = (await res.json()) as Any[];
      if (targets.some((t) => t.type === 'page')) break;
    } catch { /* 等 chrome */ }
    await wait(500);
  }
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('找不到页面 target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('ws 失败')); });

  let seq = 0;
  const pending = new Map<number, (v: Any) => void>();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as Any; if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); } };
  const send = (method: string, params: Any = {}): Promise<Any> => new Promise((resolve) => {
    const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async (expression: string): Promise<Any> => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 260));
    return r.result?.result?.value;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await wait(4500);

  const title = await ev(`document.querySelector('.view-switch-note')?.textContent || ''`);
  console.log('当前打开:', title);

  // 1) 空白画布直接点全能生成 → 应被拦住
  await ev(`document.querySelector('.allrun-btn')?.click()`);
  await wait(1800);
  const guard = await ev(`Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent).join(' | ')`);
  console.log('空场景守卫提示:', guard || '(无)');

  // 2) 填场景并保存
  const filled = await ev(`(() => {
    const ta = document.querySelector('.node-card.node-scene textarea');
    if (!ta) return 'no-textarea';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(SCENE)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return 'filled';
  })()`);
  console.log('填写场景:', filled);
  await wait(500);
  const saved = await ev(`(() => {
    const card = document.querySelector('.node-card.node-scene');
    const btn = Array.from(card?.querySelectorAll('button') || []).find((b) => (b.textContent || '').includes('保存场景'));
    if (!btn) return 'no-save-button';
    btn.click();
    return 'saved';
  })()`);
  console.log('保存场景:', saved);
  await wait(3000);
  const sceneState = await ev(`(() => {
    const rows = Array.from(document.querySelectorAll('.inspector-row'));
    const row = rows.find((r) => (r.textContent || '').includes('场景输入'));
    return row?.querySelector('.mini-state')?.textContent || '';
  })()`);
  console.log('场景节点状态:', sceneState);

  // 3) 再次全能生成
  await ev(`document.querySelector('.allrun-btn')?.click()`);
  const started = Date.now();
  let last = '';
  let ok = false;
  for (let i = 0; i < 220; i += 1) {
    await wait(2000);
    const info = await ev(`(() => ({
      label: document.querySelector('.allrun-btn')?.textContent || '',
      player: Boolean(document.querySelector('.player-backdrop')),
    }))()`);
    if (info.label !== last) { console.log(`[${Math.round((Date.now() - started) / 1000)}s]`, info.label); last = info.label; }
    if (info.player) { ok = true; break; }
    if (!String(info.label).includes('生成中') && i > 3) break;
  }
  console.log(ok ? `✅ 空白画布 → 填场景 → 全能生成 跑通，耗时 ${Math.round((Date.now() - started) / 1000)}s` : '⚠️ 未在时限内完成');
  ws.close();
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error('验证失败：', e); process.exit(1); });
export {};
