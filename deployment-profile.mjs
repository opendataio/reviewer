import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {readUpdateFile,writeUpdateFile} from './release-update.mjs';

const activeFile='deployment-profile',noticeFile='deployment-switch',handoffFile='deployment-handoff';
const helper=fileURLToPath(import.meta.url);
const run=promisify(execFile);
const modes={
  local:{mode:'reviewer',storage:'sqlite'},
  worker:{mode:'reviewer',storage:'mongodb'},
  admin:{mode:'admin',storage:'mongodb'},
};
const activeStates=new Set(['preparing','draining','switching']);
const maximumDrain=120000,handoffWindow=180000;
const profileName=({mode,storage})=>storage==='sqlite'?'local':mode==='admin'?'admin':'worker';
const validProfile=profile=>typeof profile?.selection==='string' && Object.hasOwn(modes,profile.selection);

export async function applyDeploymentProfile(directory,env) {
  if (env.REVIEWER_INTERNAL_TOKEN) return;
  const profile=await readUpdateFile(directory,activeFile,null);
  if (!validProfile(profile)) return;
  const {mode,storage}=modes[profile.selection];
  env.REVIEWER_MODE=mode;
  env.REVIEWER_STORAGE=storage;
  env.REVIEWER_SELECTED_DEPLOYMENT=profile.selection;
  if (profile.mongoURI) env.REVIEWER_MONGODB_URI=profile.mongoURI;
}

function localNotice(directory) {
  try {return JSON.parse(readFileSync(join(directory,noticeFile+'.json'),'utf8'));}
  catch {return {};}
}
const liveHandoff=notice=>notice.status==='switching' && Date.now()-notice.updatedAt<handoffWindow;

export function deploymentSwitcher({directory,mode,storage,launch,endpoint,supported=process.platform==='darwin',
  prepare,busy,updateBusy,hasMongo,start=(...args)=>{
    const child=spawn(process.execPath,[helper,...args],{detached:true,stdio:'ignore',cwd:dirname(helper)});
    child.unref();
    return new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  }}) {
  const current=profileName({mode,storage});
  supported=Boolean(supported && /^gui\/\d+\/[\w.-]+$/.test(launch || ''));
  let pending=false;
  const draining=()=>pending || liveHandoff(localNotice(directory));
  function snapshot() {
    const notice=localNotice(directory);
    const stale=activeStates.has(notice.status) && !draining();
    return {supported,current,mongoConfigured:hasMongo,sqliteExists:existsSync(join(directory,'reviewer.sqlite')),
      notice:stale?{selection:notice.selection,status:'failed',error:'deploymentSwitch.interrupted'}:
        {selection:notice.selection,status:notice.status,error:notice.error}};
  }
  async function select(input) {
    if (!supported) throw Error('deploymentSwitch.unsupported');
    if (!validProfile(input) || input.selection===current) throw Error('deploymentSwitch.invalid');
    if (input.mongoURI!==undefined && (typeof input.mongoURI!=='string' || input.mongoURI.length>4096 ||
        input.mongoURI && input.selection==='local')) throw Error('deploymentSwitch.invalidMongo');
    if (draining()) throw Error('deploymentSwitch.busy');
    pending=true;
    const {selection}=input;
    const id=randomUUID();
    const write=(status,error)=>writeUpdateFile(directory,noticeFile,{id,selection,status,error,updatedAt:Date.now()});
    try {
      if (await updateBusy()) throw Error('deploymentSwitch.busy');
      await write('preparing');
    } catch(error) {pending=false;throw error;}
    void (async()=>{
      let phase='preparing';
      try {
        const previous=await readUpdateFile(directory,activeFile,null);
        const target={selection,mongoURI:input.mongoURI?.trim() || previous?.mongoURI};
        const until=Date.now()+maximumDrain;
        phase='draining';
        await write(phase);
        while (busy() && Date.now()<until) await wait(300);
        if (busy() || await updateBusy()) throw Error('deploymentSwitch.busy');
        phase='preparing';
        await write(phase);
        await prepare(selection,input.mongoURI?.trim() || '');
        await writeUpdateFile(directory,handoffFile,{id,previous,current,target});
        phase='switching';
        await write(phase);
        await start(directory,id,launch,endpoint);
      } catch(error) {
        await rm(join(directory,handoffFile+'.json'),{force:true}).catch(()=>{});
        const reason=/^deploymentSwitch\.[A-Za-z]+$/.test(error?.message)?error.message:
          phase==='preparing'?'deploymentSwitch.prepareFailed':'deploymentSwitch.restartFailed';
        await write('failed',reason).catch(()=>{});
      } finally {pending=false;}
    })();
    return {status:'preparing',selection};
  }
  return {snapshot,select,draining};
}

export async function performDeploymentHandoff(directory,id,{restart,healthy}) {
  const handoff=await readUpdateFile(directory,handoffFile,null);
  const notice=localNotice(directory);
  if (handoff?.id!==id || notice.id!==id || notice.status!=='switching' || !validProfile(handoff.target) || !Object.hasOwn(modes,handoff.current)) return false;
  const finish=(status,error)=>writeUpdateFile(directory,noticeFile,{id,selection:handoff.target.selection,status,error,updatedAt:Date.now()});
  let switched=false;
  try {
    await writeUpdateFile(directory,activeFile,handoff.target);
    switched=true;
    await restart();
    if (!await healthy(modes[handoff.target.selection])) throw Error();
    await finish('done');
    return true;
  } catch {
    let restored=false;
    try {
      if (switched) {
        await writeUpdateFile(directory,activeFile,handoff.previous);
        await restart();
      }
      restored=await healthy(modes[handoff.current]);
    } catch {}
    await finish('failed',restored?'deploymentSwitch.rolledBack':'deploymentSwitch.rollbackFailed').catch(()=>{});
    return false;
  } finally {await rm(join(directory,handoffFile+'.json'),{force:true}).catch(()=>{});}
}

if (process.argv[1] && resolve(process.argv[1])===helper) {
  const [directory,id,launch,endpoint]=process.argv.slice(2);
  if (!/^[a-f0-9-]{36}$/.test(id || '') || !/^gui\/\d+\/[\w.-]+$/.test(launch || '') ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint || '')) process.exit(2);
  const restart=()=>run('/bin/launchctl',['kickstart','-k',launch],{timeout:20000});
  async function healthy(expected) {
    for (let count=0;count<30;count++) {
      const health=await fetch(endpoint+'/health',{signal:AbortSignal.timeout(1000)})
        .then(response=>response.ok?response.json():null).catch(()=>null);
      if (health?.ok && health.mode===expected?.mode && health.storage===expected?.storage) return true;
      await wait(1000);
    }
    return false;
  }
  process.exitCode=await performDeploymentHandoff(directory,id,{restart,healthy})?0:1;
}
