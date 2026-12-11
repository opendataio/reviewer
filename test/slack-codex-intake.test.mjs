import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sendReviewDayReactions} from '../slack-channel-sync.mjs';
import {parseSlackCodexProfile,readSlackCodexSnapshot,slackCodexIntake} from '../slack-codex-intake.mjs';

const query={channel:'C12345',linkId:'link_12345',oldest:1796600000,latest:1796612400,dmAfter:1796611500};
const url='https://github.com/LMCache/LMCache/pull/301';
const messages='Channel: #pr-reviews (C12345)\n\n=== Message from A Person (U99999) at some date === \n'+
  'Message TS: 1796612340.000001\n> <@U12345> '+url;
const reply=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const complete='There are no more messages available.';
test('calls the exact Slack channel and one-to-one DM search and retains only the count',async()=>{
  const calls=[];
  const result=await readSlackCodexSnapshot(async (tool,args)=>{
    calls.push({tool,args});
    return tool.endsWith('read_channel')?reply({messages,pagination_info:complete}):
      reply({results:'## Messages (1 results)\n(1 results)\na private message'});
  },query);
  assert.deepEqual(result,{messages:[{channel:{id:query.channel},user:'U99999',ts:'1796612340.000001',text:'<@U12345> '+url}],dmCount:1});
  assert.equal(calls[0].args.channel_id,query.channel);
  assert.deepEqual(calls[1].args,{link_id:query.linkId,channel_types:'im',filters:'is:dm -from:me',
    after:String(query.dmAfter),before:String(query.latest),content_types:'messages',limit:1,natural_language_query:'',response_format:'concise'});
  await assert.rejects(readSlackCodexSnapshot(async ()=>reply({messages,pagination_info:'More. Use cursor: `next`'}),query),/slackCodexChannelIncomplete/);
});
test('a successful scan forwards channel data and only exposes private-message totals',async()=>{
  const account={workspace:'T12345',recipient:'U12345',reviewChannel:{id:'C12345',name:'pr-reviews'}};
  const forwarded=[];
  const {sync,status}=slackCodexIntake({account,config:{},clock:()=>query.latest*1000,
    reviewDay:()=>({}),receiveMentions:async (w,m)=>forwarded.push([w,m]),receiveReviewDay:async()=>{},
    run:async(_config,_query,process)=>process(await readSlackCodexSnapshot(async tool=>tool.endsWith('read_channel')?
      reply({messages,pagination_info:complete}):reply({results:'No results found.'}),query))});
  assert.deepEqual(await sync(),{summary:'slackCodexScanned',count:1});
  assert.equal(forwarded[0][1][0].urls[0],url);
  assert.equal(status.lastDMCount,0);
});


test('eyes delivery is limited to configured messages, runs after intake, and retries without blocking the scan',async()=>{
  const account={workspace:'T12345',recipient:'U12345',reviewChannel:{id:'C12345',name:'pr-reviews'}};
  const task={id:'request',step:'seen',workspace:account.workspace,channelId:query.channel,ts:'1796612340.000001'};
  const receipts=[],calls=[];
  let fail=true,stored=false;
  const {sync,status}=slackCodexIntake({account,config:{},clock:()=>query.latest*1000,
    reviewDay:()=>({enabled:true,windowActive:true,workspace:account.workspace,channel:'pr-reviews',
      windowStart:new Date(query.oldest*1000).toISOString()}),
    receiveMentions:async()=>{},receiveReviewDay:async()=>{stored=true;},
    readOutbox:()=>[task,{...task,id:'same-message'},{...task,id:'other-channel',channelId:'C99999'}]
      .filter(row=>!receipts.includes(row.id)),
    receiveReceipt:async({id})=>receipts.push(id),
    run:async(_config,_query,process)=>process({messages:[],dmCount:0},async(...args)=>{
      assert.equal(stored,true);
      calls.push(args);
      if (fail) throw Error('Slack declined');
    }),
  });
  assert.equal((await sync()).summary,'slackReactionFailed');
  assert.equal(status.connected,true);
  assert.deepEqual(receipts,[]);
  fail=false;
  assert.equal((await sync()).summary,'slackCodexScanned');
  assert.deepEqual(receipts,['request','same-message']);
  await sync();
  assert.deepEqual(calls,[[task.channelId,task.ts,'eyes'],[task.channelId,task.ts,'eyes']]);
});

test('a verified approval sends one check to the original message regardless of the eyes receipt',async()=>{
  const account={workspace:'T12345',reviewChannel:{id:query.channel}};
  const task={id:'old-head',channelId:query.channel,workspace:account.workspace,ts:'1796612340.000001',step:'check'};
  const tasks=[task,{...task,id:'current'},{...task,id:'another-pr'},{...task,id:'ack',step:'seen'}];
  const sent=[],receipts=[];
  await sendReviewDayReactions(account,()=>tasks,async receipt=>receipts.push(receipt),
    async(...args)=>sent.push(args),async row=>row.id==='current');
  assert.deepEqual(sent,[[task.channelId,task.ts,'white_check_mark'],[task.channelId,task.ts,'eyes']]);
  assert.ok(receipts.some(row=>row.id==='current' && row.step==='check'));
  sent.length=0;
  await sendReviewDayReactions(account,()=>[task],()=>assert.fail('stale approval cannot be acknowledged'),
    async(...args)=>sent.push(args),async()=>false);
  assert.deepEqual(sent,[]);
});

test('profile lookup retains the Slack handle and display name only',()=>{
  assert.deepEqual(parseSlackCodexProfile(reply({result:'devname (Example Person)\nWorkspace\nuser@example.com'})),
    {handle:'devname',displayName:'Example Person'});
  assert.equal(parseSlackCodexProfile(reply({result:'Error: missing user'})),null);
});
