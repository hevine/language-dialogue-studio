import type { CameraMove, Shot, Transition } from './types';

/**
 * 镜头节奏规则：服务端生成分镜、播放器兜底、导出三处共用同一套判断。
 *
 * 现实情况是分镜模型经常忽略「要有变化」的要求，实测整片 15 镜全是 cut + static。
 * 所以除了提示词里写清规则，还要有一层确定性的兜底，否则导出的片子就是硬切幻灯片。
 */

const TRANSITION_CYCLE: Transition[] = ['dissolve', 'dissolve', 'wipe', 'dissolve', 'cut'];

/**
 * 某个取值是否占了多数（默认 60%），用来判断「整片是不是单调」。
 * 取 60% 而不是压倒性多数：实测分镜 10 镜里 6 镜固定机位时，观感已经很僵了。
 */
export function isMonotone<T extends string>(values: T[], value: T, threshold = 0.6): boolean {
  if (!values.length) return false;
  return values.filter((item) => item === value).length >= values.length * threshold;
}

/** 换背景 → 叠化；换时段 → 圆形收放；同场景内轮换叠化/擦除/硬切 */
export function rhythmTransition(index: number, current: Shot | null, previous: Shot | null): Transition {
  if (index === 0) return 'dissolve';
  if (previous && current && previous.background !== current.background) return 'dissolve';
  if (previous && current && previous.timeOfDay !== current.timeOfDay) return 'iris';
  return TRANSITION_CYCLE[(index - 1) % TRANSITION_CYCLE.length];
}

/** 按镜型与说话人位置挑运镜：说话人在哪一侧就往哪一侧轻摇，两位角色交替时画面自然有来回 */
export function rhythmCamera(index: number, shotType: string, speakerX: number): CameraMove {
  if (shotType === 'wide') return 'pull-out';
  if (shotType === 'close-up') return 'push-in';
  // 过肩镜一左一右换着来，剪辑上正好是正反打
  if (shotType === 'over-shoulder') return index % 2 ? 'pan-right' : 'pan-left';
  // 每七八个镜头留一个静止机位当「呼吸点」：全是运动也会累
  if (index % 7 === 4) return 'static';
  if (index % 5 === 3) return 'push-in';
  if (speakerX < 0.46) return 'pan-left';
  if (speakerX > 0.54) return 'pan-right';
  return index % 2 ? 'push-in' : 'pull-out';
}
