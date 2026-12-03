/**
 * 台词语种闸门断言：npx tsx scripts/check-language.ts
 *
 * 背景：日语判定以前把汉字区间也算作日语，纯中文台词能一路通过「重写一次」和
 * 「逐句严检」两道闸门。现在日语必须出现假名（或々），中文不再蒙混过关。
 * 同时 languageOk 里 `choices?.length || true` 是恒真表达式，分支备选句实际
 * 一直被计入，这里显式锁住该行为。
 *
 * 纯函数，不连网、不读写 .data。
 */
import { hasTargetLanguage, languageOk } from '../server/src/services/workflow';
import type { Language, Script, Turn } from '../server/src/domain/types';

let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const turn = (id: string, text: string, extra: Partial<Turn> = {}): Turn => ({
  id, speaker: 'c1', text, translation: '中', emotion: 'neutral', ...extra,
});
const script = (texts: string[], branchId?: number): Script => ({
  title: 't',
  turns: texts.map((text, i) => (i === branchId
    ? turn(`t${i}`, text, { choices: [{ id: 'a', label: 'A', labelZh: 'A', nextTurnId: 'tx' }] })
    : turn(`t${i}`, text))),
});

const ja: Language = 'ja';
const ko: Language = 'ko';
const en: Language = 'en';

console.log('日语：假名才算数');
ok('纯中文被拒', !hasTargetLanguage('今天天气很好，我们出去玩吧。', ja));
ok('短中文被拒', !hasTargetLanguage('你好', ja));
ok('纯汉字（无假名）被拒', !hasTargetLanguage('学校', ja));
ok('正常日语句通过', hasTargetLanguage('今日はいい天気ですね。', ja));
ok('片假名句通过', hasTargetLanguage('コーヒーをください。', ja));
ok('叠字符々通过', hasTargetLanguage('人々が集まる', ja));

console.log('韩语 / 英语');
ok('韩语通过', hasTargetLanguage('오늘 날씨가 좋네요.', ko));
ok('中文冒充韩语被拒', !hasTargetLanguage('今天天气很好', ko));
ok('英语通过', hasTargetLanguage('Hello there!', en));
ok('中文冒充英语被拒', !hasTargetLanguage('你好世界', en));
ok('单字母不算英语', !hasTargetLanguage('a', en));

console.log('80% 阈值');
ok('10 句 8 句合格 → 通过', languageOk(script(Array(8).fill('これはテストです').concat(['你好', '你好'])), ja));
ok('10 句 7 句合格 → 不合格', !languageOk(script(Array(7).fill('これはテストです').concat(Array(3).fill('你好'))), ja));

console.log('分支备选句同样计入');
ok('2 句合格 + 1 句分支不合格 → 不合格', !languageOk(script(['これはテストです', 'これもテストです', '你好'], 2), ja));
ok('3 句全合格（含分支）→ 通过', languageOk(script(['これはテストです', 'これもテストです', 'これで終わりです'], 2), ja));

if (failures.length) {
  console.error(`\n${failures.length} 条失败：\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`\n全部通过：${passed} 条断言`);
