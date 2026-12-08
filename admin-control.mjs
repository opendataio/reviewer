import { randomUUID } from 'node:crypto';
import { mongoControl, sharedRuntime } from './store.mjs';

const instance=randomUUID();
const controls=new Set(['periodic-job-run','periodic-job-cancel','connection-verify-now','periodic-interval-save','traffic-reset','storage-delete-records','retention-save','storage-sweep-records','settings','pause','own-pause','tracking-control','review-control','project-save','project-delete']);
const operations=new Set([
  'evolution-run','evolution-decide','evolution-retry','evolution-feedback','evolution-clear','troubleshooting-clear','connection-install','connection-check','codex-chat-run','pr-ci-refresh','pr-ci-watch','pr-ci-disposition','pr-ci-repair','own-review','own-run','own-sync','own-labels','ci-incident-scan','ci-incident-action',
  'track','generate','slack-backfill','review-day-queue','assigned-queue','draft-save','feedback','review-history',
  'rule-save','rule-delete','proposal','reviewer-comments','reviewer-comment-feedback',
  'human-comment-confirm','human-comment-remove','identity-probe','identity-save','identity-delete',
  'ci-good-second-settings','config-import','review-day-window','review-day-report','review-day-slack-settings','review-day-remove','ci-jira-settings',
]);
const allowed = action => controls.has(action) || operations.has(action);
const workerOnline = runtime => Boolean(runtime && Date.now()-Date.parse(runtime.seenAt)<10_000);
export const adminWorkerOnline = () => workerOnline(sharedRuntime());

export async function submitAdminCommand(action,input) {
  if (action==='codex-chat-run') throw Error('请从 Codex 对话窗口发送');
  if (!allowed(action)) throw Error('管理员模式不支持此操作');
  const id=randomUUID();
  await mongoControl('enqueue',{_id:id,source:instance,action,input,priority:controls.has(action)});
  return {commandId:id};
}

export async function adminCommandStatus(id) {
  if (typeof id!=='string' || !/^[\da-f-]{36}$/.test(id)) throw Error('无效的管理员请求');
  const {command}=await mongoControl('command-status',{id,source:instance});
  if (!command) throw Error('找不到管理员请求');
  if (command.status==='running' && adminWorkerOnline() && sharedRuntime().worker!==command.worker &&
      Date.parse(sharedRuntime().seenAt)>Date.parse(command.startedAt))
    return {status:'failed',error:'执行服务已重启，请先核对结果'};
  return {status:command.status,result:command.result,error:command.error};
}

export function startAdminCommands(execute,runtimeSnapshot,onError,canClaim=()=>true,schedule) {
  let active=0;
  let heartbeat=Promise.resolve();
  let periodic=false;
  const publish=()=>{
    const sent=heartbeat.catch(()=>{}).then(()=>mongoControl('heartbeat',{worker:instance,...runtimeSnapshot()}));
    heartbeat=sent;
    return sent;
  };
  async function tickHeartbeat() {
    if (periodic) return;
    periodic=true;
    try { await publish(); } catch (error) { onError(error);return {status:'failed',summary:'failed'}; }
    finally { periodic=false; }
  }
  function startLane(priority,lane) {
    let running=false;
    async function tick() {
      if (running || !canClaim()) return {status:'skipped',summary:'unavailable'};
      running=true;
      active++;
      try {
        const {command}=await mongoControl('claim',{priority,worker:instance,lane});
        if (!command) return {summary:'idle'};
        let result, error;
        try {
          if (!allowed(command.action) || controls.has(command.action)!==priority || (command.action==='codex-chat-run')!==(lane==='codex'))
            throw Error('管理员模式不支持此操作');
          result=await execute(command.action,command.input);
        } catch (cause) {
          error=String(cause?.message || '执行请求失败')
            .replace(/mongodb(?:\+srv)?:\/\/\S+/gi,'[redacted]').slice(0,700);
        }
        await publish().catch(onError);
        await mongoControl('finish',{id:command._id,worker:instance,result,error});
        return {status:error?'failed':'done',summary:error?'failed':'processed',count:1};
      } catch (error) { onError(error);return {status:'failed',summary:'failed'}; }
      finally { running=false;active--; }
    }
    if (schedule) schedule(priority?'adminPriority':lane==='codex'?'sharedTasks':'adminCommands',800,tick);
    else {void tick();setInterval(()=>void tick(),800);}
  }
  if (schedule) schedule('workerHeartbeat',2000,tickHeartbeat);
  else {void tickHeartbeat();setInterval(()=>void tickHeartbeat(),2000);}
  startLane(true);
  startLane(false);
  startLane(false,'codex');
  return ()=>active>0;
}
