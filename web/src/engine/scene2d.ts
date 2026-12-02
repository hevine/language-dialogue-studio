import type { Background, ConceptAlternative, Emotion, Shot, TimeOfDay, Turn, VoiceWord } from '@server/domain/types';
import type { PresetCharacter } from '@server/resources/characters';
import { findPreset } from '@server/resources/characters';

export interface FrameContext {
  shot: Shot;
  turn: Turn;
  alt: ConceptAlternative;
  timeMs: number;
  talking: boolean;
  mouthOpen: number;
  /** 本句已播放的毫秒（相对这句音频的起点），字幕按它逐词推进 */
  elapsedMs?: number;
  /** 词级时间轴：来自配音产物，没有时字幕退回整句常显 */
  words?: VoiceWord[];
}

export const FONT = '"Arial Unicode MS", "PingFang SC", "Hiragino Sans", "Apple SD Gothic Neo", sans-serif';

const PALETTE: Record<TimeOfDay, { sky: [string, string]; wall: string; floor: string; accent: string; dark: string }> = {
  morning: { sky: ['#FFD9B0', '#FFF4E6'], wall: '#F8E9D6', floor: '#C8A98A', accent: '#FFB877', dark: '#6E5341' },
  day: { sky: ['#BFE3FF', '#EAF6FF'], wall: '#F1F5F8', floor: '#C6D2DB', accent: '#6FA8D6', dark: '#435465' },
  evening: { sky: ['#FFB07C', '#FFE2B8'], wall: '#E8C9B5', floor: '#A47B6A', accent: '#E88458', dark: '#5B3E36' },
  night: { sky: ['#26345E', '#5A6A9E'], wall: '#465170', floor: '#313950', accent: '#F2D08A', dark: '#1D2438' },
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, fill: string) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, base: number): number {
  let size = base;
  while (size > 11) {
    ctx.font = `${size}px ${FONT}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 1;
  }
  return size;
}

/** 背景造型：纯 Canvas 2D 矢量场景，没有外部图片素材 */
export function drawBackground(ctx: CanvasRenderingContext2D, background: Background, time: TimeOfDay, w: number, h: number, t: number) {
  const p = PALETTE[time];
  const gradient = ctx.createLinearGradient(0, 0, 0, h * 0.75);
  gradient.addColorStop(0, p.sky[0]);
  gradient.addColorStop(1, p.sky[1]);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = p.wall;
  ctx.fillRect(0, h * 0.18, w, h * 0.55);
  ctx.fillStyle = p.floor;
  ctx.fillRect(0, h * 0.72, w, h * 0.28);

  const horizon = h * 0.72;
  if (background === 'classroom') {
    roundRect(ctx, w * 0.08, h * 0.24, w * 0.42, h * 0.3, 10, '#2E4F47');
    ctx.fillStyle = '#EAF2ED'; ctx.font = `20px ${FONT}`;
    ctx.fillText('あいさつ · Greetings', w * 0.11, h * 0.32);
    roundRect(ctx, w * 0.57, h * 0.22, w * 0.34, h * 0.26, 6, '#CFE7F5');
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 6;
    ctx.strokeRect(w * 0.57, h * 0.22, w * 0.34, h * 0.26);
    for (let i = 0; i < 3; i += 1) roundRect(ctx, w * (0.1 + i * 0.28), horizon - h * 0.05, w * 0.2, h * 0.06, 5, '#B98E6D');
  } else if (background === 'cafe') {
    roundRect(ctx, w * 0.05, h * 0.5, w * 0.9, h * 0.12, 8, '#8B6C56');
    for (let i = 0; i < 3; i += 1) {
      const x = w * (0.2 + i * 0.3);
      ctx.strokeStyle = '#6E5544'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h * 0.2); ctx.stroke();
      ellipse(ctx, x, h * 0.22, w * 0.045, h * 0.025, p.accent);
      roundRect(ctx, x - w * 0.025, h * 0.43, w * 0.05, h * 0.07, 5, '#FFF8EE');
    }
    roundRect(ctx, w * 0.12, h * 0.28, w * 0.25, h * 0.16, 4, '#F6E2C8');
    ctx.fillStyle = p.dark; ctx.font = `bold 22px ${FONT}`; ctx.fillText('CAFÉ', w * 0.16, h * 0.38);
  } else if (background === 'street') {
    for (let i = 0; i < 6; i += 1) {
      const x = w * (i / 6);
      roundRect(ctx, x, h * (0.12 + (i % 3) * 0.06), w / 7, h * 0.5, 2, i % 2 ? '#C9C4BC' : '#AAB6BE');
      for (let k = 0; k < 4; k += 1) roundRect(ctx, x + 8, h * (0.2 + (i % 3) * 0.06) + k * 34, 16, 16, 2, '#E9F3F7');
    }
    ctx.fillStyle = '#5C6470'; ctx.fillRect(0, horizon, w, h * 0.28);
    ctx.fillStyle = '#F6F1DE';
    for (let i = 0; i < 5; i += 1) ctx.fillRect(w * (0.06 + i * 0.2), horizon + 40, w * 0.09, 6);
  } else if (background === 'park') {
    ellipse(ctx, w * 0.82, h * 0.16, w * 0.06, w * 0.06, time === 'night' ? '#FFF1C4' : '#FFD98A');
    for (const x of [0.14, 0.34, 0.72, 0.9]) {
      ctx.fillStyle = '#8B6A4F'; ctx.fillRect(w * x - 8, h * 0.42, 16, h * 0.3);
      ellipse(ctx, w * x, h * 0.4, w * 0.08, h * 0.14, time === 'night' ? '#2F5D4B' : '#4F9265');
    }
    roundRect(ctx, w * 0.42, h * 0.63, w * 0.2, h * 0.035, 5, '#A8734F');
  } else if (background === 'home') {
    roundRect(ctx, w * 0.55, h * 0.18, w * 0.34, h * 0.3, 6, '#D8EAF2');
    roundRect(ctx, w * 0.08, h * 0.48, w * 0.46, h * 0.22, 16, '#B8889B');
    roundRect(ctx, w * 0.06, h * 0.44, w * 0.5, h * 0.08, 12, '#D2A3B3');
    ellipse(ctx, w * 0.86, h * 0.32, w * 0.035, h * 0.045, p.accent);
    ctx.fillStyle = '#6E8F62'; ctx.fillRect(w * 0.9, h * 0.58, 10, h * 0.14);
  } else if (background === 'office') {
    roundRect(ctx, w * 0.58, h * 0.2, w * 0.35, h * 0.28, 5, '#D8EAF2');
    roundRect(ctx, w * 0.12, h * 0.52, w * 0.6, h * 0.08, 5, '#9A846E');
    roundRect(ctx, w * 0.28, h * 0.3, w * 0.26, h * 0.2, 4, '#3E5065');
    ctx.fillStyle = '#9FD8E8'; ctx.fillRect(w * 0.295, h * 0.32, w * 0.23, h * 0.16);
    roundRect(ctx, w * 0.76, h * 0.58, w * 0.14, h * 0.16, 8, '#54657A');
  } else if (background === 'station') {
    roundRect(ctx, w * 0.08, h * 0.2, w * 0.28, h * 0.14, 5, '#F4F3EA');
    ctx.fillStyle = '#2E6E9E'; ctx.font = `bold 24px ${FONT}`; ctx.fillText('STATION', w * 0.11, h * 0.29);
    ctx.fillStyle = '#8C8C8C'; ctx.fillRect(0, horizon + h * 0.1, w, h * 0.04);
    ctx.fillStyle = '#5E5E5E'; ctx.fillRect(0, horizon + h * 0.19, w, h * 0.04);
    roundRect(ctx, w * 0.55, h * 0.36, w * 0.4, h * 0.22, 10, '#D9E1E6');
  } else if (background === 'beach') {
    ctx.fillStyle = '#7EC9DC'; ctx.fillRect(0, h * 0.46, w, h * 0.26);
    ellipse(ctx, w * 0.78, h * 0.2, w * 0.05, w * 0.05, '#FFE7A8');
    ctx.fillStyle = '#F4DCAD'; ctx.fillRect(0, horizon, w, h * 0.28);
    ctx.fillStyle = '#8B6A4F'; ctx.fillRect(w * 0.14, h * 0.42, 10, h * 0.3);
    for (let i = 0; i < 5; i += 1) ellipse(ctx, w * 0.14 + (i - 2) * 22, h * 0.42, 42, 12, '#3E8A5C');
  } else if (background === 'library') {
    for (let i = 0; i < 3; i += 1) {
      const x = w * (0.06 + i * 0.32);
      roundRect(ctx, x, h * 0.18, w * 0.26, h * 0.5, 3, '#8B6A55');
      for (let k = 0; k < 22; k += 1) {
        ctx.fillStyle = ['#B95C55', '#5E86A8', '#C9A25C', '#6E9A77'][k % 4];
        ctx.fillRect(x + 8 + (k % 11) * (w * 0.021), h * 0.22 + Math.floor(k / 11) * h * 0.22, w * 0.015, h * 0.18);
      }
    }
  }
  // 轻微光晕：WebGL 还会再叠一层，这里只是给 2D 造型打底
  const glow = ctx.createRadialGradient(w * 0.22, h * 0.18, 0, w * 0.22, h * 0.18, w * 0.6);
  glow.addColorStop(0, time === 'night' ? 'rgba(255,225,160,0.10)' : 'rgba(255,255,255,0.22)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  void t;
}

const PALETTES_PERSON = [
  { hair: '#4A3B32', outfit: '#5E86A8', skin: '#F2D3B8' },
  { hair: '#6E4A3A', outfit: '#C8797D', skin: '#F5D9C2' },
  { hair: '#2F3038', outfit: '#6E9A77', skin: '#E8C4A6' },
];

function drawFace(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, emotion: Emotion, mouthOpen: number, facing: string, hair: string, skin: string, hairStyle = 'short') {
  // 长发/卷发先垫在脸后面，形成轮廓
  if (hairStyle === 'long') {
    ctx.fillStyle = hair;
    roundRect(ctx, cx - r * 1.02, cy - r * 0.5, r * 0.34, r * 1.7, r * 0.16, hair);
    roundRect(ctx, cx + r * 0.68, cy - r * 0.5, r * 0.34, r * 1.7, r * 0.16, hair);
  }
  ellipse(ctx, cx, cy, r * 0.86, r, skin);
  // 头发：按模型区分短发/长发/丸子头/刺发/卷发
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.ellipse(cx, cy - r * 0.32, r * 0.94, r * 0.72, 0, Math.PI, 0);
  ctx.fill();
  if (facing !== 'back') {
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.86, cy - r * 0.3);
    ctx.quadraticCurveTo(cx, cy - r * (facing === 'left' ? 0.05 : 0.22), cx + r * 0.86, cy - r * 0.3);
    ctx.lineTo(cx + r * 0.8, cy - r * 0.62);
    ctx.lineTo(cx - r * 0.8, cy - r * 0.62);
    ctx.fill();
  }
  if (hairStyle === 'bun') ellipse(ctx, cx, cy - r * 1.08, r * 0.34, r * 0.34, hair);
  if (hairStyle === 'spiky') {
    for (let i = -2; i <= 2; i += 1) {
      ctx.beginPath();
      ctx.moveTo(cx + i * r * 0.32 - r * 0.14, cy - r * 0.62);
      ctx.lineTo(cx + i * r * 0.32, cy - r * 1.12 - Math.abs(i) * -r * 0.08);
      ctx.lineTo(cx + i * r * 0.32 + r * 0.14, cy - r * 0.62);
      ctx.fill();
    }
  }
  if (hairStyle === 'curly') {
    for (let i = -2; i <= 2; i += 1) ellipse(ctx, cx + i * r * 0.34, cy - r * 0.72, r * 0.26, r * 0.26, hair);
  }
  if (facing === 'back') return;
  const eyeY = cy + r * 0.08;
  const eyeX = r * 0.36;
  ctx.strokeStyle = '#332C2A'; ctx.lineWidth = Math.max(2, r * 0.055); ctx.lineCap = 'round';
  if (emotion === 'happy' || emotion === 'shy') {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(cx + side * eyeX, eyeY, r * 0.14, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }
  } else if (emotion === 'angry') {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx + side * eyeX - r * 0.13, eyeY - r * 0.05);
      ctx.lineTo(cx + side * eyeX + r * 0.13, eyeY + r * 0.02);
      ctx.stroke();
    }
  } else {
    for (const side of [-1, 1]) {
      ellipse(ctx, cx + side * eyeX, eyeY, r * (emotion === 'surprised' ? 0.14 : 0.1), r * (emotion === 'surprised' ? 0.17 : 0.12), '#332C2A');
    }
  }
  if (emotion === 'shy') {
    ctx.globalAlpha = 0.35;
    ellipse(ctx, cx - r * 0.6, cy + r * 0.32, r * 0.2, r * 0.12, '#EF8A8A');
    ellipse(ctx, cx + r * 0.6, cy + r * 0.32, r * 0.2, r * 0.12, '#EF8A8A');
    ctx.globalAlpha = 1;
  }
  const my = cy + r * 0.48;
  if (mouthOpen > 0.05) {
    ellipse(ctx, cx, my, r * 0.13, r * (0.06 + mouthOpen * 0.16), '#8B4B4B');
  } else {
    ctx.strokeStyle = '#8B4B4B'; ctx.lineWidth = Math.max(2, r * 0.05);
    ctx.beginPath();
    ctx.arc(cx, my, r * 0.14, emotion === 'sad' ? Math.PI * 1.15 : 0.15, emotion === 'sad' ? Math.PI * 1.85 : Math.PI * 0.85);
    ctx.stroke();
  }
}

/** 动物角色：同样的表情/口型驱动，用耳朵、吻部、胡须表现猫狗差异 */
function drawAnimal(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, species: 'cat' | 'dog',
  emotion: Emotion, mouthOpen: number, preset: PresetCharacter,
) {
  const fur = preset.hair;
  const inner = preset.accent;
  // 耳朵
  for (const side of [-1, 1]) {
    ctx.fillStyle = fur;
    ctx.beginPath();
    if (species === 'cat') {
      ctx.moveTo(cx + side * r * 0.42, cy - r * 0.55);
      ctx.lineTo(cx + side * r * 0.72, cy - r * 1.24);
      ctx.lineTo(cx + side * r * 0.95, cy - r * 0.38);
    } else {
      ctx.moveTo(cx + side * r * 0.42, cy - r * 0.55);
      ctx.quadraticCurveTo(cx + side * r * 0.86, cy - r * 1.32, cx + side * r * 1.02, cy - r * 0.5);
    }
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = inner;
    ctx.beginPath();
    ctx.ellipse(cx + side * r * 0.68, cy - r * 0.68, r * 0.14, r * 0.3, side * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
  ellipse(ctx, cx, cy, r * 0.92, r * 0.82, fur);
  ellipse(ctx, cx, cy + r * 0.28, r * 0.5, r * 0.36, preset.skin);
  const eyeY = cy - r * 0.06;
  for (const side of [-1, 1]) {
    if (emotion === 'happy') {
      ctx.strokeStyle = '#332C2A'; ctx.lineWidth = Math.max(2, r * 0.05); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(cx + side * r * 0.38, eyeY, r * 0.14, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
    } else {
      ellipse(ctx, cx + side * r * 0.38, eyeY, r * (emotion === 'surprised' ? 0.13 : 0.09), r * 0.11, '#332C2A');
    }
  }
  ellipse(ctx, cx, cy + r * 0.16, r * 0.09, r * 0.07, inner);
  const my = cy + r * 0.38;
  if (mouthOpen > 0.05) ellipse(ctx, cx, my, r * 0.11, r * (0.06 + mouthOpen * 0.14), '#8B4B4B');
  else {
    ctx.strokeStyle = '#8B4B4B'; ctx.lineWidth = Math.max(2, r * 0.04);
    ctx.beginPath(); ctx.moveTo(cx, cy + r * 0.23); ctx.lineTo(cx, my); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, my, r * 0.13, 0.15, Math.PI * 0.85); ctx.stroke();
  }
  if (species === 'cat') {
    ctx.strokeStyle = 'rgba(80,70,60,0.65)'; ctx.lineWidth = Math.max(1, r * 0.025);
    for (const side of [-1, 1]) {
      for (let i = -1; i <= 1; i += 1) {
        ctx.beginPath();
        ctx.moveTo(cx + side * r * 0.42, cy + r * (0.2 + i * 0.09));
        ctx.lineTo(cx + side * r * 0.98, cy + r * (0.12 + i * 0.17));
        ctx.stroke();
      }
    }
  } else {
    ellipse(ctx, cx - r * 0.16, my - r * 0.02, r * 0.11, r * 0.07, 'rgba(160,90,70,0.35)');
    ellipse(ctx, cx + r * 0.16, my - r * 0.02, r * 0.11, r * 0.07, 'rgba(160,90,70,0.35)');
  }
}

function drawPerson(ctx: CanvasRenderingContext2D, frame: FrameContext, id: string, x: number, scale: number, pose: string, expression: Emotion, facing: string, index: number, w: number, h: number) {
  const modelChar = frame.alt.characters.find((c) => c.id === id);
  const preset = findPreset(modelChar?.model);
  const palette = preset ?? PALETTES_PERSON[index % PALETTES_PERSON.length];
  const ground = h * 0.72;
  const bodyH = h * 0.27 * scale;
  const headR = h * 0.095 * scale;
  const cx = x * w;
  const headY = ground - bodyH - headR * 0.7 - (pose === 'sit' ? h * 0.06 : 0);

  ctx.fillStyle = 'rgba(30,30,40,0.13)';
  ellipse(ctx, cx, ground + 6, headR * 1.25, headR * 0.24, 'rgba(30,30,40,0.13)');
  roundRect(ctx, cx - headR * 0.72, headY + headR * 0.7, headR * 1.44, bodyH, headR * 0.32, palette.outfit);
  ctx.strokeStyle = palette.outfit; ctx.lineWidth = headR * 0.28; ctx.lineCap = 'round';
  ctx.beginPath();
  if (pose === 'wave') {
    ctx.moveTo(cx - headR * 0.6, headY + bodyH * 0.4); ctx.lineTo(cx + headR * 0.9, headY - headR * 0.3);
  } else if (pose === 'point') {
    ctx.moveTo(cx - headR * 0.5, headY + bodyH * 0.35); ctx.lineTo(cx + headR * 1.1, headY + bodyH * 0.25);
  } else if (pose === 'read') {
    ctx.moveTo(cx - headR * 0.7, headY + bodyH * 0.45); ctx.lineTo(cx - headR * 0.1, headY + bodyH * 0.72);
    ctx.moveTo(cx + headR * 0.7, headY + bodyH * 0.45); ctx.lineTo(cx + headR * 0.1, headY + bodyH * 0.72);
  } else if (pose === 'lean') {
    ctx.moveTo(cx - headR * 0.7, headY + bodyH * 0.4); ctx.lineTo(cx - headR * 1.05, headY + bodyH * 0.8);
    ctx.moveTo(cx + headR * 0.7, headY + bodyH * 0.4); ctx.lineTo(cx + headR * 0.9, headY + bodyH * 0.75);
  } else {
    ctx.moveTo(cx - headR * 0.6, headY + bodyH * 0.3); ctx.lineTo(cx - headR * 0.85, headY + bodyH * 0.85);
    ctx.moveTo(cx + headR * 0.6, headY + bodyH * 0.3); ctx.lineTo(cx + headR * 0.85, headY + bodyH * 0.85);
  }
  ctx.stroke();
  if (pose === 'read') roundRect(ctx, cx - headR * 0.5, headY + bodyH * 0.62, headR, headR * 0.55, 3, '#FAF4E6');
  ctx.fillStyle = palette.skin;
  ctx.fillRect(cx - headR * 0.34, headY + bodyH + headR * 0.4, headR * 0.22, h * 0.08 * scale);
  ctx.fillRect(cx + headR * 0.12, headY + bodyH + headR * 0.4, headR * 0.22, h * 0.08 * scale);

  const isTalking = frame.turn.speaker === id && frame.talking;
  const mouth = isTalking ? frame.mouthOpen : 0;
  if (preset && preset.species !== 'human') {
    drawAnimal(ctx, cx, headY, headR, preset.species, expression, mouth, preset);
  } else {
    drawFace(ctx, cx, headY, headR, expression, mouth, facing, palette.hair, palette.skin, preset?.hairStyle ?? 'short');
  }
  if (isTalking) {
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = 'rgba(60,60,80,0.18)'; ctx.lineWidth = 2;
    const bx = Math.min(w - 240, Math.max(16, cx - 100));
    const by = Math.max(12, headY - headR * 2.6);
    roundRect(ctx, bx, by, 200, 52, 14, 'rgba(255,255,255,0.94)');
    ctx.fillStyle = '#35323B';
    ctx.font = `15px ${FONT}`;
    ctx.fillText(frame.turn.text.slice(0, 34), bx + 14, by + 31, 174);
    ctx.beginPath(); ctx.moveTo(cx - 8, by + 52); ctx.lineTo(cx + 8, by + 52); ctx.lineTo(cx, by + 66); ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.94)'; ctx.fill();
  }
}

/**
 * 词级时间轴只给「词」，不含标点和空格（Edge/豆包的 words 都是这样）。
 * 这里按原文回填：每个词取它到下一个词之间的所有字符，句号、逗号、空格就都回来了。
 */
function alignWords(text: string, words: VoiceWord[]): VoiceWord[] {
  const out: VoiceWord[] = [];
  let cursor = 0;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const found = text.indexOf(word.text, cursor);
    if (found < 0) { out.push(word); continue; }
    const next = words[index + 1];
    const nextFound = next ? text.indexOf(next.text, found + word.text.length) : -1;
    const end = nextFound >= 0
      ? nextFound
      : index === words.length - 1
        ? text.length
        : found + word.text.length;
    out.push({ ...word, text: text.slice(found, end) });
    cursor = end;
  }
  return out;
}

/** 字幕条：按词级时间轴逐词点亮，长句自动折两行；超长时只显示当前词附近的窗口 */
function drawSubtitle(ctx: CanvasRenderingContext2D, frame: FrameContext, w: number, h: number, barH: number) {
  const elapsed = frame.elapsedMs ?? 0;
  const words = frame.words?.length ? alignWords(frame.turn.text, frame.words) : null;
  const spoken = words ? words.filter((word) => word.startMs <= elapsed) : [];
  const activeIndex = words ? words.findIndex((word) => elapsed >= word.startMs && elapsed < word.endMs) : -1;

  const top = h - barH;
  const maxWidth = w - 96;
  const baseSize = Math.max(24, Math.round(h * 0.042));
  const lineGap = 1.28;

  // 无词级时间轴时退回整句常显，保证任何数据下都能出画面
  if (!words) {
    const size = fitText(ctx, frame.turn.text, maxWidth, baseSize);
    ctx.font = `${size}px ${FONT}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.fillText(frame.turn.text, w / 2, top + size + 10);
    ctx.font = `${Math.max(14, Math.round(h * 0.022))}px ${FONT}`;
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fillText(frame.turn.translation, w / 2, top + size + 36);
    ctx.textAlign = 'left';
    return;
  }

  // alignWords 已经把原文的空格/标点带回 token 尾部，这里只兜底没有分隔符的情况
  const label = (index: number) => {
    const current = words[index].text;
    if (index === 0) return current;
    const previous = words[index - 1].text;
    if (/\s$/.test(previous) || /^\s/.test(current)) return current;
    return /[A-Za-z0-9]$/.test(previous) && /^[A-Za-z0-9]/.test(current) ? ` ${current}` : current;
  };

  // 先算单行：放得下就用大字，放不下再折两行
  const singleWidth = words.reduce((width, _, index) => width + ctx.measureText(label(index)).width, 0);
  let size = baseSize;
  let lines: Array<number[]> = [];

  if (singleWidth <= maxWidth) {
    lines = [words.map((_, index) => index)];
  } else {
    // 两行布局：字号回退一档，按词贪心折行
    size = Math.max(18, Math.round(baseSize * 0.86));
    ctx.font = `${size}px ${FONT}`;
    const rows: Array<number[]> = [];
    let current: number[] = [];
    let width = 0;
    words.forEach((_, index) => {
      const text = label(index);
      const advance = ctx.measureText(text).width;
      if (width + advance > maxWidth && current.length) { rows.push(current); current = []; width = 0; }
      current.push(index);
      width += advance;
    });
    if (current.length) rows.push(current);
    // 超过两行：截取包含当前词的连续两行，避免字幕糊成一片
    if (rows.length > 2) {
      const flat = rows.flat();
      const focus = activeIndex >= 0 ? activeIndex : 0;
      const position = Math.max(0, flat.indexOf(focus));
      const startAt = Math.min(Math.max(0, position - 6), Math.max(0, flat.length - 16));
      const windowWords = flat.slice(startAt, startAt + 16);
      lines = [windowWords.slice(0, 8), windowWords.slice(8)].filter((row) => row.length);
    } else {
      lines = rows;
    }
  }

  ctx.font = `${size}px ${FONT}`;
  const lineHeight = size * lineGap;
  const blockHeight = lines.length * lineHeight;
  // 目标语言从字幕条顶部往下排，译文固定贴底
  let y = top + Math.max(10, (barH - blockHeight) / 2 + size * 0.9);

  for (const row of lines) {
    const width = row.reduce((sum, index) => sum + ctx.measureText(label(index)).width, 0);
    let x = (w - width) / 2;
    for (const index of row) {
      const text = label(index);
      const advance = ctx.measureText(text).width;
      const word = words[index];
      const done = elapsed >= word.endMs;
      const active = elapsed >= word.startMs && elapsed < word.endMs;
      if (active) {
        // 当前词加一条青色下划线，视线能跟着声音走
        ctx.fillStyle = 'rgba(8,182,221,0.22)';
        ctx.fillRect(x - 2, y - size * 0.92, advance + 4, size * 1.24);
        ctx.fillStyle = '#FFFFFF';
      } else {
        ctx.fillStyle = done ? '#FFFFFF' : 'rgba(255,255,255,0.46)';
      }
      ctx.fillText(text, x, y);
      x += advance;
    }
    y += lineHeight;
  }

  // 中文译文：贴字幕条底部，跟着声音淡入，避免一上来就把答案给出来
  const translationSize = Math.max(14, Math.round(h * 0.022));
  ctx.font = `${translationSize}px ${FONT}`;
  ctx.fillStyle = spoken.length ? 'rgba(255,255,255,0.82)' : 'rgba(255,255,255,0.55)';
  ctx.textAlign = 'center';
  ctx.fillText(frame.turn.translation, w / 2, h - Math.max(10, translationSize * 0.55));
  ctx.textAlign = 'left';
}

