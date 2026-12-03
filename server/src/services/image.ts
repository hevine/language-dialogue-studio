import { createHash } from 'node:crypto';
import { logger } from '../lib/logger';
import { AppError, ValidationError } from '../lib/errors';
import {
  type ConceptAlternative, type Project, type Shot, type ShotKeyframe, type Turn,
} from '../domain/types';
import { BACKGROUNDS, TIMES } from '../resources/catalog';
import { PRESET_CHARACTERS } from '../resources/characters';
import { modelById, styleById, checkModelBaseUrlPair, isPlanBaseUrl, AFP_TO_CNY, ARK_PLAN_SMALL_AFP } from '../resources/imageStyles';
import { getProject, imageGenRuntime, pruneProjectMedia, readKeyframe, saveProject, writeKeyframe } from './store';
import { beginRun, commitProjectRun, endRun } from './projectRun';

/** 单张图最长等 120s；超时按失败处理，不阻塞整批分镜 */
const IMAGE_TIMEOUT_MS = 120_000;
const CONCURRENCY = 3;

type Emit = (event: { type: 'delta'; text: string; channel?: 'reasoning' | 'content' }) => void;

interface Runtime {
  baseUrl: string;
  apiKey: string;
  model: string;
  size: string;
  style: string;
  watermark: boolean;
  maxShots: number;
  referenceSheet: boolean;
}

export function imageGenReady(): boolean {
  return Boolean(imageGenRuntime());
}

function bgLabel(id: string): string {
  return BACKGROUNDS.find((item) => item.id === id)?.label ?? id;
}

function timeLabel(id: string): string {
  return TIMES.find((item) => item.id === id)?.label ?? id;
}

const SHOT_LABEL: Record<string, string> = {
  wide: '全景，人物全身与环境都入画',
  'two-shot': '双人中景，两个人同框，能看清上半身与互动',
  'close-up': '近景特写，面部与表情占画面主体，背景虚化',
  'over-shoulder': '过肩镜头，前景是听者肩背剪影，焦点在说话人脸上',
};

const CAMERA_LABEL: Record<string, string> = {
  static: '固定机位，平视',
  'push-in': '缓慢推近，画面有轻微推进感',
  'pull-out': '缓慢拉远，留出环境',
  'pan-left': '镜头向左平移',
  'pan-right': '镜头向右平移',
};

const POSE_LABEL: Record<string, string> = {
  stand: '站立',
  sit: '坐着',
  lean: '靠着',
  wave: '抬手打招呼',
  point: '抬手指向',
  read: '低头看书',
};

const EXPRESSION_LABEL: Record<string, string> = {
  neutral: '平静',
  happy: '微笑、心情很好',
  sad: '有点难过',
  angry: '生气、皱眉',
  surprised: '惊讶、睁大眼睛',
  shy: '害羞、脸红',
  thinking: '若有所思',
};

/** 角色外观：优先用资产库预置模型的造型描述，没有就退回 traits */
function characterLook(project: Project, alt: ConceptAlternative, charId: string): string {
  const character = alt.characters.find((item) => item.id === charId);
  if (!character) return charId;
  const preset = character.model ? PRESET_CHARACTERS.find((item) => item.id === character.model) : undefined;
  const appearance = preset ? preset.style : character.traits;
  const species = preset?.species === 'cat' ? '猫' : preset?.species === 'dog' ? '狗' : '人';
  return `${character.name}（${species}，${appearance || '日常装扮'}）`;
}

function shotLooks(project: Project, alt: ConceptAlternative, shot: Shot): string {
  return shot.characters
    .map((item) => {
      const position = item.x < 0.4 ? '画面左侧' : item.x > 0.6 ? '画面右侧' : '画面中间';
      return `${characterLook(project, alt, item.id)}，位于${position}，${POSE_LABEL[item.pose] ?? item.pose}，表情${EXPRESSION_LABEL[item.expression] ?? item.expression}，面向${item.facing === 'left' ? '左' : item.facing === 'right' ? '右' : '镜头'}`;
    })
    .join('；');
}

