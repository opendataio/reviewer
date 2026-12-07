import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import {spawn,checkJobCancellation,jobSignal,reattributeProcess} from './job-context.mjs';
import {slackChannelItems,validSlackChannel} from './slack-channel-sync.mjs';

const slackApp='asdk_app_69a1d78e929881919bba0dbda1f6436d';
const readChannel='slack.slack_read_channel',searchDM='slack.slack_search_public_and_private';
const minute=60000, lookback=24*60*minute;
export const slackCodexInterval=15*minute;

export function validSlackCodexSettings(settings,account) {
  return validSlackChannel(account) && /^link_[a-f0-9]{24,64}$/.test(settings?.linkId || '') &&
    /^[A-Za-z0-9_.-]{1,80}$/.test(settings?.model || '') &&
    (settings.binary===undefined || typeof settings.binary==='string' && isAbsolute(settings.binary));
}

function toolResult(result) {
  const content=result?.content;
  if (result?.isError || !Array.isArray(content) || content.length!==1 || content[0].type!=='text') return null;
  try {return JSON.parse(content[0].text);}
  catch {return null;}
}

function parseChannelPage(text,channel) {
  const messages=[];
  // The connector renders sender IDs and timestamps in headers and quotes message text.
  for (const block of text.split(/^=== Message from /m).slice(1)) {
    const header=block.match(/^[^\n]*\(([UW][A-Z0-9]+)\) at [^\n]*===\s*\nMessage TS: (\d{10}\.\d{6})\s*\n/);
    if (!header) continue;
    const body=block.slice(header[0].length).split('\n').filter(line=>line.startsWith('> ')).map(line=>line.slice(2)).join('\n');
    messages.push({channel:{id:channel},user:header[1],ts:header[2],text:body});
  }
  return messages;
}

