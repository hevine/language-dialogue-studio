/**
 * 探测当前方舟 Key 在哪些 Seedream 模型上可用（会用真实 Key 出一张最小图，会计费）。
 * 跑法：npx tsx scripts/probe-ark-models.ts [modelId ...]
 * 不带参数时只测推荐的 5.0 flash 与 4.0（合计约 0.3 元）。
 */
import { getSettings, imageGenRuntime } from '../server/src/services/store';
import { IMAGE_MODELS, isPlanBaseUrl } from '../server/src/resources/imageStyles';

const TEST_PROMPT = '一张干净的木桌上放着一杯热咖啡，窗边自然光，写实照片，16:9，不要文字';

async function probe(runtime: { baseUrl: string; apiKey: string }, model: string) {
  const started = Date.now();
  const plan = isPlanBaseUrl(runtime.baseUrl);
  const response = await fetch(`${runtime.baseUrl}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.apiKey}` },
    body: JSON.stringify({
      model, prompt: TEST_PROMPT, size: '1K',
      response_format: plan ? 'url' : 'b64_json', watermark: false,
    }),
    signal: AbortSignal.timeout(150_000),
  });
  const text = await response.text();
  let payload: { data?: Array<{ b64_json?: string; size?: string }>; error?: { message?: string; code?: string } } = {};
  try { payload = JSON.parse(text) as typeof payload; } catch { /* 非 JSON */ }
  const ms = Date.now() - started;
  if (response.ok && payload.data?.[0]) {
    const size = payload.data[0].b64_json ? Math.round((payload.data[0].b64_json.length * 3) / 4 / 1024) : 0;
    return { ok: true, status: response.status, ms, message: `出图成功（base64 约 ${size}KB，size=${payload.data[0].size ?? '未知'}）` };
  }
  return {
    ok: false, status: response.status, ms,
    message: payload.error?.message ?? text.slice(0, 240),
    code: payload.error?.code,
  };
}

async function main() {
  const runtime = imageGenRuntime();
  if (!runtime) {
    console.error('设置里还没有可用的方舟 Key，先到「设置 → 分镜关键帧」填写并保存');
    process.exitCode = 1;
    return;
  }
  const settings = getSettings();
  const plan = isPlanBaseUrl(runtime.baseUrl);
  console.log(`当前接入方式：${plan ? 'Agent Plan 包月（AFP）' : '按量计费（元/张）'}`);
  console.log(`当前设置选择的模型：${settings.imageGen.model}`);
  console.log(`Base URL：${runtime.baseUrl}\n`);

  const args = process.argv.slice(2);
  // 默认按当前端点挑候选：包月测点号短名，按量测带版本号的名字
  const defaults = plan
    ? ['doubao-seedream-5.0-flash', 'doubao-seedream-5.5', 'doubao-seedream-5-0-pro']
    : ['doubao-seedream-5-0-flash-260915', 'doubao-seedream-4-0-260415'];
  const models = args.length ? args : defaults;
  const available: string[] = [];

  for (const model of models) {
    const label = IMAGE_MODELS.find((item) => item.id === model)?.label ?? model;
    process.stdout.write(`→ ${label} … `);
    try {
      const result = await probe(runtime, model);
      if (result.ok) {
        available.push(model);
        console.log(`✓ ${result.message}（${result.ms}ms）`);
      } else {
        console.log(`✗ HTTP ${result.status} · ${result.code ?? '-'} · ${result.message}（${result.ms}ms）`);
      }
    } catch (error) {
      console.log(`✗ 请求异常：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log('\n可用模型：', available.length ? available.join(', ') : '无');
  if (!available.length) {
    console.log(plan
      ? '全部失败时：先确认 Key 是「Agent Plan 专属 API Key」（不是 API Key 管理里那把），再确认套餐未到期、剩余 AFP 足够。'
      : '全部失败时通常是账号侧限制：去方舟控制台 →「开通管理」查看该模型是否已开通、是否处于「安全体验模式」并被限额，关闭体验模式或充值后重试。');
  }
}

main().catch((error) => { console.error('[probe] FAIL', error); process.exitCode = 1; });
export {};
