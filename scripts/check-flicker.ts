/**
 * 量化「画面抖」的来源：着色器里的胶片颗粒项。
 *
 * 旧实现：每个像素每帧重算一次 hash，幅度 0.035
 * 新实现：640×360 格点 + 图案按 12fps 才换一次，幅度 0.012
 *
 * 输出相邻帧的平均灰阶差（0..255），数值越大越像「画面在闪」。
 * 跑法：npx tsx scripts/check-flicker.ts
 */

function hash(x: number, y: number): number {
  const value = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function frame(kind: 'old' | 'new', seconds: number): Float32Array {
  const w = 320;
  const h = 180;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      let gray: number;
      if (kind === 'old') {
        // uTime * 60.0，逐像素
        gray = (hash(u * 1280, v * 720 + seconds * 60) - 0.5) * 0.035;
      } else {
        // floor(uv * (640,360)) + quantize(time, 12fps)
        const cellX = Math.floor(u * 640);
        const cellY = Math.floor(v * 360);
        const quantized = Math.floor(seconds * 12) / 12;
        gray = (hash(cellX, cellY + quantized) - 0.5) * 0.012;
      }
      out[y * w + x] = gray * 255;
    }
  }
  return out;
}

function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function amplitude(values: Float32Array): number {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); }
  return (max - min) / 2;
}

const FPS = 60;
const FRAME_COUNT = 12;
for (const kind of ['old', 'new'] as const) {
  let total = 0;
  for (let i = 0; i < FRAME_COUNT; i += 1) {
    total += meanAbsDiff(frame(kind, i / FPS), frame(kind, (i + 1) / FPS));
  }
  const sample = frame(kind, 0);
  console.log(
    `${kind === 'old' ? '旧颗粒（逐像素 60fps）' : '新颗粒（格点 12fps）'}`,
    `· 相邻帧平均灰阶差 ${(total / FRAME_COUNT).toFixed(2)}`,
    `· 振幅 ±${amplitude(sample).toFixed(1)} 级`,
  );
}
console.log('\n注：只统计着色器颗粒项本身，不含转场与字幕变化。');
