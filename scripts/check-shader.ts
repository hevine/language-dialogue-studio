/**
 * 着色器静态检查：WebGL 在这台机器上跑不起来，但「uniform 名字对不上」这类坑
 * 不会报错 —— getUniformLocation 返回 null，uniform1f(null, x) 静默失效，值一直是 0。
 * 结果就是 uFade=0 整屏全黑、uHasPrev=0 转场直接不生效，肉眼很难反查到原因。
 *
 * 另外锁住混合方向：必须是 mix(prev, cur, mask)，写反了就变成「先反向融合再跳回」。
 *
 * 跑法：npx tsx scripts/check-shader.ts
 */

import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(process.cwd(), 'web/src/engine/glStage.ts'), 'utf8');

let failed = 0;
function assert(ok: boolean, label: string, extra = '') {
  if (ok) { console.log(`✓ ${label}${extra ? ` · ${extra}` : ''}`); return; }
  failed += 1;
  console.log(`✗ ${label}${extra ? ` · ${extra}` : ''}`);
}

// 取出 FRAGMENT 模板字符串
const fragmentMatch = source.match(/const FRAGMENT = `([\s\S]*?)`;/);
assert(Boolean(fragmentMatch), '找到片元着色器源码');
const fragment = fragmentMatch?.[1] ?? '';

// 1) 括号平衡 + 结构完整
{
  let depth = 0;
  let minDepth = 0;
  for (const ch of fragment) {
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
    minDepth = Math.min(minDepth, depth);
  }
  assert(depth === 0, '大括号平衡', `结束层级 ${depth}`);
  assert(minDepth >= 0, '没有多余的右括号');
  assert(/void\s+main\s*\(\s*\)/.test(fragment), '存在 main()');
  assert(/gl_FragColor\s*=/.test(fragment), '写入了 gl_FragColor');
  assert(/precision\s+mediump\s+float;/.test(fragment), '声明了浮点精度（否则部分驱动直接编译失败）');
}

// 2) 声明的 uniform 必须全部在构造函数里取过 location
{
  const declared = [...fragment.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g)].map((m) => m[1]).sort();
  const listMatch = source.match(/for \(const name of \[([\s\S]*?)\]\) \{/);
  const bound = listMatch
    ? [...(listMatch[1].matchAll(/'(\w+)'/g))].map((m) => m[1]).sort()
    : [];
  const missing = declared.filter((name) => !bound.includes(name));
  const extra = bound.filter((name) => !declared.includes(name));
  assert(declared.length > 0, '着色器声明了 uniform', `${declared.length} 个`);
  assert(missing.length === 0, '每个 uniform 都在取 location 的名单里', missing.length ? `漏了 ${missing.join(', ')}` : '');
  assert(extra.length === 0, '名单里没有着色器不存在的名字', extra.length ? `多了 ${extra.join(', ')}` : '');
  // 纹理单元顺序决定 render() 里 upload(0..3) 各喂给谁，写错就是「背景吃到前景纹理」
  const unitBlock = source.match(/\[0, 1, 2, 3\]\.forEach\([\s\S]*?\}\);/);
  const unitNames = unitBlock ? [...unitBlock[0].matchAll(/'(u\w+)'/g)].map((m) => m[1]) : [];
  assert(
    unitNames.join(',') === 'uCurBg,uCurFg,uPrevBg,uPrevFg',
    '纹理单元 0..3 依次是 当前背景/当前前景/上一镜背景/上一镜前景',
    unitNames.join(','),
  );
}

// 3) 关键 uniform 必须真的被 render() 赋值
{
  const required = ['uProgress', 'uHasPrev', 'uFade', 'uTime', 'uGrain', 'uVignette', 'uTintAmt', 'uTransition', 'uCamCur', 'uCamPrev', 'uTint'];
  const unset = required.filter((name) => !new RegExp(`uniform\\w+\\(this\\.u\\.${name}`).test(source));
  assert(unset.length === 0, 'render() 给每个标量/向量 uniform 都赋了值', unset.length ? `没赋值：${unset.join(', ')}` : '');
}

// 4) 混合方向：必须是 mix(上一镜, 当前镜, mask)
{
  assert(/mix\(prev,\s*cur,\s*mix\(mask,\s*1\.0,\s*1\.0 - uHasPrev\)\)/.test(fragment.replace(/\s+/g, ' ')), '混合方向为 mix(prev, cur, mask)');
  assert(!/mix\(a,\s*b,/.test(fragment), '没有残留旧的 mix(a, b) 反向写法');
  assert(/mask = 1\.0;/.test(fragment), '硬切时 mask 固定为 1（直接是当前镜）');
}

// 5) 颗粒必须量化，不能逐帧换图案
{
  assert(/floor\(options\.time \* 12\) \/ 12/.test(source), '颗粒图案按 12fps 量化，不会每秒重算 60 次');
  assert(/floor\(vUv \* vec2\(640\.0, 360\.0\)\)/.test(fragment), '颗粒按 640×360 格点计算，不是逐像素');
}

// 6) 没有上一镜时不允许上传那两张纹理（每帧多传 7MB 会掉帧，也避免读到残留画面）
{
  assert(/if \(previous\) \{\s*this\.upload\(2/.test(source.replace(/\n/g, '')), '没有上一镜时跳过纹理上传');
  assert(!/previous \?\? current/.test(source), '没有残留「没有上一镜就拿当前镜顶上」的写法');
}

console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
