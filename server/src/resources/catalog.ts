import type { Background, Language, TimeOfDay } from '../domain/types';

export interface LevelOption { id: string; label: string }
export interface VoiceOption {
  id: string;
  label: string;
  gender: 'female' | 'male' | 'child' | 'neutral';
  persona: string;
  tags: string[];
  /** edge-tts 参数：带符号百分比 / 赫兹，例如 '+0%' / '+12Hz'；豆包音色忽略这两项 */
  rate: string;
  pitch: string;
  /** 音色归属引擎，决定合成走本地 Edge 桥还是豆包 seed-tts-2.0 */
  provider?: 'edge' | 'doubao';
}

/** 与外语考证宝典一致的语种与等级口径（en / ja / ko） */
export const LANGUAGES: Array<{ id: Language; label: string; native: string }> = [
  { id: 'en', label: '英语', native: 'English' },
  { id: 'ja', label: '日语', native: '日本語' },
  { id: 'ko', label: '韩语', native: '한국어' },
];

export const LEVELS: Record<Language, LevelOption[]> = {
  en: [
    { id: 'cet4', label: '四级' }, { id: 'cet6', label: '六级' }, { id: 'toefl80', label: '托福 80' },
    { id: 'toefl100', label: '托福 100' }, { id: 'ielts6', label: '雅思 6.0' }, { id: 'ielts7', label: '雅思 7.0' },
  ],
  ja: [
    { id: 'n5', label: 'JLPT N5' }, { id: 'n4', label: 'JLPT N4' }, { id: 'n3', label: 'JLPT N3' },
    { id: 'n2', label: 'JLPT N2' }, { id: 'n1', label: 'JLPT N1' },
  ],
  ko: Array.from({ length: 6 }, (_, i) => ({ id: `topik${i + 1}`, label: `TOPIK ${i + 1} 级` })),
};

/**
 * 音色库：全部 ID 已用本机 edge-tts --list-voices 核对过。
 * 动物角色没有专门的语音，用童声/明亮女声配合 pitch 抬升来表现，见 characters.ts。
 */
