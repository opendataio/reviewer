import { endpoint, localConfig } from './local-config.mjs';

if (process.argv[2]==='--accounts') {
  console.log(JSON.stringify(localConfig.slackAccounts || []));
  process.exit(0);
}

const base=endpoint+'/api/';
if (process.argv[2]==='--ci-jira') {
  const response=await fetch(base+'ci-jira-outbox',{signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error('CI Jira outbox unavailable');
  console.log(JSON.stringify(await response.json()));
  process.exit(0);
}
if (['--review-day-report','--review-day-report-check','--review-day-report-receipt'].includes(process.argv[2]))
  throw Error('The Reviewer worker now publishes Review Day reports directly.');
if (['--review-day-outbox','--review-day-receipt'].includes(process.argv[2]))
  throw Error('The Reviewer worker now sends Review Day reactions directly.');
const state=await fetch(base+'slack-bridge',{signal:AbortSignal.timeout(10000)});
if (!state.ok) throw Error('无法连接本地 Reviewer');
const {nonce,slackSeen,reviewDay}=await state.json();
if (process.argv[2]==='--review-day-config') {
  console.log(JSON.stringify(reviewDay.slack));
  process.exit(0);
}
if (process.argv[2]==='--missing-profiles') {
  const workspace=process.argv[3];
  if (!(localConfig.slackAccounts || []).some(account=>account.workspace===workspace)) throw Error('Slack 工作区未配置');
  const members=slackSeen.filter(row=>row.slackId.startsWith(workspace+':') &&
    (!row.displayName || !(Date.now()-Date.parse(row.profileAt)<24*3600000)))
    .map(row=>row.slackId.split(':')[1]);
  console.log(JSON.stringify(members));
  process.exit(0);
}
let body='';
for await (const chunk of process.stdin) {
  body+=chunk;
  if (Buffer.byteLength(body)>32000) throw Error('Slack 同步内容过长');
}
const profiles=process.argv[2]==='--profiles';
const board=process.argv[2]==='--review-day';
const jira=process.argv[2]==='--ci-jira-receipt';
const replay=process.argv[2]==='--replay';
const result=await fetch(base+(jira?'ci-jira-receipt':profiles?'slack-profiles':board?'review-day-slack':replay?'slack-replay':'slack-mentions'),{
  method:'POST', headers:{'content-type':'application/json','x-reviewer-token':nonce},
  body, signal:AbortSignal.timeout(30000),
});
if (!result.ok) throw Error((await result.json()).error || 'Slack 同步失败');
console.log(jira?'Jira receipt accepted':
  profiles?'Slack profile sync accepted':board?'Review Day Slack sync accepted':'Slack mention sync accepted');
