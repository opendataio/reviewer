import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const [snapshot, profile] = process.argv.slice(2);
const pageSize = 12000;
let patchOffset = 0;
let reads = 0;
const tool = {
  name:'read_review_evidence',
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  description:'Read the fixed evidence for this PR, or the cached review profile. Page until nextOffset is null.',
  inputSchema:{
    type:'object',
    properties:{
      section:{enum:['profile','overview','patches','sources']},
      offset:{type:'integer',minimum:0},
    },
    required:['section','offset'],additionalProperties:false,
  },
};

async function handle(method,params) {
  if (method==='initialize') return {protocolVersion:'2024-11-05',capabilities:{tools:{}},
    serverInfo:{name:'reviewer-evidence',version:'1.0.0'}};
  if (method==='ping') return {};
  if (method==='tools/list') return {tools:[tool]};
  if (method!=='tools/call' || params?.name!==tool.name) throw Error('Unsupported method');
  if (++reads>128) throw Error('Review evidence page limit reached');
  const {section,offset}=params.arguments || {};
  if (!tool.inputSchema.properties.section.enum.includes(section) || !Number.isSafeInteger(offset) || offset<0)
    throw Error('Invalid evidence section or offset');
  const value=section==='profile'?await readFile(profile,'utf8'):
    JSON.stringify(JSON.parse(await readFile(snapshot,'utf8'))[section] ?? null);
  const nextOffset=offset+pageSize<value.length?offset+pageSize:null;
  if (section==='patches' && offset===patchOffset) {
    patchOffset=nextOffset;
    if (nextOffset===null) await writeFile(snapshot+'.patches-read','',{mode:0o600});
  }
  return {content:[{type:'text',text:JSON.stringify({data:value.slice(offset,offset+pageSize),nextOffset})}]};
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
