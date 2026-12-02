import type { Language } from '../domain/types';

export interface PresetCharacter {
  id: string;
  name: string;
  species: 'human' | 'cat' | 'dog';
  gender: 'female' | 'male' | 'neutral' | 'animal';
  style: string;
  tags: string[];
  /** Canvas 2D 造型参数 */
  hair: string;
  hairStyle: 'short' | 'long' | 'bun' | 'spiky' | 'curly' | 'none';
  outfit: string;
  skin: string;
  accent: string;
  /** 各语种推荐音色；edge-tts 没有动物声，用童声/明亮女声加音高来拟人 */
  voices: Partial<Record<Language, string>>;
  pitch: Record<Language, string>;
  rate: Record<Language, string>;
}

const human = (
  input: Omit<PresetCharacter, 'species' | 'pitch' | 'rate' | 'gender'> & Partial<Pick<PresetCharacter, 'pitch' | 'rate'>> & { gender: PresetCharacter['gender'] },
): PresetCharacter => ({
  species: 'human',
  pitch: { en: '+0Hz', ja: '+0Hz', ko: '+0Hz' },
  rate: { en: '+0%', ja: '-4%', ko: '-4%' },
  ...input,
});

const animal = (
  input: Omit<PresetCharacter, 'species' | 'pitch' | 'rate' | 'gender'> & Partial<Pick<PresetCharacter, 'pitch' | 'rate'>>,
): PresetCharacter => ({
  species: input.id.includes('cat') ? 'cat' : 'dog',
  gender: 'animal',
  // 拟人化：童声/明亮女声 + 抬升音高，语速稍快，听感更接近小动物
  pitch: { en: '+28Hz', ja: '+24Hz', ko: '+26Hz' },
  rate: { en: '+8%', ja: '+6%', ko: '+8%' },
  ...input,
});

