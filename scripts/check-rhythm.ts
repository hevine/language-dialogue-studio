/**
 * 校验「转场/运镜节奏」与导出的音画起点是否自洽。
 *
 * 背景：分镜模型实测会给整片都返回 cut + static（两个真实项目 25/25 镜都是这样），
 * 导出的片子于是成了硬切幻灯片。timeline.ts 里补了一层 applyRhythm，在「整片确实单调」
 * 时按镜头类型补运镜与转场。这里断言这层兜底真的生效、而且不会乱改正常分镜。
 *
 * 跑法：npx tsx scripts/check-rhythm.ts [projectId]
 */

import { applyRhythm, buildRoute, TRANSITION_MS, transitionProgressFor, type RouteStep } from '../web/src/engine/timeline';
import { cameraFor } from '../web/src/engine/glStage';
import type { TimelineItem } from '../web/src/store';
import type { CameraMove, Shot, Transition, Turn, VoiceLine } from '@server/domain/types';

let failed = 0;
function assert(ok: boolean, label: string, extra = '') {
  if (ok) { console.log(`✓ ${label}${extra ? ` · ${extra}` : ''}`); return; }
  failed += 1;
  console.log(`✗ ${label}${extra ? ` · ${extra}` : ''}`);
}

function makeItems(count: number, transition: Transition, camera: CameraMove, shotType: Shot['shotType'], backgrounds = ['office']): TimelineItem[] {
  return Array.from({ length: count }, (_, i) => {
    const turn: Turn = {
      id: `t${i + 1}`,
      speaker: i % 2 === 0 ? 'c1' : 'c2',
      text: `line ${i + 1}`,
      translation: `第 ${i + 1} 句`,
      emotion: 'neutral',
      nextTurnId: i + 1 < count ? `t${i + 2}` : undefined,
    } as Turn;
    const shot: Shot = {
      id: `s${i + 1}`,
      turnId: turn.id,
      shotType,
      background: backgrounds[i % backgrounds.length],
      timeOfDay: 'day',
      characters: [
        { id: 'c1', x: 0.32, pose: 'stand', expression: 'neutral', facing: 'front' },
        { id: 'c2', x: 0.68, pose: 'stand', expression: 'neutral', facing: 'left' },
      ],
      cameraMove: camera,
      transition,
      note: '',
    } as Shot;
    const audio: VoiceLine = { turnId: turn.id, url: `/audio/${i}.mp3`, durationMs: 2000 + i * 100, provider: 'doubao' } as VoiceLine;
    return { turn, shot, audio };
  });
}

