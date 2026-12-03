/**
 * 通用批量发电机（离线数据 B1 / C1 的执行端）。
 *
 * 设计成「任务清单进、结果清单出」而不是给每个项目写一个脚本，原因是：
 *   · 提示词与落库格式属于各项目自己的领域知识，放它们自己的仓库里演进；
 *   · 模型通道、故障转移、额度记账只有这里是对的，所有项目共用一本账；
 *   · 任务清单是纯数据，可以 diff、可以人工抽检、可以只重跑失败的那几条。
 *
 *   npx tsx scripts/batch/job-generic.ts \
 *     --tasks <清单.jsonl> --out <结果.jsonl> --limit 20 [--job questions-ja]
 *
 * 输入每行：{"id","system","user","meta"?}
 * 输出每行：{"id","ok":true,"value":{...},"meta":{...},"tokens":n}
 *          {"id","ok":false,"error":"..."}
 * 断点续跑：结果文件里已 ok 的 id 直接跳过（--no-resume 强制重跑）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { cli, pMap, preferModel, report, runJson, usageDelta, usageSnapshot } from './lib';

interface Task {
  id: string;
  system: string;
  user: string;
  meta?: Record<string, unknown>;
}

function readTasks(file: string): Task[] {
  if (!fs.existsSync(file)) throw new Error(`任务清单不存在：${file}`);
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line, index) => {
    try {
      const task = JSON.parse(line) as Task;
      if (!task.id || !task.system || !task.user) throw new Error('缺少 id/system/user');
      return task;
    } catch (error) {
      throw new Error(`第 ${index + 1} 行任务解析失败：${(error as Error).message}`);
    }
  });
}

function readDone(file: string): Set<string> {
  const done = new Set<string>();
  if (!fs.existsSync(file)) return done;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { id: string; ok: boolean };
      if (row.ok) done.add(row.id);
    } catch { /* 上次中断留下的半行，忽略 */ }
  }
  return done;
}

function argOf(name: string): string {
  const inline = process.argv.find((item) => item.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? '' : '';
}

async function main() {
  const args = cli();
  const tasksPath = argOf('tasks');
  const outPath = argOf('out');
  const job = argOf('job') || path.basename(tasksPath).replace(/\.jsonl$/, '') || 'generic';
  if (!tasksPath) throw new Error('必须给 --tasks <清单.jsonl>');
  if (!outPath) throw new Error('必须给 --out <结果.jsonl>');
  preferModel(process.env.BATCH_MODEL ?? '');

  const tasks = readTasks(tasksPath);
  const done = args.resume ? readDone(outPath) : new Set<string>();
  let pending = tasks.filter((task) => !done.has(task.id));
  if (args.limit) pending = pending.slice(0, args.limit);

  console.log(`[${job}] 任务 ${tasks.length} 条，已完成 ${done.size} 条，本次跑 ${pending.length} 条`);
  if (args.dry) {
    for (const task of pending.slice(0, 10)) console.log(`  ${task.id}`);
    return;
  }
  if (!pending.length) { console.log('没有待跑任务'); return; }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // 边跑边追加：中途 Ctrl-C 也不会丢掉已经花掉的额度
  const stream = fs.createWriteStream(outPath, { flags: 'a' });

  const before = usageSnapshot();
  const startedAt = Date.now();
  const errors: Array<{ unit: string; message: string }> = [];
  let finished = 0;

  // 并发可用 BATCH_CONCURRENCY 覆盖：默认 3，太高会抢上游限流（429 → 故障转移多烧额度）
  const concurrency = Math.max(1, Number(process.env.BATCH_CONCURRENCY ?? '') || 3);
  const results = await pMap(pending, concurrency, async (task) => {
    const beforeUnit = usageSnapshot();
    const value = await runJson(task.system, task.user);
    const tokens = usageDelta(beforeUnit).reduce((sum, row) => sum + row.tokens, 0);
    stream.write(`${JSON.stringify({ id: task.id, ok: true, value, meta: task.meta ?? {}, tokens })}\n`);
    finished += 1;
    if (finished % 10 === 0) console.log(`  … ${finished}/${pending.length}`);
    return value;
  });

  results.forEach((result, index) => {
    if (result.ok) return;
    const message = result.error.message.slice(0, 300);
    errors.push({ unit: pending[index].id, message });
    stream.write(`${JSON.stringify({ id: pending[index].id, ok: false, error: message })}\n`);
  });

  await new Promise<void>((resolve) => stream.end(resolve));
  const byRoute = usageDelta(before);
  report(job, startedAt, errors, pending.length, byRoute.reduce((sum, row) => sum + row.tokens, 0), byRoute);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
