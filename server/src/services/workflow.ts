import { ValidationError } from '../lib/errors';
import { logger } from '../lib/logger';
import { BACKGROUNDS, VOICES, isDoubaoSpeakerId, languageLabel, levelLabel, pickVoice, promptContext } from '../resources/catalog';
import { findPreset } from '../resources/characters';
import { fetchResourceHints, promptHints } from './baodian';
import { chatJson, resolveLlmRoutes } from './llm';
import { generateStoryboardKeyframes, imageGenReady } from './image';
import { getProject, getSettings, pruneProjectMedia, saveProject, voiceRuntime } from './store';
import { beginRun, commitProjectRun, endRun } from './projectRun';
import { rateForEmotion, synthesizeLine } from './tts';
import { estimateWords } from './voiceWords';
import { ensureBranch, normalizeArtifact, parseArtifact } from '../domain/validate';
import { NODE_LABEL, type Character, type Concept, type Language, type NodeKind, type Project, type RunEvent, type Script, type Shot, type Storyboard, type Turn, type VoiceArtifact } from '../domain/types';

const SYSTEM = '你是一位外语教学情景视频的编剧。只输出一个合法 JSON 对象，不要 Markdown 围栏，不要任何解释性文字。字符串中的换行请用 \\n 转义。';

/** 按目标语言强化 system 指令：真实模型常把 target language 忽略成英语，必须显式锁死 */
function systemFor(project: Project): string {
  return `${SYSTEM}\n语言硬性要求：每句台词的 text 字段必须且只能用${languageLabel(project.language)}书写，禁止用英语或其他语言；translation 字段必须且只能用简体中文。每个 turn 都必须包含 id、speaker、text、translation、emotion 五个字段。分镜镜头的 characters[] 每项必须包含 id 字段。\n场景贴合硬性要求：必须严格使用用户场景描述里给出的地点、人物关系与目标事件，禁止替换成别的地点或主题（例如用户写便利店问路，就不能改写成赏樱、图书馆或餐厅）。`;
}

const choicesDecision = (prompt: string, note?: string) => ({
  prompt,
  note,
  options: [
    { id: 'approve', label: '采用这一版', description: '锁定产物，解锁下游节点' },
    { id: 'regenerate', label: '带反馈重跑', description: '把你的意见交给模型重新推理', needsFeedback: true },
  ],
});

function conceptPrompt(project: Project, hints: string): { system: string; user: string } {
  return {
    system: systemFor(project),
    user: [
      `${promptContext(project.language, project.scene.level)}`,
      `用户想要的情景：${project.scene.prompt}`,
      hints,
      '请给出 3 个差异明显的创意方向。硬性要求：',
      '1. 三个方向都必须发生在用户给定的地点与情境里，禁止更换地点或主题（用户写便利店问路，三个方向就都得在便利店/问路这件事上）。',
      '2. 差异体现在冲突角度、人物关系与叙事侧重上（例如：赶时间的上班族 / 第一次来的游客 / 会一点中文的店员）。',
      '3. 每个方向：',
      '{ title, logline(中文一句话), setting(中文场景名，必须与用户地点一致), timeOfDay(morning|day|evening|night),',
      ' characters: [{id:"c1"|"c2"|"c3", name:目标语言姓名, nameNative:中文译名, role:中文身份, traits:中文性格}],',
      ' goal:中文目标, conflict:中文矛盾, tone:中文基调, targetStructures:[本级别句型], vocabulary:[本级别词汇] }。',
      '人物必须 2–3 个，id 固定为 c1、c2、c3；只输出 JSON：{"alternatives":[...]}。',
    ].filter(Boolean).join('\n'),
  };
}

