import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('.',import.meta.url));
const stamp='.reviewer-version.json';
const runtimeFile=/^(?:[\w-]+\.mjs|package\.json|(?:public|schemas)\/[\w.-]+)$/;
const digest=async (directory,file)=>createHash('sha256').update(await readFile(join(directory,file))).digest('hex');

export async function deployedVersion(directory=root) {
  try {
    const {commit,committedAt,files}=JSON.parse(await readFile(join(directory,stamp),'utf8'));
    if (!/^[a-f0-9]{40}$/.test(commit) || !Number.isFinite(Date.parse(committedAt)) || !files?.['server.mjs']) return null;
    for (const [file,hash] of Object.entries(files)) {
      if (!runtimeFile.test(file) || await digest(directory,file)!==hash) return null;
    }
    return {commit,committedAt};
  } catch { return null; }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
  git('diff','--quiet','HEAD','--');
  const [commit,committedAt]=git('show','-s','--format=%H%n%cI','HEAD').trim().split('\n');
  const paths=git('ls-tree','-r','--name-only','HEAD').trim().split('\n').filter(file=>runtimeFile.test(file) && file!=='smoke.mjs');
  const target=resolve(process.argv[2] || root);
  const files={};
  for (const file of paths) {
    files[file]=await digest(root,file);
    if (await digest(target,file)!==files[file]) throw Error('Deployment differs from '+commit.slice(0,8)+' at '+file);
  }
  const temporary=join(target,stamp+'.tmp');
  await writeFile(temporary,JSON.stringify({commit,committedAt,files})+'\n');
  await rename(temporary,join(target,stamp));
  console.log(commit+' '+committedAt);
}
