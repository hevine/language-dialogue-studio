/**
 * 分镜关键帧的画风与模型目录。
 * 两套接入方式：
 *   - payg：方舟按量计费，Base URL https://ark.cn-beijing.volces.com/api/v3，模型名带版本号（如 doubao-seedream-5-0-flash-260915），按元/张计费
 *   - plan：Agent Plan 包月套餐，Base URL https://ark.cn-beijing.volces.com/api/plan/v3，模型名是点号短名（如 doubao-seedream-5.0-flash），按 AFP 扣套餐额度
 * AFP 系数取自官方《套餐内 AFP 抵扣规则》，1 AFP ≈ 0.000495 元（9.9 元 / 20000 AFP）。
 */

export type ImageBilling = 'payg' | 'plan';

export interface ImageModelOption {
  id: string;
  label: string;
  billing: ImageBilling;
  /** 按量计费：元/张；套餐：折算后的元/张（仅用于展示比较） */
  price: number;
  /** Agent Plan 每张输出图的 AFP 消耗；按量计费为 0 */
  afp: number;
  note: string;
  sizes: string[];
}

export const ARK_PAYG_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
export const ARK_PLAN_BASE_URL = 'https://ark.cn-beijing.volces.com/api/plan/v3';
/** 9.9 元 Small 套餐的月额度（AFP） */
export const ARK_PLAN_SMALL_AFP = 20_000;
/** 1 AFP 折算成人民币，用来给用户一个「大概多少钱」的直觉 */
export const AFP_TO_CNY = 0.000495;

export const IMAGE_MODELS: ImageModelOption[] = [
  {
    id: 'doubao-seedream-5-0-flash-260915',
    label: 'Seedream 5.0 flash（按量 · 0.12 元/张）',
    billing: 'payg',
    price: 0.12,
    afp: 0,
    note: '按量计费里单价最低，参考图输入免费；16 镜约 2 元。需要先在控制台「开通管理」开通该模型',
    sizes: ['1K', '1.5K', '2K'],
  },
  {
    id: 'doubao-seedream-5-5-261028',
    label: 'Seedream 5.5（按量 · 0.13 元/张起）',
    billing: 'payg',
    price: 0.13,
    afp: 0,
    note: '最新旗舰，编辑一致性与小字渲染最好；参考图输入 0.05 元/张',
    sizes: ['1K', '1.5K', '2K'],
  },
  {
    id: 'doubao-seedream-4-0-260415',
    label: 'Seedream 4.0（按量 · 0.20 元/张）',
    billing: 'payg',
    price: 0.2,
    afp: 0,
    note: '老版本，支持一次出组图与流式返回；历史提示词多，风格更「插画」',
    sizes: ['1K', '2K', '4K'],
  },
  {
    id: 'doubao-seedream-5.0-flash',
    label: 'Seedream 5.0 flash（Agent Plan · 60 AFP/张）',
    billing: 'plan',
    price: Number((60 * AFP_TO_CNY).toFixed(3)),
    afp: 60,
    note: '包月套餐首选：60 AFP/张 ≈ 0.03 元，9.9 元 Small（20000 AFP）约能出 330 张；参考图不额外扣 AFP',
    sizes: ['1K', '2K'],
  },
  {
    id: 'doubao-seedream-5.5',
    label: 'Seedream 5.5（Agent Plan · 65 AFP/张）',
    billing: 'plan',
    price: Number((65 * AFP_TO_CNY).toFixed(3)),
    afp: 65,
    note: '画质更好：输出 65 AFP（≤2.61M 像素），参考图 25 AFP/张；9.9 元 Small 约能跑 15 个项目',
    sizes: ['1K', '2K'],
  },
  {
    id: 'doubao-seedream-5-0-pro',
    label: 'Seedream 5.0 pro（Agent Plan · 150 AFP/张）',
    billing: 'plan',
    price: Number((150 * AFP_TO_CNY).toFixed(3)),
    afp: 150,
    note: '定稿封面用：150 AFP/张（≤2.61M 像素），首张参考图免费、之后 10 AFP/张；日常分镜别用它',
    sizes: ['1K', '2K'],
  },
];

