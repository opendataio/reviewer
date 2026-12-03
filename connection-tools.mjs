import { execFile } from './job-context.mjs';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isolatedCliFlags,parseCliResult} from './provider-models.mjs';
import { join, delimiter } from 'node:path';
import { promisify } from 'node:util';
import { agentAvailable, taskAgents } from './task-agents.mjs';

const run = promisify(execFile);
const packages = {
  codex: '@openai/codex',
  claude: '@anthropic-ai/claude-code',
  doubao: '@bytedance/doubao-cli',
  workbuddy: '@tencent-ai/codebuddy-code',
};
const binaries = {codex:'codex',claude:'claude',doubao:'doubao',workbuddy:'codebuddy'};
const brewTools={
  github:{bin:'gh',formula:'gh',version:['--version']},
  jira:{bin:'acli',formula:'atlassian/acli/acli',version:['--version']},
  buildkite:{bin:'bk',formula:'buildkite/buildkite/bk@3',version:['version'],opt:'bk@3'},
};
const installing = new Set();
export const toolPrefix = (state,id) => join(state,'connection-tools',id);

export function addToolPaths(state) {
  const paths = Object.keys(packages).map(id=>join(toolPrefix(state,id),'node_modules','.bin'));
  process.env.PATH = [...new Set([...paths,...(process.env.PATH || '').split(delimiter)])].join(delimiter);
}
export function connectionInstallers() {
  return [
    ...(agentAvailable('brew')?Object.keys(brewTools):[]),
    ...(agentAvailable('npm') && process.platform!=='win32'?Object.keys(packages):[]),
  ];
}
export function installedToolPaths(state) {
  return Object.fromEntries([...Object.entries(brewTools).flatMap(([id,tool])=>{
    const bin=toolBinary(id);
    return bin && bin!==tool.bin && agentAvailable(bin)?[[id,bin]]:[];
  }),...Object.entries(binaries).flatMap(([id,name])=>{
    const bin=join(toolPrefix(state,id),'node_modules','.bin',name);
    return agentAvailable(bin)?[[id,bin]]:[];
  })]);
}
export async function installConnectionTool(state,id) {
  if (!connectionInstallers().includes(id)) throw Error('connectionInstallUnavailable');
  if (installing.has(id)) throw Error('connectionInstallRunning');
  installing.add(id);
  let staging;
  try {
    const prefix = toolPrefix(state,id);
    const root = join(state,'connection-tools');
    await mkdir(root,{recursive:true,mode:0o700});
    const env = {HOME:process.env.HOME,PATH:process.env.PATH,LANG:process.env.LANG,NODE_USE_SYSTEM_CA:'1'};
    const systemBundle = '/etc/ssl/cert.pem';
    const caBundle = process.env.NODE_EXTRA_CA_CERTS || (existsSync(systemBundle)?systemBundle:null);
    if (caBundle) env.NODE_EXTRA_CA_CERTS=caBundle;
    if (Object.hasOwn(brewTools,id)) {
      const tool=brewTools[id];
      if (!agentAvailable(toolBinary(id))) await run('brew',['install',tool.formula],
        {env:{...env,HOMEBREW_NO_AUTO_UPDATE:'1'},timeout:300000});
      await run(toolBinary(id),tool.version,{env,timeout:10000});
      return {installed:true};
    }
    if (installedToolPaths(state)[id]) return {installed:true};

    staging = await mkdtemp(join(root,id+'-'));
    const name = packages[id];
    await writeFile(join(staging,'package.json'),JSON.stringify({private:true,allowScripts:{[name]:true}}));
    await run('npm',['install','--prefix',staging,'--registry=https://registry.npmjs.org/',
      '--no-audit','--no-fund','--no-progress','--fetch-retries=1','--fetch-timeout=45000',name],
    {cwd:staging,env,timeout:150000});
    await run(join(staging,'node_modules','.bin',binaries[id]),['--version'],{cwd:staging,env,timeout:10000});
    await rename(staging,prefix);
    staging=undefined;
    return {installed:true};
  } catch {
    throw Error('connectionInstallFailed');
  } finally {
    installing.delete(id);
    if (staging) await rm(staging,{recursive:true,force:true}).catch(()=>{});
  }
}

const authChecks = {
  github:['api','--hostname','github.com','user','--jq','.login'],
  codex:['login','status'],
  claude:['auth','status','--json'],
  doubao:['auth','status','--verify'],
  jira:['jira','auth','status'],buildkite:['auth','status'],
};
const loginArgs = {
  github:['auth','login','--hostname','github.com','--web'],
  codex:['login'], claude:['auth','login'], doubao:['login'], workbuddy:[],
  jira:['jira','auth','login','--web'],buildkite:['auth','login'],
};
const loginRequired=/login_required|not logged in|not authenticated|please (?:log|sign) in|未登录|请登录|token.*expired|HTTP 401|gh auth login/i;
const authCache = new Map();
function toolBinary(id) {
  if (Object.hasOwn(brewTools,id)) {
    const {bin,opt}=brewTools[id];
    if (agentAvailable(bin) || !opt) return bin;
    return (process.env.PATH || '').split(delimiter).filter(path=>path.endsWith('/bin'))
      .map(path=>join(path,'..','opt',opt,'bin',bin)).find(agentAvailable) || bin;
  }
  return taskAgents().find(tool=>tool.id===id)?.bin;
}

