import {qualityFlags} from './review-quality.mjs';
import {messages as shellCopy} from './public/locale-zh.js';
import {connectionInstallers,installConnectionTool,installedToolPaths,addToolPaths,connectionAuthState,refreshToolAuth,refreshConnectionAuth,verifiedGitHubLogin,openConnectionLogin} from './connection-tools.mjs';
import {reviewProviderCapabilities,reviewProviderIds,refreshReviewCatalogs} from './model.mjs';
import {goodSecondParent,saveGoodSecondParent} from './ci-good-second.mjs';
import {configuredTaskModel,taskAgentCapabilities} from './task-agents.mjs';
import {chatHistory,submitChat,answerChat,nextLocalChat,recoverLocalChat,activeCodexChat,cancelChat} from './codex-chat.mjs';
import {knownPR,prDetails,refreshPRChecks,savePRWatch,repairSelection,reviewOwnPR} from './pr-details.mjs';
import {repairTrackedCI as actOnSelectedCIRepair,authorFollowThrough,authorEvidenceWait,authorSelfFollowup} from './author.mjs';
import { watchStorage } from './storage-recovery.mjs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { get, list, put, record, del, log, settings, time, storage, storageFailure, storageTarget, stateDir,
  adminMode, trackingPaused, refreshAdminStorage, sharedRuntime,mongoControl,storageRecords,saveRetention,deleteStorageRecords,sweepRetention,deploymentMongoConfigured,prepareDeploymentStorage } from './store.mjs';
import { status, poll, nextReview, nextLMCacheBenchmark, lmcacheBenchmarkRunnerStatus, dispatchManualReview, nextReviewMaintenance, activeReviews, enqueueManual, regenerate, publish, saveDraft, saveFeedback, confirmHumanComment, learningProposalVisible, learn, onSlack } from './review.mjs';
import { actorIgnored, cleanVipNames, saveIdentity, removeIdentity, recentSlackProfiles, refreshSlackProfiles, suggestSlackProfiles, observedSlackProfile, identifySlack } from './identity.mjs';
import { checkedProject, projectAllowed, validRepo } from './projects.mjs';
import { authorFollowupPolicy, checkedAuthorFollowup } from './repository-policy.mjs';
import { authorStatus, authorAttention, authorFetchRetry, authorPatchStatus, authorPublishRetry, authorValidationStatus, sweepCILogs, sweepAuthorWorkspaces, pollAuthor, nextAuthor, pauseOwn, applyLabels, runAuthor } from './author.mjs';
import { activityFloor, newestTrigger, trackingTrigger, quota, inRange, maintainable, reviewQueue, setReviewMode, configureManualFollowup } from './review.mjs';
import { backfillReviewHistory, reviewedRows, changeReviewHistory } from './review-history.mjs';
import { checkRate, viewer } from './github.mjs';
import { saveConnection } from './connection-config.mjs';
import { nextApproval, refreshApprovalStatuses } from './approval.mjs';
import { approvalReviewNotes, nextApprovalReviews, refreshApprovalReviews } from './approval-reviews.mjs';
import { analyzeReviewDayCI, askReviewDayRebase, assignedPRSnapshot, importReviewDaySlack, removeReviewDayRows, reviewDaySnapshot,
  reviewDaySlackConfig, reviewDaySlackOutbox, reviewDaySlackReceipt, verifyReviewDaySlackApproval, queueReviewDaySlack, saveReviewDaySlack, syncAssignedPRs, syncReviewDay } from './review-day.mjs';
import { runReviewDayReport, runQueuedReviewDayReport } from './review-day-report.mjs';
import { pendingReviewDayReport, queueReviewDayReport, reviewDayReportActive, reviewDayWindow, saveReviewDayWindow, updateReviewDayReport } from './review-day-window.mjs';
import { runBackground } from './background.mjs';
import { actOnCIIncident, actOnOwnCIIncident, ciIncidentSnapshot, jiraConfigFor, nextRequiredCIScan, pendingCIJira, saveCIJira, scanRequiredCI, updateCIJira } from './ci-incidents.mjs';
import { autoReviewRequested, handledAuthorReply, manualPriority, manualReviewReason, otherReviewHold, quotaExempt, reviewPriority, outsideReviewScope } from './review-policy.mjs';
import { slack, slackStatus, slackConfigured, slackBridgeConfigured, importSlackMentions } from './slack.mjs';
import {slackChannelSync,validSlackChannel} from './slack-channel-sync.mjs';
import {slackCodexIntake,slackCodexInterval,validSlackCodexSettings,readSlackCodexProfiles} from './slack-codex-intake.mjs';
import { codexModels } from './model-options.mjs';
import { endpoint,launchTarget,localConfig, mobileServe, port, reviewDayPolicy, runtime, trafficPolicy, validReviewDiffBudget } from './local-config.mjs';
import { seriesNames } from './public/review-day-charts.js';
import { configTransferLimit, exportConfiguration, importConfiguration } from './config-transfer.mjs';
import { backupSettings, saveBackupSettings, saveGitHubBackup, previewGitHubBackup } from './config-backup.mjs';
import { deployedRelease } from './version.mjs';
import { reviewerComments, correctReviewerComment } from './review.mjs';
import { adminCommandStatus, adminWorkerOnline, startAdminCommands, submitAdminCommand } from './admin-control.mjs';
import { instancePresence } from './instance-presence.mjs';
import {checkedPeriodicInterval} from './periodic-job-policy.mjs';
import {periodicJobs} from './periodic-jobs.mjs';
import {jobSignal,withJobSignal} from './job-context.mjs';
import {trafficMonitor,trafficCutoff} from './traffic-monitor.mjs';
import {releaseUpdater} from './release-update.mjs';
import {deploymentSwitcher} from './deployment-profile.mjs';
import {captureTrouble,evolve,evolutionBusy,evolutionDashboard,retryEvolutionPlan,reviewEvolutionPlans,troubleshoot,troubleshootingBusy,troubleshootingInterval} from './evolution.mjs';

const host = '127.0.0.1:' + port;
const release = await deployedRelease();
const version = release?.version ?? null;
const scheduler=periodicJobs(Date.now,{trafficFile:join(stateDir,'periodic-traffic.json')});
const serviceMode = adminMode?'admin':'reviewer';
const applyPeriodicIntervals=()=>scheduler.configure(get('config','periodicIntervals')?.[serviceMode] || {});
applyPeriodicIntervals();
if (storage==='mongodb') watchStorage(storageFailure,{schedule:scheduler.start});
// A cloud gateway authenticates its private child even against other local processes.
const internalToken=process.env.REVIEWER_INTERNAL_TOKEN;
delete process.env.REVIEWER_INTERNAL_TOKEN;
if (internalToken && (!adminMode || !/^[a-f0-9]{64}$/.test(internalToken)))
  throw Error('Invalid private administrator configuration');
let adminBusy=()=>false,backgroundBusy=0,routeBusy=0,reviewDaySync;
const historyInterval=runtime.intervals.releaseHistory ?? 300000;
const busy=()=>storageFailure() || activeReviews().length || authorStatus.running ||
  activeCodexChat() || adminBusy() || backgroundBusy || routeBusy || evolutionBusy() ||
  troubleshootingBusy() || scheduler.snapshot().some(job=>['traffic','retentionSweep','authorWorkspaceSweep'].includes(job.id) && job.status==='running');
const updater=releaseUpdater({historyInterval,directory:stateDir,version:version?.commit,launch:launchTarget(),
  endpoint,readOnly:Boolean(internalToken),busy:()=>switcher.draining() || busy(),
  cancelRefresh:()=>{
    if (!reviewDaySync || reviewDaySync.signal.aborted) return;
    scheduler.cancel(syncReviewDay.name);
    reviewDaySync.abort();
  }});
const switcher=deploymentSwitcher({directory:stateDir,mode:serviceMode,storage,endpoint,launch:launchTarget(),
  supported:process.platform==='darwin' && !internalToken,hasMongo:deploymentMongoConfigured,
  prepare:prepareDeploymentStorage,busy:()=>Boolean(reviewDaySync) || busy(),updateBusy:async()=>
    ['staging','ready','installing'].includes((await updater.snapshot()).notice.status)});
