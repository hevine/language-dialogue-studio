import { z } from 'zod';
import { ValidationError } from '../lib/errors';
import { isMonotone, rhythmCamera, rhythmTransition } from './rhythm';
import type { Concept, Project, Script, Shot, Storyboard, VoiceArtifact } from './types';

const emotion = z.enum(['neutral', 'happy', 'sad', 'angry', 'surprised', 'shy', 'thinking']);
const timeOfDay = z.enum(['morning', 'day', 'evening', 'night']);

// zod 默认 strip 未声明字段：这些 schema 同时用于「手工编辑 JSON 后整份写回」，
// 少声明一个字段，用户保存一次就会把它从 project.json 里删掉。
const character = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  nameNative: z.string().optional(),
  role: z.string(),
  traits: z.string(),
  voiceId: z.string().optional(),
  /** 资产库预置角色模型 id（人物 / 猫 / 狗），编辑概念时必须原样保留 */
  model: z.string().optional(),
  gender: z.enum(['female', 'male', 'neutral', 'animal']).optional(),
});
const conceptSchema = z.object({
  alternatives: z.array(z.object({
    title: z.string().min(1), logline: z.string(), setting: z.string(), timeOfDay,
    characters: z.array(character).min(2).max(3), goal: z.string(), conflict: z.string(), tone: z.string(),
    targetStructures: z.array(z.string()), vocabulary: z.array(z.string()),
  })).min(2).max(3),
  chosen: z.number().int().nullable().optional(),
  feedback: z.string().optional(),
});
const choiceSchema = z.object({
  id: z.string().min(1), label: z.string().min(1), labelZh: z.string().min(1),
  hint: z.string().optional(), nextTurnId: z.string().min(1),
});
const turnSchema = z.object({
  id: z.string().min(1), speaker: z.string().min(1), text: z.string().min(1),
  translation: z.string(), emotion, action: z.string().optional(), grammarPoint: z.string().optional(),
  choices: z.array(choiceSchema).min(2).max(3).optional(), nextTurnId: z.string().optional(),
});
const scriptSchema = z.object({
  title: z.string(), turns: z.array(turnSchema).min(4).max(30), feedback: z.string().optional(),
});
const storyboardSchema = z.object({
  shots: z.array(z.object({
    id: z.string().min(1), turnId: z.string().min(1),
    shotType: z.enum(['wide', 'two-shot', 'close-up', 'over-shoulder']),
    background: z.enum(['classroom', 'cafe', 'street', 'park', 'home', 'office', 'station', 'beach', 'library']),
    timeOfDay,
    characters: z.array(z.object({
      id: z.string().min(1), x: z.number(), pose: z.enum(['stand', 'sit', 'lean', 'wave', 'point', 'read']),
      expression: emotion, facing: z.enum(['left', 'right', 'front']),
    })),
    cameraMove: z.enum(['static', 'push-in', 'pull-out', 'pan-left', 'pan-right']),
    transition: z.enum(['cut', 'dissolve', 'wipe', 'iris']), note: z.string().optional(),
    // 关键帧是花钱出的图，编辑分镜时不能因为 schema 没声明就整批丢掉
    keyframe: z.object({
      url: z.string(), model: z.string(), prompt: z.string().optional(),
      seed: z.number().optional(), width: z.number().optional(), height: z.number().optional(),
      at: z.string(),
    }).optional(),
  })).min(4),
  feedback: z.string().optional(),
  keyframeNote: z.string().optional(),
});
const voiceSchema = z.object({
  lines: z.array(z.object({
    turnId: z.string(), voiceId: z.string(), url: z.string(),
    durationMs: z.number().nonnegative(),
    boundaries: z.array(z.object({ text: z.string(), offsetMs: z.number(), durationMs: z.number() })),
    // 词级时间轴与引擎信息不参与编辑，但必须原样保留，否则保存后字幕会退回整句常显
    words: z.array(z.object({ text: z.string(), startMs: z.number(), endMs: z.number() })).optional(),
    estimatedWords: z.boolean().optional(),
    speechStartMs: z.number().optional(),
    provider: z.enum(['edge', 'doubao']).optional(),
    speakerLabel: z.string().optional(),
  })),
  assignments: z.record(z.string()),
  totalMs: z.number().nonnegative(),
  fallback: z.boolean(),
  engine: z.enum(['edge', 'doubao']).optional(),
  engineNote: z.string().optional(),
});

/**
 * 分支图基本健全性：id 唯一、choice 指向存在的 turn、无环、分支点数量受控。
 * allowNoBranch=true 时不强制分支点（真实模型偶尔完全不写 choices，交给上层补全）。
 */
