/**
 * 把每个项目里 `VoiceLine.durationMs` 修正成音频的**真实**长度。
 *
 * 早期版本的时长来自「TTS 边界时长求和」，只覆盖发声部分，漏掉句首句尾静音，
 * 每句短 100~250ms。导出改成恒速播放后，这种旧数据会让这句话的尾音溢进下一句，
 * 所以一次性校准掉。可重复执行（幂等），差值小于 8ms 的不动。
 *
 * 用法：npx tsx scripts/repair-durations.ts [projectId]
 */
import fs from 'node:fs';
import path from 'node:path';
import { mp3DurationMs } from '../server/src/lib/mp3';

const root = path.join('.data', 'projects');
const only = process.argv[2];
const ids = fs.readdirSync(root).filter((id) => {
  if (only && id !== only) return false;
  return fs.existsSync(path.join(root, id, 'project.json'));
});

let totalFixed = 0;
for (const id of ids) {
  const file = path.join(root, id, 'project.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const project = raw.project ?? raw;
  const lines = project.voice?.lines ?? [];
  if (!lines.length) continue;

  let fixed = 0;
  let worst = 0;
  for (const line of lines) {
    const name = line.url?.split('/').pop();
    if (!name) continue;
    const audioFile = path.join(root, id, 'audio', name);
    if (!fs.existsSync(audioFile)) continue;
    const real = mp3DurationMs(fs.readFileSync(audioFile));
    if (!real) continue;
    const delta = real - (line.durationMs ?? 0);
    if (Math.abs(delta) < 8) continue;
    line.durationMs = real;
    fixed += 1;
    worst = Math.max(worst, Math.abs(delta));
  }
  if (!fixed) continue;
  const text = JSON.stringify(raw.project ? { ...raw, project } : project, null, 2);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
  totalFixed += fixed;
  console.log(`${id}  修正 ${String(fixed).padStart(2)} 句  最大偏差 ${worst}ms  ${String(project.title).slice(0, 16)}`);
}
console.log(`\n共修正 ${totalFixed} 句`);
