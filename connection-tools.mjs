import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join, delimiter } from 'node:path';
import { promisify } from 'node:util';
import { agentAvailable } from './task-agents.mjs';

const run = promisify(execFile);
const packages = {
  codex: '@openai/codex',
  claude: '@anthropic-ai/claude-code',
  doubao: '@bytedance/doubao-cli',
  workbuddy: '@tencent-ai/codebuddy-code',
};
const binaries = {codex:'codex',claude:'claude',doubao:'doubao',workbuddy:'codebuddy'};
const installing = new Set();
export const toolPrefix = (state,id) => join(state,'connection-tools',id);

export function addToolPaths(state) {
  const paths = Object.keys(packages).map(id=>join(toolPrefix(state,id),'node_modules','.bin'));
  process.env.PATH = [...new Set([...paths,...(process.env.PATH || '').split(delimiter)])].join(delimiter);
}
export function connectionInstallers() {
  return agentAvailable('npm') && process.platform!=='win32' ? Object.keys(packages) : [];
}
export function installedToolPaths(state) {
  return Object.fromEntries(Object.entries(binaries).flatMap(([id,name])=>{
    const bin=join(toolPrefix(state,id),'node_modules','.bin',name);
    return agentAvailable(bin)?[[id,bin]]:[];
  }));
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
