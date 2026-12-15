import {jobFetch,checkJobCancellation} from './job-context.mjs';

const minute=60000, day=86400000;
const timestamp=/^\d{10}\.\d{6}$/;
const member=/^[UW][A-Z0-9]+$/;
const pullLink=/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d{0,8}(?![\w/])/g;
const maxPages=8, pageSize=50;
const bodyPullLinks=text=>typeof text==='string'?[...new Set(text.match(pullLink) || [])]:[];

export function validSlackChannel(account) {
  return /^T[A-Z0-9]+$/.test(account?.workspace || '') && member.test(account?.recipient || '') &&
    /^C[A-Z0-9]+$/.test(account?.reviewChannel?.id || '') &&
    /^[a-z0-9_-]{1,80}$/.test(account.reviewChannel.name || '');
}

export function slackChannelItems(matches,account,from,to) {
  const events=new Map();
  const board=new Map();
  for (const row of matches) {
    if (row.channel?.id!==account.reviewChannel.id || (row.team && row.team!==account.workspace) ||
        row.bot_id || row.subtype || typeof row.text!=='string' || !timestamp.test(row.ts || '') ||
        !member.test(row.user || '')) continue;
    const at=Number(row.ts)*1000;
    if (at<from || at>to) continue;
    const urls=bodyPullLinks(row.text).slice(0,8);
    if (!urls.length) continue;
    const channel=account.reviewChannel.id;
    for (const url of urls) board.set(row.ts+':'+url,{url,ts:row.ts,channelId:channel,permalink:row.permalink});
    const mentions=new Set([...row.text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^<>]+)?>/g)].map(match=>match[1]));
    if (row.user!==account.recipient && mentions.has(account.recipient))
      events.set(row.ts,{channel,sender:row.user,ts:row.ts,mention:account.recipient,
        channelName:account.reviewChannel.name,solo:mentions.size===1 && !/<!(?:here|channel|everyone|subteam\^)/.test(row.text),urls});
  }
  return {mentions:[...events.values()].sort((a,b)=>Number(a.ts)-Number(b.ts)),board:[...board.values()]};
}

export async function sendReviewDayReactions(account,readOutbox,receiveReceipt,send,verifyApproval=()=>false,readMessage) {
  const byReaction=new Map();
  for (const task of readOutbox()) {
    if (!['seen','check'].includes(task.step) || task.workspace!==account.workspace ||
        task.channelId!==account.reviewChannel.id || !timestamp.test(task.ts)) continue;
    const key=task.step+':'+task.ts;
    if (!byReaction.has(key)) byReaction.set(key,[]);
    byReaction.get(key).push(task);
  }
  let failures=0;
  for (const tasks of [...byReaction.values()].slice(0,10)) {
    checkJobCancellation();
    const {step,ts}=tasks[0];
    try {
      if (step==='seen') {
        await send(account.reviewChannel.id,ts,'eyes');
        for (const {id} of tasks) await receiveReceipt({id,step});
        continue;
      }
      const message=await readMessage?.(account.reviewChannel.id,ts);
      if (message?.ts!==ts || typeof message.text!=='string') throw Error('slackReactionFailed');
      const urls=new Set(bodyPullLinks(message.text).map(url=>url.toLowerCase()));
      for (const task of tasks) {
        if (!urls.has(task.url?.toLowerCase()) || !await verifyApproval(task)) continue;
        if (!message.reactions?.some(reaction=>reaction.name==='white_check_mark' && reaction.users?.includes(account.recipient)))
          await send(account.reviewChannel.id,ts,'white_check_mark');
        await receiveReceipt({id:task.id,step});
        break;
      }
    } catch {
      checkJobCancellation();
      failures++;
    }
  }
  return failures;
}