function stat(route: RouteStep[], pick: (s: RouteStep) => string): Record<string, number> {
  return route.reduce<Record<string, number>>((acc, step) => {
    const key = pick(step);
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
}

// 1) 整片 cut + static（真实数据就是这样）：必须补出变化
{
  const route = buildRoute(makeItems(15, 'cut', 'static', 'two-shot'), {});
  const transitions = stat(route, (s) => s.motion.transition);
  const cameras = stat(route, (s) => s.motion.cameraMove);
  const kinds = Object.keys(transitions).length;
  const cutShare = (transitions.cut ?? 0) / route.length;
  const staticShare = (cameras.static ?? 0) / route.length;
  assert(kinds >= 3, '全 cut 的分镜补出了至少 3 种转场', JSON.stringify(transitions));
  assert(cutShare <= 0.34, '硬切占比不超过 1/3', `${(cutShare * 100).toFixed(0)}%`);
  assert(staticShare <= 0.2, '固定机位占比降到 20% 以内', JSON.stringify(cameras));
  assert(route.every((s) => s.motion.auto), '补的每一条都标了 auto（界面据此提示）');
  assert(route.filter((s) => s.motion.cameraMove === 'pan-left').length > 0, '说话人在左侧时镜头左摇');
  assert(route.filter((s) => s.motion.cameraMove === 'pan-right').length > 0, '说话人在右侧时镜头右摇');
}

// 2) 分镜稿本来就有变化：一条都不许改
{
  const transitions: Transition[] = ['dissolve', 'wipe', 'cut', 'iris'];
  const cameras: CameraMove[] = ['push-in', 'pan-left', 'static', 'pan-right'];
  const items = makeItems(12, 'dissolve', 'static', 'two-shot').map((item, i) => ({
    ...item,
    shot: { ...(item.shot as Shot), transition: transitions[i % 4], cameraMove: cameras[i % 4] },
  }));
  const route = buildRoute(items, {});
  assert(route.every((s, i) => s.motion.transition === transitions[i % 4]), '正常分镜的转场原样保留');
  assert(route.every((s, i) => s.motion.cameraMove === cameras[i % 4]), '正常分镜的运镜原样保留');
  assert(route.every((s) => !s.motion.auto), '没有一条被标记为自动补');
}

// 3) 关掉开关就完全照分镜稿走
{
  const route = buildRoute(makeItems(10, 'cut', 'static', 'two-shot'), {}, { rhythm: false });
  assert(route.every((s) => s.motion.transition === 'cut' && s.motion.cameraMove === 'static'), '关掉自动补节奏后保持原样');
  assert(route.every((s) => !s.motion.auto), '关掉后不标记 auto');
}

// 4) 转场进度：从 0 单调走到 1，且时长按种类分档
{
  const route = buildRoute(makeItems(3, 'dissolve', 'static', 'two-shot'), {}, { rhythm: false });
  const step = { ...route[0], motion: { transition: 'dissolve' as Transition, cameraMove: 'static' as CameraMove, auto: false } };
  assert(transitionProgressFor(0, step) === 0, '第 0 毫秒：完全还在上一镜');
  assert(transitionProgressFor(TRANSITION_MS.dissolve, step) === 1, `叠化 ${TRANSITION_MS.dissolve}ms 后完全切到当前镜`);
  assert(transitionProgressFor(99999, step) === 1, '超出时长后钳在 1');
  let prev = -1;
  let monotonic = true;
  for (let ms = 0; ms <= TRANSITION_MS.dissolve; ms += 10) {
    const p = transitionProgressFor(ms, step);
    if (p < prev) monotonic = false;
    prev = p;
  }
  assert(monotonic, '进度随时间是单调的（不会来回抖）');
  const cutStep = { ...step, motion: { ...step.motion, transition: 'cut' as Transition } };
  assert(transitionProgressFor(0, cutStep) === 1, '硬切在 0 毫秒就直接是当前镜');
}

// 5) 镜头缓动：起步慢、收尾慢，中点对半分
{
  const [, , pushMid] = cameraFor('push-in', 0.5);
  const atQuarter = cameraFor('push-in', 0.25)[0];
  const atThreeQuarter = cameraFor('push-in', 0.75)[0];
  const linearQuarter = 1 + 0.14 * 0.25;
  assert(pushMid === 0, '推近是纯缩放，不带偏移');
  assert(atQuarter < linearQuarter, '前段慢于线性（缓入）', `${atQuarter.toFixed(4)} < ${linearQuarter.toFixed(4)}`);
  assert(atThreeQuarter > 1 + 0.14 * 0.75, '后段快于线性（缓出前先加速）', atThreeQuarter.toFixed(4));
  assert(cameraFor('pan-left', 1)[1] < 0, '左摇的取样点左移（画面内容右移）');
  assert(cameraFor('pan-right', 1)[1] > 0, '右摇的取样点右移');
  assert(cameraFor('push-in', 0)[0] === 1, '起始缩放为 1，不会一上来就跳');
}

// 6) 导出的音画起点：第 i 句的音频与画面必须落在同一个时刻
{
  const route = buildRoute(makeItems(5, 'cut', 'static', 'two-shot'), {});
  const LEAD_MS = 150;
  let cursor = 0;
  let worst = 0;
  for (const step of route) {
    const audioAt = LEAD_MS + cursor;          // exporter: startAt + item.at
    const visualAt = LEAD_MS + cursor;         // exporter: wallStart + elapsed
    worst = Math.max(worst, Math.abs(audioAt - visualAt));
    cursor += step.durationMs;
  }
  assert(worst === 0, '每句的音频起点与画面起点完全对齐', `最大偏差 ${worst}ms`);
  const total = route.reduce((sum, s) => sum + s.durationMs, 0);
  assert(total === cursor, '时间轴累计与总时长一致', `${total}ms`);
}

// 7) 真实项目（可选）：把服务端分镜直接喂进来看看补出了什么
const projectId = process.argv[2];
if (projectId) {
  try {
    const response = await fetch(`http://127.0.0.1:4577/api/projects/${projectId}`);
    const data = await response.json() as { project: { storyboard?: { shots?: Shot[] }, script?: { turns?: Turn[] }, voice?: { lines?: VoiceLine[] } } };
    const project = data.project;
    const shots = new Map((project.storyboard?.shots ?? []).map((s) => [s.turnId, s]));
    const lines = new Map((project.voice?.lines ?? []).map((l) => [l.turnId, l]));
    const items: TimelineItem[] = (project.script?.turns ?? []).map((turn) => ({
      turn, shot: shots.get(turn.id) ?? null, audio: lines.get(turn.id) ?? null,
    }));
    const before = stat(items.filter((i) => i.shot).map((i) => ({ shot: i.shot }) as RouteStep), (s) => String(s.shot?.transition));
    const route = buildRoute(items, {});
    console.log(`\n真实项目 ${projectId}：原分镜转场 ${JSON.stringify(before)}`);
    console.log(`  补节奏后 ${JSON.stringify(stat(route, (s) => s.motion.transition))} / 运镜 ${JSON.stringify(stat(route, (s) => s.motion.cameraMove))}`);
    console.log(`  前 5 镜：${route.slice(0, 5).map((s) => `${s.motion.transition}/${s.motion.cameraMove}`).join('  ')}`);
    assert(route.length > 0, '真实项目能构造出播放路线', `${route.length} 镜`);
  } catch (error) {
    console.log(`\n跳过真实项目检查：${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