export function validateScriptGraph(script: Script, allowNoBranch = false): string | null {
  const ids = new Set(script.turns.map((t) => t.id));
  if (ids.size !== script.turns.length) return '台词 id 有重复';
  const branches = script.turns.filter((t) => t.choices?.length);
  if (!allowNoBranch && branches.length < 1) return '需要 1–2 个观众分支点';
  if (branches.length > 2) return '最多 2 个观众分支点';
  for (const turn of script.turns) {
    if (turn.nextTurnId && !ids.has(turn.nextTurnId)) return `${turn.id} 的 nextTurnId 指向不存在的台词`;
    for (const choice of turn.choices ?? []) {
      if (!ids.has(choice.nextTurnId)) return `选项 ${choice.id} 指向不存在的台词`;
    }
  }
  const nextOf = (t: Script['turns'][number]): string[] => {
    const next = t.nextTurnId ?? script.turns[script.turns.indexOf(t) + 1]?.id;
    return [...(t.choices ?? []).map((c) => c.nextTurnId), ...(next ? [next] : [])];
  };
  const state = new Map<string, 0 | 1 | 2>();
  const dfs = (id: string): boolean => {
    if (state.get(id) === 1) return false;
    if (state.get(id) === 2) return true;
    state.set(id, 1);
    const turn = script.turns.find((t) => t.id === id);
    if (!turn) return false;
    for (const next of nextOf(turn)) if (!dfs(next)) return false;
    state.set(id, 2);
    return true;
  };
  for (const turn of script.turns) if (!dfs(turn.id)) return '分支存在环';
  const reachable = new Set<string>();
  const queue = [script.turns[0].id];
  while (queue.length) {
    const id = queue.shift()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    const turn = script.turns.find((t) => t.id === id);
    if (turn) queue.push(...nextOf(turn));
  }
  if (reachable.size < script.turns.length) return '有台词无法从起点到达';
  return null;
}

/**
 * 真实模型兼容层：模型常漏掉 id/turnId/characters[].id 等结构性字段
 * （提示词里说了但输出时省略），这里按已知的项目上下文补齐，避免整条链路因
 * 一个缺字段失败。mock 输出本来完整，走这里也不会被改变。
 */
