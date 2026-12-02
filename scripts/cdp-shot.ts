/** 通用截图：npx tsx scripts/cdp-shot.ts <url> <out.png> [waitMs] */
const CDP = process.env.CDP_BASE ?? 'http://127.0.0.1:9333';
const url = process.argv[2] ?? 'http://127.0.0.1:5277/';
const out = process.argv[3] ?? '/tmp/shot.png';
const waitMs = Number(process.argv[4] ?? 1800);

type Any = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const targets = (await (await fetch(`${CDP}/json/list`)).json()) as Any[];
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('ws failed')); });
  let seq = 0;
  const pending = new Map<number, (v: Any) => void>();
  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as Any;
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const send = (method: string, params: Any = {}) => new Promise<Any>((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 980, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable');
  await send('Page.navigate', { url });
  await sleep(waitMs);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const fs = await import('node:fs');
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`saved ${out}`);
  ws.close();
}

main().catch((e) => { console.error(e); process.exit(1); });

export {};
