import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {supervise} from '../service-supervisor.mjs';

test('storage failures retry with bounded backoff, stop cancels retries',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'reviewer-supervisor-'));
  const log=join(dir,'starts');
  const entry=join(dir,'child.mjs');
  await writeFile(entry,`import {appendFileSync} from 'node:fs';
    appendFileSync(${JSON.stringify(log)},Date.now()+'\\n');process.exit(75);`);
  const service=supervise({entry,minDelay:80,maxDelay:160});
  try {
    let starts;
    for(let i=0;i<100;i++) {
      starts=(await readFile(log,'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(Number);
      if(starts.length>=4) break;
      await sleep(30);
    }
    assert.ok(starts.length>=4);
    assert.ok(starts[1]-starts[0]>=80);
    assert.ok(starts[2]-starts[1]>=160);
    assert.ok(starts[3]-starts[2]<800);
    await service.stop();
    const stopped=await readFile(log,'utf8');
    await sleep(250);
    assert.equal(await readFile(log,'utf8'),stopped);
    assert.equal(await service.done,0);
  } finally {await service.stop();await rm(dir,{recursive:true,force:true});}
});

test('unrelated startup errors fail without storage retries',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'reviewer-supervisor-'));
  const entry=join(dir,'child.mjs');
  await writeFile(entry,'process.exit(42);');
  try {assert.equal(await supervise({entry}).done,42);}
  finally {await rm(dir,{recursive:true,force:true});}
});

test('killed supervisor leaves no child or tool process behind',{skip:process.platform==='win32'},async()=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {copyFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'reviewer-supervisor-'));
  await copyFile(new URL('../service-child.mjs',import.meta.url),join(dir,'service-child.mjs'));
  await copyFile(new URL('../service-supervisor.mjs',import.meta.url),join(dir,'service-supervisor.mjs'));
  const pidsFile=join(dir,'pids');
  await writeFile(join(dir,'server.mjs'),`import {spawn} from 'node:child_process';
    import {writeFileSync} from 'node:fs';
    const tool=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);
    writeFileSync(${JSON.stringify(pidsFile)},JSON.stringify([process.pid,tool.pid]));
    setInterval(()=>{},1000);`);
  await writeFile(join(dir,'parent.mjs'),`import {supervise} from './service-supervisor.mjs';await supervise().done;`);
  const parent=spawn(process.execPath,[join(dir,'parent.mjs')],{stdio:'ignore'});
  const exited=once(parent,'exit');
  let pids=[];
  const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
  try {
    for(let i=0;i<100;i++) {
      pids=JSON.parse(await readFile(pidsFile,'utf8').catch(()=>'[]'));
      if(pids.length) break;
      await sleep(30);
    }
    assert.equal(pids.length,2);
    parent.kill('SIGKILL');await exited;
    for(let i=0;i<100 && pids.some(alive);i++) await sleep(30);
    assert.ok(pids.every(pid=>!alive(pid)),'executor and tool exit after parent is killed');
  } finally {
    parent.kill('SIGKILL');
    for(const pid of pids) if(alive(pid)) process.kill(pid,'SIGKILL');
    await rm(dir,{recursive:true,force:true});
  }
});