export function normalizeArtifact(
  kind: 'concept' | 'script' | 'storyboard' | 'voice',
  raw: unknown,
  ctx?: { turns?: Array<{ id: string; speaker: string; emotion?: string }>; characters?: Array<{ id: string }> },
): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const data = raw as Record<string, unknown>;
  const emotionOk = new Set(['neutral', 'happy', 'sad', 'angry', 'surprised', 'shy', 'thinking']);
  const emo = (v: unknown): string => (typeof v === 'string' && emotionOk.has(v) ? v : 'neutral');

  if (kind === 'storyboard') {
    let shots = Array.isArray(data.shots) ? data.shots : [];
    const turns = ctx?.turns ?? [];
    const cast = ctx?.characters ?? [];
    // 模型常多生成镜头（尤其有分支时），多余的没有对应台词，直接裁剪到台词数
    if (turns.length && shots.length > turns.length) shots = shots.slice(0, turns.length);
    // 反过来少镜头时要补齐，否则末尾台词没有画面
    if (turns.length && shots.length < turns.length && shots.length > 0) {
      const filled = [...shots];
      let i = filled.length;
      while (i < turns.length) {
        const base = { ...(filled[i % filled.length] as Record<string, unknown>) };
        // 清掉 id/turnId，下面会按顺序重新分配，避免重复 id
        delete base.id;
        delete base.turnId;
        filled.push(base);
        i += 1;
      }
      shots = filled;
    }
    data.shots = shots.map((item, i) => {
      const shot = { ...(item as Record<string, unknown>) };
      if (!shot.id) shot.id = `s${i + 1}`;
      if (!shot.turnId && turns[i]) shot.turnId = turns[i].id;
      // turnId 指向不存在的台词时按序兜底
      if (!turns.some((t) => t.id === shot.turnId) && turns[i]) shot.turnId = turns[i].id;
      const shotEmotion = turns.find((t) => t.id === shot.turnId)?.emotion;
      const chars = Array.isArray(shot.characters) ? shot.characters : [];
      let mapped = chars.map((c, j) => {
        const ch = { ...(c as Record<string, unknown>) };
        if (!ch.id) ch.id = cast[j]?.id ?? (j === 0 ? turns.find((t) => t.id === shot.turnId)?.speaker : undefined) ?? `c${j + 1}`;
        if (!ch.expression || !emotionOk.has(String(ch.expression))) ch.expression = shotEmotion ? emo(shotEmotion) : 'neutral';
        if (typeof ch.x !== 'number' || !Number.isFinite(ch.x)) ch.x = chars.length > 1 ? (j === 0 ? 0.32 : 0.68) : 0.5;
        if (!['stand', 'sit', 'lean', 'wave', 'point', 'read'].includes(String(ch.pose))) ch.pose = 'stand';
        if (!['left', 'right', 'front'].includes(String(ch.facing))) ch.facing = 'front';
        return ch;
      });
      // 两个角色站在同一个 x 上会叠成一个人（真实分镜里出现过），按左右分开
      const xs = mapped.map((c) => Number(c.x));
      if (mapped.length >= 2 && Math.max(...xs) - Math.min(...xs) < 0.05) {
        mapped = mapped.map((c, j) => ({ ...c, x: 0.5 + (j % 2 === 0 ? -0.17 : 0.17) }));
      }
      shot.characters = mapped;
      if (!['wide', 'two-shot', 'close-up', 'over-shoulder'].includes(String(shot.shotType))) shot.shotType = 'two-shot';
      if (!['classroom', 'cafe', 'street', 'park', 'home', 'office', 'station', 'beach', 'library'].includes(String(shot.background))) shot.background = 'cafe';
      if (!['morning', 'day', 'evening', 'night'].includes(String(shot.timeOfDay))) shot.timeOfDay = 'day';
      if (!['static', 'push-in', 'pull-out', 'pan-left', 'pan-right'].includes(String(shot.cameraMove))) shot.cameraMove = 'static';
      // 模型常给出 fade/crossfade 这类不在枚举里的写法；默认成硬切会让整片变成翻页幻灯片，
      // 所以退到叠化（客户端还有一层「整片都单调就补节奏」的兜底）
      if (!['cut', 'dissolve', 'wipe', 'iris'].includes(String(shot.transition))) shot.transition = 'dissolve';
      return shot;
    });

    // 分镜模型经常无视「转场/运镜要有变化」这条要求（实测整片 15 镜全是 cut + static），
    // 所以在落库前按同一套节奏规则补一遍：数据本身变正常，故事板、编辑器、导出看到的一致
    const shotsOut = data.shots as Record<string, unknown>[];
    if (shotsOut.length >= 2) {
      if (isMonotone(shotsOut.map((s) => String(s.transition)), 'cut')) {
        shotsOut.forEach((shot, i) => {
          shot.transition = rhythmTransition(i, shot as unknown as Shot, (shotsOut[i - 1] ?? null) as unknown as Shot | null);
        });
      }
      if (isMonotone(shotsOut.map((s) => String(s.cameraMove)), 'static')) {
        shotsOut.forEach((shot, i) => {
          const speaker = turns.find((t) => t.id === shot.turnId)?.speaker;
          const chars = Array.isArray(shot.characters) ? shot.characters as { id?: string; x?: number }[] : [];
          const speakerX = Number(chars.find((c) => c.id === speaker)?.x ?? 0.5);
          shot.cameraMove = rhythmCamera(i, String(shot.shotType), speakerX);
        });
      }
    }
  }
  if (kind === 'concept') {
    const alts = Array.isArray(data.alternatives) ? data.alternatives : [];
    data.alternatives = alts.map((item) => {
      const alt = { ...(item as Record<string, unknown>) };
      const chars = Array.isArray(alt.characters) ? alt.characters : [];
      if (typeof alt.logline !== 'string') alt.logline = String(alt.summary ?? alt.description ?? '');
      if (typeof alt.setting !== 'string') alt.setting = '';
      if (!['morning', 'day', 'evening', 'night'].includes(String(alt.timeOfDay))) alt.timeOfDay = 'day';
      if (typeof alt.goal !== 'string') alt.goal = '';
      if (typeof alt.conflict !== 'string') alt.conflict = '';
      if (typeof alt.tone !== 'string') alt.tone = '';
      if (!Array.isArray(alt.targetStructures)) alt.targetStructures = [];
      if (!Array.isArray(alt.vocabulary)) alt.vocabulary = [];
      alt.characters = chars.map((c, j) => {
        const ch = { ...(c as Record<string, unknown>) };
        if (!ch.id) ch.id = `c${j + 1}`;
        if (typeof ch.name !== 'string') ch.name = '';
        if (typeof ch.role !== 'string') ch.role = '';
        if (typeof ch.traits !== 'string') ch.traits = '';
        return ch;
      });
      return alt;
    });
  }
  if (kind === 'script') {
    const turns = Array.isArray(data.turns) ? data.turns : [];
    // 模型常重复用同一个 id（尤其分支附近），这里统一去重，否则整条剧本会被判不合格
    const taken = new Set<string>();
    const uniqueId = (raw: string, index: number): string => {
      let id = raw.trim();
      if (!id) id = `t${index + 1}`;
      if (!taken.has(id)) { taken.add(id); return id; }
      let n = 2;
      while (taken.has(`${id}-${n}`)) n += 1;
      const next = `${id}-${n}`;
      taken.add(next);
      return next;
    };
    data.turns = turns.map((t, i) => {
      const turn = { ...(t as Record<string, unknown>) };
      turn.id = uniqueId(String(turn.id ?? ''), i);
      if (!turn.speaker) turn.speaker = 'c1';
      if (!turn.text) turn.text = '';
      if (typeof turn.translation !== 'string') turn.translation = '';
      if (!turn.emotion) turn.emotion = 'neutral';
      const choices = Array.isArray(turn.choices) ? turn.choices : undefined;
      if (choices) turn.choices = choices.map((c) => {
        const choice = { ...(c as Record<string, unknown>) };
        if (!choice.id) choice.id = `opt${Math.random().toString(36).slice(2, 7)}`;
        if (!choice.labelZh) choice.labelZh = String(choice.label ?? choice.hint ?? '选项');
        if (!choice.hint) choice.hint = '';
        return choice;
      });
      return turn;
    });
    // 断链的 nextTurnId / 选项会让分支图校验失败，这里直接摘掉无效跳转
    const normalized = data.turns as Array<Record<string, unknown>>;
    const ids = new Set(normalized.map((turn) => String(turn.id)));
    data.turns = normalized.map((turn) => {
      const item = { ...turn };
      if (item.nextTurnId && !ids.has(String(item.nextTurnId))) delete item.nextTurnId;
      if (Array.isArray(item.choices)) {
        const kept = (item.choices as unknown[]).filter((c) => ids.has(String((c as Record<string, unknown>).nextTurnId)));
        if (kept.length) item.choices = kept; else delete item.choices;
      }
      return item;
    });
  }
  return data;
}

