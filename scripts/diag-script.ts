import { getProject, llmRuntimeConfigs } from '../server/src/services/store';
import { scriptPrompt } from '../server/src/services/workflow';
async function main() {
  const id = process.argv[2] ?? 'd26f298a0564';
  const project = getProject(id);
  const { system, user } = scriptPrompt(project, project.concept!);
  const cfg = llmRuntimeConfigs()[0];
  const r = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST', headers: {'content-type':'application/json', authorization:`Bearer ${cfg.apiKey}`},
    body: JSON.stringify({model:cfg.model, messages:[{role:'system',content:system},{role:'user',content:user}], stream:true, temperature:0.7, response_format:{type:'json_object'}}),
    signal: AbortSignal.timeout(120000),
  });
  const reader = r.body!.getReader(); const dec=new TextDecoder(); let buf='', text='';
  while(true){const {done,value}=await reader.read(); if(done)break; buf+=dec.decode(value,{stream:true}); const lines=buf.split('\n'); buf=lines.pop()!;
    for(const l of lines){if(!l.trim().startsWith('data:'))continue; const p=l.trim().slice(5); if(!p||p==='[DONE]')continue; try{const d=JSON.parse(p); const c=d.choices?.[0]?.delta?.content; if(c)text+=c;}catch{}}}
  console.log('RAW:\n', text.slice(0, 4000));
}
main().catch(e=>{console.error(e); process.exit(1);});
export {};

export {};
