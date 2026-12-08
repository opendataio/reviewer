import {checkJobCancellation} from './job-context.mjs';

const ts=at=>String(Date.parse(at)/1000);
const endOfResults=/^(?:End of results|There are no more messages (?:available|in this thread)\.)/i;
const allowedReaction=/^:(?:eyes|white_check_mark|heavy_check_mark|\+1|thumbsup|ok_hand|raised_hands|saluting_face|handshake|ballot_box_with_check):/;

function parseMessages(text) {
  return text.split(/^=== Message from /m).slice(1).map(block=>{
    const header=block.match(/^([^\n]*) at [^\n]+===\s*\nMessage TS: (\d+\.\d+)\s*\n/);
    if (!header) throw Error('reportSlackIncomplete');
    const metadata=block.slice(header[0].length);
    return {user:header[1].match(/\(([UW][A-Z0-9]+)\)\s*$/)?.[1],
      timestamp:header[2],reactions:/^> Reactions: /m.test(metadata),thread:/^> Thread: /m.test(metadata),
      text:metadata.split('\n').filter(line=>line.startsWith('> ') && !/^> (?:Reactions|Thread): /.test(line)).map(line=>line.slice(2)).join('\n')};
  });
}

async function readMessages(call,method,input) {
  const rows=new Map();
  let cursor;
  for (let page=0;page<5;page++) {
    checkJobCancellation();
    const response=await call(method,{...input,...(cursor && {cursor})});
    if (typeof response?.messages!=='string') throw Error('reportSlackIncomplete');
    const messages=method==='slack.slack_read_thread'?
      [...response.messages.matchAll(/^--- Reply \d+ of \d+ ---\s*\nFrom: [^\n]*\(([UW][A-Z0-9]+)\)\s*\nTime: [^\n]+\nMessage TS: (\d+\.\d+)/gm)]
        .map(match=>({user:match[1],timestamp:match[2]})):parseMessages(response.messages);
    for (const message of messages) rows.set(message.timestamp,message);
    if (endOfResults.test(response.pagination_info || '')) return [...rows.values()];
    const next=response.pagination_info?.match(/cursor:\s*`([^`]+)`/i)?.[1];
    if (!next || next===cursor) break;
    cursor=next;
  }
  throw Error('reportSlackIncomplete');
}

export async function collectReviewDaySlack(call,channels,job) {
  if (!channels?.length) return null;
  if (!Array.isArray(channels) || channels.length>12) throw Error('reportSlackIncomplete');
  const oldest=ts(job.start),latest=ts(job.end),result=[];
  const seen=new Set();
  for (const {workspace,name,id,linkId,userId,excludePrefixes=[]} of channels) {
    if (!workspace || !/^[\w-]+$/.test(name) || !/^[CG][A-Z0-9]+$/.test(id) ||
        !/^link_[a-f0-9]{24,64}$/.test(linkId) || !/^[UW][A-Z0-9]+$/.test(userId) ||
        !Array.isArray(excludePrefixes) || excludePrefixes.some(prefix=>typeof prefix!=='string' || !prefix.trim()) ||
        seen.has(linkId+id)) throw Error('reportSlackIncomplete');
    seen.add(linkId+id);
    const base={link_id:linkId,channel_id:id};
    const range={oldest,latest,response_format:'detailed'};
    const inside=row=>Number(row.timestamp)>=Number(oldest) && Number(row.timestamp)<Number(latest);
    const messages=(await readMessages(call,'slack.slack_read_channel',{...base,...range,limit:50})).filter(inside);
    const row={workspace,name,actionable:0,handled:0,replied:0,excluded:[]};
    for (const message of messages) {
      const reason=!message.user?'App or system message':excludePrefixes.some(prefix=>
        message.text.toLowerCase().startsWith(prefix.toLowerCase()))?'Configured broadcast or digest':null;
      if (reason) { row.excluded.push({timestamp:message.timestamp,reason,id}); continue; }
      row.actionable++;
      const target={...base,message_ts:message.timestamp};
      let replied=false,reacted=false;
      if (message.thread) {
        const replies=await readMessages(call,'slack.slack_read_thread',{...target,response_format:'detailed',limit:100});
        replied=replies.some(reply=>reply.timestamp!==message.timestamp && inside(reply) && reply.user===userId);
      }
      if (message.reactions && !replied) {
        const response=await call('slack.slack_get_reactions',target);
        if (typeof response?.result!=='string') throw Error('reportSlackIncomplete');
        reacted=response.result.split('\n').some(line=>allowedReaction.test(line) && line.includes('('+userId+')'));
      }
      row.replied+=Number(replied);
      row.handled+=Number(replied || reacted);
    }
    result.push(row);
  }
  return result;
}
