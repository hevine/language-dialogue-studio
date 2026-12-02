import { getSettings } from './store';

/**
 * 可选资源桥：只读访问外语考证宝典的分级词库 / 语法库。
 * 不配置 BAODIAN_API_BASE 时整个桥关闭；失败一律吞掉，不阻塞新项目生成。
 */
export interface ResourceHints {
  vocabulary: string[];
  grammar: string[];
  source: 'baodian' | 'none';
}

const EMPTY: ResourceHints = { vocabulary: [], grammar: [], source: 'none' };

async function getJson(url: string, timeoutMs = 4000): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function asStrings(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value.slice(0, limit)) {
    if (typeof item === 'string') out.push(item);
    else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const word = String(obj.term ?? obj.expression ?? obj.name ?? obj.title ?? obj.pattern ?? '').trim();
      const meaning = String(obj.cn ?? obj.meaning ?? obj.explanation ?? obj.note ?? '').trim();
      if (word) out.push(meaning ? `${word}（${meaning.slice(0, 40)}）` : word);
    }
  }
  return out;
}

export async function fetchResourceHints(language: string, level: string): Promise<ResourceHints> {
  const base = getSettings().baodianApiBase.trim().replace(/\/+$/, '');
  if (!base) return EMPTY;
  const upper = /^n[1-5]$/i.test(level) ? level.toUpperCase() : level;
  try {
    const [lex, grammar] = await Promise.allSettled([
      getJson(`${base}/api/lexicon?language=${encodeURIComponent(language)}&level=${encodeURIComponent(level)}`),
      getJson(`${base}/api/grammar/${encodeURIComponent(language)}?level=${encodeURIComponent(upper)}`),
    ]);
    const vocabulary = lex.status === 'fulfilled'
      ? asStrings((lex.value as { words?: unknown })?.words, 24)
      : [];
    const rawGrammar = grammar.status === 'fulfilled' ? grammar.value : null;
    const grammarList = rawGrammar && typeof rawGrammar === 'object'
      ? (rawGrammar as Record<string, unknown>).points
        ?? (rawGrammar as Record<string, unknown>).items
        ?? (rawGrammar as Record<string, unknown>).grammar
      : null;
    const grammarHints = asStrings(grammarList, 16);
    if (!vocabulary.length && !grammarHints.length) return EMPTY;
    return { vocabulary, grammar: grammarHints, source: 'baodian' };
  } catch {
    return EMPTY;
  }
}

export function promptHints(hints: ResourceHints): string {
  if (hints.source === 'none') return '';
  return [
    '\n【来自外语考证宝典的本级别参考资料，优先自然地使用其中 3–6 项，不要生硬堆砌】',
    hints.vocabulary.length ? `词汇：${hints.vocabulary.join('、')}` : '',
    hints.grammar.length ? `句型：${hints.grammar.join('、')}` : '',
  ].filter(Boolean).join('\n');
}