/** 只画字幕条：用关键帧当背景时，前景层不能画 Canvas 角色，但字幕必须保留 */
export function drawSubtitleLayer(ctx: CanvasRenderingContext2D, frame: FrameContext, w: number, h: number) {
  // 高度固定：以前按有没有词级轴在 0.17/0.20 之间切，遇到兜底句会在镜头衔接处跳一下
  const barH = h * 0.19;
  roundRect(ctx, 0, h - barH, w, barH, 0, 'rgba(16,18,26,0.72)');
  drawSubtitle(ctx, frame, w, h, barH);
}

/** 前景层：角色造型 + 气泡 + 双语字幕。透明背景，由 WebGL 叠到背景纹理上 */
export function drawForeground(ctx: CanvasRenderingContext2D, frame: FrameContext, w: number, h: number) {
  ctx.clearRect(0, 0, w, h);
  const shot = frame.shot;
  const speaking = frame.turn.speaker;
  const entries = shot.characters.length ? shot.characters : frame.alt.characters.map((c, i) => ({
    id: c.id, x: i === 0 ? 0.36 : 0.64, pose: 'stand' as const, expression: frame.turn.emotion, facing: 'front' as const,
  }));
  const picked = shot.shotType === 'close-up' || shot.shotType === 'over-shoulder'
    ? entries.filter((c) => c.id === speaking).length ? entries.filter((c) => c.id === speaking) : entries.slice(0, 1)
    : entries;
  // 分镜模型常把两个角色都写成 x=0.5，画出来会叠成一个人；真正同框且位置重合才按左右分开
  // （近景只画一个人，不能因为坐标重合就把他挪到边上去）
  let shown = picked;
  if (picked.length >= 2) {
    const xs = picked.map((entry) => entry.x);
    if (Math.max(...xs) - Math.min(...xs) < 0.05) {
      shown = picked.map((entry, i) => ({ ...entry, x: 0.5 + (i % 2 === 0 ? -0.17 : 0.17) + Math.floor(i / 2) * 0.1 }));
    }
  }
  const baseScale = shot.shotType === 'wide' ? 0.72 : shot.shotType === 'close-up' ? 1.75 : shot.shotType === 'over-shoulder' ? 1.25 : 1.05;
  shown.forEach((entry, index) => {
    const charIndex = frame.alt.characters.findIndex((c) => c.id === entry.id);
    const scale = shot.shotType === 'over-shoulder' && entry.id !== speaking ? baseScale * 0.85 : baseScale;
    drawPerson(ctx, frame, entry.id, entry.x, scale, entry.pose, entry.expression, entry.facing, charIndex < 0 ? index : charIndex, w, h);
  });

  // 字幕条：高度随长句自适应，逐词点亮由 drawSubtitle 负责
  drawSubtitleLayer(ctx, frame, w, h);
}