export interface ImageStyleOption {
  id: string;
  label: string;
  /** 拼进提示词开头的画风描述 */
  prompt: string;
  /** 角色设定图额外要求 */
  sheet: string;
}

export const IMAGE_STYLES: ImageStyleOption[] = [
  {
    id: 'anime',
    label: '日式动画（赛璐璐）',
    prompt: '日式动画赛璐璐风格，干净线稿，柔和分区阴影，明亮通透的色彩，新海诚式天空与光线，画面精致但不写实',
    sheet: '日式动画赛璐璐风格的角色设定图，全身正面站姿，白色背景，干净线稿与分区阴影',
  },
  {
    id: 'cinematic',
    label: '电影实拍',
    prompt: '电影剧照质感，35mm 定焦，自然光与柔和轮廓光，浅景深，轻微胶片颗粒，真实皮肤与材质细节，构图克制',
    sheet: '电影剧照质感的角色设定图，全身正面站姿，纯灰色背景，柔和棚拍光，真实皮肤质感',
  },
  {
    id: 'watercolor',
    label: '水彩绘本',
    prompt: '水彩绘本插画，纸纹明显，颜色晕染自然，边缘柔和，留白透气，温柔的日常氛围',
    sheet: '水彩绘本风格的角色设定图，全身正面站姿，米白纸面背景，淡彩晕染',
  },
  {
    id: 'flat',
    label: '扁平插画',
    prompt: '现代扁平插画，几何色块，干净的形状与有限配色，轻微噪点质感，信息清晰',
    sheet: '扁平插画风格的角色设定图，全身正面站姿，纯色背景，几何色块',
  },
  {
    id: 'storybook',
    label: '3D 动画电影',
    prompt: '三维动画电影质感，圆润造型，柔和全局光照，细腻材质，皮克斯式温暖打光，浅景深',
    sheet: '三维动画电影质感的角色设定图，全身正面站姿，浅灰背景，柔和棚拍光',
  },
];

export const DEFAULT_IMAGE_MODEL = 'doubao-seedream-5.0-flash';
export const DEFAULT_IMAGE_STYLE = IMAGE_STYLES[0].id;

export function styleById(id: string): ImageStyleOption {
  return IMAGE_STYLES.find((style) => style.id === id) ?? IMAGE_STYLES[0];
}

export function modelById(id: string): ImageModelOption {
  return IMAGE_MODELS.find((model) => model.id === id) ?? IMAGE_MODELS[0];
}

/** Base URL 是否是 Agent Plan 专属端点 */
export function isPlanBaseUrl(baseUrl: string): boolean {
  return /\/api\/plan(\/|$)/.test(baseUrl);
}

/**
 * 两套端点的模型名互不通用，提前挡住能省一次失败的请求。
 * 返回 null 表示组合看起来正常。
 */
export function checkModelBaseUrlPair(model: string, baseUrl: string): string | null {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  // 只有方舟官方端点才做严格配对校验；自建代理 / 本地 mock 不限制模型名写法
  const official = normalized === ARK_PAYG_BASE_URL
    || normalized === ARK_PLAN_BASE_URL
    || (/volces\.com\/api\//.test(normalized) && /\/v3$/.test(normalized));
  if (!official) return null;

  const plan = isPlanBaseUrl(normalized);
  // 按量计费的模型名带 6 位版本号，如 -260915
  const looksPaygId = /-\d{6}$/.test(model);
  const looksPlanId = /^doubao-[a-z0-9]+(-\d+)*(\.[\d.]+)+(-[a-z]+)*$/.test(model) && !looksPaygId;
  if (plan && looksPaygId) {
    return `Agent Plan 端点要用点号短名（如 doubao-seedream-5.0-flash），当前填的是按量计费模型 ${model}`;
  }
  if (!plan && looksPlanId) {
    return `按量计费端点（/api/v3）不认点号短名，Agent Plan 请把 Base URL 换成 ${ARK_PLAN_BASE_URL}，或用带版本号的模型名`;
  }
  if (plan && !looksPlanId) {
    return `模型名 ${model} 不像 Agent Plan 的模型，确认拼写（参考：doubao-seedream-5.0-flash）`;
  }
  return null;
}