export function scriptPrompt(project: Project, concept: Concept): { system: string; user: string } {
  const alt = concept.alternatives[concept.chosen ?? 0];
  const cast = alt.characters.map((c: Character) => `${c.id}=${c.name}（${c.role}，${c.traits}）`).join('；');
  return {
    system: systemFor(project),
    user: [
      `${promptContext(project.language, project.scene.level)}`,
      `选定创意：${alt.title} —— ${alt.logline}；场景：${alt.setting}；基调：${alt.tone}；矛盾：${alt.conflict}`,
      `人物：${cast}`,
      `目标句型：${alt.targetStructures.join('、') || '无'}；目标词汇：${alt.vocabulary.join('、') || '无'}`,
      `用户原始需求：${project.scene.prompt}`,
      '写一段带观众分支的外语对话短剧。硬性要求：',
      '1. turns 共 10–16 句，id 依次 t1,t2,…；speaker 必须是人物 id；text 只写目标语言，translation 写中文。',
      '2. 单句要短：英语不超过 18 词，日语不超过 30 字，韩语不超过 30 字，适合 3–6 秒配音。',
      '3. 恰好设 1–2 个观众分支点：在该 turn 上加 choices:[{id:"a"|"b",label:目标语言选项,labelZh:中文,hint:中文提示,nextTurnId:"分支首句id"}]，每个分支点 2 个选项。',
      '4. 每个分支写 2–3 句，id 用 b1a/b1b/b2a/b2b 等；分支末句的 nextTurnId 指回主路径的汇合句（分支点之后的一句）。',
      '5. 分支点自己的 nextTurnId 也指向汇合句；最后一句不写 nextTurnId。禁止成环，所有句子都要能从 t1 走到。',
      '6. emotion 取 neutral|happy|sad|angry|surprised|shy|thinking；action 写中文动作提示；grammarPoint 写本句用的句型。',
      '7. 分支选项必须带来不同走向（例如答应/拒绝、追问/误会），不要只是换个说法。',
      '只输出 JSON：{"title":"中文标题","turns":[...]}。',
    ].join('\n'),
  };
}

function storyboardPrompt(project: Project, script: Script, concept: Concept): { system: string; user: string } {
  const alt = concept.alternatives[concept.chosen ?? 0];
  const cast = alt.characters.map((c: Character) => `${c.id}(${c.name})`).join('、');
  const lines = script.turns.map((t: Turn) => `${t.id} ${t.speaker}: ${t.text} [${t.emotion}]`).join('\n');
  const backgrounds = BACKGROUNDS.map((b) => `${b.id}=${b.label}`).join('、');
  return {
    system: systemFor(project),
    user: [
      `${promptContext(project.language, project.scene.level)}`,
      `场景：${alt.setting}，时间：${alt.timeOfDay}。人物：${cast}。`,
      `台词（含分支）：\n${lines}`,
      `可用背景：${backgrounds}`,
      '为每一句台词生成一个镜头，要求：',
      '1. shots 数量与 turns 完全一致，shots[i].turnId 对应一句台词，id 用 s1,s2,…；不要遗漏分支台词。',
      '2. shotType 取 wide|two-shot|close-up|over-shoulder；说话人必须在 characters 里，expression 与该句 emotion 一致。',
      '3. characters[].x 取 0.25–0.75（两人在 0.32/0.68，近景独自 0.5）；pose 取 stand|sit|lean|wave|point|read；facing 取 left|right|front。',
      '4. background 选最贴合台词内容的背景；timeOfDay 与创意一致；cameraMove 取 static|push-in|pull-out|pan-left|pan-right；transition 取 cut|dissolve|wipe|iris。',
      '4.0 镜头必须有变化：同一背景连续 3 句以上要轮换 shotType（two-shot → over-shoulder → close-up），不要整段都用 two-shot；整段运镜也不要全是 static。',
      '4.1 运镜怎么选：开场/切换地点用 pull-out，情绪上升或强调用 push-in，两人对话按说话人方位用 pan-left/pan-right，纯固定机位只在需要「静止感」时用（不超过 1/4 镜头）。',
      '4.2 转场怎么选：换背景或跳时间用 dissolve；同场景内换机位用 cut 或 wipe（cut 不超过 1/3 镜头）；段落收尾用 iris。整段不允许全部 cut。',
      '4.3 背景映射：便利店/街边/路口/店门口/问路等户外生活场景一律用 street；地铁、车站、站台用 station；咖啡馆/餐厅用 cafe；教室用 classroom。',
      '5. note 用中文写这一镜的画面要点，不超过 30 字。',
      '只输出 JSON：{"shots":[...]}。',
    ].join('\n'),
  };
}

/**
 * 目标语言粗检：防止模型用中文写台词。不合格让模型重写一次。
 * 日语必须出现假名（或々），不能拿汉字区间当判据——中文同样落在这个区间里。
 */
