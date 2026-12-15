import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import {resolveCodexBinary} from './task-agents.mjs';
import {spawn,checkJobCancellation,jobSignal} from './job-context.mjs';
import {slackChannelItems,validSlackChannel,sendReviewDayReactions} from './slack-channel-sync.mjs';

const slackApp='asdk_app_69a1d78e929881919bba0dbda1f6436d';
const readChannel='slack.slack_read_channel',readThread='slack.slack_read_thread',searchDM='slack.slack_search_public_and_private',addReaction='slack.slack_add_reaction';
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
    const body=block.slice(header[0].length)
      .split(/^> Forwarded message from .*? \(https?:\/\/[^\s()]+\/archives\/[^\s()]+\):/m,1)[0]
      .split('\n').filter(line=>line.startsWith('> ')).map(line=>line.slice(2)).join('\n');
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

async function withSlackCodex({model,binary=resolveCodexBinary()},work) {
  const directory=await mkdtemp(join(tmpdir(),'reviewer-slack-codex-'));
  const deadline=new AbortController();
  const signal=jobSignal()?AbortSignal.any([jobSignal(),deadline.signal]):deadline.signal;
  let child,reader;
  try {
    child=spawn(binary,['--disable','shell_tool','--disable','chronicle',
      '-c','plugins."slack@openai-curated".enabled=true',
      '-c','plugins."slack@openai-curated".mcp_servers.slack.enabled=false',
      '-c','apps._default.enabled=false','-c',`apps.${slackApp}.enabled=true`,
      '-c',`apps.${slackApp}.default_tools_approval_mode="writes"`,
      '-c',`apps.${slackApp}.tools.slack_add_reaction.approval_mode="approve"`,
      'app-server','--listen','stdio://'],{cwd:directory,signal,stdio:['pipe','pipe','ignore']});
    child.on('error',()=>{});
    child.stdin.on('error',()=>{});
    reader=createInterface({input:child.stdout});
    const response=reader[Symbol.asyncIterator]();
    const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
    let id=0;
    async function rpc(method,params) {
      signal.throwIfAborted();
      const current=++id;
      // GitHub intake can take longer than a Slack RPC. Time only the pending response.
      const timer=setTimeout(()=>deadline.abort(),45000);
      try {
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
      } finally {
        clearTimeout(timer);
      }
    }
    await rpc('initialize',{clientInfo:{name:'reviewer',title:'Reviewer',version:'0.1.0'},
      capabilities:{experimentalApi:true,requestAttestation:false}});
    send({method:'initialized',params:{}});
    const session=await rpc('thread/start',{cwd:directory,ephemeral:true,approvalPolicy:'never',sandbox:'read-only',model});
    const threadId=session?.thread?.id;
    if (!threadId) throw Error('slackCodexFailed');
    const call=(tool,args)=>rpc('mcpServer/tool/call',{threadId,server:'codex_apps',tool,arguments:args});
    return await work(call);
  } catch(error) {
    if (deadline.signal.aborted) throw Error('slackCodexTimedOut');
    if (error?.message==='slackCodexChannelIncomplete') throw error;
    throw Error('slackCodexFailed');
  } finally {
    reader?.close();
    child?.stdin.end();
    child?.kill();
    await rm(directory,{recursive:true,force:true});
  }
}

export async function readSlackCodexMessage(call,linkId,channel,ts) {
  const result=await call(readThread,{link_id:linkId,channel_id:channel,message_ts:ts,limit:1,include_structured_content:true});
  const payload=result?.structuredContent?.slack_data ?? toolResult(result)?.slack_data;
  if (result?.isError || payload?.ok!==true || payload.channel_id!==channel || payload.message_ts!==ts ||
      !Array.isArray(payload.messages)) return null;
  return payload.messages.find(message=>message.ts===ts) ?? null;
}

async function runCodex(config,query,processSnapshot) {
  const {linkId}=config;
  return withSlackCodex(config,async call=>{
    const snapshot=await readSlackCodexSnapshot(call,{...query,linkId});
    return await processSnapshot(snapshot,async(channel_id,message_ts,emoji)=>{
      const result=await call(addReaction,{link_id:linkId,channel_id,message_ts,emoji});
      const data=toolResult(result);
      if (!result || result.isError || data?.ok===false || data?.success===false || data?.error)
        throw Error('slackReactionFailed');
    },(channel,ts)=>readSlackCodexMessage(call,linkId,channel,ts));
  });
}

export function parseSlackCodexProfile(result) {
  const first=toolResult(result)?.result?.split?.('\n')[0]?.trim();
  const match=first?.match(/^([^@<>:\n]{1,120}?)(?: \(([^<>\n]{1,120})\))?$/);
  return match?{handle:match[1],displayName:match[2] || match[1]}:null;
}

export function readSlackCodexProfiles(config,members) {
  return withSlackCodex(config,async call=>{
    const profiles=[];
    for (const member of members) {
      if (!/^[UW][A-Z0-9]{3,}$/.test(member)) continue;
      const profile=parseSlackCodexProfile(await call('slack.slack_read_user_profile',{
        link_id:config.linkId,user_id:member,response_format:'concise',
      }));
      if (profile) profiles.push({member,...profile});
    }
    return profiles;
  });
}

export function slackCodexIntake({account,config,reviewDay,receiveMentions,receiveReviewDay,readOutbox=()=>[],receiveReceipt=()=>{},verifyApproval,readCheckpoint=()=>null,writeCheckpoint=()=>{},run=runCodex,clock=Date.now}) {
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
      return await run(config,{channel:account.reviewChannel.id,oldest,latest,dmAfter},async({messages,dmCount},sendReaction,readMessage)=>{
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
        const failures=await sendReviewDayReactions(account,readOutbox,receiveReceipt,sendReaction,verifyApproval,readMessage);
        if (dmCount===null) return {status:'failed',summary:'slackCodexDMUnavailable',count:mentions.length};
        return {summary:failures?'slackReactionFailed':'slackCodexScanned',count:mentions.length};
      });
    } catch(error) {
      status.connected=false;
      status.lastDMCount=null;
      throw error;
    }
  }
  return {sync,status};
}
