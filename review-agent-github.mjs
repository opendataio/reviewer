import { gh, lines, pull, pullFiles } from './github.mjs';

const sha = /^[a-f0-9]{40}$/i;
const validPath = path => typeof path==='string' && path.length<=512 &&
  !/[\\\x00-\x1f\x7f:]/.test(path) && path.split('/').every(part=>part && part!=='.' && part!=='..');

export function agentGitHubEvidence({repo,number,head,base}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isSafeInteger(number) || number<1 || !sha.test(head) || !sha.test(base))
    throw Error('Invalid review snapshot');
  const [owner,name]=repo.split('/');
  const current = pr => pr.state==='open' && !pr.draft && pr.head.sha===head && pr.base.sha===base;
  let diff;
  let source;
  const patches = () => diff ??= (async()=>{
    const before=await pull(repo,number);
    if (!current(before)) throw Error('PR revision changed');
    const files=await pullFiles(repo,number);
    if (!current(await pull(repo,number))) throw Error('PR revision changed');
    const complete=files.length===before.changed_files && files.every(file=>
      (!file.patch && file.changes===0) || (typeof file.patch==='string' &&
        (file.patch.match(/^\+/gm)?.length ?? 0)===file.additions &&
        (file.patch.match(/^-/gm)?.length ?? 0)===file.deletions));
    return {
      value:JSON.stringify(files.map(({filename,previous_filename,status,patch})=>({filename,previous_filename,status,patch}))),
      receipt:{complete,paths:files.flatMap(file=>[file.filename,file.previous_filename].filter(Boolean)),
        anchors:[...lines(files)].map(([path,positions])=>[path,[...positions]])},
    };
  })();
  async function readSource(path,revision) {
    if (!validPath(path) || !['head','base'].includes(revision)) throw Error('Invalid source request');
    if (source?.path===path && source.revision===revision) return source.value;
    const ref=revision==='head'?head:base;
    const read=async requested=>{
      const query=`query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){object(expression:${JSON.stringify(ref+':'+requested)}){... on Blob{text isBinary isTruncated}}}}`;
      return (await gh('graphql',{query})).data?.repository?.object;
    };
    let resolved=path;
    let blob=await read(path);
    if (!blob && path.endsWith('.py') && !path.endsWith('/__init__.py')) {
      resolved=path.slice(0,-3)+'/__init__.py';
      blob=await read(resolved);
    }
    const text=!blob?.isBinary && !blob?.isTruncated && typeof blob?.text==='string'?blob.text:null;
    const value={path:text===null?path:resolved,text};
    source={path,revision,value};
    return value;
  }
  return {patches,readSource};
}
