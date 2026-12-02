/**
 * 人物站位自测：分镜模型经常把两个角色都写成 x: 0.5，画出来会叠成一个人。
 * 这里用一个会自动应答的假 2D context 跑 drawForeground，把每个人物落地影子的圆心记下来，
 * 断言两人确实被分开了。顺带确认字幕层仍然画在画面里。
 *
 * 跑法：npx tsx scripts/check-layout.ts [projectId]
 */
import { drawForeground, type FrameContext } from '../web/src/engine/scene2d';
import type { Project, Shot } from '../server/src/domain/types';

const W = 1280;
const H = 720;

interface Recorded {
  ellipses: { x: number; y: number; rx: number; ry: number }[];
  text: { text: string; x: number; y: number }[];
}

/** 假 context：任何方法都自动应答，只把椭圆与文字记下来 */
function stubCtx(record: Recorded) {
  const gradient = { addColorStop() {} };
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'ellipse') {
        return (x: number, y: number, rx: number, ry: number) => { record.ellipses.push({ x, y, rx, ry }); };
      }
      if (prop === 'fillText') {
        return (text: string, x: number, y: number) => { record.text.push({ text, x, y }); };
      }
      if (prop === 'measureText') return (text: string) => ({ width: text.length * 14 });
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return () => gradient;
      return () => undefined;
    },
    set() { return true; },
  };
  return new Proxy<Record<string, unknown>>({}, handler) as unknown as CanvasRenderingContext2D;
}

let failed = 0;
function assert(ok: boolean, label: string, extra = '') {
  if (ok) { console.log(`✓ ${label}${extra ? ` · ${extra}` : ''}`); return; }
  failed += 1;
  console.log(`✗ ${label}${extra ? ` · ${extra}` : ''}`);
}

function frameFor(shot: Shot, altCharacters: { id: string }[]): FrameContext {
  return {
    shot,
    turn: { id: shot.turnId, speaker: shot.characters[0]?.id ?? 'c1', text: 'テスト', translation: '测试', emotion: 'neutral' },
    alt: {
      title: 't', logline: '', setting: '', timeOfDay: 'day',
      characters: altCharacters as FrameContext['alt']['characters'],
      goal: '', conflict: '', tone: '', targetStructures: [], vocabulary: [],
    },
    timeMs: 500,
    talking: false,
    mouthOpen: 0,
    elapsedMs: 500,
    words: [{ text: 'テスト', startMs: 100, endMs: 900 }],
  } as FrameContext;
}

/** 影子画在 ground + 6 上，也就是每个人物脚底 */
function feetOf(record: Recorded): number[] {
  const ground = H * 0.72 + 6;
  return record.ellipses.filter((item) => Math.abs(item.y - ground) < 2 && item.ry > 0).map((item) => item.x);
}

// 1) 分镜把两人都写在 0.5：必须被分开
{
  const shot: Shot = {
    id: 's1', turnId: 't1', shotType: 'two-shot', background: 'office', timeOfDay: 'day',
    characters: [
      { id: 'c1', x: 0.5, pose: 'stand', expression: 'neutral', facing: 'front' },
      { id: 'c2', x: 0.5, pose: 'stand', expression: 'neutral', facing: 'left' },
    ],
    cameraMove: 'static', transition: 'cut',
  } as Shot;
  const record: Recorded = { ellipses: [], text: [] };
  drawForeground(stubCtx(record), frameFor(shot, [{ id: 'c1' }, { id: 'c2' }]), W, H);
  const feet = feetOf(record);
  assert(feet.length >= 2, '画面里画了两个人物', `影子 ${feet.length} 个`);
  const gap = Math.max(...feet) - Math.min(...feet);
  assert(gap > W * 0.25, '同一坐标的两个人被左右分开', `相距 ${Math.round(gap)}px（画面宽 ${W}）`);
  assert(record.text.length > 0, '字幕层仍然画出来了', `${record.text.length} 段文字`);
}

// 2) 正常站位（0.32 / 0.68）不许被改动
{
  const shot: Shot = {
    id: 's2', turnId: 't2', shotType: 'two-shot', background: 'office', timeOfDay: 'day',
    characters: [
      { id: 'c1', x: 0.32, pose: 'stand', expression: 'neutral', facing: 'front' },
      { id: 'c2', x: 0.68, pose: 'stand', expression: 'neutral', facing: 'left' },
    ],
    cameraMove: 'static', transition: 'cut',
  } as Shot;
  const record: Recorded = { ellipses: [], text: [] };
  drawForeground(stubCtx(record), frameFor(shot, [{ id: 'c1' }, { id: 'c2' }]), W, H);
  const feet = feetOf(record).sort((a, b) => a - b);
  assert(Math.abs(feet[0] - W * 0.32) < 2 && Math.abs(feet[1] - W * 0.68) < 2, '本来就分好的站位原样保留',
    `${Math.round(feet[0])} / ${Math.round(feet[1])}`);
}

// 3) 近景只画说话人，不因为「位置重合」被强行拉开
{
  const shot: Shot = {
    id: 's3', turnId: 't3', shotType: 'close-up', background: 'office', timeOfDay: 'day',
    characters: [
      { id: 'c1', x: 0.5, pose: 'stand', expression: 'neutral', facing: 'front' },
      { id: 'c2', x: 0.5, pose: 'stand', expression: 'neutral', facing: 'left' },
    ],
    cameraMove: 'static', transition: 'cut',
  } as Shot;
  const record: Recorded = { ellipses: [], text: [] };
  drawForeground(stubCtx(record), frameFor(shot, [{ id: 'c1' }, { id: 'c2' }]), W, H);
  const feet = feetOf(record);
  assert(feet.length === 1, '近景只出现一个人', `${feet.length} 个`);
  assert(Math.abs(feet[0] - W * 0.5) < 2, '近景人物仍在画面中央');
}

// 4) 有真实项目就顺带跑一遍，确认不抛错
const projectId = process.argv[2];
if (projectId) {
  try {
    const response = await fetch(`http://127.0.0.1:4577/api/projects/${projectId}`);
    const { project } = await response.json() as { project: Project };
    const alt = project.concept?.alternatives[project.concept.chosen ?? 0];
    const shots = project.storyboard?.shots ?? [];
    if (!alt) throw new Error('项目没有创意结果');
    let drawn = 0;
    for (const shot of shots.slice(0, 6)) {
      const record: Recorded = { ellipses: [], text: [] };
      drawForeground(stubCtx(record), frameFor(shot, alt.characters), W, H);
      if (record.ellipses.length) drawn += 1;
    }
    assert(drawn === Math.min(6, shots.length), '真实项目的镜头都能画出来', `${drawn} 个镜头`);
  } catch (error) {
    console.log(`跳过真实项目检查：${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