export function hasTargetLanguage(text: string, language: Language): boolean {
  if (language === 'ja') return /[\u3040-\u30ff\u3005]/.test(text);
  if (language === 'ko') return /[\uac00-\ud7af]/.test(text);
  return /[A-Za-z]{2,}/.test(text);
}

export function languageOk(script: Script, language: Language): boolean {
  const good = script.turns.filter((t) => hasTargetLanguage(t.text, language)).length;
  return good >= script.turns.length * 0.8;
}

async function llmArtifact(
  project: Project,
  kind: 'concept' | 'script' | 'storyboard',
  prompt: { system: string; user: string },
  emit: (e: RunEvent) => void,
): Promise<{ artifact: unknown; model: string }> {
  const configs = await resolveLlmRoutes();
  let last: Error | null = null;
  for (let i = 0; i < configs.length; i += 1) {
    const config = configs[i];
    if (i > 0) emit({ type: 'delta', text: `\n[切换到线路 ${i + 1}：${config.name} · ${config.model}]\n`, channel: 'reasoning' });
    try {
      emit({ type: 'delta', text: `[${config.name} · ${config.model}] 开始推演「${kind}」…\n`, channel: 'reasoning' });
      let raw = await chatJson(config, prompt.system, prompt.user, emit);
      const normalizeCtx = kind === 'storyboard'
        ? {
            turns: project.script?.turns ?? [],
            characters: (project.concept?.alternatives[project.concept.chosen ?? 0] ?? project.concept?.alternatives[0])?.characters ?? [],
          }
        : undefined;
      let artifact = parseArtifact(kind, normalizeArtifact(kind, raw, normalizeCtx));
      if (kind === 'script') {
        let script = artifact as Script;
        if (!languageOk(script, project.language)) {
          emit({ type: 'delta', text: '\n[台词语种不对，要求模型重写…]\n', channel: 'reasoning' });
          raw = await chatJson(config, prompt.system, `${prompt.user}\n\n严重错误：上一版台词没有用${languageLabel(project.language)}写！每句 text 必须是${languageLabel(project.language)}，translation 必须是中文，并为每个 turn 补上 translation 字段。还要在倒数第二句加 choices 两个选项。`, emit);
          script = parseArtifact('script', normalizeArtifact('script', raw, { turns: project.script?.turns ?? [] })) as Script;
        }
        if (script.turns.some((t) => !hasTargetLanguage(t.text, project.language))) {
          throw new ValidationError('仍有台词不是目标语言，请重跑脚本节点');
        }
        // 真实模型常漏写分支点，用代码补一个合法二选一，保证互动链路不断
        if (!script.turns.some((t) => t.choices?.length)) {
          emit({ type: 'delta', text: '\n[模型未生成分支点，自动补一个二选一…]\n', channel: 'reasoning' });
          script = ensureBranch(script, project.language);
        }
        artifact = script;
      }
      return { artifact, model: `${config.name} · ${config.model}` };
    } catch (error) {
      last = error instanceof Error ? error : new Error(String(error));
      emit({ type: 'delta', text: `\n[线路失败：${last.message.slice(0, 160)}]\n`, channel: 'reasoning' });
    }
  }
  throw last ?? new ValidationError('所有模型线路都不可用');
}

/** 角色基础语速（如猫狗偏快）与情绪语速叠加，结果限制在 -40%~+40% */
function combineRate(base: string | undefined, emotionRate: string): string {
  const parse = (value?: string) => {
    const match = /^([+-]?\d+)%$/.exec(value?.trim() ?? '');
    return match ? Number(match[1]) : 0;
  };
  const total = Math.max(-40, Math.min(40, parse(base) + parse(emotionRate)));
  return `${total >= 0 ? '+' : ''}${total}%`;
}

function estimatedDuration(text: string, language: Language): number {
  if (language === 'en') return Math.max(1200, Math.min(7000, (text.trim().split(/\s+/).length / 2.4) * 1000));
  return Math.max(1000, Math.min(7000, (text.replace(/\s/g, '').length / 5.2) * 1000));
}

