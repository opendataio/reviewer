import {spawn} from 'node:child_process';
// One IPC-linked process group per task: losing the worker stops this task's
// AI agent and foreground tools, without signalling the Reviewer's own group.
const orphan=()=>{
  if(process.platform!=='win32') process.kill(-process.pid,'SIGKILL');
  else process.exit(75);
};
process.once('disconnect',orphan);
if(!process.connected) orphan();
const [bin,...args]=process.argv.slice(2);
const child=spawn(bin,args,{stdio:'inherit',env:process.env});
child.once('error',error=>{console.error(error.code==='ENOENT'?'Worker 找不到所选 AI 工具可执行文件':error.message);process.exit(127);});
child.once('exit',(code,signal)=>process.exit(code ?? (signal?1:0)));
