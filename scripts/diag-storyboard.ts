import { getProject, llmRuntimeConfigs } from '../server/src/services/store';
import { BACKGROUNDS } from '../server/src/resources/catalog';
async function main() {
  const id = process.argv[2] ?? 'da2ac47762e7';
  const project = getProject(id);
  const alt = project.concept!.alternatives[project.concept!.chosen ?? 0];
  const cast = alt.characters.map((c) => `${c.id}(${c.name})`).join('、');
  const lines = project.script!.turns.map((t) => `${t.id} ${t.speaker}: ${t.text} [${t.emotion}]`).join('\n');
  const backgrounds = BACKGROUNDS.map((b) => `${b.id}=${b.label}`).join('、');
  const system = '你是外语对话视频的编剧与分镜师。只输出严格 JSON，不要任何解释文字。';
  const user = [
    `场景：${alt.setting}，时间：${alt.timeOfDay}。人物：${cast}。`,
    `台词（含分支）：\n${lines}`,
    `可用背景：${backgrounds}`,
    '为每一句台词生成一个镜头，要求：',
    '1. shots 数量与 turns 完全一致，shots[i].turnId 对应一句台词，id 用 s1,s2,…；不要遗漏分支台词。',
    '2. shotType 取 wide|two-shot|close-up|over-shoulder；说话人必须在 characters 里，expression 与该句 emotion 一致。',
    '3. characters[].x 取 0.25–0.75（两人在 0.32/0.68，近景独自 0.5）；pose 取 stand|sit|lean|wave|point|read；facing 取 left|right|front。',
    '4. background 选最贴合台词内容的背景；timeOfDay 与创意一致；cameraMove 取 static|push-in|pull-out|pan-left|pan-right；transition 取 cut|dissolve|wipe|iris。',
    '5. note 用中文写这一镜的画面要点，不超过 30 字。',
    '只输出 JSON：{"shots":[...]}。',
  ].join('\n');
  const cfg = llmRuntimeConfigs()[0];
  console.log('model', cfg.model);
  const r = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST', headers: {'content-type':'application/json', authorization:`Bearer ${cfg.apiKey}`},
    body: JSON.stringify({model:cfg.model, messages:[{role:'system',content:system},{role:'user',content:user}], stream:true, temperature:0.7, response_format:{type:'json_object'}}),
    signal: AbortSignal.timeout(120000),
  });
  const reader = r.body!.getReader(); const dec=new TextDecoder(); let buf='', text='';
  while(true){const {done,value}=await reader.read(); if(done)break; buf+=dec.decode(value,{stream:true}); const lines=buf.split('\n'); buf=lines.pop()!;
    for(const l of lines){if(!l.trim().startsWith('data:'))continue; const p=l.trim().slice(5); if(!p||p==='[DONE]')continue; try{const d=JSON.parse(p); const c=d.choices?.[0]?.delta?.content; if(c)text+=c;}catch{}}}
  console.log('RAW:\n', text.slice(0, 2500));
}
main().catch(e=>{console.error(e); process.exit(1);});

export {};