async function buildVoice(project: Project, emit: (e: RunEvent) => void, override?: Record<string, string>): Promise<VoiceArtifact> {
  const script = project.script!;
  const concept = project.concept!;
  const alt = concept.alternatives[concept.chosen ?? 0];
  const voices = VOICES[project.language];
  const defaults = getSettings().defaultVoices[project.language];
  const runtime = voiceRuntime();
  const engine: 'edge' | 'doubao' = runtime?.engine ?? 'edge';
  // 豆包没配 Key（或引擎是 Edge）时一律退回本地 Edge，保证流程能跑完
  const activeEngine: 'edge' | 'doubao' = engine === 'doubao' && runtime ? 'doubao' : 'edge';
  const assignments: Record<string, string> = {};
  let switched = 0;
  // 同引擎里按性别挑一个还没被别的角色占用的音色，避免三个角色一个声音
  const usedVoices = new Set<string>();
  const enginePool = voices.filter((voice) => (voice.provider ?? 'edge') === activeEngine);
  const pickUnique = (gender?: (typeof alt.characters)[number]['gender']) => {
    const sameGender = enginePool.find((voice) => voice.gender === gender && !usedVoices.has(voice.id));
    const anyFree = enginePool.find((voice) => !usedVoices.has(voice.id));
    return (sameGender ?? anyFree ?? enginePool[0])?.id ?? '';
  };
  alt.characters.forEach((c) => {
    // 优先级：角色模型的推荐音色 > 角色自带的 voiceId > 设置里的默认音色（仅单角色时）> 同性别未占用音色
    const preset = findPreset(c.model);
    const preferred = preset?.voices[project.language] ?? c.voiceId
      ?? (alt.characters.length === 1 ? defaults : undefined)
      ?? pickUnique(c.gender);
    const picked = pickVoice(project.language, preferred, activeEngine);
    if (picked?.switched) switched += 1;
    assignments[c.id] = picked?.voice.id ?? preferred;
    usedVoices.add(assignments[c.id]);
  });
  if (override) {
    for (const [id, voice] of Object.entries(override)) {
      // 目录外的豆包音色 ID 也要能进来，否则配音节点里填的自定义音色会被悄悄丢掉
      if (!voices.some((v) => v.id === voice) && !isDoubaoSpeakerId(voice)) continue;
      const picked = pickVoice(project.language, voice, activeEngine);
      if (picked?.switched) switched += 1;
      assignments[id] = picked?.voice.id ?? voice;
    }
  }

  const engineNote = activeEngine === 'doubao'
    ? `豆包 TTS 2.0（${runtime?.baseUrl.includes('/plan/') ? 'Agent Plan' : '按量计费'}），${script.turns.length} 句`
    : undefined;
  emit({
    type: 'delta',
    text: `准备 ${script.turns.length} 句台词配音${switched ? `（${switched} 个角色已按当前引擎换成同性别音色）` : ''}…\n`,
    channel: 'reasoning',
  });

  const lines: VoiceArtifact['lines'] = [];
  let fallback = false;
  let edgeDowngraded = 0;
  const fallbackAssignments: Record<string, string> = {};
  let runEngine = activeEngine;
  const done = new Set<string>();

  /** 单句合成（含豆包失败→Edge 同句兜底） */
  const synthTurn = async (turn: Script['turns'][number]) => {
    const character = alt.characters.find((c) => c.id === turn.speaker);
    const preset = findPreset(character?.model);
    const voiceId = assignments[turn.speaker] ?? voices[0].id;
    const voiceOption = voices.find((v) => v.id === voiceId);
    const pitch = preset?.pitch[project.language] ?? voiceOption?.pitch ?? '+0Hz';
    const rate = combineRate(preset?.rate[project.language] ?? voiceOption?.rate, rateForEmotion(turn.emotion));
    try {
      const result = await synthesizeLine(project.id, turn.id, {
        text: turn.text, voiceId, language: project.language,
        edgeRate: rate, edgePitch: pitch, speed: runtime?.speed ?? 0, emotion: turn.emotion,
      });
      return { voiceId, result, downgraded: '' };
    } catch (error) {
      // 豆包失败：先回退 Edge 同句重合成（用户至少能拿到能听的东西），再不行才交给浏览器语音
      if (runEngine === 'doubao' && (runtime?.fallbackEdge ?? true)) {
        const edgePick = pickVoice(project.language, voiceId, 'edge');
        if (edgePick) {
          edgeDowngraded += 1;
          // 记下真实用的 Edge 音色，避免界面上显示豆包音色却听到 Edge 声音
          fallbackAssignments[turn.speaker] = edgePick.voice.id;
          const result = await synthesizeLine(project.id, turn.id, {
            text: turn.text, voiceId: edgePick.voice.id, language: project.language,
            edgeRate: combineRate(edgePick.voice.rate, rateForEmotion(turn.emotion)), edgePitch: edgePick.voice.pitch,
          });
          return { voiceId: edgePick.voice.id, result, downgraded: String(error instanceof Error ? error.message : error) };
        }
      }
      throw error;
    }
  };

  // 首句探活：豆包不通（Key/抵扣/音色权限）时整批直接走 Edge，不必让每句都失败一遍。
  // 注意这里刻意不走 synthTurn 的兜底分支，否则兜底成功会掩盖「豆包根本不通」这件事。
  if (runEngine === 'doubao' && script.turns.length) {
    const first = script.turns[0];
    const firstVoiceId = assignments[first.speaker] ?? voices[0].id;
    const firstOption = voices.find((v) => v.id === firstVoiceId);
    const firstPreset = findPreset(alt.characters.find((c) => c.id === first.speaker)?.model);
    try {
      const result = await synthesizeLine(project.id, first.id, {
        text: first.text, voiceId: firstVoiceId, language: project.language,
        edgeRate: combineRate(firstPreset?.rate[project.language] ?? firstOption?.rate, rateForEmotion(first.emotion)),
        edgePitch: firstPreset?.pitch[project.language] ?? firstOption?.pitch ?? '+0Hz',
        speed: runtime?.speed ?? 0, emotion: first.emotion,
      });
      lines.push({
        turnId: first.id, voiceId: firstVoiceId, url: result.url, durationMs: result.durationMs,
        boundaries: result.boundaries, words: result.words, estimatedWords: result.estimatedWords,
        speechStartMs: result.speechStartMs, provider: result.provider,
      });
      done.add(first.id);
      emit({ type: 'delta', text: `配音引擎：豆包语音合成 2.0（${runtime?.baseUrl.includes('/plan/') ? 'Agent Plan' : '按量计费'}）\n`, channel: 'reasoning' });
    } catch (error) {
      runEngine = 'edge';
      emit({
        type: 'delta',
        text: `豆包不可用，本次整批改用 Edge TTS：${String(error instanceof Error ? error.message : error).slice(0, 180)}\n`,
        channel: 'reasoning',
      });
      // 音色也跟着换回 Edge 同性别音色，避免界面上显示豆包音色却听到 Edge 声音
      for (const [characterId, voiceId] of Object.entries(assignments)) {
        const picked = pickVoice(project.language, voiceId, 'edge');
        if (picked) assignments[characterId] = picked.voice.id;
      }
    }
  }

  const pending = script.turns.filter((turn) => !done.has(turn.id));
  // 并发 3 条：豆包有并发限制，本机 Python 子进程也不宜打满
  const factors = 3;
  for (let i = 0; i < pending.length; i += factors) {
    const batch = pending.slice(i, i + factors);
    const results = await Promise.allSettled(batch.map((turn) => synthTurn(turn)));
    results.forEach((result, index) => {
      const turn = batch[index];
      if (result.status === 'fulfilled') {
        const value = result.value;
        lines.push({
          turnId: turn.id,
          voiceId: value.voiceId,
          url: value.result.url,
          durationMs: value.result.durationMs,
          boundaries: value.result.boundaries,
          words: value.result.words,
          estimatedWords: value.result.estimatedWords,
          speechStartMs: value.result.speechStartMs,
          provider: value.result.provider,
        });
        if (value.downgraded) {
          emit({ type: 'delta', text: `\n[第 ${script.turns.indexOf(turn) + 1} 句豆包合成失败，已用 Edge 兜底：${value.downgraded.slice(0, 160)}]\n`, channel: 'reasoning' });
        }
      } else {
        fallback = true;
        emit({ type: 'delta', text: `\n[第 ${script.turns.indexOf(turn) + 1} 句合成失败，改用浏览器语音：${String(result.reason).slice(0, 160)}]\n`, channel: 'reasoning' });
        lines.push({
          turnId: turn.id,
          voiceId: assignments[turn.speaker] ?? voices[0].id,
          url: '',
          durationMs: estimatedDuration(turn.text, project.language),
          boundaries: [],
          // 浏览器语音没有音频文件，字幕只能按文本估算
          words: estimateWords(turn.text, project.language, estimatedDuration(turn.text, project.language), 0),
          estimatedWords: true,
        });
      }
    });
    emit({ type: 'delta', text: `·`, channel: 'content' });
  }
  lines.sort((a, b) => script.turns.findIndex((t) => t.id === a.turnId) - script.turns.findIndex((t) => t.id === b.turnId));
  const totalMs = lines.reduce((sum, line) => sum + line.durationMs + 260, 0);
  if (fallback) emit({ type: 'delta', text: '\n部分台词没合成成功，已切换为浏览器语音兜底（导出无声音）。\n', channel: 'reasoning' });
  if (edgeDowngraded) emit({ type: 'delta', text: `\n${edgeDowngraded} 句由 Edge 兜底完成，音色与其余句子不完全一致。\n`, channel: 'reasoning' });
  const worded = lines.filter((line) => line.words?.length && !line.estimatedWords).length;
  // 这里必须说清「为什么是估算」，否则用户会以为是失败了
  const reason = runEngine === 'doubao' && project.language !== 'en'
    ? '豆包日语/韩语的词级时间戳粒度是音节，且常丢掉尾部时间戳，不合格的句子改用按字均分'
    : '接口没有返回可用的词级时间戳';
  const timing = worded === lines.length
    ? `时间轴：${lines.length} 句全部带原生词级时间戳，字幕逐词高亮与音频严格对齐。\n`
    : worded === 0
      ? `时间轴：${lines.length} 句都按文本均分到音频上（${reason}）。每句起止取自音频真实时长，逐句累积不会漂移。\n`
      : `时间轴：${worded} 句用原生词级时间戳，另外 ${lines.length - worded} 句按文本均分到音频上（${reason}）。每句起止取自音频真实时长，逐句累积不会漂移。\n`;
  emit({ type: 'delta', text: timing, channel: 'reasoning' });
  return {
    lines, assignments: { ...assignments, ...fallbackAssignments }, totalMs, fallback,
    // runEngine 反映「实际出声的引擎」：探活失败时整批是 Edge，不能说成豆包
    engine: runEngine,
    engineNote: [
      runEngine === activeEngine ? engineNote : '豆包没配语音 Key，本次降级用 Edge TTS（去「设置 → 配音引擎」填语音专用 Key）',
      edgeDowngraded ? `${edgeDowngraded} 句 Edge 兜底` : '',
    ].filter(Boolean).join(' · ') || undefined,
  };
}

