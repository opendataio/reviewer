import { jobFetch,jobSignal,spawn } from './job-context.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const modelIdPattern = /^[\w][\w./:@-]{0,119}$/;
export const cliEfforts = {
  workbuddy:['minimal','low','medium','high','xhigh','max'],
  claude:['low','medium','high','xhigh','max'],
};
export const isolatedCliFlags = ['--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
  '--setting-sources','','--settings','{"disableAllHooks":true}'];

export async function workbuddyCatalog(bin) {
  const cwd = await mkdtemp(join(tmpdir(),'reviewer-workbuddy-catalog-'));
  try {
    return await new Promise(resolve=>{
      const child=spawn(bin,['--acp',...isolatedCliFlags],{
        cwd,env:{...process.env,CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'},stdio:['pipe','pipe','ignore'],
      });
      const lines=createInterface({input:child.stdout});
      const timer=setTimeout(()=>finish(null),10000);
      let finished=false;
      const signal=jobSignal();
      const abort=()=>finish(null);
      signal?.addEventListener('abort',abort,{once:true});
      function finish(models) {
        if (finished) return;
        finished=true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        lines.close();
        child.stdin.destroy();
        child.kill('SIGKILL');
        resolve(models);
      }
      function send(id,method,params) {
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
      }
      child.stdin.on('error',()=>finish(null));
      child.on('error',()=>finish(null));
      child.on('close',()=>finish(null));
      lines.on('line',line=>{
        let message;
        try { message=JSON.parse(line); } catch { return; }
        if (message?.id===1) {
          if (message.result) send(2,'session/new',{cwd,mcpServers:[]});
          else finish(null);
        }
        if (message?.id!==2) return;
        const models=message.result?.models?.availableModels;
        if (!Array.isArray(models)) return finish(null);
        finish(models.slice(0,200).flatMap(model=>typeof model?.modelId==='string' && modelIdPattern.test(model.modelId)
          ? [{id:model.modelId,name:typeof model.name==='string'?model.name.slice(0,120):model.modelId,
              efforts:cliEfforts.workbuddy.filter(effort=>Array.isArray(model._meta?.effortOptions) &&
                model._meta.effortOptions.some(option=>option?.value===effort))}]
          : []));
      });
      send(1,'initialize',{protocolVersion:1,clientCapabilities:{}});
    });
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
}

export async function claudeCatalog(key) {
  const url=new URL('https://api.anthropic.com/v1/models?limit=100');
  const models=[];
  const signal=AbortSignal.timeout(8000);
  for (let requests=0;requests<3 && models.length<200;requests++) {
    const response=await jobFetch(url,{
      headers:{Authorization:'Bearer '+key,'anthropic-version':'2026-10-21'},signal,redirect:'error',
    });
    if (!response.ok) return null;
    const page=await response.json();
    if (!Array.isArray(page.data)) return null;
    for (const model of page.data) {
      if (model?.lifecycle==='retired' || typeof model?.id!=='string' || !modelIdPattern.test(model.id)) continue;
      const effort=model.capabilities?.effort;
      models.push({id:model.id,name:typeof model.display_name==='string'?model.display_name.slice(0,120):model.id,
        efforts:cliEfforts.claude.filter(level=>effort?.[level]?.supported===true)});
    }
    if (!page.has_more || typeof page.last_id!=='string') return models.slice(0,200);
    url.searchParams.set('after_id',page.last_id);
  }
  return models.slice(0,200);
}

export function parseCliResult(stdout) {
  const result=JSON.parse(stdout);
  return Array.isArray(result)?result.findLast(event=>event?.type==='result'):result;
}
