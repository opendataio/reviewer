import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('.',import.meta.url));
const stamp='.reviewer-version.json';
const commitHash=/^[a-f0-9]{40}$/;
const githubRepo=/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/;
const validCommit=entry=>commitHash.test(entry?.commit) && Number.isFinite(Date.parse(entry?.committedAt));
const runtimeFile=/^(?:[\w-]+\.mjs|package(?:-lock)?\.json|(?:public|schemas)\/[\w.-]+)$/;
const digest=async (directory,file)=>createHash('sha256').update(await readFile(join(directory,file))).digest('hex');

export async function deployedRelease(directory=root) {
  try {
    const {commit,committedAt,files,history,repository}=JSON.parse(await readFile(join(directory,stamp),'utf8'));
    if (!validCommit({commit,committedAt}) || !files?.['server.mjs']) return null;
    for (const [file,hash] of Object.entries(files)) {
      if (!runtimeFile.test(file) || await digest(directory,file)!==hash) return null;
    }
    const recent=Array.isArray(history) && history[0]?.commit===commit
      ? history.slice(0,20).filter(entry=>validCommit(entry) && typeof entry.subject==='string')
        .map(({commit,committedAt,subject,committer})=>({commit,committedAt,subject:subject.slice(0,300),
          ...(typeof committer==='string' && committer.trim()?{committer:committer.trim().slice(0,150)}:{})}))
      : [];
    return {version:{commit,committedAt},history:recent,repository:githubRepo.test(repository)?repository:null};
  } catch { return null; }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
  git('diff','--quiet','HEAD','--');
  const [commit,committedAt]=git('show','-s','--format=%H%n%cI','HEAD').trim().split('\n');
  const history=git('log','--first-parent','-n20','-z','--format=%H%x00%cI%x00%s%x00%cn','HEAD').split('\0');
  const entries=[];
  for (let i=0;i+3<history.length;i+=4) {
    entries.push({commit:history[i],committedAt:history[i+1],subject:history[i+2],committer:history[i+3]});
  }
  let repository=null;
  try {
    const origin=git('remote','get-url','origin').trim();
    const name=origin.match(/^(?:https:\/\/(?:[^/@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)$/)?.[1].replace(/\.git$/,'');
    if (githubRepo.test(name)) repository=name;
  } catch {}
  const paths=git('ls-tree','-r','--name-only','HEAD').trim().split('\n').filter(file=>runtimeFile.test(file) && file!=='smoke.mjs');
  const target=resolve(process.argv[2] || root);
  const files={};
  for (const file of paths) {
    files[file]=await digest(root,file);
    if (await digest(target,file)!==files[file]) throw Error('Deployment differs from '+commit.slice(0,8)+' at '+file);
  }
  const temporary=join(target,stamp+'.tmp');
  await writeFile(temporary,JSON.stringify({commit,committedAt,files,history:entries,repository})+'\n');
  await rename(temporary,join(target,stamp));
  console.log(commit+' '+committedAt);
}