/** 执行一个生成节点；通过 emit 把每一步实时推给画布。 */
export async function executeNode(
  projectId: string,
  kind: NodeKind,
  feedback: string | undefined,
  emit: (e: RunEvent) => void,
  assignments?: Record<string, string>,
): Promise<void> {
  const project = getProject(projectId);
  const node = project.nodes[kind];
  const baseVersion = node.version;
  beginRun(projectId, kind);
  node.status = 'running';
  node.reasoning = '';
  node.error = undefined;
  delete node.decision;
  emit({ type: 'status', status: 'running' });
  try {
    saveProject(project);
  } catch (error) {
    endRun(projectId, kind);
    throw error;
  }
  try {
    if (kind === 'concept') {
      const hints = promptHints(await fetchResourceHints(project.language, project.scene.level));
      const result = await llmArtifact(project, 'concept', conceptPrompt(project, hints), emit);
      node.model = result.model;
      const concept = result.artifact as Concept;
      if (feedback) concept.feedback = feedback;
      project.concept = concept;
      emit({ type: 'artifact', kind, data: concept });
      node.decision = {
        prompt: '选一个创意方向',
        note: feedback ? `已参考你的反馈：${feedback}` : '点开节点可查看每个方向的角色、场景与冲突',
        options: [
          ...concept.alternatives.map((alt, index) => ({ id: `alt:${index}`, label: `方案 ${'ABC'[index]} · ${alt.title}`, description: alt.logline })),
          { id: 'regenerate', label: '都不满意，换一批', needsFeedback: true },
        ],
      };
    } else if (kind === 'script') {
      if (!project.concept) throw new ValidationError('请先完成创意推演节点');
      const result = await llmArtifact(project, 'script', scriptPrompt(project, project.concept), emit);
      node.model = result.model;
      const script = result.artifact as Script;
      if (feedback) script.feedback = feedback;
      project.script = script;
      emit({ type: 'artifact', kind, data: script });
      node.decision = choicesDecision('检查台词与分支走向', `${script.turns.length} 句台词，${script.turns.filter((t) => t.choices).length} 个分支点`);
    } else if (kind === 'storyboard') {
      if (!project.script || !project.concept) throw new ValidationError('请先完成脚本节点');
      const result = await llmArtifact(project, 'storyboard', storyboardPrompt(project, project.script, project.concept), emit);
      node.model = result.model;
      const storyboard = result.artifact as Storyboard;
      project.storyboard = storyboard;
      emit({ type: 'artifact', kind, data: storyboard });
      // 配了火山方舟图片模型就顺手出关键帧；失败只影响关键帧，不影响分镜本身
      if (imageGenReady()) {
        try {
          await generateStoryboardKeyframes(project, emit, baseVersion);
          emit({ type: 'artifact', kind, data: project.storyboard });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.warn('keyframes failed', { projectId, message });
          storyboard.keyframeNote = `关键帧生成失败：${message}`;
          emit({ type: 'delta', text: `[关键帧] 失败，已保留 Canvas 分镜：${message}\n`, channel: 'reasoning' });
        }
      }
      node.decision = choicesDecision(
        '检查镜头与场景',
        `${storyboard.shots.length} 个镜头，覆盖了全部台词${storyboard.keyframeNote ? `；${storyboard.keyframeNote}` : '；关键帧未开启（设置里可接火山方舟）'}`,
      );
    } else if (kind === 'voice') {
      if (!project.script || !project.concept) throw new ValidationError('请先完成脚本与分镜节点');
      const voice = await buildVoice(project, emit, assignments);
      project.voice = voice;
      emit({ type: 'artifact', kind, data: voice });
      node.decision = choicesDecision(
        '试听配音并确认',
        voice.fallback
          ? '浏览器语音兜底模式，导出时会用系统语音'
          : `${voice.engine === 'doubao' ? '豆包 TTS 2.0' : 'Edge TTS'} 已生成 ${voice.lines.length} 条音频${voice.engineNote ? ` · ${voice.engineNote}` : ''}`,
      );
    } else {
      throw new ValidationError('该节点不需要服务端推理');
    }
    node.status = 'awaiting';
    node.version += 1;
    node.updatedAt = new Date().toISOString();
    const committed = commitProjectRun(project, kind, baseVersion);
    if (committed !== 'ok') {
      emit({
        type: 'delta',
        text: `\n[生成期间项目已被修改，本次「${NODE_LABEL[kind]}」结果已丢弃，避免旧快照覆盖新改动]\n`,
        channel: 'reasoning',
      });
      return;
    }
    emit({ type: 'decision', decision: node.decision! });
    emit({ type: 'done', node });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('node run failed', { projectId, kind, message });
    node.status = 'failed';
    node.error = message;
    node.updatedAt = new Date().toISOString();
    if (commitProjectRun(project, kind, baseVersion) !== 'ok') {
      emit({ type: 'delta', text: '\n[生成期间项目已被修改，本次失败状态也没有写回]\n', channel: 'reasoning' });
      return;
    }
    emit({ type: 'error', message });
  } finally {
    endRun(projectId, kind);
  }
}

