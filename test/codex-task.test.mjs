import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {executeCodexTask} from '../codex-task.mjs';

test('task runner enables execution, captures command evidence, and cancels only its process group',async()=>{
  const root=await mkdtemp(join(tmpdir(),'reviewer-exec-task-'));
  const fake=join(root,'codex');
  try {
    await writeFile(fake,`#!${process.execPath}
const fs=require('node:fs'),{spawnSync,spawn}=require('node:child_process');
let input='';process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{
 const args=process.argv.slice(2),cwd=args[args.indexOf('-C')+1];
 fs.writeFileSync(${JSON.stringify(join(root,'args'))},JSON.stringify(args));
 if(input.endsWith('slow')) {
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);
  fs.writeFileSync(${JSON.stringify(join(root,'child-pid'))},String(child.pid));
  fs.writeFileSync(${JSON.stringify(join(root,'all-pids'))},JSON.stringify([process.pid,child.pid]));
  console.log(JSON.stringify({type:'item.started',item:{id:'command',type:'command_execution',command:'long task',status:'in_progress'}}));
  setInterval(()=>{},1000);return;
 }
 const result=spawnSync(process.execPath,['-e','require("node:fs").writeFileSync("proof.txt","executed");console.log("verified-file")'],{cwd,encoding:'utf8'});
 console.log(JSON.stringify({type:'item.completed',item:{id:'command',type:'command_execution',command:'write and verify proof.txt',status:'completed',exit_code:result.status,aggregated_output:result.stdout}}));
 fs.writeFileSync(args[args.indexOf('--output-last-message')+1],'File written and checked.');
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'File written and checked.'}}));
 console.log(JSON.stringify({type:'turn.completed'}));
});
`,{mode:0o700});
    const updates=[];
    const result=await executeCodexTask({id:randomUUID(),text:'Create a file and verify it',model:'task-model'},
      {root,bin:fake,onProgress:async value=>updates.push(value)});
    assert.equal(result.status,'done');assert.equal(result.exitCode,0);
    assert.equal(await readFile(join(result.workspace,'proof.txt'),'utf8'),'executed');
    assert.match(result.outputTail,/verified-file/);assert.equal(result.commands[0].exitCode,0);
    const args=JSON.parse(await readFile(join(root,'args'),'utf8'));
    assert.ok(args.includes('danger-full-access'));assert.equal(args[args.indexOf('--model')+1],'task-model');assert.ok(!args.includes('--output-schema'));assert.ok(!args.includes('--disable'));
    assert.ok(updates.length);
    const cancelled=await executeCodexTask({id:randomUUID(),text:'slow'},
      {root,bin:fake,cancelled:async()=>Boolean(await readFile(join(root,'child-pid'),'utf8').catch(()=>''))});
    assert.equal(cancelled.status,'cancelled');
    const pid=Number(await readFile(join(root,'child-pid'),'utf8'));
    for(let i=0;i<30;i++) {try {process.kill(pid,0);} catch {break;}await new Promise(r=>setTimeout(r,100));}
    assert.throws(()=>process.kill(pid,0),/ESRCH/);
    const timeout=await executeCodexTask({id:randomUUID(),text:'slow',timeoutMinutes:.002},{root,bin:fake});
    assert.equal(timeout.status,'failed');assert.equal(timeout.timedOut,true);
    assert.match(timeout.error,/超时/);
    const never=await executeCodexTask({id:randomUUID(),text:'nothing'},{root,bin:'/does/not/exist',cancelled:async()=>true});
    assert.equal(never.status,'cancelled');
    await rm(join(root,'all-pids'),{force:true});
    const parent=spawn(process.execPath,['--input-type=module','-e',
      `import {executeCodexTask} from ${JSON.stringify(new URL('../codex-task.mjs',import.meta.url).href)};
       await executeCodexTask({id:'orphan-proof',text:'slow'},{root:${JSON.stringify(root)},bin:${JSON.stringify(fake)}});`],{stdio:'ignore'});
    const exited=once(parent,'exit');
    let owned;
    for(let i=0;i<80;i++) {try {owned=JSON.parse(await readFile(join(root,'all-pids'),'utf8'));break;}catch{} await new Promise(r=>setTimeout(r,50));}
    assert.ok(owned);parent.kill('SIGKILL');await exited;
    for(const pid of owned) {
      for(let i=0;i<30;i++) {try {process.kill(pid,0);} catch {break;} await new Promise(r=>setTimeout(r,100));}
      assert.throws(()=>process.kill(pid,0),/ESRCH/);
    }

  } finally {await rm(root,{recursive:true,force:true});}
});

