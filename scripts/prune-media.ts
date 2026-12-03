/**
 * 清理不再被引用的媒体：npx tsx scripts/prune-media.ts [--apply]
 *
 * 默认只统计。重跑更少台词/镜头后，旧音频与旧关键帧会留在项目目录里，
 * 这里按 project.json 的引用关系清掉；cast-* 角色设定图缓存永远保留。
 */
import { env } from '../server/src/config/env';
import { getProject, listProjects, pruneProjectMedia } from '../server/src/services/store';

const apply = process.argv.includes('--apply');
let audio = 0;
let keyframes = 0;

for (const item of listProjects()) {
  const removed = pruneProjectMedia(getProject(item.id), { dryRun: !apply });
  audio += removed.audio;
  keyframes += removed.keyframes;
  if (removed.audio || removed.keyframes) {
    console.log(`${item.id}  ${item.title}  音频 ${removed.audio}  关键帧 ${removed.keyframes}`);
  }
}

console.log(`\n${apply ? '已删除' : '可删除'}：音频 ${audio} 个，关键帧 ${keyframes} 张（数据目录 ${env.dataDir}）`);
if (!apply) console.log('确认后加 --apply 执行。');