/** 资产库预置角色模型：点击即可套用到项目角色，并同步推荐音色 */
export const PRESET_CHARACTERS: PresetCharacter[] = [
  human({
    id: 'human-young-f', name: '晴 · 青年女性', gender: 'female', style: '清爽短发，适合学生与旅行对话',
    tags: ['人物', '女', '学生'], hair: '#3A2C2A', hairStyle: 'short', outfit: '#5E86A8', skin: '#F2D3B8', accent: '#E8A0A8',
    voices: { en: 'en-US-JennyNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
  }),
  human({
    id: 'human-young-m', name: '朗 · 青年男性', gender: 'male', style: '利落短发，适合日常情景对话',
    tags: ['人物', '男', '学生'], hair: '#2E3038', hairStyle: 'spiky', outfit: '#4F6E8D', skin: '#E8C4A6', accent: '#8FB8D8',
    voices: { en: 'en-US-AndrewNeural', ja: 'ja-JP-KeitaNeural', ko: 'ko-KR-InJoonNeural' },
  }),
  human({
    id: 'human-long-f', name: '樱 · 长发女性', gender: 'female', style: '温柔长发，适合咖啡馆与校园场景',
    tags: ['人物', '女', '温柔'], hair: '#4A3B32', hairStyle: 'long', outfit: '#C8797D', skin: '#F5D9C2', accent: '#F2C6C9',
    voices: { en: 'en-US-AriaNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
    pitch: { en: '+4Hz', ja: '+0Hz', ko: '+0Hz' },
  }),
  human({
    id: 'human-casual-m', name: '拓 · 休闲男声', gender: 'male', style: '微卷发，适合朋友闲聊与旁白',
    tags: ['人物', '男', '休闲'], hair: '#5B4032', hairStyle: 'curly', outfit: '#6E9A77', skin: '#EAC8A8', accent: '#B7D2A8',
    voices: { en: 'en-US-GuyNeural', ja: 'ja-JP-KeitaNeural', ko: 'ko-KR-HyunsuMultilingualNeural' },
  }),
  human({
    id: 'human-bun-f', name: '凛 · 丸子头女性', gender: 'female', style: '干练丸子头，适合店员与职场对话',
    tags: ['人物', '女', '职场'], hair: '#332C2A', hairStyle: 'bun', outfit: '#8C6E9E', skin: '#F0CDB2', accent: '#C6A8D8',
    voices: { en: 'en-US-AvaNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
    pitch: { en: '-4Hz', ja: '+0Hz', ko: '-4Hz' },
  }),
  human({
    id: 'human-senior-m', name: '诚 · 稳重男声', gender: 'male', style: '成熟稳重，适合老师、店长与播音',
    tags: ['人物', '男', '教师'], hair: '#6B625C', hairStyle: 'short', outfit: '#54657A', skin: '#DCC0A5', accent: '#9FB0C2',
    voices: { en: 'en-GB-RyanNeural', ja: 'ja-JP-KeitaNeural', ko: 'ko-KR-InJoonNeural' },
    pitch: { en: '-8Hz', ja: '-6Hz', ko: '-6Hz' },
    rate: { en: '-8%', ja: '-8%', ko: '-8%' },
  }),
  human({
    id: 'human-senior-f', name: '雅 · 优雅女声', gender: 'female', style: '优雅知性，适合正式场合与讲解',
    tags: ['人物', '女', '教师'], hair: '#7A6A62', hairStyle: 'bun', outfit: '#A8734F', skin: '#E8CCB4', accent: '#E0B98A',
    voices: { en: 'en-GB-SoniaNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
    pitch: { en: '-6Hz', ja: '-4Hz', ko: '-4Hz' },
    rate: { en: '-8%', ja: '-8%', ko: '-8%' },
  }),
  animal({
    id: 'cat-orange', name: '橘子 · 橘猫', style: '好奇话多的橘猫，适合轻松搞笑对话',
    tags: ['动物', '猫', '活泼'], hair: '#D98A45', hairStyle: 'none', outfit: '#F0B272', skin: '#F7D8AE', accent: '#B96A34',
    voices: { en: 'en-US-AnaNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
  }),
  animal({
    id: 'cat-white', name: '雪球 · 白猫', style: '安静傲娇的白猫，适合慢节奏情景',
    tags: ['动物', '猫', '傲娇'], hair: '#F2F2F2', hairStyle: 'none', outfit: '#FFFFFF', skin: '#FBF6F2', accent: '#B7C6D8',
    voices: { en: 'en-US-JennyNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
    pitch: { en: '+22Hz', ja: '+18Hz', ko: '+20Hz' },
    rate: { en: '+2%', ja: '+0%', ko: '+2%' },
  }),
  animal({
    id: 'dog-shiba', name: '柴柴 · 柴犬', style: '精神十足的柴犬，适合热情搭话',
    tags: ['动物', '狗', '热情'], hair: '#C98A4B', hairStyle: 'none', outfit: '#E3B27A', skin: '#F7E4C8', accent: '#8E5A30',
    voices: { en: 'en-US-AnaNeural', ja: 'ja-JP-KeitaNeural', ko: 'ko-KR-HyunsuMultilingualNeural' },
    pitch: { en: '+20Hz', ja: '+16Hz', ko: '+18Hz' },
  }),
  animal({
    id: 'dog-golden', name: '金金 · 金毛', style: '温和亲人的金毛，适合陪伴式对话',
    tags: ['动物', '狗', '温顺'], hair: '#D8AC6E', hairStyle: 'none', outfit: '#EBC98F', skin: '#F7E6CC', accent: '#A87B44',
    voices: { en: 'en-US-JennyNeural', ja: 'ja-JP-NanamiNeural', ko: 'ko-KR-SunHiNeural' },
    pitch: { en: '+18Hz', ja: '+14Hz', ko: '+16Hz' },
    rate: { en: '+2%', ja: '+0%', ko: '+2%' },
  }),
];

export function findPreset(id: string | undefined): PresetCharacter | undefined {
  return PRESET_CHARACTERS.find((item) => item.id === id);
}