/** 真正拼提示词的函数（保留独立导出，便于单镜重画与测试复用） */
export function buildShotPrompt(project: Project, alt: ConceptAlternative, shot: Shot, turn: Turn | undefined, styleId: string): string {
  const style = styleById(styleId);
  const speaker = turn ? characterLook(project, alt, turn.speaker) : '';
  return [
    `${style.prompt}。`,
    '16:9 横构图，单帧画面，像一帧电影分镜；不要出现任何文字、字幕、水印、对话框、分格边框。',
    `场景：${alt.setting}，${bgLabel(shot.background)}，${timeLabel(shot.timeOfDay)}。`,
    `镜头：${SHOT_LABEL[shot.shotType] ?? shot.shotType}；${CAMERA_LABEL[shot.cameraMove] ?? shot.cameraMove}。`,
    `人物：${shotLooks(project, alt, shot)}。`,
    speaker ? `这一句由${speaker}说话，口型自然微张，情绪${EXPRESSION_LABEL[turn?.emotion ?? 'neutral']}。` : '',
    turn?.action ? `动作提示：${turn.action}。` : '',
    shot.note ? `画面要点：${shot.note}。` : '',
    '人物服装、发型、年龄在所有镜头中保持一致，光线方向与场景色调统一。',
  ].filter(Boolean).join('\n');
}

function buildSheetPrompt(alt: ConceptAlternative, styleId: string): string {
  const style = styleById(styleId);
  const cast = alt.characters.map((character) => characterLookSimple(character)).join('；');
  return [
    `${style.sheet}。`,
    '画面中并排站立以下角色，全身正面，保持彼此比例一致，纯色背景，不要文字、水印。',
    `角色：${cast}。`,
    `场景基调：${alt.setting}，${alt.tone}。`,
  ].join('\n');
}

/** 设定图不依赖 project，单独写一份轻量外观描述 */
function characterLookSimple(character: ConceptAlternative['characters'][number]): string {
  const preset = character.model ? PRESET_CHARACTERS.find((item) => item.id === character.model) : undefined;
  const species = preset?.species === 'cat' ? '猫' : preset?.species === 'dog' ? '狗' : '人';
  return `${character.name}（${species}，${preset?.style ?? character.traits ?? '日常装扮'}）`;
}

/**
 * 角色设定图的缓存键：提示词（角色/画风/场景基调）或出图模型一变就换文件名。
 * 以前固定叫 cast.png，改角色模型后重跑仍拿旧图当参考，会长出一批长相全错的关键帧。
 */
export function castSheetName(alt: ConceptAlternative, styleId: string, model = ''): string {
  const prompt = buildSheetPrompt(alt, styleId);
  const hash = createHash('sha1').update(`${model}\n${prompt}`).digest('hex').slice(0, 16);
  return `cast-${hash}`;
}

interface ArkImageResponse {
  data?: Array<{ url?: string; b64_json?: string; size?: string }>;
  error?: { message?: string; code?: string };
}

/** 把方舟的错误码翻译成能直接照做的中文提示 */
function explainArkError(status: number, code: string | undefined, raw: string, model: string): string {
  const modelName = model.split('-').slice(0, 4).join('-');
  if (code === 'ModelNotOpen' || /has not activated the model/i.test(raw)) {
    return `模型 ${model} 还没在账号里开通（ModelNotOpen）。去方舟控制台「开通管理」勾选该模型，或改用已开通的模型。`;
  }
  if (code === 'SetLimitExceeded' || /Safe Experience Mode|usage limit|has been paused/i.test(raw)) {
    return `账号的「安全体验模式」用量已用完，${modelName} 服务被暂停（HTTP ${status}）。去控制台「开通管理」关闭安全体验模式或充值后即可继续。`;
  }
  if (status === 401 || status === 403 || /Authentication|invalid api key/i.test(raw)) {
    return 'API Key 无效，或这把 Key 与当前端点不匹配：Agent Plan 套餐必须用「专属 API Key」配 /api/plan/v3，按量计费 Key 配 /api/v3，两者不能混用。';
  }
  if (/AFP|fuel|quota|余额|insufficient/i.test(raw)) {
    return `套餐额度不足或已用尽（HTTP ${status}）：${raw.slice(0, 200)}。去方舟控制台查看 Agent Plan 剩余 AFP，或升级套餐/等下一个计费周期。`;
  }
  if (status === 429) {
    return `请求被判为超限（HTTP 429）：${raw.slice(0, 200)}`;
  }
  if (status === 404) {
    return `模型 ${model} 不存在或未开通（HTTP 404）：${raw.slice(0, 200)}`;
  }
  return raw.slice(0, 300) || `HTTP ${status}`;
}

