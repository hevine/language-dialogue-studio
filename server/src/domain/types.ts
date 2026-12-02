/**
 * 全项目共享的领域类型。
 * 剧本是一条「主路径 + 若干分支片段」的有向图：Turn.choices 指向分支首句，
 * 分支走完由 nextTurnId 汇回主路径。播放器在分支点暂停，让观众选路。
 */
export type Language = 'en' | 'ja' | 'ko';
export type NodeKind = 'scene' | 'concept' | 'script' | 'storyboard' | 'voice' | 'video';
export type NodeStatus = 'idle' | 'running' | 'awaiting' | 'approved' | 'failed';
export type Emotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'shy' | 'thinking';
export type ShotType = 'wide' | 'two-shot' | 'close-up' | 'over-shoulder';
export type Background = 'classroom' | 'cafe' | 'street' | 'park' | 'home' | 'office' | 'station' | 'beach' | 'library';
export type TimeOfDay = 'morning' | 'day' | 'evening' | 'night';
export type CameraMove = 'static' | 'push-in' | 'pull-out' | 'pan-left' | 'pan-right';
export type Transition = 'cut' | 'dissolve' | 'wipe' | 'iris';

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
  needsFeedback?: boolean;
}

export interface DecisionRequest {
  prompt: string;
  options: DecisionOption[];
  note?: string;
}

export interface NodeState {
  kind: NodeKind;
  status: NodeStatus;
  version: number;
  updatedAt: string;
  reasoning?: string;
  error?: string;
  decision?: DecisionRequest | null;
  model?: string;
  usage?: { promptTokens: number; completionTokens: number };
}

export interface Character {
  id: string;
  name: string;
  nameNative?: string;
  role: string;
  traits: string;
  /** 资产库预置角色模型 id（人物 / 猫 / 狗），决定画布造型 */
  model?: string;
  voiceId?: string;
  gender?: 'female' | 'male' | 'neutral' | 'animal';
}

export interface ConceptAlternative {
  title: string;
  logline: string;
  setting: string;
  timeOfDay: TimeOfDay;
  characters: Character[];
  goal: string;
  conflict: string;
  tone: string;
  targetStructures: string[];
  vocabulary: string[];
}

export interface Concept {
  alternatives: ConceptAlternative[];
  chosen: number | null;
  /** 用户反馈：重跑时带上 */
  feedback?: string;
}

export interface Choice {
  id: string;
  label: string;
  labelZh: string;
  hint?: string;
  nextTurnId: string;
}

export interface Turn {
  id: string;
  speaker: string;
  text: string;
  translation: string;
  emotion: Emotion;
  action?: string;
  grammarPoint?: string;
  /** 观众分支点：有值时播放器暂停让玩家选 */
  choices?: Choice[];
  /** 下一句；缺省时按 turns 数组顺序 */
  nextTurnId?: string;
}

export interface Script {
  title: string;
  turns: Turn[];
  feedback?: string;
}

export interface ShotCharacter {
  id: string;
  x: number;
  pose: 'stand' | 'sit' | 'lean' | 'wave' | 'point' | 'read';
  expression: Emotion;
  facing: 'left' | 'right' | 'front';
}

/** 分镜关键帧：火山方舟 Seedream 出的单帧画面，落盘到本地媒体目录 */
export interface ShotKeyframe {
  url: string;
  model: string;
  prompt?: string;
  seed?: number;
  width?: number;
  height?: number;
  at: string;
}

export interface Shot {
  id: string;
  turnId: string;
  shotType: ShotType;
  background: Background;
  timeOfDay: TimeOfDay;
  characters: ShotCharacter[];
  cameraMove: CameraMove;
  transition: Transition;
  note?: string;
  keyframe?: ShotKeyframe;
}

export interface Storyboard {
  shots: Shot[];
  feedback?: string;
  /** 关键帧整批生成的状态摘要，供画布节点显示 */
  keyframeNote?: string;
}

export interface VoiceBoundary {
  text: string;
  offsetMs: number;
  durationMs: number;
}

/** 词级时间轴：时间是相对本句音频起点的毫秒，字幕逐词高亮用 */
export interface VoiceWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface VoiceLine {
  turnId: string;
  voiceId: string;
  url: string;
  /** 音频真实时长（mp3 帧解析），时间轴以它为准，不再用边界求和 */
  durationMs: number;
  boundaries: VoiceBoundary[];
  /** 词级时间轴；引擎没有原生时间戳时按文本切分估算 */
  words?: VoiceWord[];
  /** true 表示 words 是估算值（句级起点仍准确，只有句内高亮是近似） */
  estimatedWords?: boolean;
  /** 首个发声点相对音频起点的偏移，字幕高亮校准用 */
  speechStartMs?: number;
  provider?: 'edge' | 'doubao';
  speakerLabel?: string;
}

export interface VoiceArtifact {
  lines: VoiceLine[];
  assignments: Record<string, string>;
  totalMs: number;
  /** true 表示没配 TTS，浏览器用 SpeechSynthesis 兜底 */
  fallback: boolean;
  /** 实际使用的配音引擎，供前端提示 */
  engine?: TtsEngine;
  /** 豆包失败退回 Edge 时的原因摘要 */
  engineNote?: string;
}

