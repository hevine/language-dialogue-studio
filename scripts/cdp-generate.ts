/**
 * 用 Chrome DevTools Protocol 真实验证「⚡ 全能生成」：
 * 打开页面 → 点击按钮 → 轮询节点状态与按钮文案 → 等播放器出现 → 截图。
 * 用法：先启动 chrome --headless --remote-debugging-port=9333，再 npx tsx scripts/cdp-generate.ts
 */
const CDP = process.env.CDP_BASE ?? 'http://127.0.0.1:9333';
const PAGE_URL = process.env.PAGE_URL ?? 'http://127.0.0.1:5277/';

type Any = Record<string, any>;

async function waitFor(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  // 找到 page target
  let targets: Any[] = [];
  for (let i = 0; i < 20; i += 1) {
    try {
      const res = await fetch(`${CDP}/json/list`);
      targets = (await res.json()) as Any[];
      if (targets.some((t) => t.type === 'page')) break;
    } catch { /* chrome 还没起来 */ }
    await waitFor(500);
  }
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('找不到页面 target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(new Error(`ws 连接失败 ${String(e)}`));
  });

  let seq = 0;
  const pending = new Map<number, (value: Any) => void>();
  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as Any;
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const send = (method: string, params: Any = {}): Promise<Any> => {
    const id = ++seq;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  const evaluate = async (expression: string): Promise<Any> => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 300));
    return res.result?.result?.value;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor(4000);

  // 等项目加载出画布与全能生成按钮
  for (let i = 0; i < 40; i += 1) {
    const has = await evaluate(`Boolean(document.querySelector('.allrun-btn'))`);
    if (has) break;
    await waitFor(500);
  }
  const label0 = await evaluate(`document.querySelector('.allrun-btn')?.textContent || ''`);
  console.log('初始按钮文案:', JSON.stringify(label0));

  const clicked = String(await evaluate(`(() => { const b = document.querySelector('.allrun-btn'); if (!b) return 'no-button'; b.click(); return 'clicked'; })()`));
  console.log('点击结果:', clicked);
  if (clicked !== 'clicked') throw new Error('全能生成按钮不存在');

  const started = Date.now();
  let lastLabel = '';
  let finished = false;
  for (let i = 0; i < 220; i += 1) {
    await waitFor(2000);
    const info = await evaluate(`(() => {
      const btn = document.querySelector('.allrun-btn');
      const player = document.querySelector('.player-backdrop');
      const statuses = Array.from(document.querySelectorAll('.inspector-row')).map((row) => {
        const name = row.querySelector('span')?.textContent || '';
        const chip = row.querySelector('.status-chip')?.textContent || '';
        return name + '=' + chip;
      });
      const toast = Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent);
      return { label: btn?.textContent || '', player: Boolean(player), statuses, toast };
    })()`);
    if (info.label !== lastLabel) {
      console.log(`[${Math.round((Date.now() - started) / 1000)}s]`, info.label, '|', info.statuses.join(' '));
      lastLabel = info.label;
    }
    if (info.toast?.length) console.log('  toast:', info.toast.join(' / '));
    if (info.player) { finished = true; break; }
    const text = String(info.label);
    // 按钮从"生成中"变回普通文案且没有播放器 → 说明中断
    if (!text.includes('生成中') && i > 3) {
      const again = await evaluate(`Boolean(document.querySelector('.player-backdrop'))`);
      if (!again) { console.log('生成结束但未打开播放器，按钮:', text); break; }
    }
  }

  const final = await evaluate(`(() => ({
    label: document.querySelector('.allrun-btn')?.textContent || '',
    player: Boolean(document.querySelector('.player-backdrop')),
    nodes: Array.from(document.querySelectorAll('.inspector-row')).map((r) => (r.querySelector('span')?.textContent || '') + '=' + (r.querySelector('.status-chip')?.textContent || '')),
  }))()`);
  console.log('最终状态:', JSON.stringify(final, null, 2));
  console.log(finished ? `✅ 全能生成真实验证通过，耗时 ${Math.round((Date.now() - started) / 1000)}s` : '⚠️ 未在时限内打开播放器');

  ws.close();
  process.exit(finished ? 0 : 1);
}

main().catch((error) => { console.error('CDP 验证失败：', error); process.exit(1); });
export {};