export const VOICE_LIBRARY: Record<Language, VoiceOption[]> = {
  en: [
    { id: 'en-US-AvaNeural', label: 'Ava · 自然女声', gender: 'female', persona: '清亮自然，母语级美音', tags: ['推荐', '女声', '美音'], rate: '+0%', pitch: '+0Hz' },
    { id: 'en-US-AndrewNeural', label: 'Andrew · 温润男声', gender: 'male', persona: '沉稳从容，适合旁白', tags: ['男声', '美音'], rate: '+0%', pitch: '+0Hz' },
    { id: 'en-US-JennyNeural', label: 'Jenny · 明快女声', gender: 'female', persona: '亲切明快，适合情景对话', tags: ['女声', '对话'], rate: '+4%', pitch: '+8Hz' },
    { id: 'en-US-GuyNeural', label: 'Guy · 标准男声', gender: 'male', persona: '字正腔圆，考场播报风', tags: ['男声', '考试'], rate: '-4%', pitch: '+0Hz' },
    { id: 'en-US-AriaNeural', label: 'Aria · 柔和女声', gender: 'female', persona: '柔和流畅，精听友好', tags: ['女声', '精听'], rate: '-4%', pitch: '+0Hz' },
    { id: 'en-US-AnaNeural', label: 'Ana · 童声', gender: 'child', persona: '活泼童声，适合小动物角色', tags: ['童声', '动物'], rate: '+6%', pitch: '+18Hz' },
    { id: 'en-GB-SoniaNeural', label: 'Sonia · 英式女声', gender: 'female', persona: '标准英音，雅思友好', tags: ['女声', '英音'], rate: '-4%', pitch: '+0Hz' },
    { id: 'en-GB-RyanNeural', label: 'Ryan · 英式男声', gender: 'male', persona: '清晰英音，稳重自然', tags: ['男声', '英音'], rate: '+0%', pitch: '+0Hz' },
    // ── 豆包语音合成 2.0（seed-tts-2.0）：音色更接近真人配音，走 Agent Plan 专属 Key ──
    { id: 'en_female_allison_uranus_bigtts', label: 'Allison · 豆包美音女声', gender: 'female', persona: '视频配音级美音，情绪自然、句尾不飘', tags: ['推荐', '女声', '美音', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
    { id: 'en_male_alex_uranus_bigtts', label: 'Alex · 豆包美音男声', gender: 'male', persona: '年轻干净的美音男声，适合日常对话', tags: ['男声', '美音', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
    { id: 'en_male_bill-jones_uranus_bigtts', label: 'Bill · 豆包讲述男声', gender: 'male', persona: '叙事感强的成年男声，适合旁白与教师角色', tags: ['男声', '旁白', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
    { id: 'zh_female_vv_uranus_bigtts', label: 'Vivi · 豆包多语女声', gender: 'female', persona: '支持中/英/日/韩的多语种女声，口音自然', tags: ['多语种', '女声', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
  ],
  ja: [
    { id: 'ja-JP-NanamiNeural', label: '七海 · 标准女声', gender: 'female', persona: '清澈标准，JLPT 听解友好', tags: ['推荐', '女声', 'JLPT'], rate: '-4%', pitch: '+0Hz' },
    { id: 'ja-JP-KeitaNeural', label: '圭太 · 标准男声', gender: 'male', persona: '平稳清晰，适合新闻长文', tags: ['男声', 'JLPT'], rate: '-4%', pitch: '+0Hz' },
    { id: 'ja_male_yusuke_uranus_bigtts', label: 'Yusuke · 豆包日语男声', gender: 'male', persona: '日语母语级成年男声，语调起伏接近真人', tags: ['推荐', '男声', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
    { id: 'zh_female_vv_uranus_bigtts', label: 'Vivi · 豆包多语女声', gender: 'female', persona: '多语种女声，日语发音自然，适合会话', tags: ['多语种', '女声', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
  ],
  ko: [
    { id: 'ko-KR-SunHiNeural', label: '善熙 · 柔和女声', gender: 'female', persona: '柔和标准，TOPIK 听解友好', tags: ['推荐', '女声', 'TOPIK'], rate: '-4%', pitch: '+0Hz' },
    { id: 'ko-KR-InJoonNeural', label: '仁俊 · 干净男声', gender: 'male', persona: '干净沉稳，适合长难句', tags: ['男声', 'TOPIK'], rate: '-4%', pitch: '+0Hz' },
    { id: 'ko-KR-HyunsuMultilingualNeural', label: '玄洙 · 多语男声', gender: 'male', persona: '多语种自然声线，语调灵活', tags: ['男声', '多语'], rate: '+0%', pitch: '+6Hz' },
    // 豆包 2.0 的多语种音色覆盖韩语（自动语种识别），首次使用前建议先试听
    { id: 'zh_female_vv_uranus_bigtts', label: 'Vivi · 豆包多语女声', gender: 'female', persona: '多语种女声，韩语走自动语种识别，先用「试听」确认发音', tags: ['多语种', '女声', '豆包'], rate: '+0%', pitch: '+0Hz', provider: 'doubao' },
  ],
};

/** 兼容旧接口：节点下拉框等只认 id/label 的地方继续可用 */
export const VOICES: Record<Language, VoiceOption[]> = VOICE_LIBRARY;

export const VOICE_SAMPLES: Record<Language, string> = {
  en: 'Hello! Nice to meet you. Let us practice together.',
  ja: 'こんにちは、よろしくお願いします。一緒に練習しましょう。',
  ko: '안녕하세요, 만나서 반갑습니다. 같이 연습해요.',
};

/** 豆包音色的命名习惯：音量 2.0 的音色 id 一律以 _bigtts 结尾 */
export function isDoubaoSpeakerId(id: string): boolean {
  return /_bigtts$/i.test(id.trim());
}

/**
 * 不在目录里、但形态上就是豆包音色 id 的自定义音色。
 * 豆包控制台有几百个音色，不可能全部内置，所以允许直接填 id。
 */
function customDoubaoVoice(id: string): VoiceOption {
  return {
    id: id.trim(),
    label: `${id.trim()} · 自定义音色`,
    gender: 'female',
    persona: '自定义豆包音色 ID，发行与语气以「试听」结果为准',
    tags: ['自定义', '豆包'],
    rate: '+0%',
    pitch: '+0Hz',
    provider: 'doubao',
  };
}

export function findVoice(language: Language, id: string): VoiceOption | undefined {
  const hit = VOICE_LIBRARY[language]?.find((v) => v.id === id);
  if (hit) return hit;
  // 自定义豆包音色：任意语言的节点都能填，语种由项目语言决定
  if (isDoubaoSpeakerId(id)) return customDoubaoVoice(id);
  return undefined;
}

export function voiceProviderOf(id: string): 'edge' | 'doubao' {
  for (const list of Object.values(VOICE_LIBRARY)) {
    const found = list.find((voice) => voice.id === id);
    if (found) return found.provider ?? 'edge';
  }
  // 不在目录里的 id 按命名习惯判断：豆包音色以 _bigtts 结尾
  return isDoubaoSpeakerId(id) ? 'doubao' : 'edge';
}

/**
 * 按当前配音引擎挑音色：
 * 用户选中的音色若属于另一引擎（比如切到豆包后仍存着 Edge 的 id），
 * 自动换成同语言、同性别、同引擎的第一个，避免整批合成全失败。
 */
export function pickVoice(
  language: Language,
  preferredId: string,
  engine: 'edge' | 'doubao',
): { voice: VoiceOption; switched: boolean } | undefined {
  const list = VOICE_LIBRARY[language] ?? [];
  const preferred = list.find((voice) => voice.id === preferredId);
  if (preferred && (preferred.provider ?? 'edge') === engine) return { voice: preferred, switched: false };
  // 自定义豆包音色：尊重用户填的 id，不要被自动换掉
  if (engine === 'doubao' && isDoubaoSpeakerId(preferredId)) {
    return { voice: customDoubaoVoice(preferredId), switched: false };
  }
  const pool = list.filter((voice) => (voice.provider ?? 'edge') === engine);
  if (!pool.length) return undefined;
  const sameGender = preferred ? pool.find((voice) => voice.gender === preferred.gender) : undefined;
  return { voice: sameGender ?? pool[0], switched: Boolean(preferredId) };
}

export const BACKGROUNDS: Array<{ id: Background; label: string }> = [
  { id: 'classroom', label: '教室' }, { id: 'cafe', label: '咖啡馆' }, { id: 'street', label: '街道' },
  { id: 'park', label: '公园' }, { id: 'home', label: '家里' }, { id: 'office', label: '办公室' },
  { id: 'station', label: '车站' }, { id: 'beach', label: '海边' }, { id: 'library', label: '图书馆' },
];

export const TIMES: Array<{ id: TimeOfDay; label: string }> = [
  { id: 'morning', label: '清晨' }, { id: 'day', label: '白天' }, { id: 'evening', label: '黄昏' }, { id: 'night', label: '夜晚' },
];

export function languageLabel(language: Language): string {
  return LANGUAGES.find((item) => item.id === language)?.label ?? language;
}

export function levelLabel(language: Language, level: string): string {
  return LEVELS[language].find((item) => item.id === level)?.label ?? level;
}

/** 提示词里给模型看的「目标语言」与「难度」口径 */
export function promptContext(language: Language, level: string): string {
  const name = language === 'en' ? 'English' : language === 'ja' ? 'Japanese' : 'Korean';
  return `目标语言：${name}（${languageLabel(language)}），水平：${levelLabel(language, level)}（${level}）。`;
}