export function parseArtifact(kind: 'concept' | 'script' | 'storyboard' | 'voice', raw: unknown): Concept | Script | Storyboard | VoiceArtifact {
  const schema = { concept: conceptSchema, script: scriptSchema, storyboard: storyboardSchema, voice: voiceSchema }[kind];
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new ValidationError(`模型产物结构不完整：${first.path.join('.') || '?'} ${first.message}`);
  }
  if (kind === 'script') {
    const problem = validateScriptGraph(result.data as Script, true);
    if (problem) throw new ValidationError(`剧本分支图不合格：${problem}`);
  }
  return result.data as Concept | Script | Storyboard | VoiceArtifact;
}

/**
 * 真实模型没写分支时的兜底：把末段某句改造成二选一分支，指向同一汇合句。
 * 保证「互动视频」的观看端分支一定有内容，同时不破坏原有的合法分支。
 */
export function ensureBranch(script: Script, language: 'en' | 'ja' | 'ko' = 'ja'): Script {
  if (script.turns.some((t) => t.choices?.length)) return script;
  const turns = [...script.turns];
  if (turns.length < 3) return script;
  // 选倒数第三句作分支点；其后一句为汇合句；分支选项指向汇合句
  const branchIndex = Math.max(1, turns.length - 3);
  const join = turns[branchIndex + 1];
  const point = turns[branchIndex];
  if (!join) return script;
  const labels: Record<string, [string, string, string, string]> = {
    ja: ['続ける', '詳しく聞く', '继续追问', '进一步了解'],
    en: ['Go on', 'Ask for details', '继续追问', '进一步了解'],
    ko: ['계속하기', '자세히 묻기', '继续追问', '进一步了解'],
  };
  const [a, b, aZh, bZh] = labels[language] ?? labels.ja;
  const choices = [
    { id: 'a', label: a, labelZh: aZh, hint: '按原计划继续', nextTurnId: join.id },
    { id: 'b', label: b, labelZh: bZh, hint: '换个方向深入了解', nextTurnId: join.id },
  ];
  // 两个选项指向同一汇合句属于合法合流，不构成环
  turns[branchIndex] = { ...point, choices };
  return { ...script, turns };
}

export function parseProject(raw: string): Project {
  return JSON.parse(raw) as Project;
}
