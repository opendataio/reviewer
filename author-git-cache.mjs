import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const reusableRefs=['refs/reviewer/source/base','refs/reviewer/source/head'];

export async function seedAuthorGitObjects(git,directory,root,sources) {
  const canonical=await realpath(root);
  const seen=new Set();
  for (const source of sources) {
    if (!source || seen.has(source)) continue;
    seen.add(source);
    const path=await realpath(source).catch(()=>null);
    if (!path || path===directory || dirname(path)!==canonical || !basename(path).startsWith('pr-')) continue;
    const metadata=await lstat(join(path,'.git')).catch(()=>null);
    if (!metadata?.isDirectory()) continue;
    const refs=await git(path,['for-each-ref','--format=%(refname)',...reusableRefs]).catch(()=>'');
    const known=refs.split('\n').filter(ref=>reusableRefs.includes(ref));
    const tips=known.length?known:['HEAD'];
    const refspecs=tips.map((ref,index)=>ref+':refs/reviewer/seed/'+index);
    try {
      await git(directory,['-c','protocol.file.allow=always','fetch','--no-tags','--no-recurse-submodules',
        '--no-write-fetch-head','--',path,...refspecs]);
      return true;
    } catch {
      // A missing or incomplete local checkout is a cache miss.
    }
  }
  return false;
}
