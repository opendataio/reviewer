import {test} from 'node:test';
import assert from 'node:assert/strict';
import {slackChannelSync,slackChannelItems,validSlackChannel} from '../slack-channel-sync.mjs';

const account={workspace:'T12345',recipient:'U12345',reviewChannel:{id:'C12345',name:'pr-reviews'}};
const now=Date.parse('2026-12-07T03:00:00Z');
const ts='1796612340.000001';
const url='https://github.com/LMCache/LMCache/pull/301';
const row={channel:{id:'C12345'},team:'T12345',user:'U99999',text:'<@U12345> '+url,ts};

test('collects only exact mentions in the configured channel and leaves other PR shares for the board',()=>{
  assert.equal(validSlackChannel(account),true);
  assert.equal(validSlackChannel({...account,reviewChannel:{id:'D0001',name:'test'}}),false);
  const result=slackChannelItems([row,row,{...row,ts:'1796612350.000001',text:url},
    {...row,channel:{id:'C00000'}},{...row,team:'T00000'},{...row,user:'U12345'},
    {...row,ts:'1796612330.000001',text:'<@U12345> <@U99981> '+url}],account,now-120000,now);
  assert.deepEqual(result.mentions.map(item=>item.solo),[false,true]);
  assert.equal(result.board.length,3);
});

test('the worker authenticates, sends both intake streams and only advances completed Review Day scans',async()=>{
  const calls=[],mentions=[],board=[];
  const sync=slackChannelSync({account,token:'test',clock:()=>now,
    reviewDay:()=>({enabled:true,workspace:account.workspace,channel:'pr-reviews',
      windowStart:'2026-12-07T00:00:00.000Z',windowEnd:'2026-12-08T00:00:00.000Z',windowActive:true}),
    request:async request=>{
      calls.push(request.pathname);
      if (request.pathname.endsWith('auth.test'))
        return Response.json({ok:true,team_id:account.workspace,user_id:account.recipient});
      assert.match(request.searchParams.get('query'),/^in:pr-reviews /);
      return Response.json({ok:true,messages:{matches:[row],paging:{pages:1}}});
    },
    receiveMentions:async (...args)=>mentions.push(args),
    receiveReviewDay:async payload=>board.push(payload),
  });
  assert.deepEqual(await sync.run(),{summary:'slackChannelScanned',count:1});
  assert.deepEqual(calls,['/api/auth.test','/api/search.messages']);
  assert.equal(sync.status.connected,true);
  assert.equal(mentions[0][1][0].urls[0],url);
  assert.equal(board[0].links[0].url,url);
  assert.equal(board[0].complete,true);
});

test('refuses mismatched auth and leaves intake untouched while authorization is missing',async()=>{
  const request=async ()=>Response.json({ok:true,user_id:'U11111',team_id:account.workspace});
  const common={account,request,reviewDay:()=>assert.fail('Unexpected intake')};
  const denied=slackChannelSync({...common,token:'test'});
  await assert.rejects(denied.run(),/does not match/);
  assert.equal(denied.status.connected,false);
  assert.deepEqual(await slackChannelSync(common).run(),{status:'skipped',summary:'slackCredentialMissing'});
});

test('token-backed checks verify the exact Slack message before posting',async()=>{
  const forwarded='https://github.com/LMCache/LMCache/pull/7455';
  const candidates=[{id:'forwarded',url:forwarded},{id:'body',url}].map(task=>({
    ...task,step:'check',workspace:account.workspace,channelId:account.reviewChannel.id,ts,
  }));
  const receipts=[],sent=[];
  const sync=slackChannelSync({account,token:'test',clock:()=>now,reviewDay:()=>({enabled:false}),
    receiveMentions:async()=>{},receiveReviewDay:async()=>{},readOutbox:()=>candidates,
    verifyApproval:async task=>task.id==='body',receiveReceipt:async receipt=>receipts.push(receipt),
    request:async (target,options)=>{
      if (target.pathname.endsWith('auth.test')) return Response.json({ok:true,team_id:account.workspace,user_id:account.recipient});
      if (target.pathname.endsWith('search.messages')) return Response.json({ok:true,messages:{matches:[],paging:{pages:1}}});
      if (target.pathname.endsWith('reactions.get')) {
        assert.equal(target.searchParams.get('timestamp'),ts);
        return Response.json({ok:true,type:'message',channel:account.reviewChannel.id,
          message:{ts,text:url,attachments:[{text:forwarded}]}});
      }
      sent.push([target.pathname,Object.fromEntries(new URLSearchParams(options.body))]);
      return Response.json({ok:true});
    }});
  assert.deepEqual(await sync.run(),{summary:'slackChannelScanned',count:0});
  assert.deepEqual(receipts,[{id:'body',step:'check'}]);
  assert.deepEqual(sent,[['/api/reactions.add',{channel:account.reviewChannel.id,timestamp:ts,name:'white_check_mark'}]]);
});