async function callArk(runtime: Runtime, prompt: string, reference?: string): Promise<{ buffer: Buffer; size?: string }> {
  const mismatch = checkModelBaseUrlPair(runtime.model, runtime.baseUrl);
  if (mismatch) throw new ValidationError(mismatch);
  const plan = isPlanBaseUrl(runtime.baseUrl);
  const body: Record<string, unknown> = {
    model: runtime.model,
    prompt,
    size: runtime.size,
    // Agent Plan 端点按官方示例走 url 返回，拿到再自己下载；按量端点优先 b64，少一次外网往返
    response_format: plan ? 'url' : 'b64_json',
    watermark: runtime.watermark,
  };
  if (!plan && !runtime.model.startsWith('doubao-seedream-4-0')) body.output_format = 'png';
  if (reference) body.image = [reference];

  const response = await fetch(`${runtime.baseUrl}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  const text = await response.text();
  let payload: ArkImageResponse = {};
  try { payload = JSON.parse(text) as ArkImageResponse; } catch { /* 非 JSON 错误页 */ }
  if (!response.ok) {
    const raw = payload.error?.message ?? text.slice(0, 300) ?? `HTTP ${response.status}`;
    const arkCode = payload.error?.code;
    throw new AppError(`火山方舟出图失败：${explainArkError(response.status, arkCode, raw, runtime.model)}`, {
      code: arkCode ?? 'IMAGE_GEN_FAILED', status: 502, expose: true,
      details: { status: response.status, model: runtime.model, arkCode, raw: raw.slice(0, 400) },
    });
  }
  const item = payload.data?.[0];
  if (!item) throw new AppError('火山方舟没有返回图片', { code: 'IMAGE_GEN_EMPTY', status: 502, expose: true });
  if (item.b64_json) return { buffer: Buffer.from(item.b64_json, 'base64'), size: item.size };
  if (item.url) {
    const image = await fetch(item.url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!image.ok) throw new AppError('关键帧下载失败', { code: 'IMAGE_DOWNLOAD_FAILED', status: 502, expose: true });
    return { buffer: Buffer.from(await image.arrayBuffer()), size: item.size };
  }
  throw new AppError('火山方舟返回的图片为空', { code: 'IMAGE_GEN_EMPTY', status: 502, expose: true });
}

/** 参考图有额外约束，失败时自动退回纯文生图，不让整镜挂掉 */
async function generateImage(runtime: Runtime, prompt: string, reference?: string): Promise<{ buffer: Buffer; size?: string }> {
  if (reference) {
    try {
      return await callArk(runtime, prompt, reference);
    } catch (error) {
      logger.warn('reference image rejected, retry text-only', { message: String(error) });
    }
  }
  return callArk(runtime, prompt);
}

function dataUrl(buffer: Buffer): string {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

/** 角色设定图：同一套提示词/模型只生成一次，后续每镜作为参考图传入 */
async function ensureCastSheet(project: Project, alt: ConceptAlternative, runtime: Runtime, emit?: Emit): Promise<string | null> {
  if (!runtime.referenceSheet) return null;
  const name = castSheetName(alt, runtime.style, runtime.model);
  const cached = readKeyframe(project.id, name);
  if (cached) return dataUrl(cached);
  emit?.({ type: 'delta', text: '[关键帧] 先生成一张角色设定图，用来锁住人物长相…\n', channel: 'reasoning' });
  const { buffer } = await generateImage(runtime, buildSheetPrompt(alt, runtime.style));
  writeKeyframe(project.id, name, buffer);
  return dataUrl(buffer);
}

function parseSize(size?: string): { width?: number; height?: number } {
  if (!size) return {};
  const match = /^(\d+)x(\d+)$/.exec(size);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : {};
}

export interface KeyframeBatchResult {
  total: number;
  ok: number;
  failed: number;
  model: string;
  errors: string[];
}

/** 分镜关键帧整批生成：并发 3，失败不阻塞，逐张回传进度 */
export async function generateStoryboardKeyframes(
  project: Project,
  emit: Emit,
  expectedVersion = project.nodes.storyboard.version,
): Promise<KeyframeBatchResult | null> {
  const runtime = imageGenRuntime();
  const storyboard = project.storyboard;
  const concept = project.concept;
  if (!runtime || !storyboard || !concept) return null;
  const alt = concept.alternatives[concept.chosen ?? 0] ?? concept.alternatives[0];
  if (!alt) return null;

  const shots = storyboard.shots.slice(0, runtime.maxShots);
  const skipped = storyboard.shots.length - shots.length;
  const model = modelById(runtime.model);
  const refCount = runtime.referenceSheet ? 1 : 0;
  const costText = model.billing === 'plan'
    ? `预计 ${((shots.length + refCount) * model.afp).toLocaleString()} AFP（≈ ${(((shots.length + refCount) * model.afp) * AFP_TO_CNY).toFixed(2)} 元，占 9.9 套餐 ${((((shots.length + refCount) * model.afp) / ARK_PLAN_SMALL_AFP) * 100).toFixed(1)}%）`
    : `预计 ${((shots.length + refCount) * model.price).toFixed(2)} 元`;
  emit({
    type: 'delta',
    text: `[关键帧] ${model.label}，共 ${shots.length} 镜${skipped > 0 ? `（超出上限 ${skipped} 镜跳过）` : ''}，${costText}…\n`,
    channel: 'reasoning',
  });

  let reference: string | null = null;
  try {
    reference = await ensureCastSheet(project, alt, runtime, emit);
  } catch (error) {
    emit({ type: 'delta', text: `[关键帧] 角色设定图失败，改用纯文生图：${error instanceof Error ? error.message : String(error)}\n`, channel: 'reasoning' });
  }

  const turns = new Map((project.script?.turns ?? []).map((turn) => [turn.id, turn]));
  const results = new Map<string, ShotKeyframe>();
  const errors: string[] = [];
  let cursor = 0;
  let done = 0;

  const worker = async () => {
    while (cursor < shots.length) {
      const index = cursor;
      cursor += 1;
      const shot = shots[index];
      try {
        const prompt = buildShotPrompt(project, alt, shot, turns.get(shot.turnId), runtime.style);
        const { buffer, size } = await generateImage(runtime, prompt, reference ?? undefined);
        const url = writeKeyframe(project.id, shot.id, buffer);
        const keyframe: ShotKeyframe = {
          url, model: runtime.model, prompt, at: new Date().toISOString(), ...parseSize(size),
        };
        results.set(shot.id, keyframe);
        done += 1;
        emit({ type: 'delta', text: `[关键帧 ${done}/${shots.length}] ${shot.id} 完成\n`, channel: 'reasoning' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${shot.id}: ${message}`);
        done += 1;
        emit({ type: 'delta', text: `[关键帧 ${done}/${shots.length}] ${shot.id} 失败，保留 Canvas 兜底：${message}\n`, channel: 'reasoning' });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, shots.length) }, worker));

  storyboard.shots = storyboard.shots.map((shot) => {
    const keyframe = results.get(shot.id);
    return keyframe ? { ...shot, keyframe } : shot;
  });
  const ok = results.size;
  storyboard.keyframeNote = ok
    ? `${ok}/${shots.length} 张关键帧 · ${model.label}${errors.length ? ` · ${errors.length} 张失败` : ''}`
    // 失败原因可能很长（含方舟原文），只留第一条的主体给故事板抬头显示
    : `关键帧全部失败：${(errors[0] ?? '未知错误').replace(/^s\d+:\s*/, '').slice(0, 120)}`;
  // 出图很贵，先落盘再继续；避免进程中断导致整批重花一次钱
  if (commitProjectRun(project, 'storyboard', expectedVersion) !== 'ok') {
    emit({ type: 'delta', text: '\n[分镜在出图期间已被修改，这批关键帧没有写回项目]\n', channel: 'reasoning' });
  }
  emit({ type: 'delta', text: `[关键帧] ${storyboard.keyframeNote}\n`, channel: 'reasoning' });
  return { total: shots.length, ok, failed: errors.length, model: runtime.model, errors };
}

