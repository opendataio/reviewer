import {execFile,spawn,accountJobBytes,checkJobCancellation,jobSignal} from './job-context.mjs';
import {get as httpsGet} from 'node:https';
import {getCACertificates} from 'node:tls';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const run=promisify(execFile);
export const repository='opendataio/reviewer';
const source='https://github.com/'+repository+'.git';
export const commitPattern=/^[a-f0-9]{40}$/;
const helper=fileURLToPath(new URL('./release-install.mjs',import.meta.url));

export function releaseCommandEnv() {
  const systemBundle='/etc/ssl/cert.pem';
  const ssl=process.env.SSL_CERT_FILE;
  const extra=process.env.NODE_EXTRA_CA_CERTS || ssl || (existsSync(systemBundle)?systemBundle:null);
  return {PATH:process.env.PATH,HOME:process.env.HOME,GIT_TERMINAL_PROMPT:'0',NODE_USE_SYSTEM_CA:'1',
    ...(ssl?{SSL_CERT_FILE:ssl}:{}),...(extra?{NODE_EXTRA_CA_CERTS:extra}:{})};
}

let githubCA;
async function githubReleaseJSON(path,errorKey) {
  githubCA ??= [...new Set([...getCACertificates('default'),...getCACertificates('system')])];
  const response=await new Promise((resolve,reject)=>{
    httpsGet('https://api.github.com/repos/'+repository+path,{
      headers:{Accept:'application/vnd.github+json','User-Agent':'Reviewer'},ca:githubCA,signal:jobSignal()?AbortSignal.any([jobSignal(),AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),
    },resolve).on('error',reject);
  }).catch(()=>{throw Error(errorKey);});
  if (response.statusCode!==200) {response.resume();throw Error(errorKey);}
  let bytes=0;
  const chunks=[];
  for await (const chunk of response) {
    accountJobBytes(chunk.length);
    bytes+=chunk.length;
    if (bytes>1024*1024) throw Error(errorKey);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

export async function mainHead(readOnly=false) {
  if (readOnly) {
    const sha=(await githubReleaseJSON('/git/ref/heads/main','updateCheckFailed')).object?.sha;
    if (!commitPattern.test(sha)) throw Error('updateCheckFailed');
    return sha;
  }
  const {stdout}=await run('git',['ls-remote',source,'refs/heads/main'],{
    timeout:15000,maxBuffer:16384,env:{...process.env,GIT_TERMINAL_PROMPT:'0'},
  });
  const commit=stdout.trim().split('\t')[0];
  if (!commitPattern.test(commit)) throw Error('updateCheckFailed');
  return commit;
}

export async function mainHistory() {
  const rows=await githubReleaseJSON('/commits?sha=main&per_page=20','updateHistoryUnavailable');
  if (!Array.isArray(rows)) throw Error('updateHistoryUnavailable');
  return rows.slice(0,20).flatMap(row=>commitPattern.test(row?.sha) && Number.isFinite(Date.parse(row.commit?.committer?.date))
    ? [{commit:row.sha,committedAt:row.commit.committer.date,subject:String(row.commit.message || '').split('\n')[0].slice(0,240),
      committer:String(row.commit.committer.name || '').slice(0,100)}]:[]);
}

export async function readUpdateFile(directory,key,fallback={}) {
  try { return JSON.parse(await readFile(join(directory,key+'.json'),'utf8')); }
  catch { return fallback; }
}
export async function writeUpdateFile(directory,key,value) {
  const file=join(directory,key+'.json');
  const temporary=file+'.'+process.pid+'.tmp';
  try {
    await writeFile(temporary,JSON.stringify(value),{mode:0o600});
    await rename(temporary,file);
  } finally { await rm(temporary,{force:true}).catch(()=>{}); }
}

export function releaseUpdater({directory,version,launch,endpoint,busy,cancelRefresh=()=>{},readOnly=false,clock=Date.now,head=mainHead,history=mainHistory,historyInterval=300000,
  start=(...args)=>{
    const child=spawn(process.execPath,[helper,...args],{detached:true,stdio:'ignore'});
    child.on('error',()=>{});
    child.unref();
  }}={}) {
  const configurable=Boolean(version);
  const supported=Boolean(configurable && launch && !readOnly && process.platform==='darwin');
  const preferences=()=>readUpdateFile(directory,'release-preferences',{enabled:true,delayMinutes:2});
  const saved=()=>readUpdateFile(directory,'release-notice');
  let historyPending,upstream={branch:'main',rows:[],status:'waiting',lastAt:null,nextAt:null};
  let checking=false,draining=false,lastCheck=0,headStatus='waiting',writes=Promise.resolve();
  const serial=task=>{const pending=writes.then(task);writes=pending.catch(()=>{});return pending;};
  async function snapshot() {
    const [config,notice]=await Promise.all([preferences(),saved()]);
    return {supported,configurable,config,upstream,headStatus,notice:notice.commit!==version?notice:{}};
  }
  const configure=input=>serial(async()=>{
    if (typeof input.enabled!=='boolean' || !Number.isInteger(input.delayMinutes) || input.delayMinutes<1 || input.delayMinutes>1440)
      throw Error('updateInvalidSettings');
    const previous=await preferences();
    await writeUpdateFile(directory,'release-preferences',{enabled:input.enabled,delayMinutes:input.delayMinutes});
    const notice=await saved();
    if (!input.enabled && !notice.manual && ['staging','ready'].includes(notice.status))
      await writeUpdateFile(directory,'release-notice',{...notice,status:'cancelled'});
    if (notice.status==='scheduled' && (previous.enabled!==input.enabled || previous.delayMinutes!==input.delayMinutes))
      await writeUpdateFile(directory,'release-notice',{...notice,dueAt:clock()+input.delayMinutes*60000});
    return snapshot();
  });
  const cancel=commit=>serial(async()=>{
    const notice=await saved();
    if (notice.commit!==commit || !['scheduled','staging','ready'].includes(notice.status)) throw Error('updateCannotCancel');
    await writeUpdateFile(directory,'release-notice',{...notice,status:'cancelled'});
    return snapshot();
  });
  async function stage(notice) {
    const attempt=randomUUID();
    await writeUpdateFile(directory,'release-notice',{...notice,attempt,status:'staging'});
    start(directory,version,notice.commit,launch,endpoint,attempt);
  }
  const installNow=commit=>serial(async()=>{
    const notice=await saved();
    if (!supported || !commitPattern.test(commit) || commit===version ||
        (notice.commit!==commit && !upstream.rows.some(row=>row.commit===commit))) throw Error('updateCannotInstall');
    if (['staging','ready','installing'].includes(notice.status)) {
      if (notice.commit!==commit) throw Error('updateAlreadyRunning');
      return snapshot();
    }
    await stage({commit,manual:true,dueAt:clock()});
    return snapshot();
  });
  async function tick({checkHead=true,checkHandoff=true,force=false}={}) {
    if (!configurable || checking) return;
    checking=true;
    try {
      const now=clock();
      if (checkHead && (force || !lastCheck || now-lastCheck>=(readOnly?300000:60000))) {
        lastCheck=now;
        const remote=await head(readOnly).catch(()=>null);
        checkJobCancellation();
        headStatus=remote?'done':'failed';
        await serial(async()=>{
          const [config,notice]=await Promise.all([preferences(),saved()]);
          if (remote && remote!==version && remote!==notice.commit && !['staging','ready','installing'].includes(notice.status))
            await writeUpdateFile(directory,'release-notice',{commit:remote,status:'scheduled',dueAt:now+config.delayMinutes*60000});
          if (remote===version && notice.commit && notice.commit!==version)
            await writeUpdateFile(directory,'release-notice',{});
        });
      }
      if (!checkHandoff) return;
      await serial(async()=>{
        checkJobCancellation();
        const [config,notice]=await Promise.all([preferences(),saved()]);
        checkJobCancellation();
        if (supported && config.enabled && notice.commit!==version && notice.status==='scheduled' && notice.dueAt<=now) {
          // The installer stages and tests before requesting an idle handoff.
          await stage(notice);
        }
        draining=supported && (config.enabled || notice.manual) && ['ready','installing'].includes(notice.status) && notice.commit!==version;
        if (draining && notice.status==='ready') {
          cancelRefresh();
          if (!busy()) {
            try { await writeUpdateFile(directory,'release-notice',{...notice,status:'installing'}); }
            catch(error) {draining=false;throw error;}
          }
        }
        if (['staging','ready','installing'].includes(notice.status) && notice.commit!==version && now-notice.dueAt>20*60000)
          await writeUpdateFile(directory,'release-notice',{...notice,status:'failed',error:'updateTimedOut'});
      });
    } finally { checking=false; }
  }
  function refreshHistory() {
    if (historyPending) return historyPending;
    const now=clock();
    upstream={...upstream,status:'running',lastAt:now,nextAt:now+historyInterval};
    historyPending=(async()=>{
      try {
        const rows=await history();
        upstream={...upstream,rows,status:'done'};
      } catch {
        upstream={...upstream,status:'failed'};
      } finally {historyPending=undefined;}
    })();
    return historyPending;
  }
  return {snapshot,configure,cancel,installNow,tick,refreshHistory,draining:()=>draining};
}