test('real Codex can execute a file task in an isolated directory', {skip:!process.env.REVIEWER_TEST_REAL_CODEX,timeout:180000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'reviewer-real-codex-task-'));
  try {
    const result=await executeCodexTask({id:randomUUID(),timeoutMinutes:2,text:'Use your shell tool to create proof.txt in the current directory with exactly reviewer-task-ok as its content, then read the file and verify it. Only operate on this proof.txt. Do not access other paths or network. Return the verified content.'},{root,settings:{reasoningEffort:'low',codexModel:process.env.REVIEWER_TEST_CODEX_MODEL}});
    assert.equal(result.status,'done',result.error);
    assert.equal((await readFile(join(result.workspace,'proof.txt'),'utf8')).trim(),'reviewer-task-ok');
    assert.ok(result.commands.length,'Expected real command execution evidence');
    assert.match(result.reply,/reviewer-task-ok/);
  } finally {await rm(root,{recursive:true,force:true});}
});

test('Claude Code, Doubao and custom CLI agents execute in the task workspace without cross-provider defaults',async()=>{
  const {taskInvocation,taskAgentCapabilities}=await import('../task-agents.mjs');
  const root=await mkdtemp(join(tmpdir(),'reviewer-ai-agents-'));
  try {
    const fake=join(root,'agent');
    await writeFile(fake,`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
let prompt='';process.stdin.on('data',s=>prompt+=s);process.stdin.on('end',()=>{
 fs.writeFileSync('agent-proof.txt','real-file');
 fs.writeFileSync('invocation.json',JSON.stringify({args,prompt,cwd:process.cwd()}));
 if(args.includes('--output-format')) {
  console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',id:'tool',name:'Bash',input:{command:'write agent-proof.txt'}}]}}));
  console.log(JSON.stringify({type:'user',message:{content:[{type:'tool_result',tool_use_id:'tool',content:'file verified'}]}}));
  console.log(JSON.stringify({type:'result',is_error:false,result:'Claude file checked'}));
 } else console.log('Doubao file checked');
});
`,{mode:0o700});
    for(const provider of ['claude','doubao','workbuddy','other']) {
      const env={...process.env,REVIEWER_CLAUDE_BIN:fake,REVIEWER_DOUBAO_BIN:fake,REVIEWER_WORKBUDDY_BIN:fake,
        REVIEWER_TASK_AGENTS:JSON.stringify({other:{label:'Other Agent',bin:fake,format:'text',args:['--prompt','{prompt}']}})};
      const result=await executeCodexTask({id:randomUUID(),provider,text:'write file'}, {root,env,settings:{codexModel:'codex-only'}});
      assert.equal(result.status,'done',result.error);assert.equal(result.provider,provider);
      assert.equal(await readFile(join(result.workspace,'agent-proof.txt'),'utf8'),'real-file');
      assert.match(result.reply,/file checked/);
      const invoked=JSON.parse(await readFile(join(result.workspace,'invocation.json'),'utf8'));
      assert.ok(!invoked.args.includes('codex-only'));assert.match(invoked.prompt || invoked.args.join(' '),/CURRENT USER TASK:\nwrite file/);
      if(['claude','workbuddy'].includes(provider)) {assert.equal(result.commands[0].status,'completed');assert.match(result.outputTail,/file verified/);}
      assert.equal(taskAgentCapabilities(env).find(row=>row.id===provider).available,true);
    }
    assert.throws(()=>taskInvocation('missing',{workspace:root,output:'unused',prompt:'task'}),/未配置/);
    const options={workspace:root,output:'unused',prompt:'task',model:'custom-local:fixture',effort:'high'};
    const doubao=taskInvocation('doubao',options);
    assert.deepEqual(doubao.args,['--model','custom-local:fixture','--effort','high','-p','-']);
    assert.equal(doubao.stdin,'task');
    for (const provider of ['workbuddy','claude']) {
      assert.deepEqual(taskInvocation(provider,options).args.slice(-4),['--model','custom-local:fixture','--effort','high']);
    }
    const codex=taskInvocation('codex',{...options,model:'',effort:'',settings:{codexModel:'old-model',reasoningEffort:'medium'}});
    assert.ok(!codex.args.includes('--model') && !codex.args.some(arg=>arg.startsWith('model_reasoning_effort=')));
    assert.equal(taskAgentCapabilities({...process.env,REVIEWER_CLAUDE_BIN:'/missing/claude'}).find(row=>row.id==='claude').available,false);
    const fail=join(root,'failure');
    await writeFile(fail,`#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'result',is_error:true,result:'Please log in'})));\n`,{mode:0o700});
    const failed=await executeCodexTask({id:randomUUID(),provider:'claude',text:'test'},{root,bin:fail});
    assert.equal(failed.status,'failed');assert.match(failed.error,/Please log in/);
  } finally {await rm(root,{recursive:true,force:true});}
});