function resetDownstream(project: Project, kind: NodeKind): void {
  const order: NodeKind[] = ['concept', 'script', 'storyboard', 'voice', 'video'];
  const from = order.indexOf(kind) + 1;
  for (const next of order.slice(from)) {
    project.nodes[next].status = 'idle';
    project.nodes[next].version += 1;
    project.nodes[next].reasoning = '';
    project.nodes[next].decision = null;
    project.nodes[next].error = undefined;
  }
  if (kind === 'concept') { delete project.script; delete project.storyboard; delete project.voice; delete project.video; }
  if (kind === 'script') { delete project.storyboard; delete project.voice; delete project.video; }
  if (kind === 'storyboard') { delete project.voice; delete project.video; }
  // voice/video 决策只作废自己的下游，绝不能删除刚审批通过的产物本身
  if (kind === 'video') delete project.video;
}

/** 手工编辑产物时取当前版本，作为 patch 缺省字段的兜底（前端发全量，API 调用方可能只发改动项） */
function currentArtifact(project: Project, kind: 'concept' | 'script' | 'storyboard' | 'voice'): unknown {
  if (kind === 'concept') return project.concept;
  if (kind === 'script') return project.script;
  if (kind === 'storyboard') return project.storyboard;
  return project.voice;
}

function mergePatch(base: unknown, patch: unknown): unknown {
  if (!base || typeof base !== 'object' || Array.isArray(base)) return patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  return { ...(base as Record<string, unknown>), ...(patch as Record<string, unknown>) };
}

