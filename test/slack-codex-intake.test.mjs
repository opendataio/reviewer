import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readSlackCodexEvents,slackCodexIntake} from '../slack-codex-intake.mjs';

const query={channel:'C12345',linkId:'link_12345',oldest:1796600000,latest:1796612400,dmAfter:1796611500};
const url='https://github.com/LMCache/LMCache/pull/301';
function event(tool,args,value) {
  return JSON.stringify({type:'item.completed',item:{type:'mcp_tool_call',status:'completed',server:'codex_apps',tool,
    arguments:{link_id:query.linkId,...args},result:{content:[{type:'text',text:JSON.stringify(value)}]}}});
}
const args={channel_id:query.channel,oldest:String(query.oldest),latest:String(query.latest)};
const messages='Channel: #pr-reviews (C12345)\n\n=== Message from A Person (U99999) at some date === \n'+
  'Message TS: 1796612340.000001\n> <@U12345> '+url;
const channel=event('slack.slack_read_channel',args,{messages,pagination_info:'There are no more messages available.'});
const dm=event('slack.slack_search_public_and_private',{channel_types:'im',filters:'is:dm -from:me',
  after:String(query.dmAfter),before:String(query.latest)},{results:'## Messages (1 results)\n(1 results)\na private message'});
test('extracts review requests from tool receipts and retains only the DM count',()=>{
  const result=readSlackCodexEvents([channel,dm,JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'999 results'}})].join('\n'),query);
  assert.deepEqual(result,{messages:[{channel:{id:query.channel},user:'U99999',ts:'1796612340.000001',text:'<@U12345> '+url}],dmCount:1});
  assert.equal(readSlackCodexEvents(channel,query).dmCount,null);
  const partial=event('slack.slack_read_channel',args,{messages,pagination_info:'There are more messages available. Use cursor: `next`'});
  assert.throws(()=>readSlackCodexEvents(partial,query),/slackCodexChannelIncomplete/);
});
test('a successful scan forwards eligible channel data and only exposes private-message totals',async()=>{
  const account={workspace:'T12345',recipient:'U12345',reviewChannel:{id:'C12345',name:'pr-reviews'}};
  const forwarded=[];
  const {sync,status}=slackCodexIntake({account,config:{},clock:()=>query.latest*1000,
    reviewDay:()=>({}),receiveMentions:async (w,m)=>forwarded.push([w,m]),receiveReviewDay:async()=>{},
    run:async()=>readSlackCodexEvents(channel+'\n'+dm,query)});
  assert.deepEqual(await sync(),{summary:'slackCodexScanned',count:1});
  assert.equal(forwarded[0][1][0].urls[0],url);
  assert.equal(status.lastDMCount,1);
});
