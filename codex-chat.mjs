import {get,list,put,del,settings,storage,mongoControl,transaction,time} from './store.mjs';
import {sameChatRequest} from './task-agents.mjs';
import {modelIdPattern} from './provider-models.mjs';
import {executeCodexTask} from './codex-task.mjs';
import {join,isAbsolute} from 'node:path';
import {stateDir} from './store.mjs';

export function chatInput(input) {
  if (!input || typeof input.id!=='string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(input.id) ||
      typeof input.text!=='string' || !input.text.trim() || input.text.length>16000) throw Error('请输入 1–16000 字符的任务指令');
  if(input.mode!=='task') throw Error('请刷新页面后重新提交执行任务');
  if(input.context!==undefined && typeof input.context!=='boolean') throw Error('上下文选项无效');
  if(input.directory!==undefined && (typeof input.directory!=='string' || input.directory.length>2000 || input.directory && !isAbsolute(input.directory))) throw Error('工作目录必须是 Worker 上的绝对路径');
  if(input.timeoutMinutes!==undefined && (!Number.isInteger(input.timeoutMinutes) || input.timeoutMinutes<1 || input.timeoutMinutes>1440)) throw Error('超时须为 1–1440 分钟');
  if(input.model!==undefined && (typeof input.model!=='string' || (input.model!=='' && !modelIdPattern.test(input.model)))) throw Error('模型名称无效');
  if(input.effort!==undefined && (typeof input.effort!=='string' || !/^(?:[a-z][a-z0-9_-]{0,29})?$/.test(input.effort))) throw Error('taskEffortUnavailable');
  if(input.provider!==undefined && (typeof input.provider!=='string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(input.provider))) throw Error('AI 工具名称无效');
  return {provider:input.provider || 'codex',id:input.id,text:input.text,context:input.context!==false,mode:'task',directory:input.directory || '',timeoutMinutes:input.timeoutMinutes || 60,model:input.model || '',...(input.effort!==undefined?{effort:input.effort}:{})};
}

export const chatRows=rows=>rows.sort((a,b)=>String(b.at).localeCompare(String(a.at)) || b.id.localeCompare(a.id)).slice(0,20);
export async function chatHistory() {
  return storage==='mongodb' ? (await mongoControl('chat-history',{})).messages : chatRows(list('codexChat'));
}
function trimLocal() {
  const recent=new Set(chatRows(list('codexChat')).map(row=>row.id));
  for (const row of list('codexChat')) if (!recent.has(row.id) && !['pending','running'].includes(row.status)) del('codexChat',row.id);
}
export async function submitChat(input) {
  const clean=chatInput(input);
  if (storage==='mongodb') return mongoControl('chat-enqueue',clean);
  const prior=get('codexChat',clean.id);
  if (prior && !sameChatRequest(prior,clean)) throw Error('请求编号已被使用');
  if (!prior) transaction(()=>{
    if (list('codexChat').filter(row=>['pending','running'].includes(row.status)).length>=20) throw Error('对话队列已满，请等待已有请求完成');
    put('codexChat',clean.id,{...clean,at:time(),status:'pending'});trimLocal();
  });
  return {chatId:clean.id};
}
let activeChat=null;
export const activeCodexChat=()=>activeChat;
export async function answerChat(input) {
  const clean=chatInput(input);
  if (activeChat) throw Error('AI 工具正在处理上一条请求');
  activeChat=clean.id;
  try {
    const history=await chatHistory();
    const index=history.findIndex(row=>row.id===clean.id);
    let budget=32000;
    const previous=clean.context && index>=0 ? history.slice(index+1).filter(row=>row.status==='done').flatMap(row=>{
      const size=row.text.length+(row.reply?.length || 0);
      if (size>budget) return [];
      budget-=size;return [{message:row.text,reply:row.reply}];
    }).reverse():[];
    return await executeCodexTask({...clean,previous},{root:join(stateDir,'codex-tasks'),settings:settings(),
      onProgress:async progress=>{
        if(storage==='mongodb') await mongoControl('chat-progress',{id:clean.id,progress});
        else {const row=get('codexChat',clean.id);if(row) put('codexChat',clean.id,{...row,progress});}
      },
      cancelled:async()=>storage==='mongodb'?(await mongoControl('chat-cancel-state',{id:clean.id})).cancelled:
        Boolean(get('codexChat',clean.id)?.cancelRequested),
    });
  } finally {activeChat=null;}
}
let localBusy=false;
export function recoverLocalChat() {
  if (storage!=='sqlite') return;
  for (const row of list('codexChat')) if (row.status==='running') put('codexChat',row.id,{...row,status:'interrupted',error:'执行服务已重启，请手动重新发送'});
}
export async function nextLocalChat() {
  if (storage!=='sqlite' || localBusy) return;
  const row=list('codexChat').filter(row=>row.status==='pending').sort((a,b)=>a.at.localeCompare(b.at) || a.id.localeCompare(b.id))[0];
  if (!row) return {summary:'idle'};
  localBusy=true;
  try {
    put('codexChat',row.id,{...row,status:'running'});
    const result=await answerChat(row);
    put('codexChat',row.id,{...get('codexChat',row.id),...result,finishedAt:time()});
    return {status:result.status==='failed'?'failed':'done',summary:result.status==='failed'?'failed':'processed',count:1};
  } catch(error) {
    put('codexChat',row.id,{...row,status:'failed',error:String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/gi,'[redacted]').slice(0,700),finishedAt:time()});
    return {status:'failed',summary:'failed'};
  } finally {localBusy=false;trimLocal();}
}

export async function cancelChat(id) {
  if (typeof id!=='string' || !/^[a-f\d-]{36}$/i.test(id)) throw Error('任务编号无效');
  if (storage==='mongodb') return mongoControl('chat-cancel',{id});
  const row=get('codexChat',id);
  if (!row) throw Error('找不到任务');
  if (row.status==='pending') put('codexChat',id,{...row,status:'cancelled',cancelRequested:true});
  else if (row.status==='running') put('codexChat',id,{...row,cancelRequested:true});
  return {ok:true};
}