/** 用户在节点上做决策：采用某方案 / 编辑后采用 / 换一批由前端另调 run */
export function decideNode(
  projectId: string,
  kind: NodeKind,
  input: { optionId: string; patch?: unknown; feedback?: string },
): Project {
  const project = getProject(projectId);
  const node = project.nodes[kind];
  if (node.status !== 'awaiting') throw new ValidationError('该节点当前不在等待决策状态');
  if (input.optionId === 'regenerate') return project;
  if (input.patch !== undefined) {
    const editable = kind === 'concept' || kind === 'script' || kind === 'storyboard' || kind === 'voice';
    const patch = editable ? mergePatch(currentArtifact(project, kind), input.patch) : input.patch;
    const artifact = parseArtifact(kind as 'concept' | 'script' | 'storyboard' | 'voice', patch);
    if (kind === 'concept') project.concept = artifact as Concept;
    if (kind === 'script') project.script = artifact as Script;
    if (kind === 'storyboard') project.storyboard = artifact as Storyboard;
    if (kind === 'voice') project.voice = artifact as VoiceArtifact;
  }
  if (kind === 'concept' && input.optionId.startsWith('alt:')) {
    const index = Number(input.optionId.slice(4));
    if (!project.concept?.alternatives[index]) throw new ValidationError('方案不存在');
    project.concept.chosen = index;
  }
  node.status = 'approved';
  node.decision = null;
  node.version += 1;
  node.updatedAt = new Date().toISOString();
  resetDownstream(project, kind);
  const saved = saveProject(project);
  pruneProjectMedia(saved);
  return saved;
}