export function slackChannelSync({account,token,reviewDay,receiveMentions,receiveReviewDay,readOutbox=()=>[],receiveReceipt=()=>{},verifyApproval,request=jobFetch,clock=Date.now}) {
  let verified=false, lastScan=0;
  const status={configured:Boolean(token),connected:false};
  async function call(method,params={},httpMethod='GET') {
    const url=new URL('https://slack.com/api/'+method);
    const post=httpMethod==='POST';
    if (!post) url.search=new URLSearchParams(params);
    const response=await request(url,{method:httpMethod,headers:{Authorization:'Bearer '+token},
      ...(post && {body:new URLSearchParams(params).toString(),headers:{Authorization:'Bearer '+token,
        'Content-Type':'application/x-www-form-urlencoded'}}),
      redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw Error('Slack HTTP '+response.status);
    const data=await response.json();
    if (!data.ok && !(method==='reactions.add' && data.error==='already_reacted')) throw Error('Slack '+(/^[a-z_]{1,40}$/.test(data.error || '')?data.error:'request_failed'));
    return data;
  }
  async function run() {
    if (!token) return {status:'skipped',summary:'slackCredentialMissing'};
    try {
      if (!verified) {
        const auth=await call('auth.test',{},'POST');
        if (auth.team_id!==account.workspace || auth.user_id!==account.recipient) throw Error('Slack account does not match the configured workspace and user');
        verified=true;
      }
      const now=clock();
      const board=reviewDay();
      const boardActive=board.enabled && board.windowActive && board.workspace===account.workspace &&
        [account.reviewChannel.id,account.reviewChannel.name].includes(board.channel);
      const windowStart=boardActive?Date.parse(board.windowStart):now;
      const mentionStart=Math.max(now-day,lastScan-30*minute);
      const boardStart=boardActive?Math.max(windowStart,(Date.parse(board.since) || windowStart)-30*minute):now;
      const from=Math.min(mentionStart,boardStart);
      const filterDate=new Date(from-day).toISOString().slice(0,10);
      const query='in:'+account.reviewChannel.name+' after:'+filterDate+' has:link';
      const matches=[];
      for (let page=1;;page++) {
        const data=await call('search.messages',{query,count:String(pageSize),page:String(page),sort:'timestamp',sort_dir:'desc'});
        const result=data.messages;
        if (!Array.isArray(result?.matches)) throw Error('Slack search response is incomplete');
        matches.push(...result.matches);
        const last=result.matches.at(-1);
        const pages=result.paging?.pages ?? result.pagination?.page_count;
        if (!last || timestamp.test(last.ts || '') && Number(last.ts)*1000<from ||
            (Number.isInteger(pages)?page>=pages:result.matches.length<pageSize)) break;
        if (page===maxPages) throw Error('Slack search exceeded its page limit');
      }
      checkJobCancellation();
      const items=slackChannelItems(matches,account,from,now);
      const mentions=items.mentions.filter(item=>Number(item.ts)*1000>=mentionStart);
      for (let i=0;i<mentions.length;i+=40) {
        checkJobCancellation();
        await receiveMentions(account.workspace,mentions.slice(i,i+40));
      }
      if (boardActive) {
        const through=new Date(Math.min(now,Date.parse(board.windowEnd))).toISOString();
        const links=items.board.filter(item=>Number(item.ts)*1000>=boardStart);
        const payload={workspace:account.workspace,channel:board.channel,through};
        for (let i=0;i<Math.max(1,links.length);i+=100) {
          checkJobCancellation();
          await receiveReviewDay({...payload,links:links.slice(i,i+100),complete:i+100>=links.length});
        }
      }
      lastScan=now;
      status.connected=true;
      const failures=await sendReviewDayReactions(account,readOutbox,receiveReceipt,(channel,timestamp,name)=>
        call('reactions.add',{channel,timestamp,name},'POST'),verifyApproval,async(channel,timestamp)=>{
          const result=await call('reactions.get',{channel,timestamp});
          return result.channel===channel && result.type==='message'?result.message:null;
        });
      return {summary:failures?'slackReactionFailed':'slackChannelScanned',count:mentions.length};
    } catch(error) {
      status.connected=false;
      throw error;
    }
  }
  return {run,status};
}
