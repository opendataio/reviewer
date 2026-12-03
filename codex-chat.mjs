import {get,list,put,del,settings,storage,mongoControl,transaction,time} from './store.mjs';
import {model} from './model.mjs';

export function chatInput(input) {
  if (!input || typeof input.id!=='string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(input.id) ||
      typeof input.text!=='string' || !input.text.trim() || input.text.length>16000 ||
      input.context!==undefined && typeof input.context!=='boolean') throw Error('请输入 1–16000 字符的文本');
  return {id:input.id,text:input.text.trim(),context:input.context!==false};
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
  if (prior && (prior.text!==clean.text || prior.context!==clean.context)) throw Error('请求编号已被使用');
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
  if (activeChat) throw Error('Codex 正在处理上一条请求');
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
  const result=await model({...settings(),provider:'codex'},'chat',
    'You are the Codex text assistant for the authenticated Reviewer user. Answer the current message field directly in the user\'s language. Previous turns are optional conversation context. This is a text-only conversation: do not claim to have inspected local files, executed commands, changed PRs, or run tests. Return a JSON object with a reply string.',
    {previous,message:clean.text});
  if (typeof result?.reply!=='string' || !result.reply.trim() || result.reply.length>32000) throw Error('Codex 返回了无效或过长的回复');
  return {reply:result.reply.trim()};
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
  if (!row) return;
  localBusy=true;
  try {
    put('codexChat',row.id,{...row,status:'running'});
    const result=await answerChat(row);
    put('codexChat',row.id,{...row,...result,status:'done',finishedAt:time()});
  } catch(error) {
    put('codexChat',row.id,{...row,status:'failed',error:String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/gi,'[redacted]').slice(0,700),finishedAt:time()});
  } finally {localBusy=false;trimLocal();}
}
