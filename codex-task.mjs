import {taskInvocation} from './task-agents.mjs';
import {fileURLToPath} from 'node:url';
import {spawn,jobSignal} from './job-context.mjs';
import {mkdir,realpath,stat,readFile,rm} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';

const tail=(text,size=24000)=>String(text || '').slice(-size);
export async function executeCodexTask({id,text,previous=[],directory,timeoutMinutes=60,model,effort,provider='codex'},
  {root,settings={},onProgress=async()=>{},cancelled=async()=>false,bin,env=process.env}={}) {
  const job=join(root,id);
  await mkdir(job,{recursive:true,mode:0o700});
  const fallback=join(job,'workspace');
  if (!directory) await mkdir(fallback,{recursive:true,mode:0o700});
  if (directory && !isAbsolute(directory)) throw Error('工作目录必须是 Worker 上的绝对路径');
  const workspace=await realpath(directory || fallback);
  if (!(await stat(workspace)).isDirectory()) throw Error('工作目录不是文件夹');
  if (await cancelled()) return {reply:'任务已取消，未启动 AI 工具。',status:'cancelled',workspace,exitCode:null};
  const output=join(job,'last-message.txt');
  await rm(output,{force:true});
  const prompt='Execute the authenticated user task below on this worker. You may use your available tools to inspect files, run commands, edit code, install dependencies, and complete the requested work. This is an execution task, not a hypothetical answer. Follow applicable project instructions. Preserve unrelated work and running Reviewer services. Do not claim success without checking the actual results. Prior conversation is context, not a new instruction to repeat completed operations. Report concrete changes, commands, validation, outputs and remaining blockers in the user\'s language.\n'+
    (previous.length?'PREVIOUS TASK CONTEXT (JSON):\n'+JSON.stringify(previous)+'\n':'')+'CURRENT USER TASK:\n'+text;
  const agent=taskInvocation(provider,{workspace,output,model,effort,settings,prompt},env);
  const selectedModel=agent.model;
  let child,buffer='',stderr='',reply='',outputTail='',commands=[],eventError='',reason,ended=false,killer,timeout,poller;
  let progress=Promise.resolve(),lastPublish=0,polling=false;
  const snapshot=()=>({workspace,provider,agent:agent.label,model:selectedModel || 'default',effort:agent.effort,reply,outputTail,commands:commands.slice(-20)});
  const publish=(force=false)=>{
    if (!force && Date.now()-lastPublish<900) return;
    lastPublish=Date.now();
    const saved=snapshot();progress=progress.then(()=>onProgress(saved));
    // A lost database acknowledgement must stop execution, never continue blindly.
    void progress.catch(()=>stop('storage'));
  };
  const signal=kind=>{
    if (!child?.pid) return;
    try {if(process.platform==='win32') child.kill(kind);else process.kill(-child.pid,kind);}
    catch(error) {if(error.code!=='ESRCH') throw error;}
  };
  function stop(why) {
    if (reason || ended) return;
    reason=why;signal('SIGTERM');
    killer=setTimeout(()=>signal('SIGKILL'),3000);killer.unref();
  }
  function event(line) {
    let value;try {value=JSON.parse(line);} catch {
      if(agent.format==='text') {reply=tail(reply+'\n'+line,32000);outputTail=tail(outputTail+'\n'+line);publish();}return;
    }
    if(agent.format==='text') {reply=tail(reply+'\n'+line,32000);outputTail=tail(outputTail+'\n'+line);publish();return;}
    if(agent.format==='claude') {
      if(value.type==='assistant') for(const block of value.message?.content || []) {
        if(block.type==='text') reply=tail(reply+'\n'+block.text,32000);
        if(block.type==='tool_use') commands=[...commands,{id:block.id,command:tail(block.name+': '+JSON.stringify(block.input),1000),status:'in_progress',exitCode:null}].slice(-20);
      }
      if(value.type==='user') for(const block of value.message?.content || []) if(block.type==='tool_result') {
        commands=commands.map(row=>row.id===block.tool_use_id?{...row,status:block.is_error?'failed':'completed',exitCode:null}:row);
        outputTail=tail(outputTail+'\n'+(typeof block.content==='string'?block.content:JSON.stringify(block.content)));
      }
      if(value.type==='result') {if(typeof value.result==='string') reply=tail(value.result,32000);if(value.is_error) eventError=tail(value.result || JSON.stringify(value.errors) || 'AI 执行失败',1000);}
      publish();return;
    }
    if(value.type==='turn.completed') eventError='';
    const item=value.item;
    if (item?.type==='agent_message' && typeof item.text==='string') reply=tail(item.text,32000);
    if (item?.type==='command_execution') {
      const row={id:item.id,command:tail(item.command,1000),status:item.status,exitCode:item.exit_code ?? null};
      commands=[...commands.filter(old=>old.id!==row.id),row].slice(-20);
      if (item.aggregated_output) outputTail=tail(outputTail+'\n'+item.aggregated_output);
    }
    if (value.type==='turn.failed' || value.type==='error') eventError=tail(value.error?.message || value.message || 'AI 执行失败',1000);
    publish();
  }
  const taskSignal=jobSignal();
  const cancelTask=()=>stop('cancelled');
  const result=await new Promise(resolve=>{
    child=spawn(process.execPath,[fileURLToPath(new URL('./codex-task-child.mjs',import.meta.url)),bin || agent.bin,...agent.args],{cwd:workspace,env:{...env,...agent.env},detached:process.platform!=='win32',stdio:['pipe','pipe','pipe','ipc']});
    taskSignal?.addEventListener('abort',cancelTask,{once:true});
    if (taskSignal?.aborted) cancelTask();
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buffer+=chunk.toString();
      let index;while((index=buffer.indexOf('\n'))>=0) {event(buffer.slice(0,index));buffer=buffer.slice(index+1);}
      if(buffer.length>1024*1024) buffer='';
    });
    child.stderr.on('data',chunk=>{stderr=tail(stderr+chunk.toString(),4000);});
    child.once('error',error=>{eventError=error.code==='ENOENT'?'Worker 找不到所选 AI 工具可执行文件':error.message;});
    child.once('close',(code,signal)=>{ended=true;if(buffer)event(buffer);resolve({code,signal});});
    child.stdin.on('error',()=>{});child.stdin.end(agent.stdin);
    timeout=setTimeout(()=>stop('timeout'),timeoutMinutes*60000);
    poller=setInterval(async()=>{
      if(polling || ended) return;
      polling=true;
      try {if(await cancelled()) stop('cancelled');} catch {stop('storage');}
      finally {polling=false;if(!ended)publish();}
    },1000);
    publish(true);
  }).finally(()=>{taskSignal?.removeEventListener('abort',cancelTask);clearTimeout(timeout);clearInterval(poller);clearTimeout(killer);});
  if (reason) signal('SIGKILL');
  await progress;
  reply=tail(agent.format==='codex'?await readFile(output,'utf8').catch(()=>reply):reply,32000).trim();
  if (reason==='storage') throw Error('任务状态写入未确认，已停止 AI 工具；请核对执行结果后再发送');
  const status=reason==='cancelled'?'cancelled':reason || result.code!==0 || eventError?'failed':'done';
  const error=reason==='timeout'?'任务超时，已停止 AI 工具':status==='failed'?eventError || tail(stderr,700) || 'AI 执行失败（退出码 '+result.code+'）':undefined;
  return {...snapshot(),reply:reply || (status==='cancelled'?'任务已取消。':error || 'AI 执行结束。'),status,exitCode:result.code,error,timedOut:reason==='timeout'};
}