/** 把资产库的预置角色模型套到项目角色上，并重置下游配音 */
export function applyPresetCharacter(projectId: string, presetId: string, slot: number): Project {
  const project = getProject(projectId);
  if (!project.concept) throw new ValidationError('请先完成创意推演节点，再应用角色模型');
  const preset = findPreset(presetId);
  if (!preset) throw new ValidationError('角色模型不存在');
  if (!Number.isInteger(slot) || slot < 0 || slot > 2) throw new ValidationError('角色位置只能是第 1–3 个角色');
  const alt = project.concept.alternatives[project.concept.chosen ?? 0] ?? project.concept.alternatives[0];
  if (!alt) throw new ValidationError('还没有选定创意方向');
  let target = alt.characters[slot];
  if (!target) {
    target = { id: `c${slot + 1}`, name: preset.name, role: preset.species === 'human' ? '对话角色' : '动物角色', traits: preset.style };
    alt.characters.push(target);
  }
  target.model = preset.id;
  target.nameNative = preset.name;
  target.gender = preset.gender;
  target.voiceId = preset.voices[project.language];
  target.traits = preset.style;
  project.nodes.voice.status = 'idle';
  project.nodes.voice.version += 1;
  project.nodes.voice.decision = null;
  project.nodes.video.status = 'idle';
  project.nodes.video.version += 1;
  delete project.voice;
  delete project.video;
  const saved = saveProject(project);
  pruneProjectMedia(saved);
  return saved;
}

/** 视频节点由浏览器完成预览/导出后调用，标记整条链路结束 */
export function completeVideo(projectId: string, exported: boolean): Project {
  const project = getProject(projectId);
  project.nodes.video.status = 'approved';
  project.nodes.video.version += 1;
  project.video = { resolution: '720p', fps: 30, previewed: true, exported };
  return saveProject(project);
}

/** 分镜预览的接口数据：把台词、镜头、配音按 turnId 对齐 */
export function timelineFor(project: Project): Array<{
  turn: Turn; shot: Shot | null; audio: VoiceArtifact['lines'][number] | null;
}> {
  const shots = new Map((project.storyboard?.shots ?? []).map((s) => [s.turnId, s]));
  const audio = new Map((project.voice?.lines ?? []).map((l) => [l.turnId, l]));
  return (project.script?.turns ?? []).map((turn) => ({
    turn,
    shot: shots.get(turn.id) ?? null,
    audio: audio.get(turn.id) ?? null,
  }));
}
