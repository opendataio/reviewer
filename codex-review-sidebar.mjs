import { createInterface } from 'node:readline';
import { jobSignal, spawn } from './job-context.mjs';

let addingToSidebar = Promise.resolve();

export function organizeCodexReview(bin, env, threadId, name) {
  const signal = jobSignal();
  const operation = addingToSidebar.then(() => updateSidebar(bin, env, threadId, name, signal));
  // Serialize lookup and creation so parallel reviews reuse one section.
  addingToSidebar = operation.catch(() => {});
  return operation;
}

async function updateSidebar(bin, env, threadId, name, signal) {
  signal?.throwIfAborted();
  const child = spawn(bin,['app-server','--listen','stdio://'],{
    env, signal, stdio:['pipe','pipe','ignore'],
  });
  const lines = createInterface({input:child.stdout});
  let receive;
  let sequence = 0;
  const reject = error => receive?.reject(error);
  const timeout = setTimeout(() => {
    reject(Error('Codex sidebar update timed out'));
    child.kill();
  },8000);
  child.on('error',reject);
  child.stdin.on('error',reject);
  child.on('close',()=>reject(Error('Codex app-server closed during sidebar update')));
  lines.on('line',line=>{
    try {
      const response=JSON.parse(line);
      if (!receive || response.id!==receive.id) return;
      if (response.error) receive.reject(Error(response.error.message || 'Codex sidebar update failed'));
      else receive.resolve(response.result);
    } catch (error) { reject(error); }
  });
  const send = message => child.stdin.write(JSON.stringify(message)+'\n');
  const request = (method,params) => new Promise((resolve,rejectRequest)=>{
    const id=++sequence;
    receive={id,resolve,reject:rejectRequest};
    send({id,method,params});
  });
  try {
    await request('initialize',{
      clientInfo:{name:'reviewer',title:'Reviewer',version:'1.0.0'},
      capabilities:{experimentalApi:true},
    });
    send({method:'initialized'});
    let section;
    let cursor;
    do {
      const page=await request('threadSection/list',{limit:100,cursor});
      section=page.data.find(item=>item.name==='reviewer');
      cursor=page.nextCursor;
    } while (!section && cursor);
    if (!section) ({section}=await request('threadSection/create',{name:'reviewer'}));
    await request('thread/name/set',{threadId,name});
    await request('thread/section/move',{threadId,sectionId:section.id});
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}
