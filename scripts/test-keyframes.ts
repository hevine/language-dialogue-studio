/**
 * 关键帧链路自测：起 mock Ark → 造一个项目 → 批量出图 → 校验落盘与 URL。
 * 跑法：npx tsx scripts/mock-ark.ts & 然后 npx tsx scripts/test-keyframes.ts
 * 结束后会把 imageGen 恢复为「关闭 + 无 Key」，不会污染真实设置。
 */
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../server/src/config/env';
import { createProject, getProject, saveProject, saveSettings } from '../server/src/services/store';
import { generateStoryboardKeyframes, regenerateShotKeyframe } from '../server/src/services/image';
import type { Project, RunEvent } from '../server/src/domain/types';

const emit = (event: RunEvent) => {
  if (event.type === 'delta') process.stdout.write(event.text);
};

function restoreSettings() {
  const file = path.join(env.dataDir, 'settings.json');
  const plain = JSON.parse(fs.readFileSync(file, 'utf8')) as { imageGen?: Record<string, unknown> };
  plain.imageGen = {
    ...(plain.imageGen ?? {}),
    enabled: false,
    apiKeyCipher: null,
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  };
  fs.writeFileSync(file, JSON.stringify(plain, null, 2));
  console.log('[test] settings.imageGen 已恢复为关闭且无 Key');
}

async function main() {
  saveSettings({
    imageGen: {
      enabled: true, baseUrl: 'http://127.0.0.1:4598/api/v3', apiKey: 'test-key',
      model: 'doubao-seedream-5-0-flash-260915', size: '1K', style: 'anime',
      watermark: false, maxShots: 6, referenceSheet: true,
    },
  });

  const project: Project = createProject({ title: '关键帧自测', language: 'ja', level: 'n3', prompt: '便利店问路' });
  project.concept = {
    chosen: 0,
    alternatives: [{
      title: '便利店问路', logline: '游客在便利店问路', setting: '车站旁的便利店门口，下着小雨', timeOfDay: 'evening',
      characters: [
        { id: 'c1', name: '晴', role: '游客', traits: '背着双肩包', model: 'human-young-f' },
        { id: 'c2', name: '凛', role: '店员', traits: '穿便利店制服', model: 'human-bun-f' },
      ],
      goal: '问到车站方向', conflict: '听错出口', tone: '轻松', targetStructures: [], vocabulary: [],
    }],
  };
  project.script = {
    title: '问路',
    turns: [
      { id: 't1', speaker: 'c1', text: 'すみません、駅はどちらですか。', translation: '不好意思，车站在哪边？', emotion: 'thinking', action: '把伞稍稍抬起' },
      { id: 't2', speaker: 'c2', text: 'この道をまっすぐ行くと、右にありますよ。', translation: '沿这条路直走，右手边就是。', emotion: 'happy', action: '伸手指向右边' },
    ],
  };
  project.storyboard = {
    shots: [
      { id: 's1', turnId: 't1', shotType: 'two-shot', background: 'street', timeOfDay: 'evening', characters: [
        { id: 'c1', x: 0.35, pose: 'stand', expression: 'thinking', facing: 'right' },
        { id: 'c2', x: 0.68, pose: 'stand', expression: 'neutral', facing: 'left' },
      ], cameraMove: 'static', transition: 'cut', note: '雨夜便利店门口，两人撑伞' },
      { id: 's2', turnId: 't2', shotType: 'close-up', background: 'street', timeOfDay: 'evening', characters: [
        { id: 'c2', x: 0.5, pose: 'point', expression: 'happy', facing: 'left' },
      ], cameraMove: 'push-in', transition: 'dissolve', note: '店员抬手指路' },
    ],
  };
  saveProject(project);

  const result = await generateStoryboardKeyframes(project, emit);
  console.log('\n[test] batch result:', result);

  const saved = getProject(project.id);
  console.log('[test] keyframes:', saved.storyboard?.shots.map((shot) => shot.keyframe?.url));
  console.log('[test] note:', saved.storyboard?.keyframeNote);

  for (const shot of saved.storyboard?.shots ?? []) {
    if (!shot.keyframe) throw new Error(`${shot.id} 没有关键帧`);
    const name = shot.keyframe.url.split('/').pop()!.split('?')[0];
    const file = path.join(env.dataDir, 'projects', project.id, 'keyframes', name);
    if (!fs.existsSync(file)) throw new Error(`关键帧文件不存在：${file}`);
    console.log(`[test] ${shot.id} → ${name} (${fs.statSync(file).size} bytes)`);
  }

  const again = await regenerateShotKeyframe(getProject(project.id), 's1');
  console.log('[test] 单镜重画 →', again.storyboard?.shots[0].keyframe?.url);
  console.log('\n[test] PASS');
}

main()
  .catch((error) => { console.error('[test] FAIL', error); process.exitCode = 1; })
  .finally(restoreSettings);

export {};
