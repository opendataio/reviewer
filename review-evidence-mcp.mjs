import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { agentGitHubEvidence } from './review-agent-github.mjs';

const [snapshot, profile, rules] = process.argv.slice(2);
const data=JSON.parse(await readFile(snapshot,'utf8'));
const github=data.github ? agentGitHubEvidence(data.github) : null;
const pageSize = 12000;
const readOffsets = new Map([['patches',0],['rules',0]]);
const readers=new Map();
let reads = 0;
const tool = {
  name:'read_review_evidence',
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  description:'Read the fixed evidence for this PR, or the cached review rules and profile. Page until nextOffset is null.',
  inputSchema:{
    type:'object',
    properties:{
      section:{enum:['rules','profile','overview','patches','sources']},
      offset:{type:'integer',minimum:0},
    },
    required:['section','offset'],additionalProperties:false,
  },
};
const sourceTool={
  name:'read_review_source',
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  description:'Read a repository file at the fixed PR head or base. Page using nextOffset when more source is needed.',
  inputSchema:{type:'object',properties:{path:{type:'string'},revision:{enum:['head','base']},
    offset:{type:'integer',minimum:0}},required:['path','revision','offset'],additionalProperties:false},
};
const reply=(value,offset,fields={})=>({content:[{type:'text',text:JSON.stringify({...fields,
  data:value.slice(offset,offset+pageSize),nextOffset:offset+pageSize<value.length?offset+pageSize:null})}]});

async function handle(method,params) {
  if (method==='initialize') return {protocolVersion:'2024-11-05',capabilities:{tools:{}},
    serverInfo:{name:'reviewer-evidence',version:'1.0.0'}};
  if (method==='ping') return {};
  if (method==='tools/list') return {tools:github?[tool,sourceTool]:[tool]};
  if (method!=='tools/call') throw Error('Unsupported method');
  const {section,offset,path:sourcePath,revision}=params.arguments || {};
  if (!Number.isSafeInteger(offset) || offset<0) throw Error('Invalid evidence offset');
  if (github && params.name===sourceTool.name) {
    const source=await github.readSource(sourcePath,revision);
    const key=revision+':'+source.path;
    if (!readers.has(key) && readers.size>=100) readers.delete(readers.keys().next().value);
    readers.set(key,{path:source.path,revision,status:source.text===null?'unavailable':'read'});
    await writeFile(snapshot+'.sources-read',JSON.stringify([...readers.values()]),{mode:0o600});
    return reply(source.text ?? '',offset,{path:source.path,revision,available:source.text!==null});
  }
  if (params.name!==tool.name || !tool.inputSchema.properties.section.enum.includes(section)) throw Error('Unsupported evidence section');
  if (!github && ++reads>128) throw Error('Review evidence page limit reached');
  const patch=github && section==='patches'?await github.patches():null;
  const path=section==='profile'?profile:section==='rules'?rules:null;
  const value=path ? await readFile(path,'utf8') : patch?.value ?? JSON.stringify(data[section] ?? null);
  const nextOffset=offset+pageSize<value.length?offset+pageSize:null;
  if (offset===readOffsets.get(section)) {
    readOffsets.set(section,nextOffset);
    if (nextOffset===null && patch?.receipt.complete && data.overview?.quality?.policy?.secondOpinion)
      await writeFile(snapshot+'.diff',patch.value,{mode:0o600});
    if (nextOffset===null && (!patch || patch.receipt.complete))
      await writeFile(snapshot+'.'+section+'-read',patch?JSON.stringify(patch.receipt):'',{mode:0o600});
  }
  return reply(value,offset,patch?{complete:patch.receipt.complete}:{});
}

for await (const line of createInterface({input:process.stdin})) {
  const request=JSON.parse(line);
  if (!Object.hasOwn(request,'id')) continue;
  const base={jsonrpc:'2.0',id:request.id};
  try {
    process.stdout.write(JSON.stringify({...base,result:await handle(request.method,request.params)})+'\n');
  } catch {
    process.stdout.write(JSON.stringify({...base,error:{code:-32602,message:'Review evidence unavailable'}})+'\n');
  }
}
