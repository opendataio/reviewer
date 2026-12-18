import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,rename,rm,readdir,lstat} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {commitPattern,readUpdateFile,writeUpdateFile,repository,releaseCommandEnv} from './release-update.mjs';

const [directory,previous,commit,launch,endpoint,attempt]=process.argv.slice(2);
if (!commitPattern.test(previous) || !commitPattern.test(commit) ||
    !/^gui\/\d+\/[\w.-]+$/.test(launch) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) process.exit(2);
const run=promisify(execFile);
const root=join(directory,'managed-releases');
const reads=()=>readUpdateFile(directory,'release-notice');
const original=await reads();
if (original.commit!==commit || (attempt && original.attempt!==attempt) || original.status!=='staging') process.exit(2);
const owns=current=>current.commit===commit && current.attempt===original.attempt;
const saved=await readUpdateFile(directory,'active-release',null);
const state=async(status,error)=>{
  const current=await reads();
  if (owns(current))
    await writeUpdateFile(directory,'release-notice',{...current,status,error});
};
const gitEnv=releaseCommandEnv();
const restart=()=>run('/bin/launchctl',['kickstart','-k',launch],{timeout:20000});
async function healthy(expected) {
  // Allow a cold MongoDB snapshot and the supervisor restart to finish.
  for (let i=0;i<130;i++) {
    try {
      const response=await fetch(endpoint+'/health',{signal:AbortSignal.timeout(1500)});
      if (response.ok && (await response.json()).version?.commit===expected) return true;
    } catch {}
    await wait(1000);
  }
  return false;
}
let temporary,targetCreated,switched=false;
try {
  await mkdir(root,{recursive:true,mode:0o700});
  temporary=await mkdtemp(join(root,'stage-'));
  const command=(bin,args,timeout=120000)=>run(bin,args,{cwd:temporary,env:gitEnv,timeout,maxBuffer:2*1024*1024});
  await command('git',['clone','--single-branch','--branch','main','https://github.com/'+repository+'.git','.']);
  if (!original.manual) await command('git',['merge-base','--is-ancestor',previous,commit]);
  await command('git',['merge-base','--is-ancestor',commit,'origin/main']);
  await command('git',['checkout','--detach',commit]);
  await command('npm',['ci','--ignore-scripts','--prefer-offline','--no-audit','--no-fund','--fetch-retries=1']);
  await command(process.execPath,['smoke.mjs']);
  await command(process.execPath,['version.mjs']);
  const notice=await reads();
  if (!owns(notice) || notice.status!=='staging') throw Error('updateCancelled');
  const target=join(root,commit);
  if (await lstat(target).catch(error=>{if(error.code!=='ENOENT') throw error;}))
    await rm(target,{recursive:true,force:true});
  await rename(temporary,target);
  temporary=null;
  targetCreated=target;
  const staged=await reads();
  if (!owns(staged) || staged.status!=='staging') throw Error('updateCancelled');
  await state('ready');
  for (let i=0;i<900;i++) {
    const current=await reads();
    if (!owns(current) || !['ready','installing'].includes(current.status)) throw Error('updateCancelled');
    if (current.status==='installing') break;
    if (i===899) throw Error('updateTimedOut');
    await wait(1000);
  }
  await writeUpdateFile(directory,'active-release',{commit});
  switched=true;
  await restart();
  if (!await healthy(commit)) throw Error('updateHealthFailed');
  await state('installed');
  for (const name of await readdir(root))
    if (commitPattern.test(name) && name!==commit && name!==saved?.commit)
      await rm(join(root,name),{recursive:true,force:true});
} catch (error) {
  if (switched) {
    await writeUpdateFile(directory,'active-release',saved);
    await restart().catch(()=>{});
    const restored=await healthy(previous);
    await state('failed',restored?'updateRolledBack':'updateRollbackFailed');
  } else if (error.message!=='updateCancelled') await state('failed','updateValidationFailed');
} finally {
  if (temporary) await rm(temporary,{recursive:true,force:true}).catch(()=>{});
  if (targetCreated && !switched && owns(await reads())) await rm(targetCreated,{recursive:true,force:true}).catch(()=>{});
}