export type TtsEngine = 'edge' | 'doubao';

/** 配音设置：Edge（免费本地桥）或豆包语音合成大模型 2.0（走 Agent Plan 专属 Key） */
export interface VoiceSettings {
  engine: TtsEngine;
  /** 豆包端点：Agent Plan 用 .../api/v3/plan/tts/unidirectional，按量用 .../api/v3/tts/unidirectional */
  baseUrl: string;
  apiKeyCipher: string | null;
  /**
   * 语音 Key 来源：own = 语音专用 Key（默认，各模型各用一把）；image = 临时复用分镜关键帧那把。
   * 老版本只有 reuseImageKey，没有这个字段，读出来一律按 own 处理（图像 Key 只给关键帧出图用）。
   */
  keySource: 'own' | 'image';
  /** 全局语速，豆包口径 [-50,100] */
  speed: number;
  /** 豆包失败自动退回 Edge，保证流程不中断 */
  fallbackEdge: boolean;
}

export interface VideoArtifact {
  resolution: '720p';
  fps: number;
  previewed: boolean;
  exported: boolean;
}

export interface SceneInput {
  prompt: string;
  level: string;
  localeNote?: string;
}

export interface Project {
  id: string;
  title: string;
  language: Language;
  scene: SceneInput;
  /** project=带场景的项目；canvas=从空白画布开始，场景由用户自己填 */
  kind?: 'project' | 'canvas';
  createdAt: string;
  updatedAt: string;
  nodes: Record<NodeKind, NodeState>;
  concept?: Concept;
  script?: Script;
  storyboard?: Storyboard;
  voice?: VoiceArtifact;
  video?: VideoArtifact;
}

/** 一条模型线路：Key 单独加密落盘；priority 越小越优先 */
/** 资源类型：inference 对话推理；recommend 推荐类（默认不参与对话路由）；other 其它工具类 */
export type QuotaKind = 'inference' | 'recommend' | 'other';
/** 资源池调度策略：expiry 先烧快到期的；quality 按你手排的优先级 */
export type PoolStrategy = 'expiry' | 'quality';

export interface LlmRoute {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyCipher: string | null;
  model: string;
  timeoutMs: number;
  jsonMode: boolean;
  priority: number;
  enabled: boolean;
  /**
   * 资源包额度（tokens）。null/undefined = 按量计费或免费档，不设上限。
   * 智谱控制台的多个资源包默认按到期先后扣减，所以这里一个包 = 一条线路。
   */
  quotaTokens?: number | null;
  /** 本系统累计消耗（按上游返回的 usage 记；拿不到 usage 时按字数估算） */
  quotaUsedTokens?: number;
  /** 到期日 YYYY-MM-DD；不填表示不过期 */
  expiresAt?: string | null;
  quotaKind?: QuotaKind;
  /** 推荐类资源是否允许对话调用（控制台确认可抵扣时才打开） */
  quotaUsable?: boolean;
  /** 备注，如「新人礼包 / 通用基础模型」 */
  note?: string;
  /** 累计调用次数与最后一次调用时间，用于估算消耗速度 */
  calls?: number;
  lastUsedAt?: string | null;
}

/** 分镜关键帧用图像模型（当前只接火山方舟 Ark 图片接口） */
export interface ImageGenSettings {
  enabled: boolean;
  baseUrl: string;
  apiKeyCipher: string | null;
  model: string;
  /** 1K / 1.5K / 2K，或显式宽x高 */
  size: string;
  /** 画风预设 id，见 resources/imageStyles.ts */
  style: string;
  watermark: boolean;
  /** 每个项目最多生成几张，防止误点烧钱 */
  maxShots: number;
  /** 是否先生成一张角色设定图，作为每镜的参考图（参考图输入免费或极低价，能明显稳住长相） */
  referenceSheet: boolean;
}

export interface Settings {
  llmRoutes: LlmRoute[];
  /** 资源池调度策略，缺省 expiry（先消耗快到期的额度） */
  poolStrategy?: PoolStrategy;
  /** 兼容旧版 settings.json 的单线路字段；读取时会迁移到 llmRoutes */
  llm?: { baseUrl: string; apiKeyCipher: string | null; model: string; timeoutMs: number; jsonMode: boolean };
  defaultVoices: Partial<Record<Language, string>>;
  edgeTtsPython: string;
  baodianApiBase: string;
  imageGen: ImageGenSettings;
  voice: VoiceSettings;
}

export type RunEvent =
  | { type: 'status'; status: NodeStatus }
  | { type: 'delta'; text: string; channel?: 'reasoning' | 'content' }
  | { type: 'artifact'; kind: NodeKind; data: unknown }
  | { type: 'decision'; decision: DecisionRequest }
  | { type: 'done'; node: NodeState }
  | { type: 'error'; message: string };

export const NODE_ORDER: NodeKind[] = ['scene', 'concept', 'script', 'storyboard', 'voice', 'video'];
export const GENERATIVE_NODES: NodeKind[] = ['concept', 'script', 'storyboard', 'voice'];

export const NODE_LABEL: Record<NodeKind, string> = {
  scene: '场景输入',
  concept: '创意推演',
  script: '对话脚本',
  storyboard: '分镜',
  voice: '配音',
  video: '视频',
};
