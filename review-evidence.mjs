import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export async function cacheReviewProfile(stateDir,profile) {
  const content=JSON.stringify(profile);
  const directory=join(stateDir,'reviewer-cache');
  await mkdir(directory,{recursive:true,mode:0o700});
  const path=join(directory,'review-profile.json');
  if (await readFile(path,'utf8').catch(()=>null)===content) return path;
  const staging=join(directory,randomUUID()+'.tmp');
  try {
    await writeFile(staging,content,{mode:0o600});
    await rename(staging,path);
  } finally { await rm(staging,{force:true}); }
  return path;
}

export async function withReviewEvidence(stateDir,data,language,call) {
  const {profile,patches,sources,...overview}=data;
  const profilePath=await cacheReviewProfile(stateDir,profile);
  const directory=await mkdtemp(join(tmpdir(),'reviewer-evidence-'));
  try {
    const snapshot=join(directory,'review.json');
    await writeFile(snapshot,JSON.stringify({overview,patches,sources}),{mode:0o600});
    const pull={url:overview.pull.url,head:overview.pull.head};
    const evidencePrompt=language==='zh'
      ? '使用 reviewer_evidence 的 read_review_evidence 查询该 PR 的锁定证据。首次先读取 profile 和 overview，再按需读取 patches 和 sources。同一会话中已读过的画像和补丁可以直接复用。offset 从 0 开始，按 nextOffset 继续直到为 null。只使用这个工具。'
      : 'Use read_review_evidence on reviewer_evidence to inspect this pinned PR. On the first turn read profile and overview, then read patches and sources as needed. Reuse the profile and patch pages already read in this thread. Start at offset 0 and follow nextOffset until null. Use only this tool.';
    const output=await call({snapshot,profilePath},pull,evidencePrompt);
    const patchesRead=await access(snapshot+'.patches-read').then(()=>true,()=>false);
    return {output,patchesRead};
  } finally { await rm(directory,{recursive:true,force:true}); }
}