/** 资产库头像：预置角色模型用同一套造型函数画成小头像 */
export function renderPresetAvatar(canvas: HTMLCanvasElement, preset: PresetCharacter) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w * 0.5);
  glow.addColorStop(0, 'rgba(8,182,221,0.20)');
  glow.addColorStop(1, 'rgba(8,182,221,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
  const cx = w / 2;
  const cy = h / 2 + h * 0.06;
  const r = Math.min(w, h) * 0.28;
  roundRect(ctx, cx - r * 1.1, cy + r * 0.65, r * 2.2, r * 1.1, r * 0.4, preset.outfit);
  if (preset.species === 'human') drawFace(ctx, cx, cy, r, 'happy', 0, 'front', preset.hair, preset.skin, preset.hairStyle);
  else drawAnimal(ctx, cx, cy, r, preset.species, 'happy', 0, preset);
}

/** 分镜缩略图：不走 WebGL，直接把两层 2D 合成到一张小画布 */
export function renderStill(canvas: HTMLCanvasElement, frame: FrameContext) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  // drawForeground 会 clearRect 自己的画布，所以背景和前景必须分层画，再合成到目标画布。
  const fg = document.createElement('canvas');
  fg.width = w; fg.height = h;
  drawBackground(ctx, frame.shot.background, frame.shot.timeOfDay, w, h, frame.timeMs);
  drawForeground(fg.getContext('2d')!, frame, w, h);
  ctx.drawImage(fg, 0, 0);
}
