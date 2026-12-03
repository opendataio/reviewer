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
