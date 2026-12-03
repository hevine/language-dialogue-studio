/**
 * 角色设定图缓存键断言：npx tsx scripts/check-cast.ts
 *
 * 背景：设定图以前固定叫 cast.png、永不失效。改了角色模型或画风后重跑分镜，
 * 参考图还是旧角色，新关键帧长相全错，而且要花钱出图后才发现。
 * 现在按「出图模型 + 设定图提示词」哈希命名，任何一项变化都会换键。
 *
 * 不连网、不碰真实 .data：临时 DATA_DIR 只用来验证新旧键不会互相命中。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConceptAlternative } from '../server/src/domain/types';

let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const alt = (): ConceptAlternative => ({
  title: '便利店', logline: '买咖啡', setting: '便利店', timeOfDay: 'day',
  characters: [
    { id: 'c1', name: '太郎', role: '学生', traits: '开朗' },
    { id: 'c2', name: '美咲', role: '店员', traits: '温柔' },
  ],
  goal: '买咖啡', conflict: '排错队', tone: '轻松', targetStructures: [], vocabulary: [],
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-check-cast-'));
process.env.DATA_DIR = tmpDir;
console.log('缓存键');
try {
  const { castSheetName } = await import('../server/src/services/image');
  const store = await import('../server/src/services/store');

  const model = 'doubao-seedream-5.0-flash';
  const style = 'anime';
  const base = castSheetName(alt(), style, model);

  ok('文件名安全', /^cast-[0-9a-f]{16}$/.test(base), base);
  ok('相同输入稳定', castSheetName(alt(), style, model) === base);

  const withFirst = (patch: Partial<ConceptAlternative['characters'][number]>) => {
    const next = alt();
    next.characters[0] = { ...next.characters[0], ...patch };
    return next;
  };
  ok('换角色模型变键', castSheetName(withFirst({ model: 'cat-orange' }), style, model) !== base);
  ok('改外观描述变键', castSheetName(withFirst({ traits: '沉默寡言' }), style, model) !== base);
  ok('改角色名变键', castSheetName(withFirst({ name: '次郎' }), style, model) !== base);
  ok('改场景基调变键', castSheetName({ ...alt(), setting: '车站' }, style, model) !== base);
  ok('改整体语气变键', castSheetName({ ...alt(), tone: '紧张' }, style, model) !== base);
  ok('换画风变键', castSheetName(alt(), 'cinematic', model) !== base);
  ok('换出图模型变键', castSheetName(alt(), style, 'doubao-seedream-5.5') !== base);

  const changed = castSheetName(withFirst({ model: 'cat-orange' }), style, model);
  const project = store.createProject({ language: 'en', level: 'a1' });
  store.writeKeyframe(project.id, base, Buffer.from('old-cast'));
  ok('旧设定图仍可读（归档不删）', store.readKeyframe(project.id, base) !== null);
  ok('新输入不会命中原设定图', store.readKeyframe(project.id, changed) === null);
} catch (error) {
  ok('检查流程未抛错', false, error instanceof Error ? error.message : String(error));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} 条失败：\n${failures.map((item) => `  · ${item}`).join('\n')}`);
  process.exit(1);
}
console.log(`\n${passed} 条断言全部通过`);