/** 单镜重画：不重新跑 LLM，只重出这一张图。期间分镜若被重跑，写回时按最新版本定位这一镜。 */
export async function regenerateShotKeyframe(projectInput: Project, shotId: string, styleOverride?: string): Promise<Project> {
  const runtime = imageGenRuntime();
  if (!runtime) throw new ValidationError('还没启用图像生成：请到设置里填火山方舟 API Key 并打开开关');
  const project = getProject(projectInput.id);
  const storyboard = project.storyboard;
  const concept = project.concept;
  if (!storyboard || !concept) throw new ValidationError('还没有分镜，先跑完分镜节点');
  const alt = concept.alternatives[concept.chosen ?? 0] ?? concept.alternatives[0];
  const shot = storyboard.shots.find((item) => item.id === shotId);
  if (!shot) throw new ValidationError('镜头不存在');

  beginRun(project.id, 'storyboard');
  try {
    const styleId = styleOverride ?? runtime.style;
    let reference: string | null = null;
    try {
      reference = await ensureCastSheet(project, alt, { ...runtime, style: styleId });
    } catch { /* 没有参考图也能出图 */ }

    const turn = project.script?.turns.find((item) => item.id === shot.turnId);
    const prompt = buildShotPrompt(project, alt, shot, turn, styleId);
    const { buffer, size } = await generateImage(runtime, prompt, reference ?? undefined);
    const keyframe: ShotKeyframe = {
      url: writeKeyframe(project.id, shot.id, buffer),
      model: runtime.model,
      prompt,
      at: new Date().toISOString(),
      ...parseSize(size),
    };
    // 只覆盖这一镜：期间用户若重跑了分镜，其他镜头与台词以磁盘最新版本为准
    const fresh = getProject(project.id);
    const freshBoard = fresh.storyboard;
    const target = freshBoard?.shots.find((item) => item.id === shotId && item.turnId === shot.turnId);
    if (!freshBoard || !target) throw new ValidationError('分镜已被修改，这次重画没有写回项目');
    target.keyframe = keyframe;
    freshBoard.keyframeNote = `${freshBoard.shots.filter((item) => item.keyframe).length}/${freshBoard.shots.length} 张关键帧 · 刚刚重画 ${shotId}`;
    const saved = saveProject(fresh);
    pruneProjectMedia(saved);
    return saved;
  } finally {
    endRun(project.id, 'storyboard');
  }
}

/** 设置页「测试出图」：不落到项目目录，直接把 base64 回给前端预览 */
export async function testImageGeneration(prompt: string, styleId?: string): Promise<{ dataUrl: string; model: string }> {
  const runtime = imageGenRuntime();
  if (!runtime) throw new ValidationError('先填写火山方舟 API Key 并打开开关，再测试');
  const style = styleById(styleId ?? runtime.style);
  const { buffer } = await callArk(runtime, `${style.prompt}。${prompt}\n不要出现任何文字、水印。`, undefined);
  return { dataUrl: dataUrl(buffer), model: runtime.model };
}