export function refreshToolAuth(id,force=false) {
  if (!Object.hasOwn(loginArgs,id)) throw Error('connectionInstallUnavailable');
  const bin = toolBinary(id);
  if (!bin || !agentAvailable(bin)) return Promise.resolve('missing');
  if (id==='workbuddy' && !force) return Promise.resolve(authCache.get(id)?.status || 'unchecked');
  if (id!=='workbuddy' && !Object.hasOwn(authChecks,id)) return Promise.resolve('manual');
  const cached = authCache.get(id);
  if (cached?.pending) return cached.pending;
  if (!force && cached && Date.now()-cached.checkedAt<60000) return Promise.resolve(cached.status);
  const entry = {status:cached?.status || 'checking'};
  entry.pending = (async()=>{
    let cwd;
    try {
      const workbuddy=id==='workbuddy';
      if (workbuddy) cwd=await mkdtemp(join(tmpdir(),'reviewer-workbuddy-auth-'));
      const proc = run(bin,workbuddy?['-p','--output-format','json','--no-session-persistence',...isolatedCliFlags]:authChecks[id],{
        cwd,env:{...process.env,GH_PROMPT_DISABLED:'1',CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'},
        timeout:workbuddy?45000:10000,maxBuffer:64*1024,
      });
      proc.child.stdin.on('error',()=>{});
      proc.child.stdin.end(workbuddy?'Reply with only OK.':undefined);
      const {stdout,stderr}=await proc;
      if(workbuddy) {
        if (loginRequired.test(stdout+stderr)) return 'login';
        const result=parseCliResult(stdout);
        return !result.is_error && typeof result.result==='string' && /\bOK\b/i.test(result.result)?'ready':'unavailable';
      }
      if(id==='jira' || id==='buildkite') {
        if (loginRequired.test(stdout+stderr)) return 'login';
        return /logged in|authenticated|organization|site:/i.test(stdout)?'ready':'unavailable';
      }
      if(id==='claude') return JSON.parse(stdout).loggedIn===true?'ready':'login';
      if(id==='codex') return /logged in/i.test(stdout+stderr)?'ready':'unavailable';
      if(id==='doubao') return /login_required|未登录/.test(stdout+stderr)?'login':'ready';
      const login=stdout.trim();
      if (/^[-A-Za-z0-9]+$/.test(login) && login!=='null') {entry.login=login;return 'ready';}
      return 'unavailable';
    } catch(error) {
      const detail=String(error.stdout || '')+' '+String(error.stderr || '');
      if ((id==='doubao' && error.code===4) ||
          loginRequired.test(detail)) return 'login';
      return 'unavailable';
    } finally {
      if (cwd) await rm(cwd,{recursive:true,force:true}).catch(()=>{});
    }
  })().then(status=>{
    entry.status=status;
    entry.checkedAt=Date.now();
    delete entry.pending;
    return status;
  });
  authCache.set(id,entry);
  return entry.pending;
}

export function connectionAuthState() {
  return Object.fromEntries(Object.keys(loginArgs).map(id=>{
    const bin=toolBinary(id);
    const status=!bin || !agentAvailable(bin)?'missing':id==='workbuddy'?authCache.get(id)?.status || 'unchecked':Object.hasOwn(authChecks,id)?authCache.get(id)?.status || 'checking':'manual';
    return [id,status];
  }));
}

export async function verifiedGitHubLogin(force=false) {
  return await refreshToolAuth('github',force)==='ready' ? authCache.get('github')?.login || '' : '';
}
export function refreshConnectionAuth(force=false) {
  return Promise.allSettled(Object.keys(authChecks).filter(id=>id!=='github').map(id=>refreshToolAuth(id,force))).then(results=>({
    summary:'connections',count:results.filter(result=>result.status==='fulfilled' && result.value==='ready').length,
  }));
}
const quoteShell = value => "'"+value.replaceAll("'","'\\''")+"'";

export async function openConnectionLogin(state,id) {
  if (process.platform!=='darwin' || !Object.hasOwn(loginArgs,id)) throw Error('connectionLoginUnavailable');
  const bin=toolBinary(id);
  if (!bin || !agentAvailable(bin)) throw Error('connectionLoginUnavailable');
  const directory=join(state,'connection-tools','login');
  await mkdir(directory,{recursive:true,mode:0o700});
  const command=join(directory,id+'.command');
  await writeFile(command,'#!/bin/sh\nexport PATH='+quoteShell(process.env.PATH || '')+'\nexec '+
    [bin,...loginArgs[id]].map(quoteShell).join(' ')+'\n',{mode:0o700});
  try {
    await run('/usr/bin/open',['-a','Terminal',command],{timeout:5000});
  } catch {throw Error('connectionLoginUnavailable');}
}