export async function readSlackCodexSnapshot(call,{channel,linkId,oldest,latest,dmAfter}) {
  const messages=[];
  const cursors=new Set();
  let cursor;
  for (let page=0;page<4;page++) {
    checkJobCancellation();
    const result=toolResult(await call(readChannel,{link_id:linkId,channel_id:channel,limit:50,response_format:'detailed',
      oldest:String(oldest),latest:String(latest),...(cursor && {cursor})}));
    if (typeof result?.messages!=='string') break;
    messages.push(...parseChannelPage(result.messages,channel));
    if (/^(?:There are no more messages available\.|End of results)/i.test(result.pagination_info || '')) {
      let dmCount=null;
      try {
        const direct=toolResult(await call(searchDM,{link_id:linkId,channel_types:'im',filters:'is:dm -from:me',
          after:String(dmAfter),before:String(latest),content_types:'messages',limit:1,natural_language_query:'',response_format:'concise'}));
        if (typeof direct?.results==='string') {
          const count=direct.results.match(/^\((\d+) results?\)$/m)?.[1];
          if (count!==undefined) dmCount=Number(count);
          else if (/^No results found\.$/m.test(direct.results)) dmCount=0;
        }
      } catch {checkJobCancellation();}
      return {messages,dmCount};
    }
    cursor=result.pagination_info?.match(/cursor:\s*`([^`]+)`/i)?.[1];
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
  }
  throw Error('slackCodexChannelIncomplete');
}

function codexSlackClient() {
  let transport,idle;
  const stop=()=>{
    clearTimeout(idle);
    const previous=transport;
    transport=undefined;
    previous?.reader.close();
    previous?.child.stdin.end();
    previous?.child.kill();
    if (previous) void rm(previous.directory,{recursive:true,force:true}).catch(()=>{});
  };

  async function open({binary,model},signal) {
    const directory=await mkdtemp(join(tmpdir(),'reviewer-slack-codex-'));
    let child;
    try {
      signal.throwIfAborted();
      child=spawn(binary,['--disable','shell_tool','--disable','chronicle',
        '-c','plugins."slack@openai-curated".enabled=true',
        '-c','plugins."slack@openai-curated".mcp_servers.slack.enabled=false',
        '-c','apps._default.enabled=false','-c',`apps.${slackApp}.enabled=true`,
        '-c',`apps.${slackApp}.default_tools_approval_mode="writes"`,
        'app-server','--listen','stdio://'],{cwd:directory,stdio:['pipe','pipe','ignore']});
      child.on('error',()=>{if (transport?.child===child) stop();});
      child.on('exit',()=>{if (transport?.child===child) stop();});
      child.stdin.on('error',()=>{});
      const reader=createInterface({input:child.stdout});
      const response=reader[Symbol.asyncIterator]();
      transport={child,reader,directory,at:Date.now()};
      const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
      let id=0;
      async function rpc(method,params) {
        const current=++id;
        send({method,id:current,params});
        for (;;) {
          const line=await response.next();
          if (line.done || line.value.length>1024*1024) throw Error('slackCodexFailed');
          let payload;
          try {payload=JSON.parse(line.value);} catch {continue;}
          if (payload?.method && payload.id!==undefined) {
            send({id:payload.id,error:{code:-32601,message:'Unavailable in the Slack polling client'}});
            continue;
          }
          if (payload?.id!==current) continue;
          if (payload.error) throw Error('slackCodexFailed');
          return payload.result;
        }
      }
      await rpc('initialize',{clientInfo:{name:'reviewer',title:'Reviewer',version:'0.1.0'},
        capabilities:{experimentalApi:true,requestAttestation:false}});
      send({method:'initialized',params:{}});
      const session=await rpc('thread/start',{cwd:directory,ephemeral:true,approvalPolicy:'never',sandbox:'read-only',model});
      const threadId=session?.thread?.id;
      if (!threadId || transport?.child!==child) throw Error('slackCodexFailed');
      transport.call=(tool,args)=>rpc('mcpServer/tool/call',{threadId,server:'codex_apps',tool,arguments:args});
    } catch (error) {
      if (transport?.child===child) stop();
      else await rm(directory,{recursive:true,force:true});
      throw error;
    }
  }

  return async ({model,linkId,binary='codex'},query)=>{
    const deadline=AbortSignal.timeout(45000);
    const signal=jobSignal()?AbortSignal.any([jobSignal(),deadline]):deadline;
    clearTimeout(idle);
    if (transport && Date.now()-transport.at>=2*60*minute) stop();
    signal.addEventListener('abort',stop,{once:true});
    try {
      signal.throwIfAborted();
      if (!transport) await open({binary,model},signal);
      else reattributeProcess(transport.child);
      const result=await readSlackCodexSnapshot(transport.call,{...query,linkId});
      signal.throwIfAborted();
      return result;
    } catch(error) {
      stop();
      if (deadline.aborted) throw Error('slackCodexTimedOut');
      if (error?.message==='slackCodexChannelIncomplete') throw error;
      throw Error('slackCodexFailed');
    } finally {
      signal.removeEventListener('abort',stop);
      if (transport) {
        idle=setTimeout(stop,45*minute);
        idle.unref();
      }
    }
  };
}

export function slackCodexIntake({account,config,reviewDay,receiveMentions,receiveReviewDay,readCheckpoint=()=>null,writeCheckpoint=()=>{},run=codexSlackClient(),clock=Date.now}) {
  const checkpoint=readCheckpoint();
  let lastChannel=Number(checkpoint?.channel) || 0,lastDM=Number(checkpoint?.dm) || 0;
  const status={configured:true,connected:false,lastDMCount:null};
  async function sync() {
    const now=clock();
    const board=reviewDay();
    const active=board.enabled && board.windowActive && board.workspace===account.workspace &&
      [account.reviewChannel.name,account.reviewChannel.id].includes(board.channel);
    const boardSince=active?Math.max(Date.parse(board.windowStart),Date.parse(board.since || board.windowStart)-5*minute):now;
    const start=Math.max(now-lookback,lastChannel-5*minute);
    const dmAfter=Math.floor(Math.max(lastDM || now-slackCodexInterval,now-lookback)/1000);
    const oldest=Math.floor(Math.min(boardSince,start)/1000),latest=Math.floor(now/1000);
    try {
      const {messages,dmCount}=await run(config,{channel:account.reviewChannel.id,oldest,latest,dmAfter});
      checkJobCancellation();
      const items=slackChannelItems(messages,account,oldest*1000,now);
      const mentions=items.mentions.filter(item=>Number(item.ts)*1000>=start);
      for (let i=0;i<mentions.length;i+=40) {
        checkJobCancellation();
        await receiveMentions(account.workspace,mentions.slice(i,i+40));
      }
      if (active) {
        const links=items.board;
        for (let i=0;i<Math.max(1,links.length);i+=100) {
          checkJobCancellation();
          await receiveReviewDay({workspace:account.workspace,channel:board.channel,links:links.slice(i,i+100),
            through:new Date(now).toISOString(),complete:i+100>=links.length});
        }
      }
      lastChannel=now;
      status.connected=true;
      status.lastDMCount=dmCount;
      if (dmCount!==null) lastDM=now;
      writeCheckpoint({channel:lastChannel,dm:lastDM});
      if (dmCount===null) return {status:'failed',summary:'slackCodexDMUnavailable',count:mentions.length};
      return {summary:'slackCodexScanned',count:mentions.length};
    } catch(error) {
      status.connected=false;
      status.lastDMCount=null;
      throw error;
    }
  }
  return {sync,status};
}
