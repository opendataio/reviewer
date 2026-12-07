import {accessSync,constants,realpathSync} from 'node:fs';
import {delimiter,isAbsolute,join,sep} from 'node:path';

const builtins={
  codex:{label:'Codex',format:'codex',bin:'codex'},
  claude:{label:'Claude Code',format:'claude',bin:'claude'},
  doubao:{label:'Doubao CLI',format:'text',bin:'doubao'},
  workbuddy:{label:'WorkBuddy Code',format:'claude',bin:'codebuddy'},
};
const bundledCodex='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

export function resolveCodexBinary(env=process.env,{platform=process.platform,bundled=bundledCodex}={}) {
  if (env.REVIEWER_CODEX_BIN) return env.REVIEWER_CODEX_BIN;
  if (platform!=='darwin' || !agentAvailable(bundled,env)) return 'codex';
  const onPath=(env.PATH || '').split(delimiter).map(path=>join(path,'codex'))
    .find(path=>isAbsolute(path) && agentAvailable(path,env));
  if (!onPath) return bundled;
  const standalone=env.HOME && join(env.HOME,'.codex','packages','standalone')+sep;
  try {
    if (standalone && realpathSync(onPath).startsWith(standalone)) return bundled;
  } catch {}
  return 'codex';
}

export function taskAgents(env=process.env) {
  let custom={};
  if(env.REVIEWER_TASK_AGENTS) {
    custom=JSON.parse(env.REVIEWER_TASK_AGENTS);
    if(!custom || Array.isArray(custom) || typeof custom!=='object' || Object.keys(custom).length>16) throw Error('REVIEWER_TASK_AGENTS must contain at most 16 agents');
  }
  return Object.entries({...builtins,...custom}).map(([id,value])=>{
    const bin=env['REVIEWER_'+id.toUpperCase()+'_BIN'] ||
      (id==='codex' && !Object.hasOwn(custom,id) ? resolveCodexBinary(env) : value.bin);
    const row={...value,bin};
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
export const taskAgentCapabilities=(env=process.env)=>taskAgents(env).map(({id,label,bin,args})=>({
  id,label,available:agentAvailable(bin,env),modelOptions:true,
  acceptsModel:args?args.some(arg=>arg.includes('{model}')):Object.hasOwn(builtins,id),
  acceptsEffort:!args && Object.hasOwn(builtins,id),
}));

export function configuredTaskModel(provider,settings) {
  if (provider==='codex') return settings.codexModel==='default'?{model:'',effort:''}:
    {model:settings.codexModel || '',effort:settings.reasoningEffort || ''};
  return settings.reviewModelPreferences?.[provider==='doubao'?'doubao-cli':provider] || {model:'',effort:''};
}

export function sameChatRequest(previous,input) {
  return (previous?.provider || 'codex')===(input.provider || 'codex') &&
    ['text','context','mode','directory','timeoutMinutes','model','effort'].every(key=>previous?.[key]===input[key]);
}
export function taskInvocation(provider,{workspace,output,model,effort,settings={},prompt},env=process.env) {
  const agent=taskAgents(env).find(row=>row.id===provider);
  if(!agent) throw Error('Worker 未配置所选 AI 工具：'+provider);
  const explicit=effort!==undefined;
  const selectedModel=(explicit ? model : model || (provider==='codex'?settings.codexModel:'')) || '';
  const choice=selectedModel==='default'?'':selectedModel;
  const selectedEffort=explicit ? effort : provider==='codex'?settings.reasoningEffort || '':'';
  const modelArgs=choice?['--model',choice]:[];
  const effortArgs=selectedEffort?['--effort',selectedEffort]:[];
  if(agent.args) {
    if(choice && !agent.args.some(arg=>arg.includes('{model}'))) throw Error('此工具适配器未配置模型参数，请留空使用工具默认模型');
    if(selectedEffort) throw Error('taskEffortUnavailable');
    return {...agent,model:choice,effort:'',args:agent.args.map(arg=>arg.replace(/\{(workspace|model|prompt)\}/g,(_,key)=>({workspace,model:choice,prompt})[key])),stdin:agent.args.some(arg=>arg.includes('{prompt}'))?'':prompt};
  }
  if(provider==='codex') return {...agent,model:choice,effort:selectedEffort,args:['exec','--skip-git-repo-check','--ephemeral','--json','--color','never','--sandbox','danger-full-access','-c','approval_policy="never"',
    ...modelArgs,...(selectedEffort?['-c','model_reasoning_effort='+JSON.stringify(selectedEffort)]:[]),'-C',workspace,'--output-last-message',output,'-'],stdin:prompt};
  if(provider==='claude') return {...agent,model:choice,effort:selectedEffort,args:['-p','--verbose','--output-format','stream-json','--permission-mode','bypassPermissions',...modelArgs,...effortArgs],stdin:prompt};
  if(provider==='workbuddy') return {...agent,model:choice,effort:selectedEffort,
    args:['-p','-y','--verbose','--output-format','stream-json',
      ...modelArgs,...effortArgs],stdin:prompt,
    env:{CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'}};
  if(provider==='doubao') return {...agent,model:choice,effort:selectedEffort,args:[...modelArgs,...effortArgs,'-p','-'],stdin:prompt};
  throw Error('Worker 工具适配器缺少 args');
}
