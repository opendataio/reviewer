import {execFile,jobSignal,spawn} from './job-context.mjs';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {modelIdPattern,parseCliResult} from './provider-models.mjs';

const run=promisify(execFile);
export const doubaoEfforts=['none','minimal','low','medium','high','xhigh','max'];
export const doubaoBin=process.env.REVIEWER_DOUBAO_BIN || 'doubao';
const environment=()=>({HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,LANG:'en_US.UTF-8'});

export async function doubaoCatalog(bin=doubaoBin) {
  const process=run(bin,['model','list','--json'],{env:environment(),timeout:20000,maxBuffer:256*1024});
  process.child.stdin.end();
  const {stdout}=await process;
  const response=parseCliResult(stdout);
  if (response?.is_error || !Array.isArray(response?.result?.models)) return null;
  return response.result.models.slice(0,200).flatMap(model=>{
    if (typeof model?.id!=='string' || !modelIdPattern.test(model.id)) return [];
    const efforts=doubaoEfforts.filter(effort=>Array.isArray(model.efforts) && model.efforts.includes(effort));
    return [{id:model.id,name:typeof model.name==='string'?model.name.slice(0,120):model.id,efforts,
      defaultEffort:efforts.includes(model.default_effort)?model.default_effort:undefined}];
  });
}

export function doubaoReview(cwd,prompt,preference,bin=doubaoBin) {
  const args=['acp','serve','--permission-mode','plan',
    ...(preference?.model?['--model',preference.model]:[]),
    ...(preference?.effort?['--effort',preference.effort]:[])];
  return new Promise((resolve,reject)=>{
    const child=spawn(bin,args,{cwd,env:environment(),stdio:['pipe','pipe','ignore']});
    const lines=createInterface({input:child.stdout});
    const timer=setTimeout(()=>finish(Error('doubaoReviewTimeout')),120000);
    let sessionId,output='',finished=false;
    const signal=jobSignal();
    const abort=()=>finish(signal.reason);
    signal?.addEventListener('abort',abort,{once:true});
    function finish(error) {
      if (finished) return;
      finished=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      lines.close();
      child.stdin.destroy();
      child.kill('SIGKILL');
      if (error) reject(error);
      else resolve(output);
    }
    function send(id,method,params) {
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    }
    child.stdin.on('error',()=>finish(Error('doubaoReviewUnavailable')));
    child.on('error',()=>finish(Error('doubaoReviewUnavailable')));
    child.on('close',()=>finish(Error('doubaoReviewUnavailable')));
    lines.on('line',line=>{
      let message;
      try { message=JSON.parse(line); } catch { return; }
      const {id,method,result,params}=message || {};
      if (method && id!==undefined) {
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32601,message:'Reviewer does not allow tool access'}})+'\n');
        return finish(Error('doubaoReviewToolRequest'));
      }
      if (id===1) {
        if (result?.protocolVersion!==1) return finish(Error('doubaoReviewUnavailable'));
        send(2,'session/new',{cwd,mcpServers:[]});
      } else if (id===2) {
        if (!result?.sessionId || result.modes?.currentModeId!=='plan') return finish(Error('doubaoReviewUnavailable'));
        sessionId=result.sessionId;
        send(3,'session/prompt',{sessionId,prompt:[{type:'text',text:prompt}]});
      } else if (method==='session/update' && params?.sessionId===sessionId) {
        const update=params.update;
        if (['tool_call','tool_call_update'].includes(update?.sessionUpdate))
          return finish(Error('doubaoReviewToolRequest'));
        if (update?.sessionUpdate==='agent_message_chunk' && update.content?.type==='text') {
          output+=update.content.text;
          if (output.length>1024*1024) return finish(Error('doubaoReviewUnavailable'));
        }
      } else if (id===3) {
        finish(result?.stopReason==='end_turn' && output?null:Error('doubaoReviewUnavailable'));
      }
    });
    send(1,'initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'reviewer',version:'1.0.0'}});
  });
}
