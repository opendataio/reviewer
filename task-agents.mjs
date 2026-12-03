import {accessSync,constants} from 'node:fs';
import {delimiter,isAbsolute,join} from 'node:path';

const builtins={
  codex:{label:'Codex',format:'codex',bin:'codex'},
  claude:{label:'Claude Code',format:'claude',bin:'claude'},
  doubao:{label:'Doubao CLI',format:'text',bin:'doubao'},
  workbuddy:{label:'WorkBuddy Code',format:'claude',bin:'codebuddy'},
};
export function taskAgents(env=process.env) {
  let custom={};
  if(env.REVIEWER_TASK_AGENTS) {
    custom=JSON.parse(env.REVIEWER_TASK_AGENTS);
    if(!custom || Array.isArray(custom) || typeof custom!=='object' || Object.keys(custom).length>16) throw Error('REVIEWER_TASK_AGENTS must contain at most 16 agents');
  }
  return Object.entries({...builtins,...custom}).map(([id,value])=>{
    const row={...value,bin:env['REVIEWER_'+id.toUpperCase()+'_BIN'] || value.bin};
    if(!/^[a-z][a-z0-9_-]{0,39}$/.test(id) || typeof row.label!=='string' || row.label.length>80 ||
      typeof row.bin!=='string' || !row.bin || row.bin.length>2000 || !['codex','claude','text'].includes(row.format) ||
      row.args!==undefined && (!Array.isArray(row.args) || row.args.length>40 || row.args.some(arg=>typeof arg!=='string' || arg.length>2000))) throw Error('Invalid worker task agent configuration');
    return {id,...row};
  });
}
export function agentAvailable(bin,env=process.env) {
  const paths=isAbsolute(bin)?[bin]:bin.includes('/')?[]:(env.PATH || '').split(delimiter).map(path=>join(path,bin));
  return paths.some(path=>{try {accessSync(path,constants.X_OK);return true;}catch{return false;}});
}
export const taskAgentCapabilities=(env=process.env)=>taskAgents(env).map(({id,label,bin})=>({id,label,available:agentAvailable(bin,env)}));
export function taskInvocation(provider,{workspace,output,model,settings={},prompt},env=process.env) {
  const agent=taskAgents(env).find(row=>row.id===provider);
  if(!agent) throw Error('Worker 未配置所选 AI 工具：'+provider);
  let selectedModel=model || (provider==='codex'?settings.codexModel:'');
  if(selectedModel==='default') selectedModel='';
  if(agent.args) {
    if(selectedModel && !agent.args.some(arg=>arg.includes('{model}'))) throw Error('此工具适配器未配置模型参数，请留空使用工具默认模型');
    return {...agent,model:selectedModel,args:agent.args.map(arg=>arg.replace(/\{(workspace|model|prompt)\}/g,(_,key)=>({workspace,model:selectedModel,prompt})[key])),stdin:agent.args.some(arg=>arg.includes('{prompt}'))?'':prompt};
  }
  if(provider==='codex') return {...agent,model:selectedModel,args:['exec','--skip-git-repo-check','--ephemeral','--json','--color','never','--sandbox','danger-full-access','-c','approval_policy="never"',
    ...(selectedModel?['--model',selectedModel]:[]),...(settings.reasoningEffort?['-c','model_reasoning_effort='+JSON.stringify(settings.reasoningEffort)]:[]),'-C',workspace,'--output-last-message',output,'-'],stdin:prompt};
  if(provider==='claude') return {...agent,model:selectedModel,args:['-p','--verbose','--output-format','stream-json','--permission-mode','bypassPermissions',...(selectedModel?['--model',selectedModel]:[])],stdin:prompt};
  if(provider==='workbuddy') return {...agent,model:selectedModel,
    args:['-p','-y','--verbose','--output-format','stream-json',
      ...(selectedModel?['--model',selectedModel]:[])],stdin:prompt,
    env:{CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'}};
  if(provider==='doubao') {
    if(selectedModel) throw Error('豆包 CLI 请留空使用工具默认模型，或在 Worker 配置带 {model} 的适配参数');
    return {...agent,model:'',args:['-p',prompt],stdin:''};
  }
  throw Error('Worker 工具适配器缺少 args');
}