const draining=()=>switcher.draining() || updater.draining();
const presence = instancePresence({mode:serviceMode,port,version});
let databaseUsage=null;
const traffic=adminMode?null:trafficMonitor(stateDir,trafficPolicy);
let trafficWrites=Promise.resolve(),publishedTraffic;
function reportTraffic() {
  if (storage!=='mongodb') return Promise.resolve();
  const write=trafficWrites.catch(()=>{}).then(async()=>{
    const {samples,...metrics}=traffic.snapshot();
    if (publishedTraffic?.since===metrics.since && publishedTraffic.at===metrics.at && publishedTraffic.status===metrics.status) return;
    const delta=publishedTraffic?.since===metrics.since && Number.isFinite(publishedTraffic.at);
    await mongoControl('traffic-write',{...metrics,cutoff:trafficCutoff(Date.now(),metrics.historyMinutes),
      samples:delta?samples.filter(point=>point.at>=Math.floor((publishedTraffic.at-60000)/60000)*60000):samples});
    publishedTraffic=metrics;
  });
  trafficWrites=write;
  return write;
}
async function trafficData(query) {
  const worker=sharedRuntime();
  const previousSource=query.get('source');
  const previousSince=Number(query.get('since'));
  const after=query.has('after')?Number(query.get('after')):NaN;
  const snapshot=adminMode?(worker?.trafficSource?await mongoControl('traffic-read',{source:worker.trafficSource,
    ...(previousSource===worker.trafficSource && Number.isFinite(after)?{since:previousSince,after}:{}),
  }):null):traffic.snapshot();
  if (!snapshot) return {status:'unavailable',samples:[]};
  const fresh=Number.isFinite(snapshot.at) && Date.now()-snapshot.at<20000 && (!adminMode || adminWorkerOnline());
  const status=adminMode && !adminWorkerOnline()?'offline':snapshot.status==='live' && !fresh?'waiting':snapshot.status;
  const cutoff=trafficCutoff(Date.now(),snapshot.historyMinutes);
  const incremental=previousSource===snapshot.source && previousSince===snapshot.since && Number.isFinite(after);
  return {...snapshot,status,rates:fresh && status==='live'?snapshot.rates:null,
    samples:snapshot.samples.filter(point=>point.at>=cutoff && (!incremental || !Number.isFinite(after) || point.at>=after-60000))};
}
const nonce = randomBytes(24).toString('hex');
const background = (task, ...args) => runBackground(task.name, async () => {
  if (adminMode || draining() || storageFailure()) return {status:'skipped',summary:'unavailable'};
  if (task!==slack && trackingPaused()) return {status:'skipped',summary:'paused'};
  if (task===syncReviewDay) {
    if (reviewDaySync) return {status:'skipped',summary:'busy'};
    const controller=new AbortController();
    reviewDaySync=controller;
    try {return await withJobSignal(controller.signal,()=>task(...args));}
    catch (error) {if (!controller.signal.aborted) throw error;}
    finally {reviewDaySync=undefined;}
    return;
  }
  backgroundBusy++;
  try {return await task(...args);}
  finally {backgroundBusy--;}
}, (name, error) => {
  if (jobSignal()?.aborted) return;
  const message=String(error?.message || error).split('\n')[0].slice(0,240)
    .replace(/\b(?:gh[pousr]_|github_pat_|xox[abprs]-|sk-)[\w-]+/g,'[redacted]');
  try {if (settings().selfTroubleshooting!==false) captureTrouble(name,message);} catch {}
  console.error('Reviewer background job failed:',name,message);
  return {status:'failed',summary:'failed'};
});
const slackAccount=!adminMode && localConfig.slackAccounts?.find(validSlackChannel);
const receiveSlackMentions=(workspace,messages)=>importSlackMentions(workspace,messages,
  (payload,message,source)=>onSlack(payload,message,{...source,backfill:true}),{backfill:true});
const slackServices={account:slackAccount,reviewDay:reviewDaySlackConfig,
  receiveMentions:receiveSlackMentions,receiveReviewDay:importReviewDaySlack,
  readOutbox:reviewDaySlackOutbox,receiveReceipt:reviewDaySlackReceipt,verifyApproval:verifyReviewDaySlackApproval};
const slackCodex=validSlackCodexSettings(runtime.slackCodex,slackAccount) &&
  slackCodexIntake({...slackServices,config:runtime.slackCodex,
    readCheckpoint:()=>get('config','slackCodexCheckpoint')?.[slackAccount.reviewChannel.id],
    writeCheckpoint:cursor=>put('config','slackCodexCheckpoint',{[slackAccount.reviewChannel.id]:cursor}),
  });
const slackChannel=slackAccount && !slackCodex &&
  slackChannelSync({...slackServices,token:process.env.SLACK_SEARCH_TOKEN});
