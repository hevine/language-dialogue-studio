/**
 * 豆包语音合成（seed-tts-2.0）连通性探测：用设置里已加密保存的 Key 直接打官方端点。
 * 用法：npx tsx scripts/probe-tts.ts [speaker...]
 */
import { randomUUID } from 'node:crypto';
import { decryptSecret } from '../server/src/lib/secret';
import { getSettings } from '../server/src/services/store';

const PLAN_URL = 'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional';
const PAYG_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';

interface Frame { code?: number; message?: string; data?: string | null; sentence?: { text?: string; words?: Array<{ word: string; startTime: number; endTime: number }> }; usage?: Record<string, unknown> }

async function synth(url: string, apiKey: string, speaker: string, text: string, language = 'ja') {
  const started = Date.now();
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-Api-Key': apiKey,
      'X-Api-Resource-Id': 'seed-tts-2.0',
      'X-Api-Request-Id': randomUUID(),
    },
    body: JSON.stringify({
      user: { uid: 'languagetv-probe' },
      req_params: {
        text,
        speaker,
        audio_params: { format: 'mp3', sample_rate: 24000, enable_subtitle: true },
        additions: JSON.stringify({ explicit_language: language }),
      },
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const raw = await response.text();
  if (!response.ok) {
    return { ok: false as const, status: response.status, msg: raw.slice(0, 400), logid: response.headers.get('x-tt-logid') ?? '' };
  }
  let audio = Buffer.alloc(0);
  let words = 0;
  let frames = 0;
  let finishCode = 0;
  let errorFrame = '';
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let frame: Frame;
    try { frame = JSON.parse(trimmed) as Frame; } catch { continue; }
    frames += 1;
    if (typeof frame.code === 'number' && frame.code !== 0 && frame.code !== 20000000) {
      errorFrame = `${frame.code} ${frame.message ?? '(无 message)'}`;
      break;
    }
    if (frame.code === 20000000) finishCode = frame.code;
    if (frame.data) audio = Buffer.concat([audio, Buffer.from(frame.data, 'base64')]);
    if (frame.sentence?.words?.length) words += frame.sentence.words.length;
  }
  const sample = raw.split('\n').find((line) => line.includes('"words":[') && !line.includes('"words":[]'));
  return {
    ok: audio.length > 0 && !errorFrame, status: response.status, frames, bytes: audio.length, words, finishCode,
    ms: Date.now() - started, sample: (errorFrame || sample || '').slice(0, 360), audio,
    logid: response.headers.get('x-tt-logid') ?? '',
  };
}

async function main() {
  const settings = getSettings();
  const cipher = settings.imageGen.apiKeyCipher;
  const apiKey = cipher ? decryptSecret(cipher) : '';
  if (!apiKey) { console.log('设置里没有可用的 Key（imageGen.apiKeyCipher 为空）。'); return; }

  const cases: Array<{ speaker: string; text: string; label: string; language: string }> = [
    { speaker: 'en_female_allison_uranus_bigtts', text: 'Excuse me, where is the nearest station?', label: '英女 Allison', language: 'en' },
    { speaker: 'ja_male_yusuke_uranus_bigtts', text: 'すみません、駅はどこですか。', label: '日男 Yusuke', language: 'ja' },
    { speaker: 'zh_female_vv_uranus_bigtts', text: 'すみません、駅はどこですか。', label: '多语种女 Vivi(日语)', language: 'ja' },
    { speaker: 'zh_female_vv_uranus_bigtts', text: '안녕하세요, 역이 어디예요?', label: '多语种女 Vivi(韩语)', language: 'ko' },
  ];
  const extra = process.argv.slice(2);
  if (extra.length) cases.splice(0, cases.length, ...extra.map((speaker) => ({ speaker, text: 'すみません、駅はどこですか。', label: speaker, language: 'ja' })));

  for (const item of cases) {
    for (const [name, url] of [['plan', PLAN_URL], ['payg', PAYG_URL]] as const) {
      try {
        const result = await synth(url, apiKey, item.speaker, item.text, item.language);
        if (result.ok) {
          console.log(`✅ ${name} ${item.label} → ${result.bytes} 字节 / ${result.frames} 帧 / words=${result.words} / ${result.ms}ms / finish=${result.finishCode}`);
          console.log(`   words 样例: ${result.sample}`);
          const file = `/tmp/tts-${item.speaker.split('_')[0]}-${name}.mp3`;
          await import('node:fs').then((fs) => fs.writeFileSync(file, result.audio));
          console.log(`   落盘: ${file}`);
        } else {
          console.log(`❌ ${name} ${item.label} → HTTP ${result.status} ${result.msg} logid=${result.logid}`);
        }
      } catch (error) {
        console.log(`💥 ${name} ${item.label} → ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

void main();
export {};
