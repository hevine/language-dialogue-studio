import { llmRuntimeConfigs } from '../server/src/services/store';
async function main() {
  const cfg = llmRuntimeConfigs()[0];
  console.log('model', cfg.model, 'timeout', cfg.timeoutMs, 'jsonMode', cfg.jsonMode, 'baseUrl', cfg.baseUrl);
  const sys = '你是外语对话视频编剧。严格只输出 JSON 对象，不要其他文字。';
  const user = '为日语N3学习者写一个咖啡馆问路场景，给出3个创意方向，每个含 title、summary、characters（2人，含id/name/role/traits）。输出 JSON。';
  const t0 = Date.now();
  try {
    const r = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model, messages: [{role:'system',content:sys},{role:'user',content:user}], stream: true, temperature: 0.7, response_format: { type: 'json_object' } }),
      signal: AbortSignal.timeout(90000),
    });
    console.log('HTTP', r.status, 'elapsed', Date.now()-t0, 'ms');
    if (!r.ok) { console.log('body', (await r.text()).slice(0,300)); return; }
    const reader = r.body!.getReader(); const dec = new TextDecoder(); let buf='', text='', reasoning='', chunks=0;
    while (true) {
      const {done, value} = await reader.read(); if (done) break;
      buf += dec.decode(value,{stream:true}); const lines=buf.split('\n'); buf=lines.pop()!;
      for (const l of lines) { if(!l.trim().startsWith('data:')) continue; const p=l.trim().slice(5); if(!p||p==='[DONE]')continue;
        try { const d=JSON.parse(p); const delta=d.choices?.[0]?.delta; if(delta?.reasoning_content){reasoning+=delta.reasoning_content;} if(delta?.content){text+=delta.content;chunks++;} } catch{}
      }
    }
    console.log('DONE elapsed', Date.now()-t0, 'ms | chunks', chunks, '| reasoning chars', reasoning.length, '| content chars', text.length);
    console.log('content head:', text.slice(0,300));
  } catch (e:any) { console.log('ERROR', e.name, e.message, 'elapsed', Date.now()-t0); }
}
main();

export {};
