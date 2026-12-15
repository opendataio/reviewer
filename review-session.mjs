import { reviewPrompts } from './review-prompts.mjs';
import { randomUUID } from 'node:crypto';

// Bound both repository downloads and the amount replayed to each provider.
const maxFiles = 8;
const pathAllowed = path => typeof path === 'string' && path.length <= 512 &&
  !/[\\\x00-\x1f\x7f:]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..');

export async function runReviewSession({call, readSources, context, instructions, language='en', assessmentKind='review', sourceBudget}) {
  const id = randomUUID();
  const prompts = reviewPrompts[language];
  const sources = new Map();
  const remaining = {base:sourceBudget,head:sourceBudget};
  let incomplete = false;
  for (let round = 0; round < 2; round++) {
    const turn = await call('review-source', instructions + '\n' + prompts.source,
      {...context, sourceSlotsRemaining:maxFiles-sources.size, sources:[...sources.values()]});
    if (!Array.isArray(turn?.requests)) throw Error('Invalid review source request');
    const wanted = new Map();
    for (const request of turn.requests) {
      const {path,revision} = request || {};
      if (!pathAllowed(path) || !['base','head'].includes(revision)) {
        incomplete = true;
        continue;
      }
      const key = revision + ':' + path;
      if (!sources.has(key)) wanted.set(key,{key,path,revision});
    }
    if (!wanted.size) break;
    const candidates = [...wanted.values()].slice(0,maxFiles-sources.size);
    if (candidates.length < wanted.size) incomplete = true;
    if (!candidates.length) break;
    const found = await readSources(candidates,{...remaining});
    for (const {key,path,revision} of candidates) {
      const source = found.get(key);
      const text = typeof source === 'string' ? source : source?.text;
      const resolvedPath = source?.path || path;
      const size = typeof text === 'string' ? Buffer.byteLength(text) : 0;
      if (typeof text !== 'string' || size > remaining[revision]) {
        incomplete = true;
        sources.set(key,{path,revision,status:'unavailable'});
        continue;
      }
      remaining[revision] -= size;
      sources.set(key,{path:resolvedPath,revision,status:'read',text});
    }
  }
  const evidence = [...sources.values()];
  const changedPaths=new Set(context.patches.flatMap(({filename,previous_filename})=>
    [filename,previous_filename].filter(Boolean)));
  if (!evidence.some(source => source.status === 'read' && changedPaths.has(source.path))) incomplete = true;
  const session = {id, incomplete, sources:evidence.map(({path,revision,status})=>({path,revision,status}))};
  const assess = (extra='', additions={})=>call(assessmentKind,instructions+'\n'+prompts.assessment+extra,
    {...context,sources:evidence,sourceEvidenceIncomplete:incomplete,...additions});
  return {session,assess};
}

export async function githubReviewSources(gh, repo, revisions, candidates, remaining) {
  const [owner,name] = repo.split('/');
  if ((!remaining.base && !remaining.head) || !/^[a-f0-9]{40}$/i.test(revisions.base) || !/^[a-f0-9]{40}$/i.test(revisions.head)) return new Map();
  const query = async (files,fields)=>{
    const aliases=files.map(({revision,path,index})=>
      `f${index}:object(expression:${JSON.stringify(revisions[revision]+':'+path)}){... on Blob{${fields}}}`).join('\n');
    const result=await gh('graphql',{query:`query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${aliases}}}`});
    if (!result.data?.repository) throw Error('GitHub review source unavailable');
    return result.data.repository;
  };
  const indexed=candidates.filter(file=>remaining[file.revision]>0).map((file,index)=>({...file,index}));
  if (!indexed.length) return new Map();
  const fields='byteSize isBinary isTruncated';
  const metadata=await query(indexed,fields);
  // A Python import can resolve to a module file or a package at the same revision.
  const packages=indexed.filter(({path,index})=>path.endsWith('.py') && !path.endsWith('/__init__.py') && !metadata['f'+index])
    .map(file=>({...file,path:file.path.slice(0,-3)+'/__init__.py'}));
  const packageMetadata=packages.length ? await query(packages,fields) : {};
  const alternatives=new Map(packages.map(file=>[file.index,file]));
  const selected=indexed.map(file=>packageMetadata['f'+file.index]?alternatives.get(file.index):file).filter(({index,revision})=>{
    const blob=metadata['f'+index] || packageMetadata['f'+index];
    if (!blob || blob.isBinary || blob.isTruncated || !Number.isInteger(blob.byteSize) || blob.byteSize>remaining[revision]) return false;
    remaining[revision] -= blob.byteSize;
    return true;
  });
  if (!selected.length) return new Map();
  const blobs=await query(selected,'text');
  return new Map(selected.map(({key,path,index})=>[key,{path,text:blobs['f'+index]?.text}]));
}
