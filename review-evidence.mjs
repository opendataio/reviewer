import {qualityRules} from './review-quality.mjs';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reviewPrompts } from './review-prompts.mjs';

async function cacheReviewFile(stateDir,filename,content) {
  const directory=join(stateDir,'reviewer-cache');
  await mkdir(directory,{recursive:true,mode:0o700});
  const path=join(directory,filename);
  if (await readFile(path,'utf8').catch(()=>null)===content) return path;
  const staging=join(directory,randomUUID()+'.tmp');
  try {
    await writeFile(staging,content,{mode:0o600});
    await rename(staging,path);
  } finally { await rm(staging,{force:true}); }
  return path;
}

export async function withReviewEvidence(stateDir,data,language,call) {
  const {profile,patches,sources,github,...overview}=data;
  const prompts=reviewPrompts[language];
  const [profilePath,rulesPath]=await Promise.all([
    cacheReviewFile(stateDir,'review-profile.json',JSON.stringify(profile)),
    cacheReviewFile(stateDir,`review-rules.${language}.md`,
      `# Reviewer\n\n${prompts.review}\n\n${qualityRules[language]}\n\n## Evidence\n\n${prompts.evidence}\n\n## Source\n\n${prompts.source}\n\n## Assessment\n\n${github?prompts.githubAssessment:prompts.assessment}\n\n## Correction\n\n${prompts.correct}\n`),
  ]);
  const directory=await mkdtemp(join(tmpdir(),'reviewer-evidence-'));
  try {
    const snapshot=join(directory,'review.json');
    await writeFile(snapshot,JSON.stringify({overview,...(github?{github}:{patches,sources})}),{mode:0o600});
    const output=await call({snapshot,profilePath,rulesPath});
    const didRead=section=>access(snapshot+'.'+section+'-read').then(()=>true,()=>false);
    const [patchesRead,rulesRead]=await Promise.all([didRead('patches'),didRead('rules')]);
    const receipt=github && patchesRead?JSON.parse(await readFile(snapshot+'.patches-read','utf8')):null;
    if (receipt && overview.quality?.policy?.secondOpinion)
      receipt.patches=JSON.parse(await readFile(snapshot+'.diff','utf8').catch(()=> '[]'));
    const reads=github?JSON.parse(await readFile(snapshot+'.sources-read','utf8').catch(error=>{
      if (error.code!=='ENOENT') throw error;
      return '[]';
    })):[];
    return {output,patchesRead,rulesRead,receipt,reads};
  } finally { await rm(directory,{recursive:true,force:true}); }
}

export function codexReviewPrompt({pull,evidence,language,stage,firstTurn,rulesRead}) {
  const copy=reviewPrompts[language];
  const lines=firstTurn ? [`<${pull.url}>`, '', copy.head+' '+pull.head, copy.profile+' '+evidence.profilePath] : [];
  if (!rulesRead) lines.push(copy.loadRules+' '+evidence.rulesPath);
  lines.push(copy.stage[stage]);
  return lines.join('\n');
}
