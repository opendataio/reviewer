import { createInterface } from 'node:readline';
import { endpoint } from './local-config.mjs';
const names = {
  reviewer_queue: ['Get the local reviewer queue with PR status and latest trigger.', {}],
  reviewer_author_queue: ['Get public pull requests authored by the local GitHub account and their CI or follow-up state.', {}],
  reviewer_profile: ['Get the current review profile and pending suggestions.', {}],
  reviewer_feedback: ['Record user-directed feedback for a specific review draft.', {
    pr: { type:'string', description:'Lowercase owner/repo#number from the queue' },
    verdict: { type:'string', enum:['good','edit','discard'] },
    note: { type:'string' },
  }],
};
const send = message => process.stdout.write(JSON.stringify({ jsonrpc:'2.0', ...message }) + '\n');
async function api(path, payload, token) {
  const response = await fetch(endpoint + '/api/' + path, payload && { method:'POST', signal:AbortSignal.timeout(10000),
    headers:{'Content-Type':'application/json','x-reviewer-token':token}, body:JSON.stringify(payload) });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
const input = createInterface({input:process.stdin,crlfDelay:Infinity});
for await (const line of input) {
  let request;
  try { request = JSON.parse(line); }
  catch { send({id:null,error:{code:-32700,message:'Invalid JSON'}}); continue; }
  if (!Object.hasOwn(request,'id')) continue;
  const {id, method, params} = request;
  try {
    let result;
    if (method === 'initialize') {
      const supported = new Set(['2024-11-05','2025-03-26','2025-06-18','2025-11-25']);
      result = { protocolVersion: supported.has(params?.protocolVersion) ? params.protocolVersion : '2025-11-25',
        capabilities:{tools:{}}, serverInfo:{name:'local-reviewer',version:'1.0.0'} };
    } else if (method === 'ping') result = {};
    else if (method === 'tools/list') result = { tools:Object.entries(names).map(([name,[description,properties]])=>({
      name, description, inputSchema:{type:'object',properties,required:Object.keys(properties).filter(key=>key!=='note')},
      annotations:{readOnlyHint:name!=='reviewer_feedback',destructiveHint:false,openWorldHint:false},
    })) };
    else if (method === 'tools/call') {
      try {
        const state = await api('state');
        const name = params?.name;
        const args = params?.arguments || {};
        let data;
        if (name === 'reviewer_queue') data = state.pullRequests.filter(x => x.private === false)
          .map(({id,title,url,phase,paused,triggers}) => ({id,title,url,phase,paused,trigger:triggers.at(-1)?.label}));
        else if (name === 'reviewer_author_queue') data = state.own.filter(x=>x.private===false)
          .map(({id,title,url,phase,paused,full})=>({id,title,url,phase,paused,full:full?.state}));
        else if (name === 'reviewer_profile') data = {
          rules:state.profile.map(({category,text})=>({category,text})),
          suggestions:state.proposals.map(({category,text})=>({category,text})),
        };
        else if (name === 'reviewer_feedback') {
          const draft = state.drafts[args.pr];
          if (!draft || !state.pullRequests.some(x => x.id===args.pr && x.private === false)) throw Error('Public PR draft not found');
          data = await api('feedback',{id:args.pr,version:draft.version,verdict:args.verdict,note:args.note},state.nonce);
        } else throw Error('Unknown tool');
        result = {content:[{type:'text',text:JSON.stringify(data)}]};
      } catch (error) { result={isError:true,content:[{type:'text',text:error.message}]}; }
    } else {
      send({id,error:{code:-32601,message:'Method not found'}}); continue;
    }
    send({id,result});
  } catch { send({id,error:{code:-32603,message:'Internal error'}}); }
}
