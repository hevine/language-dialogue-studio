/**
 * 火山方舟图片接口 mock：只用于本地验证「关键帧批量出图」链路。
 * 不校验鉴权，按 prompt 里的关键词合成一张 1280x720 的 PNG（渐变天空 + 地面 + 人物色块），
 * 让故事板/播放器截图能看出「这一镜有没有换成 AI 图」。
 */
import http from 'node:http';
import zlib from 'node:zlib';

const W = 1280;
const H = 720;
const PORT = Number(process.env.MOCK_ARK_PORT ?? 4598);

/** 极简 CRC32，PNG chunk 需要 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface Palette { top: [number, number, number]; bottom: [number, number, number]; ground: [number, number, number] }

function paletteFor(prompt: string): Palette {
  const h = hashOf(prompt);
  const hue = h % 360;
  const h2 = (hue + 30) % 360;
  const toRgb = (hh: number, s: number, l: number): [number, number, number] => {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
    const m = l - c / 2;
    const table: Array<[number, number, number]> = [
      [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
    ];
    const [r, g, b] = table[Math.floor(hh / 60) % 6];
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  };
  const night = /夜|晚|night| dusk/i.test(prompt);
  return {
    top: night ? toRgb(hue, 0.35, 0.18) : toRgb(hue, 0.45, 0.72),
    bottom: night ? toRgb(h2, 0.3, 0.3) : toRgb(h2, 0.4, 0.86),
    ground: night ? toRgb(hue, 0.25, 0.14) : toRgb(hue, 0.2, 0.42),
  };
}

/** 合成一帧 16:9 的画面，纯 CPU 写 RGB 像素 */
function renderFrame(prompt: string): Buffer {
  const { top, bottom, ground } = paletteFor(prompt);
  const twoShot = /双人|两人|two-shot/.test(prompt);
  const closeUp = /特写|close-up/.test(prompt);
  const horizon = closeUp ? Math.round(H * 0.72) : Math.round(H * 0.6);
  const raw = Buffer.alloc(H * (1 + W * 3));

  for (let y = 0; y < H; y += 1) {
    const rowStart = y * (1 + W * 3);
    raw[rowStart] = 0; // filter type: none
    const t = y / H;
    let r = Math.round(top[0] + (bottom[0] - top[0]) * t);
    let g = Math.round(top[1] + (bottom[1] - top[1]) * t);
    let b = Math.round(top[2] + (bottom[2] - top[2]) * t);
    if (y >= horizon) { r = ground[0]; g = ground[1]; b = ground[2]; }
    for (let x = 0; x < W; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b;
    }
  }

  const paint = (cx: number, cy: number, halfW: number, halfH: number, color: [number, number, number]) => {
    for (let y = Math.max(0, cy - halfH); y < Math.min(H, cy + halfH); y += 1) {
      const rowStart = y * (1 + W * 3);
      for (let x = Math.max(0, cx - halfW); x < Math.min(W, cx + halfW); x += 1) {
        // 椭圆轮廓，人物剪影更像人
        const dx = (x - cx) / halfW;
        const dy = (y - cy) / halfH;
        if (dx * dx + dy * dy > 1) continue;
        const p = rowStart + 1 + x * 3;
        raw[p] = color[0]; raw[p + 1] = color[1]; raw[p + 2] = color[2];
      }
    }
  };

  const skin: [number, number, number] = [242, 214, 190];
  const clothA: [number, number, number] = [46, 84, 132];
  const clothB: [number, number, number] = [156, 62, 78];
  const scale = closeUp ? 3 : twoShot ? 1 : 0.8;
  const baseY = horizon + Math.round(60 * scale);

  if (closeUp) {
    paint(Math.round(W * 0.5), Math.round(H * 0.46), Math.round(110 * scale), Math.round(120 * scale), skin);
    paint(Math.round(W * 0.5), Math.round(H * 0.78), Math.round(190 * scale), Math.round(90 * scale), clothA);
  } else {
    paint(Math.round(W * 0.38), Math.round(baseY - 90 * scale), Math.round(42 * scale), Math.round(48 * scale), skin);
    paint(Math.round(W * 0.38), Math.round(baseY), Math.round(62 * scale), Math.round(110 * scale), clothA);
    if (twoShot) {
      paint(Math.round(W * 0.63), Math.round(baseY - 90 * scale), Math.round(42 * scale), Math.round(48 * scale), skin);
      paint(Math.round(W * 0.63), Math.round(baseY), Math.round(62 * scale), Math.round(110 * scale), clothB);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let calls = 0;

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || !req.url?.includes('/images/generations')) {
    res.writeHead(404).end();
    return;
  }
  let raw = '';
  req.on('data', (item) => { raw += item; });
  req.on('end', () => {
    calls += 1;
    const body = JSON.parse(raw || '{}') as { prompt?: string; image?: unknown; model?: string; response_format?: string };
    const prompt = body.prompt ?? '';
    console.log(`[mock-ark] #${calls} model=${body.model} ref=${Array.isArray(body.image) ? body.image.length : 0} prompt=${prompt.slice(0, 50).replace(/\n/g, ' ')}…`);
    const png = renderFrame(prompt);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      model: body.model,
      data: [{ b64_json: png.toString('base64'), size: `${W}x${H}` }],
    }));
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`[mock-ark] listening on http://127.0.0.1:${PORT}`));