delete process.env.SLACK_SEARCH_TOKEN;
if (!adminMode) addToolPaths(stateDir);
const assets = { '/': ['index.html','text/html'], '/style.css': ['style.css','text/css'], '/app.js': ['app.js','text/javascript'], '/i18n.js': ['i18n.js','text/javascript'] };
for (const locale of ['zh','en']) assets['/locale-'+locale+'.js']=['locale-'+locale+'.js','text/javascript'];
assets['/traffic-chart.js']=['traffic-chart.js','text/javascript'];
assets['/review-day-charts.js']=['review-day-charts.js','text/javascript'];
assets['/pr-filter.js']=['pr-filter.js','text/javascript'];
const send = (res, code, value) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
};
const cleanList = (array, regex) => {
  if (!Array.isArray(array) || array.length > 40 || array.some(x => typeof x !== 'string' || !regex.test(x))) throw Error(shellCopy['api.error.invalidList']);
  const values = new Map(array.map(x => [x.toLowerCase(), x]));
  return [...values.values()];
};
function rules(input) {
  const category = String(input.category || '').trim();
  const text = String(input.text || '').trim();
  if (!category || category.length > 30 || !text || text.length > 500) throw Error(shellCopy['api.error.ruleRequired']);
  return { category, text };
}
async function body(req, limit=32000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error(shellCopy['api.error.inputTooLong']);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
if (!adminMode && !trackingPaused()) backfillReviewHistory();
function connectionState() {
  return {terminalLogin:process.platform==='darwin',toolAuth:connectionAuthState(),installable:connectionInstallers(),installedTools:installedToolPaths(stateDir),slackConfigured,slackStatus,slackBridgeConfigured,slackChannel:slackChannel?.status,slackCodex:slackCodex?.status,
    buildkiteConfigured:Boolean(process.env.BUILDKITE_API_TOKEN),slackMembers:process.env.SLACK_USER_IDS || '',
    doubao:Boolean(runtime.doubaoEndpoint && process.env.ARK_API_KEY && process.env.ARK_MODEL)};
}
function taskModelContext(config,worker) {
  const providers=adminMode?worker?.reviewProviders || []:reviewProviderCapabilities();
  const agents=adminMode?worker?.taskAgents || []:taskAgentCapabilities();
  const configured=config.provider==='doubao-cli' || config.provider==='doubao'?'doubao':config.provider || 'codex';
  return {configured,agents:agents.map(agent=>({
    ...agent,models:agent.acceptsModel?providers.find(provider=>provider.id===(agent.id==='doubao'?'doubao-cli':agent.id))?.models || []:[],
    defaults:agent.acceptsModel?configuredTaskModel(agent.id,config):{model:'',effort:''},
  }))};
}
function snapshot(deployments,releaseUpdate,allowProfileSwitch) {
  const config = settings();
  const worker=adminMode?sharedRuntime():null;
  const login=(worker?.status ?? status).login?.toLowerCase();
  const authorView=worker?.authorStatus ? {...worker.authorStatus,running:adminWorkerOnline()?worker.authorStatus.running:''} : authorStatus;
  const active=adminMode?(adminWorkerOnline()?worker.activeReviews ?? []:[]):activeReviews();
  const running=new Set(active.map(job=>job.id));
  const drafts = Object.fromEntries(list('draft').map(draft => [draft.id, draft]));
  const pullRequests = list('pr').filter(trackingTrigger).map(pr => {
    if (pr.paused) return { ...pr, phase: 'paused' };
    if (!projectAllowed(pr.repo,'review') || config.ignore.some(login => login.toLowerCase() === pr.author?.toLowerCase()) ||
        !config.repos.some(repo => repo === '*' || repo.toLowerCase() === pr.repo.toLowerCase())) return { ...pr, phase: 'ignored' };
    if (['merged','closed'].includes(pr.phase)) return pr;
    if (!inRange(pr)) return {...pr,phase:'old'};
    if (actorIgnored(newestTrigger(pr))) return {...pr,phase:'filtered'};
    const oversize=outsideReviewScope(pr,config.autoReviewMaxLines);
    const reason=manualReviewReason(pr);
    if (['checking','queued','ready','reviewer'].includes(pr.phase)) {
      if (oversize) return {...pr,phase:'oversize'};
      if (reason) return {...pr,phase:'manualReview',manualReviewReason:reason};
    }
    const draft=drafts[pr.id];
    const sourceIncomplete=Boolean(draft?.reviewSession?.incomplete && ['quiet','sourceIncomplete'].includes(draft.state) &&
      draft.head===pr.head && draft.trigger===newestTrigger(pr)?.id);
    return {...pr,sourceIncomplete,otherReview:otherReviewHold(pr),authorReplyHandled:!sourceIncomplete && handledAuthorReply(pr,draft),
      automaticFollowup:!oversize && !reason && Boolean(maintainable(pr,login))};
  });
  const own = list('own').map(pr=>{
    if (pr.phase==='closed' && !pr.paused) {
      const {workspace,gitWorkspace,candidate,pendingPublish,...history}=pr;
      return {...history,phase:pr.merged?'merged':'closed',behind:false,conflict:false,merge:undefined,
        checks:[],checksPending:false,full:null,feedback:[],ciDiagnosis:null,conflictFiles:[],labelPlan:null,
        error:'',lastAction:null};
    }
    const phase=pr.paused?'paused':pr.phase!=='closed' && pr.remoteUpdated<activityFloor(pr.repo)?'old':
      !projectAllowed(pr.repo,'author')?'disabled':pr.phase;
    const mode=config.authorEnabled?config.authorMode:'observe';
    const attention=authorView.running===pr.id?null:authorAttention({...pr,phase},mode);
    const retryingFetch=authorView.running!==pr.id && !['closed','disabled','old','private'].includes(phase) &&
      authorFetchRetry(pr,mode);
    const patchStatus=authorView.running===pr.id?null:authorPatchStatus({...pr,phase},mode);
    const validationStatus=authorView.running===pr.id?null:authorValidationStatus({...pr,phase},mode);
    const publishRetry=authorView.running===pr.id?null:authorPublishRetry({...pr,phase},mode);
    const selfFollowup=authorSelfFollowup({...pr,phase},mode);
    return {...pr,phase,attention,selfFollowup,awaitingEvidence:authorEvidenceWait({...pr,phase}),followThroughStatus:authorFollowThrough({...pr,phase},mode),retryingFetch,patchStatus,validationStatus,publishRetry,candidate:pr.candidate && {...pr.candidate,directory:undefined},workspace:undefined,gitWorkspace:undefined};
  });
  const ownIds=new Set(own.map(pr=>pr.id));
  const tasks=taskModelContext(config,worker);
  const budget=worker?.budget ?? quota();
  const {scheduled,deferred,retrying}=reviewQueue(budget);
  return { nonce, config, configBackup:backupSettings(), codexModels:worker?.codexModels ?? codexModels,
    workspaceTitle:worker?.workspaceTitle ?? runtime.workspaceTitle, quotaTimeZone:worker?.quotaTimeZone ?? runtime.quotaTimeZone,
    version, storageTarget, mode:serviceMode, trackingPaused:trackingPaused(), deployments,
    aiTasksSupported:!adminMode || Boolean(worker?.taskAgents?.length),
    reviewProviders:adminMode?worker?.reviewProviders ?? null:reviewProviderCapabilities(),
    taskAgents:tasks.agents,configuredTaskAgent:tasks.configured,
    databaseUsage:adminMode?worker?.databaseUsage || null:databaseUsage,
    workerOnline:adminMode?adminWorkerOnline():true,codexChatRunning:adminMode?worker?.codexChatRunning || null:activeCodexChat(),
    benchmarkRunner:adminMode?worker?.benchmarkRunner ?? null:lmcacheBenchmarkRunnerStatus(),
    releaseUpdate,deploymentProfile:allowProfileSwitch?switcher.snapshot():null,periodicJobs:{local:scheduler.snapshot(),worker:adminMode?worker?.periodicJobs || []:[]},evolutionWork:evolutionDashboard(),evolution:list('evolution').slice(0,20),troubleshooting:list('troubleshooting').slice(0,20),
    updateLog:{history:release?.history || [],repository:release?.repository ?? null}, status:worker?.status ?? status,
    pullRequests, drafts, own, authorStatus:authorView, reviewDay:reviewDaySnapshot(), assigned:assignedPRSnapshot(),
    identities:list('identity').map(item=>({...item,slackProfiles:(item.slack || []).map(observedSlackProfile).filter(Boolean)
      .map(({slackId,displayName,workspaceName})=>({slackId,displayName,workspaceName}))})),
    slackSeen:recentSlackProfiles(),
    maintenance:list('maintenance').slice(0,20),intake:list('intake').slice(0,100),
    budget:{day:budget.day,limit:budget.limit,used:budget.used},
    activeReviews:active,
    automaticQueue:scheduled.filter(x=>!running.has(x.id)).map(x=>x.id),
    deferredQueue:deferred.map(x=>x.id),
    retryingQueue:retrying,
    quotaExempt:pullRequests.filter(pr=>!otherReviewHold(pr) && autoReviewRequested(pr) && quotaExempt(pr)).map(x=>x.id),
    followupPriority:pullRequests.filter(pr=>reviewPriority(pr)===2).map(x=>x.id),
    manualPriority:pullRequests.filter(manualPriority).map(x=>x.id),
    reviewHistory:reviewedRows(pullRequests),
    approvals:list('approval').map(item=>({...item,own:ownIds.has(item.id) ||
      Boolean(login && item.prStatus?.author?.toLowerCase()===login),
      myReviewRequested:Boolean(login && item.prStatus?.requestedReviewers?.includes(login)),
      reviewEvidence:approvalReviewNotes(item)})),ciIncidents:ciIncidentSnapshot(),
    authorFollowupPolicies:Object.fromEntries(config.repos.filter(repo=>validRepo.test(repo)).map(repo=>[repo.toLowerCase(),authorFollowupPolicy(repo)])),
    authorFollowupDefaults:authorFollowupPolicy('*'),
    ciGoodSecondParents:Object.fromEntries(config.repos.filter(repo=>repo!=='*').map(repo=>[repo,goodSecondParent(repo)])),
    ciJiraTargets:Object.fromEntries(config.repos.filter(repo=>repo!=='*').map(repo=>[repo,jiraConfigFor(repo)])),
    profile: list('profile'), proposals: list('proposal').filter(learningProposalVisible),
    humanComments: list('humanComment').map(({id,url,at})=>({id,url,at})),
    activity: list('activity').slice(0,35), feedback: list('feedback').slice(0,30),
    connections: {...(adminMode?(worker?.connections ?? {slackStatus:{connected:false},installable:[]}):connectionState()),slackBridgeRuns:list('slackBridgeRun')} };
}
async function queueReport(manual=false) {
  const window=reviewDayWindow();
  const due=manual?['active','ended'].includes(window.state):window.autoReportDue;
  if (due && !status.login) status.login=(await viewer()).login;
  const task=queueReviewDayReport(manual,status.login);
  if (manual && !task) throw Error(shellCopy['api.error.reportWindowNotStarted']);
  return task;
}
async function requestReviewDayReport() {
  if (!pendingReviewDayReport()) await queueReport();
  return runQueuedReviewDayReport({
    next:pendingReviewDayReport,save:updateReviewDayReport,signal:jobSignal(),
    active:id=>!trackingPaused() && reviewDayReportActive(id),
    publish:(job,active)=>runReviewDayReport(job,runtime.reviewDayReport || {},active),
  });
}
function controlPeriodicJob(action,input) {
  if (input.role!==serviceMode || typeof input.id!=='string') throw Error('jobs.invalidInterval');
  if (action==='periodic-job-run' && draining()) return {status:'unavailable'};
  return action==='periodic-job-run'?scheduler.run(input.id):scheduler.cancel(input.id);
}
async function route(action, input, fromAdmin=false) {
  if (action==='periodic-job-run' || action==='periodic-job-cancel') return controlPeriodicJob(action,input);
  if (action==='connection-verify-now') {
    if (draining()) return {status:'unavailable'};
    return {connections:scheduler.run('connectionAuth'),github:scheduler.run('verifyGitHubLogin')};
  }
  if (action==='periodic-interval-save') {
    const {role,id}=input;
    if (role!==serviceMode && !(fromAdmin && role==='admin')) throw Error('jobs.invalidInterval');
    const interval=checkedPeriodicInterval(id,input.interval);
    const saved=get('config','periodicIntervals') || {};
    const values={...saved[role]};
    if (interval===null) delete values[id]; else values[id]=interval;
    put('config','periodicIntervals',{...saved,[role]:values});
    applyPeriodicIntervals();
    return {ok:true};
  }
  if (action==='traffic-reset' && traffic) {
    if (input.source!==traffic.source) throw Error('traffic.sourceChanged');
    traffic.reset();
    await reportTraffic();
    return {ok:true};
  }
  if(action==='storage-delete-records') return deleteStorageRecords(input,{busy:[...activeReviews().map(job=>job.id),authorStatus.running,activeCodexChat()].filter(Boolean)});
  if(action==='retention-save') {saveRetention(input);if (input.collection) await mongoControl('storage-sweep',{});return {ok:true};}
  if(action==='storage-sweep-records') {sweepRetention();if(storage==='mongodb') databaseUsage=await mongoControl('storage-sweep',{});return {ok:true};}
  if (action==='codex-chat-run') {
    if (!fromAdmin) throw Error(shellCopy['api.error.sendFromAITasks']);
    return answerChat(input);
  }
  if (action==='tracking-control') {
    if (typeof input.paused!=='boolean') throw Error(shellCopy['api.error.invalidTrackingState']);
    if (trackingPaused()===input.paused) return;
    put('config','trackingPaused',{paused:input.paused,at:time()});
    log(input.paused?'已暂停所有自动跟进':'已恢复所有自动跟进');
    if (!input.paused) {
      background(poll,true);
      background(pollAuthor,true);
      background(syncReviewDay);
      if (slackCodex) scheduler.run('syncSlackCodex');
      else if (slackChannel) scheduler.run('syncSlackChannel');
      background(syncAssignedPRs);
    }
    return;
  }
  if (action==='config-backup-settings') return saveBackupSettings(input.repo);
  if (action==='config-backup-restore') return previewGitHubBackup();
  if (action==='config-backup-save') {
    const result=await saveGitHubBackup(input.file,input.destination);
    if (result.changed) log('已将配置备份到 GitHub');
    return result;
  }
  if (action==='config-export') return exportConfiguration();
  if (action==='config-preview') return importConfiguration(input);
  if (action==='config-import') {
    const result=importConfiguration(input,true);
    applyPeriodicIntervals();
    log('已导入共享配置');
    return result;
  }
  if (action==='reviewer-comments') return reviewerComments(input);
  if (action==='reviewer-comment-feedback' || action==='reviewer-comment-edit') {
    const result=await correctReviewerComment(input,action==='reviewer-comment-edit');
    background(learn);
    return result;
  }
  if(action==='ci-good-second-settings') {saveGoodSecondParent(input);return;}
  if (action==='ci-jira-settings') { saveCIJira(input); return; }
  if (action==='ci-jira-receipt') { updateCIJira(input); return; }
  if (action==='review-day-window') { saveReviewDayWindow(input); background(syncReviewDay); return; }
  if (action==='review-day-report') {
    const task=await queueReport(true);
    if (!trackingPaused() && !draining() && task.status!=='published') scheduler.run('requestReviewDayReport');
    return {status:task.status};
  }
  if (action==='pr-ci-refresh') {
    const snapshot=await refreshPRChecks(input.id);
    const own=get('own',snapshot.id),previous=get('ciScan',snapshot.id);
    if (own && !own.paused && (previous?.head!==snapshot.head || Date.now()-Date.parse(previous.attempted)>6*60000))
      background(scanRequiredCI,{...own,head:snapshot.head},{notify:false});
    return snapshot;
  }
  if (action==='pr-ci-watch') return savePRWatch(input);
  if (action==='pr-ci-disposition') {
    const {pr,checks}=await repairSelection({...input,checks:[input.check]});
    if (!get('own',pr.id) || !projectAllowed(pr.repo,'author')) throw Error('ownCIActionUnavailable');
    return actOnOwnCIIncident(pr,get('prChecks',pr.id),checks[0],input.kind);
  }
  if (action==='own-review') return reviewOwnPR(input.id);
  if (action==='pr-ci-repair') {
    const {pr,checks}=await repairSelection(input);
    if (get('own',pr.id) && (!settings().authorEnabled || authorStatus.running)) throw Error(shellCopy['api.error.authorMaintenanceUnavailable']);
    const authorized=()=>{
      const current=knownPR(pr.id);
      return !trackingPaused() && !current.paused && current.head===pr.head;
    };
    log('已请求 AI 分析并修复所选 CI · '+checks.map(check=>check.name).join('、'),pr.id);
    const findings=await scanRequiredCI(pr,{force:true,selectedChecks:checks,authorized});
    for (const finding of findings) log('CI 分析 · '+finding.name+' · '+(finding.conclusion?.origin || 'unknown')+' · '+(finding.conclusion?.action || 'hold'),pr.id);
    if (get('own',pr.id)) {
      if (!settings().authorEnabled || authorStatus.running) throw Error(shellCopy['api.error.authorMaintenanceUnavailable']);
      await runAuthor(pr.id,'repair',false,checks);
    } else {
      // Only independently reproduced base failures may create a fix in our configured fork.
      for (const finding of findings.filter(item=>item.conclusion?.onCurrentBase && item.signature)) {
        if (!authorized()) break;
        await actOnSelectedCIRepair(pr,finding,finding.signature,authorized);
      }
    }
    log('所选 CI 已完成分析；修复和重跑以证据及验证结果为准',pr.id);
    return {findings};
  }
  if (action==='ci-incident-action') { await actOnCIIncident(input.id,input.kind); return; }
  if (action==='ci-incident-scan') {
    const current=get('pr',input.id) || get('own',input.id);
    if (!current || current.paused || !current.head) throw Error(shellCopy['api.error.prChanged']);
    await scanRequiredCI(current,{force:true});
    return;
  }
  if (action==='approval-review-refresh') { await refreshApprovalReviews(input.id,input.force===true); return; }
  if (action==='review-day-sync') {
    if (!reviewDayWindow().windowActive) throw Error(shellCopy['ui.pr-sync-is-available-during-the-review-day-window']);
    background(syncReviewDay,true);
    return;
  }
  if (action==='assigned-sync') { background(syncAssignedPRs); return; }
  if (action==='review-day-conflict') { await askReviewDayRebase(input.id,input.kind); return; }
  if (action==='review-day-ci-plan') { await analyzeReviewDayCI(input.id); return; }
  if (action==='review-day-slack-settings') {
    saveReviewDaySlack(input);
    if (slackCodex) scheduler.run('syncSlackCodex');
    else if (slackChannel) scheduler.run('syncSlackChannel');
    return;
  }
  if (action==='review-day-slack') { if (!trackingPaused()) await importReviewDaySlack(input); return; }
  if (action==='review-day-remove') { removeReviewDayRows(input.ids,input.removed!==false); return; }
  if (action==='review-day-queue' || action==='assigned-queue') {
    const assigned=action==='assigned-queue';
    const row=(assigned?assignedPRSnapshot():reviewDaySnapshot()).rows.find(item=>item.id===input.id);
    if (!row || row.removed || (row.state && row.state!=='OPEN') || row.draft) throw Error(shellCopy['api.error.cannotQueuePR']);
    const id=await enqueueManual(row.url,true,row.repo,undefined,{assigned,adminReview:fromAdmin});
    dispatchManualReview(id,true,background);
    return;
  }
  if (action==='slack-profiles') { refreshSlackProfiles(input.workspace,input.profiles); return; }
  if (action==='slack-mentions' || action==='slack-replay' || action==='slack-backfill') {
    if (trackingPaused() || !settings().scan) return;
    const backfill=action==='slack-backfill';
    const receive=backfill?(payload,message,source)=>onSlack(payload,message,{...source,backfill}):onSlack;
    await importSlackMentions(input.workspace,input.messages,receive,{replay:action==='slack-replay',backfill});
    if (action==='slack-mentions') put('slackBridgeRun',input.workspace,{workspace:input.workspace,at:time()});
    return;
  }
  if (action === 'sync') { if (!settings().scan) throw Error(shellCopy['api.error.resumeTracking']); background(poll,true); return; }
  if (action === 'track') {
    const id = await enqueueManual(input.pr,input.urgent===true,input.repo,undefined,{adminReview:fromAdmin && input.urgent===true});
    dispatchManualReview(id,input.urgent===true,background);
    return;
  }
  if (action === 'settings') {
    const config=settings();
    const updatingProviderModel=Object.hasOwn(input,'reviewModel') || Object.hasOwn(input,'reviewEffort');
    const updatingModel = Object.hasOwn(input,'codexModel') || Object.hasOwn(input,'reasoningEffort');
    const explicitEffort = Object.hasOwn(input,'reasoningEffort');
    input={...config,...input};
    if (!reviewProviderIds.includes(input.provider)) throw Error(shellCopy['api.error.unsupportedReviewer']);
    const change = {
      repos: cleanList(input.repos, /^(?:\*|[\w.-]{1,100}\/[\w.-]{1,100})$/),
      ignore: cleanList(input.ignore, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
      mode: input.mode === 'auto' ? 'auto' : 'draft',
      provider: input.provider,
      codexModel: input.codexModel,
      reasoningEffort: input.reasoningEffort,
      reviewModelPreferences:config.reviewModelPreferences || {},
      scan: input.scan === true, learn: input.learn === true, notify: input.notify === true, private: input.private === true,
    };
    if (updatingModel) {
      const choice=codexModels.find(model=>model.id===change.codexModel);
      if (!choice) throw Error(shellCopy['api.error.codexModelUnavailable']);
      if (choice.efforts.length && !choice.efforts.includes(change.reasoningEffort)) {
        if (explicitEffort) throw Error(shellCopy['api.error.codexEffortUnavailable']);
        change.reasoningEffort=choice.defaultEffort;
      } else if (explicitEffort && !choice.efforts.length) throw Error('reviewEffortUnavailable');
    }
    if (updatingProviderModel) {
      if (!['workbuddy','claude','doubao-cli'].includes(change.provider)) throw Error('reviewModelUnavailable');
      const capability=reviewProviderCapabilities().find(item=>item.id===change.provider);
      const previous=change.reviewModelPreferences[change.provider] || {};
      const selected=Object.hasOwn(input,'reviewModel')?input.reviewModel:previous.model || '';
      const choice=capability.models.find(model=>model.id===selected);
      if (typeof selected!=='string' || (selected && !choice)) throw Error('reviewModelUnavailable');
      const explicit=Object.hasOwn(input,'reviewEffort');
      let effort=explicit?input.reviewEffort:previous.effort || '';
      if (effort!=='' && !choice?.efforts.includes(effort)) {
        if (explicit) throw Error('reviewEffortUnavailable');
        effort='';
      }
      change.reviewModelPreferences={...change.reviewModelPreferences,[change.provider]:{model:selected,effort}};
    }
    if (!Number.isInteger(input.reviewRoundLimit) || input.reviewRoundLimit<1 || input.reviewRoundLimit>20 ||
        qualityFlags.some(k=>typeof input[k]!=='boolean')) throw Error('quality.invalid');
    change.reviewRoundLimit=input.reviewRoundLimit;
    for (const key of qualityFlags) change[key]=input[key];
    change.reviewConcurrency=Number(input.reviewConcurrency ?? config.reviewConcurrency);
    if (!Number.isInteger(change.reviewConcurrency) || change.reviewConcurrency<1 || change.reviewConcurrency>20)
      throw Error(shellCopy['api.error.reviewConcurrencyRange']);
    change.dailyLimit=Number(input.dailyLimit ?? config.dailyLimit);
    if (!Number.isInteger(change.dailyLimit)||change.dailyLimit<1||change.dailyLimit>100) throw Error(shellCopy['api.error.dailyReviewLimitRange']);
    change.autoReviewMaxLines=Number(input.autoReviewMaxLines);
    if (!Number.isSafeInteger(change.autoReviewMaxLines) || change.autoReviewMaxLines<1 || change.autoReviewMaxLines>100000)
      throw Error(shellCopy['api.error.reviewLineLimitRange']);
    change.reviewDiffMaxKiB=Number(input.reviewDiffMaxKiB);
    if (!validReviewDiffBudget(change.reviewDiffMaxKiB)) throw Error('reviewDiffBudgetRange');
    change.days = Number(input.days ?? config.days);
    if (!Number.isInteger(change.days) || change.days < 1 || change.days > 365) throw Error(shellCopy['api.error.trackingDaysRange']);
    change.restrictActors = input.restrictActors ?? config.restrictActors;
    if (typeof change.restrictActors !== 'boolean') throw Error(shellCopy['api.error.invalidVIP']);
    change.allowedActors = cleanVipNames(input.allowedActors ?? config.allowedActors);
    change.authorEnabled = input.authorEnabled ?? config.authorEnabled;
    if (typeof change.authorEnabled !== 'boolean') throw Error(shellCopy['api.error.invalidAuthorToggle']);
    change.authorAutoPushLimit=Number(input.authorAutoPushLimit ?? config.authorAutoPushLimit);
    if (!Number.isSafeInteger(change.authorAutoPushLimit) || change.authorAutoPushLimit<1)
      throw Error(shellCopy['api.error.authorPushLimit']);
    change.authorMode = ['observe','labels','auto'].includes(input.authorMode) ? input.authorMode : config.authorMode;
    if (change.authorMode !== config.authorMode && change.authorMode !== 'observe' && input.confirmAuthor !== true)
      throw Error(shellCopy['api.error.confirmAuthorMaintenance']);
    change.evolutionMode=['off','report','publish'].includes(input.evolutionMode)?input.evolutionMode:'publish';
    change.evolutionHours=Number(input.evolutionHours ?? 24);
    if (!Number.isInteger(change.evolutionHours) || change.evolutionHours<1 || change.evolutionHours>168) throw Error('evolutionInterval');
    change.selfTroubleshooting=input.selfTroubleshooting!==false;
    change.maintenance = ['off','recover','repair'].includes(input.maintenance) ? input.maintenance : config.maintenance;
    if (change.maintenance === 'repair' && config.maintenance !== 'repair' && input.confirmMaintenance !== true)
      throw Error(shellCopy['api.error.confirmEvolution']);
    if (change.provider!==config.provider && !reviewProviderCapabilities().some(agent=>agent.id===change.provider && agent.available))
      throw Error(shellCopy['api.error.workerReviewerUnavailable']);
    if (change.mode === 'auto' && config.mode !== 'auto' && input.confirmAuto !== true) throw Error(shellCopy['api.error.confirmAutoPublish']);
    change.reviewMode=config.reviewMode;
    change.manualFollowupEpoch=config.manualFollowupEpoch;
    const modelChanged=change.provider!==config.provider ||
      (updatingProviderModel && JSON.stringify(change.reviewModelPreferences)!==JSON.stringify(config.reviewModelPreferences || {})) ||
      (change.provider==='codex' && (change.codexModel!==config.codexModel || change.reasoningEffort!==config.reasoningEffort));
    change.reviewEpoch=modelChanged ? randomBytes(8).toString('hex') : config.reviewEpoch;
    change.projects=config.projects;
    change.preferences=config.preferences;
    change.autoSince = change.mode === 'auto' ? (config.mode === 'auto' && config.autoSince || time()) : null;
    put('config','settings',change);
    log('已更新跟进设置');
    background(nextReview);
    background(nextAuthor);
    background(poll,true);
    background(pollAuthor,true);
    return;
  }
  if (action==='review-history') {changeReviewHistory(input);return;}
  if (action === 'connection-install') {
    const result=await installConnectionTool(stateDir,input.id);
    void refreshReviewCatalogs();
    return {...result,status:await refreshToolAuth(input.id,true)};
  }
  if (action === 'connection-check') {
    const status=await refreshToolAuth(input.id,true);
    if (input.id==='doubao' && status==='ready') await refreshReviewCatalogs();
    return {status};
  }
  if (action === 'connection-login') return openConnectionLogin(stateDir,input.id);
  if (action === 'connection-save') {
    await saveConnection(input.app,input);
    log('已保存应用连接设置');
    return;
  }
  if (action === 'preferences') {
    const config=settings();
    const update={...config.preferences};
    for (const [key,values] of Object.entries({language:['zh','en'],theme:['light','dark'],
      view:['queue','reviewDay','assigned','approvals','author','failedCI','traffic','profile','identity','projects','activity','updates','deployments','codexChat','storage','settings'],
      filter:['all','automaticFollowup','automatic','quotaFree','deferred','retrying','manualReview','oversize','reviewed','running','review','author','paused','complete'],
      ownFilter:['all','needs','failedCI','conflict','prepared','paused','history'],reviewedFilter:['all','sent','quiet','removed'],
      reviewDayGroup:['all','small','approved','autoMerge','removed'],reviewDayMerge:['all','ready','clear','conflicting','unknown','ended'],
      reviewDaySort:['merge','source','size','pr','review','ci','updated'],
      assignedGroup:['all','merge','close','wait'],assignedSort:['recommendation','pr','size','review','merge','ci','updated'],
      ciIncidentFilter:['all','flaky','failure','unknown']})) {
      if (values.includes(input[key])) update[key]=input[key];
    }
    if (typeof input.reviewDaySortReverse==='boolean') update.reviewDaySortReverse=input.reviewDaySortReverse;
    if (typeof input.assignedSortReverse==='boolean') update.assignedSortReverse=input.assignedSortReverse;
    if (input.tableSorts && typeof input.tableSorts==='object') {
      update.tableSorts={...update.tableSorts};
      for (const [view,keys] of Object.entries({queue:['pr','status','trigger','updated'],
        reviewed:['pr','status','result','updated'],author:['pr','status','ci','merge','updated'],
        approvals:['pr','updated']})) {
        const sort=input.tableSorts[view];
        if (sort===null) delete update.tableSorts[view];
        else if (sort && keys.includes(sort.key) && typeof sort.reverse==='boolean')
          update.tableSorts[view]={key:sort.key,reverse:sort.reverse};
      }
    }
    if (Array.isArray(input.hiddenReviewDaySeries)) update.hiddenReviewDaySeries=Object.keys(seriesNames).filter(key=>input.hiddenReviewDaySeries.includes(key));
    if (typeof input.query==='string') update.query=input.query.slice(0,150);
    if (input.queries && typeof input.queries==='object') {
      update.queries={...update.queries};
      for (const view of ['queue','author','reviewed','reviewDay','assigned']) {
        if (typeof input.queries[view]==='string') update.queries[view]=input.queries[view].slice(0,150);
      }
      delete update.query;
    }
    if (typeof input.project==='string' && (input.project==='' || config.repos.some(repo=>repo.toLowerCase()===input.project.toLowerCase()))) update.project=input.project;
    put('config','settings',{...config,preferences:update});
    return;
  }
  if (action === 'project-save' || action === 'project-delete') {
    const config=settings();
    const item=checkedProject(input);
    const key=item.repo.toLowerCase();
    const projects={...config.projects};
    const repos=config.repos.filter(repo=>repo.toLowerCase()!==key);
    if (action==='project-delete') delete projects[key];
    else {
      projects[key]=item;
      repos.push(item.repo);
      if (input.authorFollowup!==undefined) {
        const followup=checkedAuthorFollowup(input.authorFollowup);
        const current=get('repositoryPolicy',key);
        put('repositoryPolicy',key,{...current,authorFollowup:{...current?.authorFollowup,...followup}});
      }
    }
    put('config','settings',{...config,repos,projects});
    log(action==='project-delete'?'已移除项目配置':'已保存项目配置',null);
    background(poll,true); background(pollAuthor,true);
    background(syncAssignedPRs);
    return;
  }
  if (action==='evolution-feedback') {
    const note=typeof input.note==='string'?input.note.trim():'';
    if (!note || note.length>1000) throw Error('evolutionFeedbackInvalid');
    return record('evolutionFeedback',{note});
  }
  if (action==='evolution-decide') return reviewEvolutionPlans(input);
  if (action==='evolution-retry') {
    const plan=retryEvolutionPlan(input);
    background(evolve);
    return {id:plan.id};
  }
  if (action==='evolution-run') {
    if (!evolutionBusy()) void evolve(true).catch(error=>console.error('Reviewer evolution:',error.message));
    return;
  }
  if (action==='troubleshooting-clear' || action==='evolution-clear') {
    const bucket=action==='evolution-clear'?'evolution':'troubleshooting';
    if (typeof input.id!=='string') throw Error('evolutionEditStale');
    del(bucket,input.id);
    if (bucket==='troubleshooting') del('diagnostic',input.id);
    return;
  }
  if (action === 'diagnostic') {
    if (settings().maintenance==='off' && settings().selfTroubleshooting===false) return;
    const path=input.path==='public/app.js'?'public/app.js':'';
    if (!path) return;
    const text=String(input.error || '').replace(/(?:token|api[_-]?key|password)\s*[:=]\s*[^\s]+/gi,'[redacted]')
      .replace(/\b(?:gh[pousr]_|github_pat_|xox[abprs]-|sk-)[\w-]{10,}\b/g,'[redacted]').slice(0,1000);
    captureTrouble(path,text);
    if (settings().maintenance==='off') return;
    const line=Math.min(100000,Math.max(0,Number(input.line)||0));
    const key=createHash('sha256').update(path+'\n'+line+'\n'+text).digest('hex').slice(0,30);
    if (!get('diagnostic',key)) {
      put('diagnostic',key,{id:key,path,line,error:text,at:time()});
      record('maintenance',{text:'已收集页面异常现场',detail:path+':'+line+' · '+text});
      for (const item of list('diagnostic').slice(59)) del('diagnostic',item.id);
    }
    return;
  }
  if (action === 'review-control') {
    if (Object.hasOwn(input,'manualFollowup')) {
      if (input.manualFollowup && input.confirmAuto!==true) throw Error(shellCopy['api.error.confirmAutoPublish']);
      configureManualFollowup(input.manualFollowup,input.include);
    }
    else setReviewMode(input.mode);
    background(nextReview);
    return;
  }
  if (action==='identity-probe') {
    const ids=Array.isArray(input.ids)?input.ids.slice(0,10):[input.id];
    const observed=[...new Set(ids.map(id=>observedSlackProfile(id)?.slackId).filter(Boolean))];
    const codexMembers=[];
    const directProfiles=Boolean(process.env.SLACK_BOT_TOKEN || process.env.SLACK_USER_TOKEN);
    for (const slackId of observed) {
      const [workspace,member]=slackId.split(':');
      if (!directProfiles && slackCodex && workspace===slackAccount.workspace) codexMembers.push(member);
      else await identifySlack(workspace,member,{force:true});
    }
    if (codexMembers.length) {
      const profiles=await readSlackCodexProfiles(runtime.slackCodex,codexMembers);
      suggestSlackProfiles(slackAccount.workspace,profiles);
    }
    const named=observed.filter(id=>observedSlackProfile(id)?.displayName).length;
    return {ok:true,named,total:observed.length};
  }
  if (action === 'identity-save') {
    saveIdentity(input);
    log('已更新 GitHub / Slack 身份映射');
    return;
  }
  if (action === 'identity-delete') {
    removeIdentity(input.id);
    log('已删除 GitHub / Slack 身份映射');
    return;
  }
  if (action === 'own-sync') { background(pollAuthor,true); return; }
  if (action === 'own-pause') { pauseOwn(input.id,input.paused===true); return; }
  if (action === 'own-labels') { await applyLabels(input.id); return; }
  if (action === 'own-run') {
    if (!['repair','rebase','publish'].includes(input.kind)) throw Error(shellCopy['api.error.invalidMaintenanceAction']);
    if (input.kind==='publish') { await runAuthor(input.id,input.kind); return; }
    const item=get('own',input.id);
    if (!item) throw Error(shellCopy['ui.pr-not-found']);
    if (item.paused || item.protectedIntent || authorStatus.running || !settings().authorEnabled)
      throw Error(shellCopy['api.error.maintenanceBlocked']);
    void runAuthor(input.id,input.kind).catch(error=>log(error.message,input.id));
    return;
  }
  if (action === 'human-comment-confirm') { await confirmHumanComment(input.url); return; }
  if (action === 'human-comment-remove') { del('humanComment', input.id); return; }
  if (action === 'learn') { await learn(true, input.history === true); return; }
  if (action === 'rule-save') {
    const values = rules(input);
    if (!input.id) record('profile', { ...values, source: '用户指定' });
    else {
      const existing = get('profile', input.id);
      if (!existing) throw Error(shellCopy['api.error.ruleNotFound']);
      put('profile', input.id, { ...existing, ...values, edited: true });
    }
    log('已更新画像规则');
    return;
  }
  if (action === 'rule-delete') {
    del('profile', input.id);
    log('已删除画像规则');
    return;
  }
  if (action === 'proposal') {
    const proposal = get('proposal', input.id);
    if (!proposal || !learningProposalVisible(proposal)) throw Error(shellCopy['api.error.suggestionNotFound']);
    if (input.accept) record('profile', { ...rules(proposal), source: proposal.source });
    del('proposal', input.id);
    log(input.accept ? '已采纳画像建议' : '已略过画像建议');
    return;
  }
  const pr = get('pr', input.id);
  if (!pr) throw Error(shellCopy['ui.pr-not-found-2']);
  if (action === 'pause') {
    if(!input.paused) del('trackingHold',pr.id);
    put('pr', pr.id, { ...pr, paused: input.paused === true });
    log(input.paused ? '已暂停跟进' : '已恢复跟进', pr.id);
    if (!input.paused) background(poll,true);
    return;
  }
  if (action === 'generate') {
    const id = await regenerate(pr.id,input.urgent===true,fromAdmin);
    dispatchManualReview(id,input.urgent===true,background);
    return;
  }
  if (action === 'draft-save') {await saveDraft(pr.id,input); return;}
  if (action === 'feedback') {
    if (get('draft', pr.id)?.version !== input.version) throw Error(shellCopy['api.error.draftChanged']);
    saveFeedback(pr.id, input);
    background(learn);
    return;
  }
  if (action === 'publish') { await publish(pr.id, input.version, input.edited); return; }
  throw Error(shellCopy['api.error.actionNotFound']);
}

async function handleRequest(req, res, remote) {
  if (internalToken && req.headers['x-reviewer-internal-token']!==internalToken)
    return send(res,403,{error:'Private administrator entry point'});
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  const origin=remote?.origin || 'http://'+host;
  if (remote) {
    const login=req.headers['tailscale-user-login'];
    const allowedHosts=[new URL(origin).host,'127.0.0.1:'+remote.port];
    if (!allowedHosts.includes(req.headers.host) || typeof login!=='string' ||
        login.toLowerCase()!==remote.login.toLowerCase())
      return send(res,403,{error:'请使用已授权的 Tailscale 账号访问'});
  } else if (req.headers.host!==host) return send(res,403,{error:'仅允许本机入口'});
  const url=URL.parse(req.url,origin);
  if (url?.origin!==origin) return send(res,403,{error:'请求来源无效'});
  const storageError=storageFailure();
  if (req.method === 'GET' && url.pathname === '/health') {
    if (internalToken && url.searchParams.get('database')==='1') {
      try {await refreshAdminStorage();}
      catch {return send(res,503,{ok:false,error:'Database unavailable'});}
    }
    return send(res,storageError ? 503 : 200,{ok:!storageError,pid:process.pid,version,storage,mode:serviceMode,
      ...(storageError && {error:storageError.message})});
  }
  if (storageError && url.pathname.startsWith('/api/')) return send(res,503,{error:storageError.message});
  if (req.method === 'GET') {
    if (url.pathname === '/api/traffic') {
      try {return send(res,200,await trafficData(url.searchParams));}
      catch {return send(res,503,{error:'traffic.unavailable'});}
    }
    if (url.pathname === '/api/state') {
      try {
        const [,deployments,releaseUpdate]=await Promise.all([refreshAdminStorage(),presence.snapshot(),updater.snapshot()]);
        applyPeriodicIntervals();
        return send(res,200,snapshot(deployments,releaseUpdate,!remote && !internalToken));
      } catch (error) { return send(res,503,{error:error.message}); }
    }
    if (adminMode && url.pathname.startsWith('/api/')) return send(res,403,{error:'管理员模式不支持此操作'});
    if (url.pathname === '/api/slack-bridge' && !remote)
      return send(res,200,{nonce,slackSeen:recentSlackProfiles(),reviewDay:{slack:reviewDaySlackConfig()}});
    if (url.pathname === '/api/ci-jira-outbox' && !remote) return send(res,200,trackingPaused()?null:pendingCIJira());
    const asset = assets[url.pathname];
    if (!asset) return send(res, 404, { error: '页面不存在' });
    try {
      const buffer = await readFile(new URL('public/' + asset[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
      const page = url.pathname==='/' ? buffer.toString('utf8').replace(/\{\{([\w.-]+)\}\}/g,(_,key)=>shellCopy[key]) : buffer;
      return res.end(page);
    } catch { return send(res, 404, { error: '页面尚未安装' }); }
  }
  if (req.method !== 'POST' || !url.pathname.startsWith('/api/') ||
      req.headers['x-reviewer-token'] !== nonce ||
      ((remote || req.headers.origin) && req.headers.origin!==origin)) return send(res, 403, { error: '请求无权操作' });
  try {
    if (remote && ['/api/ci-jira-receipt','/api/slack-replay'].includes(url.pathname)) return send(res,403,{error:'仅允许本机入口'});
    const requestedAction=url.pathname.slice(5);
    if (requestedAction==='deployment-profile-select' && (remote || internalToken || req.headers.origin!==origin))
      return send(res,403,{error:'deploymentSwitch.unsupported'});
    if (requestedAction==='connection-login' && (remote || adminMode))
      return send(res,403,{error:'connectionLoginUnavailable'});
    const action=({'ai-task-send':'codex-chat-send','ai-task-history':'codex-chat-history','ai-task-cancel':'codex-chat-cancel'})[requestedAction] || requestedAction;
    const input=await body(req,['config-preview','config-import','config-backup-save'].includes(action)?configTransferLimit:action==='codex-chat-send'?80000:undefined);
    if (action==='deployment-profile-select') return send(res,202,await switcher.select(input));
    if (switcher.draining()) return send(res,409,{error:'deploymentSwitch.inProgress'});
    routeBusy++;
    try {
      if (action==='update-settings') return send(res,200,await updater.configure(input));
      if (action==='update-history-refresh') {await updater.refreshHistory();return send(res,200,await updater.snapshot());}
      if (action==='update-install') return send(res,202,await updater.installNow(input.commit));
      if (action==='update-cancel') return send(res,200,await updater.cancel(input.commit));
      if(action==='storage-summary') {await refreshAdminStorage();return send(res,200,{records:storageRecords(),...(storage==='mongodb'?await mongoControl('storage-summary',{force:input.force===true}):{usage:{available:false,error:'本机 SQLite 使用条数及单条大小限制'},collections:[]})});}
      if(action==='storage-list') {await refreshAdminStorage();return send(res,200,input.collection==='records'?storageRecords(input):await mongoControl('storage-list',input));}
      if(action==='storage-delete' && input.collection!=='records') return send(res,200,await mongoControl('storage-delete',input));
      if (action==='codex-chat-cancel') return send(res,200,await cancelChat(input.id));
      if (action==='codex-chat-history') return send(res,200,{messages:await chatHistory()});
      if (action==='codex-chat-send') {
        if (!adminMode && draining()) throw Error('update.installing');
        const tasks=taskModelContext(settings(),adminMode?sharedRuntime():null);
        if (adminMode && !tasks.agents.length) throw Error(shellCopy['ui.the-worker-version-does-not-support-ai-tasks-update']);
        const agent=tasks.agents.find(item=>item.id===(input.provider || 'codex'));
        if (!agent?.available && (input.effort!==undefined || input.provider && input.provider!=='codex'))
          throw Error(shellCopy['api.error.workerToolUnavailable']);
        if (input.effort!==undefined) {
          if (!agent?.modelOptions) throw Error('taskOptionsUpdateWorker');
          const choice=agent.models.find(model=>model.id===input.model);
          if (input.model && (!agent.acceptsModel || (agent.models.length && !choice && input.model!==agent.defaults.model)))
            throw Error('taskModelUnavailable');
          if (input.effort && (!agent.acceptsEffort || !(choice?.efforts.includes(input.effort) ||
              (!choice && input.model===agent.defaults.model && input.effort===agent.defaults.effort))))
            throw Error('taskEffortUnavailable');
        }
        const result=await submitChat(input);
        if (!adminMode) void nextLocalChat().catch(error=>console.error('AI task:',error.message));
        return send(res,202,result);
      }
      if (action==='pr-details') {await refreshAdminStorage();return send(res,200,prDetails(input));}
      if (action==='instance-cleanup') return send(res,200,await presence.cleanup(input.ids));
      if ((action==='periodic-job-run' || action==='periodic-job-cancel') && input.role===serviceMode)
        return send(res,200,controlPeriodicJob(action,input));
      if (adminMode) {
        if (action==='diagnostic' || action==='preferences') return send(res,200,{ok:true});
        if (action==='admin-command-status') return send(res,200,await adminCommandStatus(input.id));
        if (action!=='config-export' && action!=='config-preview')
          return send(res,202,await submitAdminCommand(action,input));
      }
      if (draining()) throw Error('update.installing');
      return send(res,200,await route(action,input) ?? {ok:true});
    } finally {routeBusy--;}
  } catch (error) { return send(res, storageFailure() ? 503 : 400, { error: error.message }); }
}

async function verifyGitHubLogin() {
  const login=await verifiedGitHubLogin(true);
  if (login) status.login=login;
  return {status:login?'done':'failed',summary:login?'connections':'unavailable',count:login?1:0};
}

if (mobileServe && (adminMode || !process.env.REVIEWER_SELECTED_DEPLOYMENT)) {
  createServer((req,res)=>void handleRequest(req,res,mobileServe))
    .on('error',error=>console.error('Reviewer private ingress unavailable:',error.message))
    .listen(mobileServe.port,'127.0.0.1');
}

createServer((req,res)=>void handleRequest(req,res)).listen(port, '127.0.0.1', () => {
  console.log('Reviewer listening http://' + host);
  presence.start(scheduler.start);
  if (!process.env.REVIEWER_NO_BACKGROUND) {
    scheduler.start('releaseUpdate',120000,async()=>{
      if (switcher.draining()) return {status:'skipped',summary:'unavailable'};
      await updater.tick({force:true,checkHandoff:false});
      const {supported,notice,headStatus}=await updater.snapshot();
      if (notice.status==='failed' || headStatus==='failed' && !notice.status) return {status:'failed',summary:'failed'};
      return {summary:notice.status || (supported?'upToDate':'externalDeployment')};
    });
    scheduler.start('releaseHandoff',2000,()=>switcher.draining()?{status:'skipped',summary:'unavailable'}:updater.tick({checkHead:false}));
    scheduler.start('releaseHistory',historyInterval,async()=>{
      await updater.refreshHistory();
      const {upstream}=await updater.snapshot();
      return {status:upstream.status,summary:upstream.status==='failed'?'failed':'commits',count:upstream.rows.length};
    });
  }
  if (adminMode) return;
  if (!process.env.REVIEWER_NO_BACKGROUND) {
    scheduler.start('traffic',10000,async()=>{
      if (switcher.draining()) return {status:'skipped',summary:'unavailable'};
      const result=await traffic.checkpoint();
      scheduler.saveTraffic();
      await reportTraffic();
      return result;
    });
    const stopTraffic=()=>{try {traffic.stop();scheduler.saveTraffic();} catch {}};
    process.once('exit',stopTraffic);
    for (const signal of ['SIGINT','SIGTERM']) {
      if (process.listenerCount(signal)===0) process.once(signal,()=>{
        stopTraffic();
        process.kill(process.pid,signal);
      });
    }
  }
  scheduler.start('reviewCatalogs',300000,async()=>{
    await refreshReviewCatalogs();
    return {summary:'models',count:reviewProviderCapabilities().reduce((total,provider)=>total+provider.models.length,0)};
  });
  scheduler.start('connectionAuth',120000,()=>refreshConnectionAuth(true));
  scheduler.start('verifyGitHubLogin',120000,verifyGitHubLogin);
  recoverLocalChat();
  const maintainStorage=async()=>{
    if (switcher.draining()) return {status:'skipped',summary:'unavailable'};
    sweepCILogs();sweepRetention();
    if(storage==='mongodb') databaseUsage=await mongoControl('storage-sweep',{});
  };
  scheduler.start('retentionSweep',60000,maintainStorage);
  scheduler.start('authorWorkspaceSweep',15*60000,()=>{
    if (draining() || storageFailure()) return {status:'skipped',summary:'unavailable'};
    return sweepAuthorWorkspaces();
  },{immediate:!process.env.REVIEWER_NO_BACKGROUND});
  if (storage==='sqlite') scheduler.start('localTasks',10000,()=>{
    if (draining()) return {status:'skipped',summary:'unavailable'};
    return nextLocalChat();
  },{immediate:false});
  if (storage==='mongodb') adminBusy=startAdminCommands((action,input)=>route(action,input,true),()=>({
    defaults:localConfig.defaults, status, authorStatus, activeReviews:activeReviews(), codexChatRunning:activeCodexChat(), databaseUsage,reviewProviders:reviewProviderCapabilities(),taskAgents:taskAgentCapabilities(),codexModels, budget:quota(),
    workspaceTitle:runtime.workspaceTitle, quotaTimeZone:runtime.quotaTimeZone, connections:connectionState(),periodicJobs:scheduler.snapshot(),trafficSource:traffic.source,
    benchmarkRunner:lmcacheBenchmarkRunnerStatus(),
  }),error=>console.error('Reviewer database control:',error.message),()=>!draining(),scheduler.start);
  if (process.env.REVIEWER_NO_BACKGROUND) return;
  if (slackCodex || slackChannel) scheduler.start(slackCodex?'syncSlackCodex':'syncSlackChannel',
    slackCodex?slackCodexInterval:120000,async()=>{
    if (draining() || storageFailure()) return {status:'skipped',summary:'unavailable'};
    if (trackingPaused()) return {status:'skipped',summary:'paused'};
    backgroundBusy++;
    try {
      await queueReviewDaySlack();
      return await (slackCodex?slackCodex.sync():slackChannel.run());
    }
    finally {backgroundBusy--;}
  });
  background(checkRate);
  background(slack,async(...args)=>{
    if (draining()) return;
    backgroundBusy++;
    try {await onSlack(...args);}
    finally {backgroundBusy--;}
  });
  const recoverIncident=async incident=>{
    if (/GitHub|ECONNRESET|ETIMEDOUT/.test(incident.error) && ['verifyGitHubLogin','poll','pollAuthor','syncAssignedPRs'].includes(incident.path)) {
      const account=await viewer();
      if (account?.login) {
        await checkRate();
        // Existing author and review schedulers retry their exact pending operations.
        if (incident.path==='pollAuthor') {
          const previous=authorStatus.lastPoll;
          await pollAuthor(true);
          return !authorStatus.error && authorStatus.lastPoll!==previous?'recovered':'unconfirmed';
        }
        if (incident.path==='syncAssignedPRs') {
          const previous=assignedPRSnapshot().lastSync;
          await syncAssignedPRs();
          const current=assignedPRSnapshot();
          return !current.error && current.lastSync!==previous?'recovered':'unconfirmed';
        }
        if (incident.path==='poll') {
          const previous=status.lastPoll;
          await poll(true);
          return !status.githubError && status.lastPoll!==previous?'recovered':'unconfirmed';
        }
        return 'recovered';
      }
    }
    return null;
  };
  scheduler.start('evolve',120000,()=>background(evolve),{immediate:false});
  const diagnoseService=async()=>{
    if (settings().selfTroubleshooting===false) return;
    if (status.githubError) captureTrouble('poll',status.githubError);
    if (authorStatus.error) captureTrouble('pollAuthor',authorStatus.error);
    await troubleshoot(recoverIncident);
  };
  scheduler.start('diagnoseService',troubleshootingInterval,()=>background(diagnoseService),{immediate:false});
  const scanCI=()=>nextRequiredCIScan(activeReviews().map(job=>job.id));
  const jobs=[
    [poll,runtime.intervals.reviewSync===60000?120000:runtime.intervals.reviewSync,true],
    [pollAuthor,runtime.intervals.authorSync,true],
    [syncReviewDay,reviewDayPolicy.refreshMs,true],
    [requestReviewDayReport,15*60000,true],
    [syncAssignedPRs,Math.max(300000,reviewDayPolicy.refreshMs),true],
    [nextAuthor,runtime.intervals.author===9000?60000:runtime.intervals.author],
    [nextReview,runtime.intervals.review],
    [nextReviewMaintenance,runtime.intervals.review],
    [nextLMCacheBenchmark,60000],
    [learn,runtime.intervals.learning],
    [nextApproval,runtime.intervals.approval],
    [refreshApprovalStatuses,runtime.intervals.approval,true],
    [nextApprovalReviews,runtime.intervals.approval,true],
    [scanCI,60000,true],
  ];
  for (const [task,interval,immediate,args=[]] of jobs) {
    scheduler.start(task.name,interval,()=>background(task,...args),{immediate:Boolean(immediate)});
  }
});
