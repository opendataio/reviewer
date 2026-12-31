import { uiCopy, text, translate, setLanguage, displayLanguage } from '/i18n.js';
import { drawTrafficChart, trafficSize } from '/traffic-chart.js';
import { compilePRFilter, indexPR, suggestPRFilters } from '/pr-filter.js';
const chartModule=await import('/review-day-charts.js').catch(()=>null);
const qualityFlags=["scopeReview", "compareReviewBase", "blockersOnly", "batchFindings", "focusRecheck", "semanticDedup", "respectDisputes", "secondOpinion", "approveClean"];
const content = document.querySelector('#content');
const drawer = document.querySelector('#detail');
const connectionStatus = document.querySelector('#connection-status');
const navNames = {queue:uiCopy("ui.review-queue"),reviewDay:uiCopy('ui.review-day-page'),assigned:uiCopy("ui.assigned-to-me"),approvals:uiCopy("ui.approval-brief"),author:uiCopy("ui.my-prs"),failedCI:uiCopy('ui.failed-ci-page'),codexChat:uiCopy("ui.ai-tasks"),storage:uiCopy("ui.data-management"),identity:uiCopy("ui.people-identities"),projects:uiCopy("ui.projects"),profile:uiCopy("ui.review-profile"),activity:uiCopy("ui.activity"),updates:uiCopy("ui.update-log"),evolution:uiCopy("evolution.title"),deployments:uiCopy("ui.deployments"),traffic:uiCopy("traffic.title"),settings:uiCopy("ui.connections-settings")};
const phases = {checking:uiCopy("ui.loading"),queued:uiCopy("ui.needs-my-review"),ready:uiCopy("ui.draft-ready"),reviewer:uiCopy("ui.needs-my-review"),manualReview:uiCopy("ui.needs-manual-review"),author:uiCopy("ui.waiting-for-author"),quiet:uiCopy("ui.reviewed-without-comment"),
  approved:uiCopy("ui.approved"),approvalDismissed:uiCopy("ui.approval-dismissed-awaiting-review"),merged:uiCopy("ui.merged"),paused:uiCopy("ui.paused"),ignored:uiCopy("ui.ignored"),closed:uiCopy("ui.closed"),draftPR:uiCopy('ui.draft-pr-state'),private:uiCopy("ui.private-repository"),own:uiCopy("ui.own-pr"),
  old:uiCopy("ui.outside-activity-window"),disabled:uiCopy("ui.project-disabled"),filtered:uiCopy("ui.requester-filtered"),needs:uiCopy("ui.needs-attention"),prepared:uiCopy("ui.candidate-verified"),running:uiCopy("ui.waiting-for-ci"),watching:uiCopy("ui.watching"),
  labels:uiCopy("ui.labels-suggested"),working:uiCopy("ui.in-progress"),reviewing:uiCopy("ui.reviewing"),sourceIncomplete:uiCopy("reviewSourceIncomplete"),publishing:uiCopy("ui.publishing"),error:uiCopy("ui.needs-investigation"),protected:uiCopy("ui.special-purpose-validation"),oversize:uiCopy("ui.outside-automatic-review-scope")};
const filters = {all:uiCopy("ui.all"),automaticFollowup:uiCopy("ui.automatic-follow-up"),automatic:uiCopy("ui.automatic-review-queue"),quotaFree:uiCopy("ui.requests-without-quota-limit"),reviewed:uiCopy("ui.reviewed-prs"),running:uiCopy("ui.in-progress-2"),deferred:uiCopy("ui.waiting-for-daily-quota"),retrying:uiCopy("ui.waiting-to-retry"),oversize:uiCopy("ui.outside-automatic-review-scope"),manualReview:uiCopy("ui.needs-manual-review"),review:uiCopy("ui.needs-my-review"),author:uiCopy("ui.waiting-for-author"),paused:uiCopy("ui.paused"),complete:uiCopy("ui.other")};
const manualReviewReasons = {
  groupMention:'ui.manual-review-group-mention',slack:'ui.manual-review-slack',
  quota:'ui.manual-review-quota',noAutomaticRequest:'ui.manual-review-no-automatic-request',
};
function manualReviewExplanation(pr) {
  const key=manualReviewReasons[pr.manualReviewReason];
  return key ? `<div class="pr-meta manual-review-reason">${uiCopy(key)}</div>` : '';
}
let savedPrefs={};
try { savedPrefs=JSON.parse(localStorage.getItem('reviewer-preferences') || '{}') || {}; } catch {}
let active=Object.hasOwn(navNames,savedPrefs.view)?savedPrefs.view:'queue';
let filter=Object.hasOwn(filters,savedPrefs.filter)?savedPrefs.filter:'all';
let ownFilter=savedPrefs.ownFilter || 'all';
let tableSorts=savedPrefs.tableSorts || {};
const tableTextColumns=new Set(['pr','status','trigger','result']);
const textOrder=(left,right)=>String(left ?? '').localeCompare(String(right ?? ''),language,{numeric:true,sensitivity:'base'});
const dateOrder=(left,right)=>String(right ?? '').localeCompare(String(left ?? ''));
function sortTable(rows,view,columns) {
  const sort=tableSorts[view];
  const value=sort && columns[sort.key];
  if (!value) return rows;
  const direction=sort.reverse?-1:1;
  const compare=sort.key==='updated'?dateOrder:tableTextColumns.has(sort.key)?textOrder:(a,b)=>b-a;
  return rows.sort((a,b)=>direction*compare(value(a),value(b)));
}
function tableHeader(view,key,name) {
  const sort=tableSorts[view];
  return boardSortHeader('table-sort',sort?.key,sort?.reverse===true,tableTextColumns)(key,name,view);
}
let reviewedFilter=savedPrefs.reviewedFilter || 'all';
let approvalFilter='all';
let hideMergedApprovals=false;
let trendFilter;
let reviewDayGroup=savedPrefs.reviewDayGroup || 'all';
let reviewDayMerge=savedPrefs.reviewDayMerge || 'all';
let reviewDaySort=savedPrefs.reviewDaySort || 'merge';
let reviewDaySortReverse=savedPrefs.reviewDaySortReverse===true;
let assignedGroup=savedPrefs.assignedGroup || 'all';
let ciIncidentFilter=savedPrefs.ciIncidentFilter || 'all';
let assignedSort=savedPrefs.assignedSort || 'recommendation';
let assignedSortReverse=savedPrefs.assignedSortReverse===true;
let hiddenReviewDaySeries=savedPrefs.hiddenReviewDaySeries || [];
const boardSortAscending=new Set(['pr','size']);
const reviewDaySelection=new Set();
const openCIIncidents=new Set();
const searchRows=new Map();
const filterMenu=document.querySelector('#pr-filter-options');
let filterSuggestions;
let activeSuggestion=-1;
let searchEvidence=new Map();
let trackedPRs=new Map();
let selectedProject=savedPrefs.project || '';
const searchView=(view,queueFilter)=>['author','reviewDay','assigned'].includes(view)?view:queueFilter==='reviewed'?'reviewed':'queue';
const savedQueries=prefs=>prefs.queries || (typeof prefs.query==='string'?{[searchView(prefs.view,prefs.filter)]:prefs.query}:{});
let queries={...savedQueries(savedPrefs)};
let linkedQuery;
const searchQuery=()=>linkedQuery ?? queries[searchView(active,filter)] ?? '';
let language=savedPrefs.language==='en'?'en':'zh';
let theme=savedPrefs.theme==='dark'?'dark':'light';
let initialized=false;
let settingsVerificationRequested=false;
let searchTimer;
let state;
let renderedState;
let nextSnapshot=0;
let appliedSnapshot=0;
let toastTimer;
let trackOpen = false;
let settingsWrites=Promise.resolve();
let preferenceWrites=Promise.resolve();
let settingsStatusMessage='';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const github = link => /^https:\/\/github\.com\//i.test(link || '') ? escape(link) : '';
const external=(url,text)=>/^https:\/\/(?:github\.com|buildkite\.com)\//i.test(url || '') ? `<a href="${escape(url)}" target="_blank" rel="noreferrer">${escape(text)}</a>` : escape(text);
const when = value => value ? new Date(value).toLocaleString(language==='en'?'en-US':'zh-CN',
  { timeZone:state?.quotaTimeZone,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23' }) : '—';
const chip = phase => `<span class="chip ${phase==='sourceIncomplete'?'checking':phase}">${phases[phase] || uiCopy("ui.loading")}</span>`;
const hasCurrentConflict=pr=>Boolean(pr.head && pr.mergeStatusHead===pr.head && pr.mergeConflict);
const currentRequiredCI=pr=>pr.head && pr.ciStatusHead===pr.head ? pr.requiredCI?.ci : 'unknown';
const waitingOnAuthor=pr=>pr.pendingAuthorReply && ['author','quiet','approved','resolved'].includes(pr.phase);
function lmcacheCurrentPolicy(pr) {
  const policy=pr?.lmcachePolicy;
  return policy && policy.head===pr.head && !['merged','closed'].includes(pr.phase)?policy:null;
}
function lmcachePendingPolicy(pr) {
  const policy=lmcacheCurrentPolicy(pr);
  return policy?.design || policy?.benchmark?policy:null;
}
function lmcacheGateLabels(policy) {
  return [policy?.design && uiCopy('ui.lmcache-design-wait'),policy?.benchmark && uiCopy('ui.lmcache-benchmark-wait')].filter(Boolean);
}
function lmcacheBenchmarkProgress(pr,policy) {
  const record=pr.lmcacheBenchmark;
  const status=record?.head===policy.head && record.base===policy.base?record.status:null;
  if (status==='completed') return uiCopy('review.benchmarkAwaitingVerification');
  if (state.workerOnline===false) return uiCopy('review.benchmarkWorkerOffline');
  if (state.benchmarkRunner==='unconfigured') return uiCopy('jobs.result.benchmarkRunnerUnavailable');
  if (state.benchmarkRunner==='unavailable') return uiCopy('jobs.result.benchmarkRunnerNotExecutable');
  if (!state.benchmarkRunner) return '';
  if (pr.paused || state.trackingPaused || state.config.reviewMode==='paused' || !state.config.scan) return uiCopy('review.benchmarkPaused');
  if (status==='queued' && record.retryAt>Date.now()) return uiCopy('review.benchmarkRetry')+' · '+when(record.retryAt);
  const key={queued:'review.benchmarkQueued',running:'review.benchmarkRunning',failed:'review.benchmarkFailed'}[status];
  return key?uiCopy(key):uiCopy('review.benchmarkNoWorkerRun');
}
function lmcachePolicyMarkup(pr) {
  const policy=lmcacheCurrentPolicy(pr);
  if (!policy) return '';
  const gate=(label,reason,progress='')=>`<div class="review-gate"><span class="chip checking">${uiCopy(label)}</span>
    <div class="pr-meta">${uiCopy(reason)}${progress?`<div>${escape(progress)}</div>`:''}</div></div>`;
  return [
    policy.design && gate('ui.lmcache-design-wait','review.designEvidenceNeeded'),
    policy.benchmark && gate('ui.lmcache-benchmark-wait','review.benchmarkEvidenceNeeded',lmcacheBenchmarkProgress(pr,policy)),
    policy.benchmarkSkipped && gate('review.benchmarkSkipped','review.benchmarkSkippedReason',
      policy.benchmarkSkipped==='unconfigured'?uiCopy('jobs.result.benchmarkRunnerUnavailable'):
      policy.benchmarkRunner==='unavailable'?uiCopy('jobs.result.benchmarkRunnerNotExecutable'):uiCopy('jobs.result.benchmarkRunnerNoCapacity')),
  ].filter(Boolean).join('');
}
function prStatusMarkup(pr) {
  if (!pr || ['merged','closed'].includes(pr.phase)) return '';
  const ci=currentRequiredCI(pr);
  const labels={failed:['error',uiCopy("ui.required-ci-failed")],pending:['checking',uiCopy("ui.required-ci-pending")],passed:['approved',uiCopy("ui.required-ci-passed")],
    none:['watching',uiCopy("ui.no-required-ci")],unknown:['checking',uiCopy("ui.required-ci-unknown")]};
  const [kind,text]=labels[ci] || labels.unknown;
  const failures=ci==='failed'?(pr.requiredCI?.ciFailures || []):[];
  const conflict=hasCurrentConflict(pr);
  return `<div class="pr-status">${lmcachePolicyMarkup(pr)}${conflict?`<span class="chip error">${uiCopy("ui.conflicts")}</span>`:''}<span class="chip ${kind}">${text}</span>${pr.autoMergeEnabled===true?
    `<span class="chip watching">${uiCopy("ui.auto-merge-enabled")}</span>`:''}${failures.length?`<div class="pr-meta">${failures.map(escape).join(' · ')}</div>`:''}</div>`;
}

const label = pr => pr.repo + '#' + pr.number;
const ciPlanText={skip:uiCopy("ui.expensive-ci-may-be-skipped"),smoke:uiCopy("ui.keep-smoke-tests"),full:uiCopy("ui.full-validation-needed"),standard:uiCopy("ui.keep-default-ci")};
function ciPlanMarkup(plan) {
  if (!plan) return '';
  return `<div class="description"><strong>${ciPlanText[plan.kind] || ''}</strong> · ${escape(plan.reason)}
    ${plan.hasSkip && plan.kind!=='skip'?`<div>${uiCopy("ui.a-skip-label-is-present-check-smoke-coverage-first")}</div>`:''}</div>`;
}
const action = (label,name,id='',variant='') =>
  `<button type="button" class="button ${variant}" data-action="${name}" data-id="${escape(id)}">${escape(label)}</button>`;
const reviewerPhases=['queued','ready','reviewer','checking','manualReview','approvalDismissed'];
const queuePhase=pr=>reviewerPhases.includes(pr.phase) && !pr.paused && hasCurrentConflict(pr)?'author':pr.phase;
const bucket=pr=>{
  const phase=queuePhase(pr);
  if (waitingOnAuthor(pr)) return 'author';
  if (reviewerPhases.includes(phase)) return 'review';
  return ['author','paused','oversize'].includes(phase)?phase:'complete';
};
const ruleSource = source => github(source) ? `<a href="${github(source)}" target="_blank" rel="noreferrer">${uiCopy("ui.view-historical-comment")}</a>` :
  escape(state.feedback.some(item => item.id === source) ? uiCopy("ui.from-your-feedback") : (/^[a-f\d-]{36}$/i.test(source) ? uiCopy("ui.from-your-feedback") : source));
function toast(text) {
  const toast = document.querySelector('#toast');
  toast.textContent = translate(text);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4300);
}
async function request(path, data) {
  const options = data === undefined ? {} : {method:'POST',
    headers:{'Content-Type':'application/json','x-reviewer-token':state.nonce},body:JSON.stringify(data)};
  const response = await fetch('/api/' + path, options);
  const result = await response.json();
  const cloudLink=document.querySelector('#cloud-account');
  if (cloudLink?.hidden && response.headers.get('x-reviewer-cloud')==='1') {
    cloudLink.hidden=false;
    const manifest=document.createElement('link');
    manifest.rel='manifest';
    manifest.href='/admin/manifest.webmanifest';
    document.head.append(manifest);
  }
  if (result.loginRequired || result.databaseSetup) {
    location.replace('/admin/');
    throw Error(result.error);
  }
  if (!response.ok) throw Error(result.error);
  if (response.status===202 && result.commandId) {
    for (let attempt=0;attempt<(['own-review','pr-ci-repair','pr-ci-disposition','connection-install','connection-check','identity-probe'].includes(path)?720:24);attempt++) {
      const command=await request('admin-command-status',{id:result.commandId});
      if (command.status==='done') return command.result ?? {ok:true};
      if (command.status==='failed') throw Error(command.error);
      if (!state.workerOnline) break;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    throw Error(uiCopy("ui.request-saved-waiting-for-the-worker"));
  }
  return result;
}
async function refresh(force = false) {
  const requestId=++nextSnapshot;
  let incoming;
  try {
    incoming=await request('state');
  } catch (error) {
    if (requestId<appliedSnapshot) return;
    appliedSnapshot=requestId;
    connectionStatus.hidden=false;
    updateStorageStatus();
    throw error;
  }
  if (requestId<appliedSnapshot) return;
  appliedSnapshot=requestId;
  connectionStatus.hidden=true;
  const previous = state;
  state = incoming;
  if (!initialized) {
    loadPreferences(state.mode==='admin'?{...state.config.preferences,...savedPrefs}:state.config.preferences);
    const entry=new URLSearchParams(location.search);
    if (entry.get('view')==='reviewed') {
      active='queue';filter='reviewed';
      const result=entry.get('result');
      if (['all','sent','quiet','removed'].includes(result)) reviewedFilter=result;
      if (entry.has('q')) linkedQuery=entry.get('q');
    }
    initialized=true;
  }
  const focus = document.activeElement;
  if (force || (!drawer.open && !focus?.matches('input,textarea,select') &&
      (!['settings','reviewDay'].includes(active) || !content.querySelector('form[data-dirty]')))) {
    if (force || JSON.stringify(renderedState) !== JSON.stringify(state)) render();
  } else if (drawer.open && drawer.dataset.own && JSON.stringify(previous?.own)!==JSON.stringify(state.own)) {
    authorDetail(drawer.dataset.own);
  }
  updateStorageStatus();
  updateServiceMode();
  syncUpdateDialog();
}
function loadPreferences(prefs) {
  if (!prefs) return;
  active=Object.hasOwn(navNames,prefs.view)?prefs.view:active;
  filter=Object.hasOwn(filters,prefs.filter)?prefs.filter:filter;
  ownFilter=prefs.ownFilter || ownFilter;
  tableSorts=prefs.tableSorts || {};
  reviewedFilter=prefs.reviewedFilter || reviewedFilter;
  reviewDayGroup=prefs.reviewDayGroup || reviewDayGroup;
  reviewDayMerge=prefs.reviewDayMerge || reviewDayMerge;
  reviewDaySort=prefs.reviewDaySort || reviewDaySort;
  reviewDaySortReverse=prefs.reviewDaySortReverse ?? reviewDaySortReverse;
  assignedGroup=prefs.assignedGroup || assignedGroup;
  ciIncidentFilter=prefs.ciIncidentFilter || ciIncidentFilter;
  assignedSort=prefs.assignedSort || assignedSort;
  assignedSortReverse=prefs.assignedSortReverse ?? assignedSortReverse;
  hiddenReviewDaySeries=prefs.hiddenReviewDaySeries ?? hiddenReviewDaySeries;
  selectedProject=prefs.project || '';
  queries={...savedQueries(prefs)};
  language=prefs.language==='en'?'en':'zh';
  theme=prefs.theme==='dark'?'dark':'light';
}
function persistPreference(change) {
  const cache={view:active,filter,ownFilter,tableSorts,reviewedFilter,reviewDayGroup,reviewDayMerge,reviewDaySort,reviewDaySortReverse,assignedGroup,assignedSort,assignedSortReverse,hiddenReviewDaySeries,language,theme,project:selectedProject,queries,ciIncidentFilter};
  try {localStorage.setItem('reviewer-preferences',JSON.stringify(cache));} catch {}
  if (state && state.mode!=='admin') {
    const pending=structuredClone(change);
    preferenceWrites=preferenceWrites.then(()=>request('preferences',pending)).catch(error=>toast(error.message));
  }
}
function leaveLinkedSearch() {
  linkedQuery=undefined;
  const url=new URL(location.href);
  if (url.searchParams.get('view')!=='reviewed') return;
  for (const key of ['view','result','q']) url.searchParams.delete(key);
  history.replaceState(history.state,'',url);
}
function updateStorageStatus() {
  const status=document.querySelector('#storage-status');
  status.hidden=!state && connectionStatus.hidden;
  const storage=state?.storageTarget;
  let detail=translate(uiCopy("ui.storage-target-unknown"));
  if (!connectionStatus.hidden) detail=translate(uiCopy("ui.storage-status-unverified"));
  else if (storage?.engine==='sqlite') detail=translate(uiCopy("ui.local-sqlite"))+' · '+storage.target;
  else if (storage?.engine==='mongodb') {
    const name=storage.hosts.some(host=>/\.mongodb\.net(?::\d+)?$/i.test(host))?'MongoDB Atlas':'MongoDB';
    detail=[name,storage.target,...storage.hosts].join(' · ');
    const usage=state.databaseUsage;
    if(usage?.available) detail+=' · '+mb(usage.usedBytes)+' / '+mb(usage.budgetBytes)+(' · '+text(usage.scope==='cluster'?'ui.cluster-scope':'ui.database-only-scope'))+(usage.ratio>=.8?' ⚠':'');
  }
  for (const target of document.querySelectorAll('[data-storage-target]')) {
    if (target.textContent!==detail) target.textContent=detail;
  }
}
function updateServiceMode() {
  const label=document.querySelector('#service-mode');
  const banner=document.querySelector('#admin-banner');
  const tracking=document.querySelector('#tracking-toggle');
  const mode=state?.mode;
  const admin=mode==='admin';
  document.documentElement.dataset.reviewerMode=mode || '';
  label.hidden=!mode;
  banner.hidden=!admin;
  tracking.hidden=!mode;
  if (!mode) return;
  label.textContent=translate(admin?uiCopy("ui.administrator-mode"):uiCopy("ui.reviewer-worker-mode"));
  tracking.textContent=translate(state.trackingPaused?uiCopy("ui.resume-all-automatic-tracking"):uiCopy("ui.pause-all-automatic-tracking"));
  tracking.setAttribute('aria-pressed',String(state.trackingPaused===true));
  if (admin) banner.textContent=translate(state.workerOnline?uiCopy("ui.worker-online"):uiCopy("ui.worker-offline"))+' · '+
    translate(uiCopy("ui.this-workspace-reads-from-the-database-and-sends-manual"));
}
function display() {
  setLanguage(language);
  for (const section of document.querySelectorAll("[data-summary-language]")) section.hidden=section.dataset.summaryLanguage!==language;
  document.querySelector('#workspace-title').textContent=state?.workspaceTitle?.[language] || '';
  const versionLabel=document.querySelector('#app-version');
  const version=state?.version;
  versionLabel.hidden=!state;
  versionLabel.title=version?.commit || '';
  if (version) {
    versionLabel.textContent=(text('ui.commit').trimEnd()+' ')+version.commit.slice(0,12)+' · '+commitTime(version.committedAt);
  } else versionLabel.textContent=text('ui.deployment-version-unverified');
  document.documentElement.dataset.theme=theme;
  document.documentElement.lang=language==='en'?'en':'zh-CN';
  document.title=text('ui.reviewer-review-workspace');
  const languageButton=document.querySelector('[data-action=language]');
  languageButton.textContent=language==='en'?uiCopy("ui.chinese-language-toggle"):text('shell.language-en');
  languageButton.setAttribute('aria-label',language==='en'?text('shell.switch-to-chinese'):text('ui.switch-to-english'));
  const themeButton=document.querySelector('[data-action=theme]');
  themeButton.setAttribute('aria-label',theme==='dark'?uiCopy("ui.switch-to-light-theme"):uiCopy("ui.switch-to-dark-theme"));
  updateStorageStatus();
  updateServiceMode();
  syncUpdateDialog();
  displayLanguage(document.body);
  if (state && active==='reviewDay') updateReviewDayCharts();
}

function updateReviewDayCharts() {
  if (!chartModule) return;
  const {drawReviewDayCharts,hourlyReviewDay}=chartModule;
  const board=state.reviewDay;
  const bins=hourlyReviewDay(board.rows.filter(matchesProject),board.window,state.status.login);
  drawReviewDayCharts(content,bins,{language,timeZone:board.window?.timezone || state.quotaTimeZone,dark:theme==='dark',throughLabel:translate(uiCopy("ui.through")),
    onSelect(key,through,ids) {
      trendFilter={key,through,ids,windowId:board.window.id,project:selectedProject};
      reviewDaySelection.clear();
      reviewDayGroup=reviewDayMerge='all';
      queries.reviewDay='';
      render();
      const banner=content.querySelector('#trend-filter');
      banner.focus({preventScroll:true});
      banner.scrollIntoView({block:'start'});
    }});
}

function reviewDayCharts(board) {
  if (!chartModule || !board.window?.id) return '';
  const {seriesNames}=chartModule;
  const {windowStart,windowEnd,timezone}=board.window;
  const time=new Intl.DateTimeFormat(language,{timeZone:timezone,month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const chart=(title,keys)=>`<section class="panel trend-card" data-review-day-chart>
    <h3>${title}</h3><div class="trend-legend">${keys.map(key=>`<label><input type="checkbox" data-review-day-series="${key}"
      ${hiddenReviewDaySeries.includes(key)?'':'checked'}><span>${seriesNames[key]}</span></label>`).join('')}</div>
    <div class="trend-plot"><canvas width="540" height="170" tabindex="0" aria-label="${title}"></canvas>
      <div class="trend-tooltip" aria-hidden="true" hidden></div></div><output></output>
  </section>`;
  return `<section class="review-day-trends"><div class="trend-heading"><h2>${uiCopy("ui.cumulative-trends")}</h2>
    <span>${uiCopy("ui.trend-hint")}</span><span>${time.formatRange(new Date(windowStart),new Date(windowEnd))} · ${escape(timezone)}</span></div>
    <div class="trend-grid">${chart(uiCopy("ui.merged-prs"),['merged','myMerges'])}${chart(uiCopy("ui.reviewed-prs-2"),['reviewed'])}
      ${chart(uiCopy("ui.approved-prs"),['approved','myApprovals'])}${chart(uiCopy("ui.slack-pr-progress"),['slackShared','slackReviewed','slackApproved','slackMerged'])}</div></section>`;
}
const projectOptions = () => state.config.repos.filter(repo=>repo!=='*');
function toolsMarkup() {
  const projects=projectOptions();
  const project=linkedQuery===undefined?selectedProject:'';
  return `<div class="pr-filter-field"><input id="queue-search" class="queue-search" type="search" maxlength="150"
    aria-label="${uiCopy("ui.filter-prs")}" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="pr-filter-options"
    autocomplete="off" placeholder='${uiCopy("ui.filter-prs-e-g-is-open-ci-failed")}' value="${escape(searchQuery())}">
    <details class="pr-filter-guide"><summary>${uiCopy("ui.filter-syntax")}</summary>
      <p>${uiCopy("ui.separate-filters-with-spaces-quote-phrases-prefix-a-condition")}</p>
      <div><code>is:open ci:failed -is:draft</code></div>
      <div><code>author:@me label:"needs review"</code></div>
      <p>${uiCopy("ui.filters-use-the-data-available-in-this-list")}</p>
      <div><code>repo:</code> <code>author:</code> <code>reviewer:</code> <code>assignee:</code> <code>base:</code> <code>label:</code>
      <code>is:</code> <code>status:</code> <code>ci:</code> <code>merge:</code> <code>source:</code> <code>recommendation:</code> <code>result:</code></div>
    </details></div>
    <button type="button" class="button ghost" data-action="clear-search" hidden>${uiCopy("ui.clear-search")}</button>
    <span class="description" data-search-empty role="status" hidden>${uiCopy("ui.no-prs-match-your-search")}</span>
    ${projects.length>1?`<select id="project-filter" aria-label="${uiCopy("ui.filter-by-project")}"><option value="">${uiCopy("ui.all-projects")}</option>
    ${projects.map(repo=>`<option value="${escape(repo)}" ${repo===project?'selected':''}>${escape(repo)}</option>`).join('')}</select>`:''}`;
}
function matchesProject(pr) { return linkedQuery!==undefined || !selectedProject || pr.repo.toLowerCase()===selectedProject.toLowerCase(); }
function closeFilterMenu() {
  filterMenu.hidden=true;
  const input=content.querySelector('#queue-search');
  input?.setAttribute('aria-expanded','false');
  input?.removeAttribute('aria-activedescendant');
  activeSuggestion=-1;
}
function positionFilterMenu() {
  if (filterMenu.hidden) return;
  const input=content.querySelector('#queue-search');
  if (document.activeElement!==input || !input) {closeFilterMenu();return;}
  const rect=input.getBoundingClientRect();
  const bounds=window.visualViewport;
  const viewportBottom=(bounds?.offsetTop || 0)+(bounds?.height || window.innerHeight);
  const spaceBelow=viewportBottom-rect.bottom-8;
  const above=spaceBelow<130 && rect.top>spaceBelow;
  filterMenu.style.width=rect.width+'px';
  filterMenu.style.left=rect.left+'px';
  filterMenu.style.maxHeight=Math.max(48,Math.min(240,above?rect.top-8:spaceBelow))+'px';
  filterMenu.style.top=(above?rect.top-filterMenu.offsetHeight-4:rect.bottom+4)+'px';
}
function showFilterMenu(input) {
  filterSuggestions=suggestPRFilters(input.value,input.selectionStart ?? input.value.length,searchRows.values());
  activeSuggestion=-1;
  input.removeAttribute('aria-activedescendant');
  if (!filterSuggestions.options.length) {closeFilterMenu();return;}
  filterMenu.innerHTML=filterSuggestions.options.map(({value,detail},index)=>
    `<div id="pr-filter-option-${index}" role="option" aria-selected="false" data-option="${index}" class="pr-filter-option">
      <code>${escape(value)}</code><small>${escape(translate(detail))}</small></div>`).join('');
  input.setAttribute('aria-expanded','true');
  filterMenu.hidden=false;
  positionFilterMenu();
}
function selectFilterOption(index) {
  const input=content.querySelector('#queue-search');
  const {start,end,options}=filterSuggestions;
  const option=options[index];
  if (!input || !option) return;
  const value=option.value+(option.next || /\s/.test(input.value[end] || '')?'':' ');
  if (input.value.length-(end-start)+value.length>input.maxLength) return;
  input.setRangeText(value,start,end,'end');
  input.focus();
  input.dispatchEvent(new Event('input',{bubbles:true}));
}
function applyRowSearch() {
  const key=searchQuery().trim();
  const matches=compilePRFilter(key,state.status.login || state.assigned.login);
  const rows=[...content.querySelectorAll('tbody tr[data-search]')];
  for (const row of rows) row.hidden=Boolean(key && !matches(searchRows.get(row.dataset.prSearch)));
  const clear=content.querySelector('[data-action=clear-search]');
  const empty=content.querySelector('[data-search-empty]');
  if (clear) clear.hidden=!searchQuery();
  if (empty) empty.hidden=!key || rows.some(row=>!row.hidden);
  const bulk=content.querySelector('#review-day-select-all');
  if (bulk) {
    const boxes=[...content.querySelectorAll('tr:not([hidden]) [data-review-day-select]')];
    const count=boxes.filter(box=>box.checked).length;
    bulk.checked=boxes.length>0 && count===boxes.length;
    bulk.indeterminate=count>0 && count<boxes.length;
    const remove=content.querySelector('#review-day-remove-selected');
    if (remove) {
      remove.disabled=!count;
      remove.lastElementChild.textContent=count?' '+count:'';
    }
  }
}
function searchAttributes(pr,options) {
  const evidence=searchEvidence.get(pr.id);
  const current=evidence && !evidence.stale && pr.head && evidence.head===pr.head?evidence:null;
  const signals=requestSources(pr.id);
  const sources=[...new Set([options?.source || [],...signals.map(event=>event.kind==='slack' || event.kind==='reviewDaySlack'?'slack':event.kind==='manual'?'manual':'github')].flat())];
  const fields={...options,source:sources};
  const index=indexPR(current?{...current,...pr}:pr,
    current?{conflict:current.merge==='conflicting',...fields}:fields);
  searchRows.set(pr.id,index);
  return `data-pr-search="${escape(pr.id)}" data-search="${escape(index.text)}"`;
}
const boardAutoMerge = row => row.state==='OPEN' && !row.stale ? row.autoMerge : undefined;
function boardSearch(row,source,assignees) {
  return {source,assignees,conflict:row.merge==='conflicting',approved:row.approved && !row.stale,
    ready:row.ready && !row.stale,autoMerge:boardAutoMerge(row),
    phase:row.stale?'stale':row.draft?'draft':row.authorFollowup || row.decision==='CHANGES_REQUESTED'?'author':
      row.approved?'approved':row.state==='OPEN'?'reviewer':row.state?.toLowerCase(),
    extra:[row.slackSource?.name,row.slackSource && 'slack:'+row.slackSource.channel,
      row.slackSource && 'slack:#'+row.slackSource.channel,...(row.reviewers || []).map(item=>'@'+item.login)]};
}
const confirmUI=message=>confirm(translate(message));
function hero(title, description, right = '') {
  return `<div class="hero"><div><h1>${title}</h1><p>${description}</p></div>${right}</div>`;
}
function reviewRunDetails({head,reviewModel}) {
  if (!head && !reviewModel?.id) return '';
  const name=state.codexModels.find(item=>item.id===reviewModel?.id)?.name || reviewModel?.id;
  return `<div class="pr-meta">${[head?.slice(0,8),name,reviewModel?.effort].filter(Boolean).map(escape).join(' · ')}</div>`;
}
function reviewSessionDetails(session) {
  if (!session?.id) return '';
  const sources=session.sources.map(({path,revision,status})=>
    '<li><code>'+escape(path)+'</code> · '+uiCopy('ui.review-session-'+revision)+' · '+uiCopy('ui.review-session-'+status)+'</li>').join('');
  return `<details><summary>${uiCopy('ui.review-session')}</summary>
    <p><code>${escape(session.id)}</code></p>
    ${/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session.codexThreadId)
      ? `<p><a href="codex://threads/${escape(session.codexThreadId)}">${uiCopy('ui.open-codex-review-thread')}</a></p>` : ''}
    ${session.incomplete?`<p class="notice">${uiCopy('ui.review-session-incomplete')}</p>`:''}
    ${sources?`<ul>${sources}</ul>`:''}</details>`;
}
function requestSources(id) {
  const pr=trackedPRs.get(id);
  const events=[...(pr?.triggers || [])].reverse();
  if (pr?.intake) events.push(pr.intake);
  const unique=new Map();
  for (const event of events) {
    if (!['manual','mention','slack','reviewDaySlack'].includes(event.kind)) continue;
    const key=[event.kind,event.label,event.slackSource?.workspaceName,event.slackSource?.channel].join('|');
    if (!unique.has(key)) unique.set(key,event);
  }
  return [...unique.values()];
}
function requestSourceMarkup(id,fallback='') {
  const events=requestSources(id);
  const sources=events.slice(0,4).map(event=>{
    const slack=event.slackSource;
    const channel=slack && !slack.direct && (slack.channelName?'#'+slack.channelName:slack.channel);
    const details=[slack?.workspaceName,channel].filter(Boolean).join(' · ');
    return `<span>${escape(event.label)}</span>${details?` · <span data-no-translate>${escape(details)}</span>`:''}`;
  });
  return sources.length || fallback?`<div class="description">${sources.join(' / ') || escape(fallback)}</div>`:'';
}
function slackRequestSource(signal) {
  if (signal?.kind!=='slack' || !signal.slackSource) return '';
  const {workspaceName,channelName,channel,direct}=signal.slackSource;
  const details=[workspaceName,direct?'':channelName?'#'+channelName:channel].filter(Boolean).join(' · ');
  return details?`<div class="pr-meta">${escape(details)}</div>`:'';
}
function trackForm() {
  return trackOpen ? `<section class="panel"><form class="form" data-form="track">
    <label>${uiCopy("ui.pr-url-or-reference")}<input type="text" name="pr" required maxlength="500" placeholder="owner/repo#123"></label>
    <div class="actions"><button class="button" value="normal">${uiCopy("ui.add-to-queue")}</button>
    <button class="button primary" value="urgent">${uiCopy("ui.review-now-no-quota-charge")}</button></div></form></section>` : '';
}
function changedLinesMarkup(lines) {
  const count=Number.isSafeInteger(lines) && lines>=0 ? lines.toLocaleString(language) : '—';
  return `<span class="pr-changed-lines">${uiCopy("ui.changed-lines")} ${count}</span>`;
}
function automaticReviewScopeMarkup(changedLines,countedLines,limit) {
  return `<div class="pr-meta">${changedLinesMarkup(changedLines)}${Number.isSafeInteger(countedLines) && countedLines!==changedLines?
    ` ${uiCopy("ui.lines-counted-toward-automatic-review")} ${countedLines.toLocaleString(language)}`:''}
    ${uiCopy("ui.automatic-review-limit")} ${limit.toLocaleString(language)}</div>`;
}
function qualityPanel(rows) {
  const tracked=rows.filter(row=>row.quality?.recent?.length);
  return '<details class="panel"><summary>'+uiCopy('quality.title')+' · '+tracked.length+'</summary>'+
    tracked.map(({id,quality:q,changedLines})=>{
      const total=key=>q.recent.reduce((sum,r)=>sum+r[key],0);
      const delta=changedLines-q.initialLines;
      const minutes=q.approvedAt?Math.round((Date.parse(q.approvedAt)-Date.parse(q.first))/60000):null;
      const metrics={rounds:q.rounds,counts:q.recent.map(r=>r.count).join(' → '),
        growth:Number.isFinite(delta)?delta:'—',disputed:total('disputed'),
        ratio:total('unrelated')+' / '+total('classified'),duration:minutes??'—'};
      return '<p><strong>'+escape(id)+'</strong> · '+Object.entries(metrics).map(([key,value])=>
        uiCopy('quality.'+key)+' '+escape(String(value))).join(' · ')+'</p>';
    }).join('')+'</details>';
}

function qualityDetails(q) {
  if (!q) return '';
  return (q.hold?'<strong>'+uiCopy('quality.held')+' · '+uiCopy('quality.'+q.hold)+'</strong>':'')+
    (q.findings || []).map((f,i)=>f.reason?'<p>'+ (i+1)+' · '+uiCopy('quality.'+(f.hold || f.kind))+' · '+escape(f.reason)+'</p>':'').join('');
}

function reviewHistory() {
  const history=state.reviewHistory.filter(matchesProject);
  const activeRows=history.filter(item=>!item.removed);
  const choices={all:uiCopy("ui.all-reviewed"),sent:uiCopy("ui.comment-posted"),quiet:uiCopy("ui.no-comments"),removed:uiCopy("ui.removed")};
  const results={draft:uiCopy("ui.draft-generated"),sent:uiCopy("ui.comment-posted"),approved:uiCopy("ui.approved"),resolved:uiCopy("ui.review-threads-resolved"),quiet:uiCopy("ui.no-comments"),sourceIncomplete:uiCopy("reviewSourceIncomplete"),sending:uiCopy("ui.sending"),uncertain:uiCopy("ui.delivery-unconfirmed"),discarded:uiCopy("ui.skip-draft")};
  const rows=reviewedFilter==='removed' ? history.filter(item=>item.removed) :
    activeRows.filter(item=>reviewedFilter==='sent' ? item.sentAt : reviewedFilter!=='quiet' || item.result==='quiet');
  const sorted=tableSorts.reviewed?.key;
  if (sorted) sortTable(rows,'reviewed',{pr:item=>item.title || label(item),status:item=>translate(phases[item.phase]),
    result:item=>translate(results[item.result]),updated:item=>item.reviewedAt || item.sentAt});
  const tableRows=rows.map(item=>{
    const link=github(item.commentUrl || item.url);
    const current=state.pullRequests.find(pr=>pr.id===item.id);
    return `<tr data-review-id="${escape(item.id)}" ${searchAttributes({...current,...item})} class="review-history-row">
      <td><button class="link-button pr-title" data-action="detail" data-id="${escape(item.id)}">${escape(item.title || label(item))}</button>
      <div class="pr-meta">${escape(label(item))} · ${changedLinesMarkup(current?.changedLines ?? item.changedLines)}</div>${requestSourceMarkup(item.id,'GitHub')}</td>
      <td>${item.phase==='quiet' && lmcachePendingPolicy(current)?'':chip(item.phase)}${prStatusMarkup(current)}</td>
      <td><div class="review-outcome"><span class="chip ${item.result==='draft'?'reviewer':item.result}">${results[item.result] || uiCopy("ui.reviewed")}</span>
        ${item.approvalUrl && github(item.approvalUrl)?`<a href="${github(item.approvalUrl)}" target="_blank" rel="noreferrer">${item.approvalOrigin==='account-unmarked'?uiCopy("ui.view-existing-approval"):uiCopy("ui.view-approval")}</a>`:''}
        ${item.sentAt?action(uiCopy("ui.view-reviewer-comments"),'reviewer-comments',item.id,'ghost'):''}
        ${item.sentAt && link?`<a href="${link}" target="_blank" rel="noreferrer">${uiCopy("ui.open-github")}</a>`:''}
        ${item.resolvedThreads?.length && item.result!=='resolved'?`<span class="chip quiet">${uiCopy("ui.review-threads-resolved")}</span>`:''}</div></td>
      <td>${when(item.reviewedAt || item.sentAt)}${reviewRunDetails(item)}${reviewSessionDetails(item.reviewSession)}</td>
      <td><div class="row-actions history-actions">${item.removed?action(uiCopy("ui.restore"),'history-restore',item.id):
        (['author','quiet','reviewer','queued','approved','ready','approvalDismissed'].includes(item.phase)?action(uiCopy("ui.review-again-now"),'generate-urgent',item.id,'ghost'):'')+
        (sorted?'':action(uiCopy("ui.move-up"),'history-up',item.id,'ghost')+action(uiCopy("ui.move-down"),'history-down',item.id,'ghost'))+action(uiCopy("ui.remove"),'history-remove',item.id,'ghost danger')}</div></td>
    </tr>`;
  }).join('');
  return hero(uiCopy("ui.reviewed-prs"),uiCopy("ui.see-review-outcomes-and-current-pr-status-order-and"),
    `<div class="actions">${action(uiCopy("ui.find-reviewer-comments"),'reviewer-comments')}${action(uiCopy("ui.add-a-pr"),'track-open')}${action(uiCopy("ui.back-to-review-queue"),'history-back')}</div>`)+trackForm()+qualityPanel(activeRows)+
    `<section class="panel"><div class="panel-heading"><div class="actions">
      ${Object.entries(choices).map(([key,name])=>action(name,'history-filter',key,reviewedFilter===key?'primary':'')).join('')}
      ${sorted?action(uiCopy("ui.restore-custom-order"),'table-sort-reset','reviewed'):''}
      </div><div class="queue-tools">${toolsMarkup()}</div></div>
      ${tableRows?`<div class="table-wrap"><table><thead><tr>${tableHeader('reviewed','pr',uiCopy('ui.pull-request'))}${tableHeader('reviewed','status',uiCopy("ui.current-status"))}${tableHeader('reviewed','result',uiCopy("ui.review-outcome"))}${tableHeader('reviewed','updated',uiCopy("ui.last-reviewed"))}<th scope="col">${uiCopy("ui.actions")}</th></tr></thead><tbody>${tableRows}</tbody></table></div>`:`<p class="empty">${uiCopy("ui.no-reviews-match-this-filter")}</p>`}</section>`;
}
function queue() {
  if (filter==='reviewed') return reviewHistory();
  const prs=state.pullRequests.filter(matchesProject);
  const tracked = prs.filter(pr => !['closed','merged','ignored','own','filtered','old'].includes(pr.phase)).length;
  const counts = {all:tracked,automaticFollowup:prs.filter(pr=>pr.automaticFollowup).length,review:prs.filter(pr => bucket(pr) === 'review').length,
    author:prs.filter(pr => bucket(pr) === 'author').length,paused:prs.filter(pr => pr.paused).length};
  counts.manualReview=prs.filter(pr=>queuePhase(pr)==='manualReview').length;
  if (prs.some(pr=>pr.phase==='oversize')) counts.oversize=prs.filter(pr=>pr.phase==='oversize').length;
  const positions=new Map(state.automaticQueue.map((key,index)=>[key,index]));
  const running=new Map(state.activeReviews.map(job=>[job.id,job]));
  const deferred=new Set(state.deferredQueue);
  const retrying=new Map(state.retryingQueue.map(job=>[job.id,job.after]));
  const retryReasons=new Map(state.retryingQueue.filter(job=>job.reason).map(job=>[job.id,job.reason]));
  const quotaFree=new Set(state.quotaExempt);
  const terminal=new Set(['closed','merged','ignored','own','filtered','old']);
  const quotaPosition=id=>running.has(id)?0:positions.has(id)?positions.get(id)+1:Infinity;
  const visible = prs.filter(pr => filter==='manualReview' ? queuePhase(pr)==='manualReview' : filter === 'automatic' ? positions.has(pr.id) :
    filter==='automaticFollowup' ? pr.automaticFollowup :
    filter==='running' ? running.has(pr.id) : filter==='deferred' ? deferred.has(pr.id) :
    filter==='retrying' ? retrying.has(pr.id) :
    filter==='quotaFree' ? quotaFree.has(pr.id) && !terminal.has(pr.phase) :
    filter === 'all' ? !terminal.has(pr.phase) : bucket(pr) === filter)
    .sort((a,b) => filter==='automatic'?positions.get(a.id)-positions.get(b.id):
      filter==='running'?running.get(a.id).startedAt.localeCompare(running.get(b.id).startedAt):
      filter==='retrying'?retrying.get(a.id)-retrying.get(b.id):
      (filter==='quotaFree'?quotaPosition(a.id)-quotaPosition(b.id):0) || String(b.updated || '').localeCompare(a.updated || ''));
  const metrics = Object.entries(counts).map(([key,count]) => `<button class="metric ${filter===key?'selected':''}" data-filter="${key}">
    <span>${key==='all'?uiCopy("ui.track-pr"):filters[key]}</span><strong>${count}</strong></button>`).join('');
  const queueStatus=pr=>{
    const job=running.get(pr.id);
    if (job) return phases[job.stage==='publish'?'publishing':'reviewing'];
    if (pr.sourceIncomplete && !pr.paused) return phases.sourceIncomplete;
    if (retrying.has(pr.id)) return filters.retrying;
    if (deferred.has(pr.id)) return filters.deferred;
    const gates=lmcacheGateLabels(lmcachePendingPolicy(pr));
    if (pr.phase==='quiet' && gates.length) return gates.join(' · ');
    return positions.has(pr.id)?uiCopy("ui.queued-for-automatic-review"):phases[queuePhase(pr)];
  };
  const queueFocus=pr=>{
    if (pr.paused) return phases.paused;
    if (hasCurrentConflict(pr)) return uiCopy('queue.waitAuthorConflict');
    if (waitingOnAuthor(pr)) return uiCopy('queue.waitAuthorReply');
    if (pr.otherReview) return uiCopy('reviewFollowup.otherReviewer');
    if (pr.sourceIncomplete) return running.has(pr.id)?phases.reviewing:phases.sourceIncomplete;
    const ci=currentRequiredCI(pr);
    if (ci==='failed') return uiCopy('queue.waitCIFix');
    if (ci==='pending') return uiCopy('ui.waiting-for-ci');
    if (pr.phase==='approved' && !running.has(pr.id)) return uiCopy('queue.checkMerge');
    const gates=lmcacheGateLabels(lmcachePendingPolicy(pr));
    if (gates.length && !running.has(pr.id)) return gates.join(' · ');
    if (['quiet','resolved'].includes(pr.phase)) return uiCopy('queue.noReviewAction');
    if (pr.phase==='ready' && !running.has(pr.id) && !retrying.has(pr.id)) return uiCopy('ui.view-draft');
    return queueStatus(pr) || '—';
  };
  sortTable(visible,'queue',{pr:pr=>pr.title || label(pr),status:pr=>translate(queueStatus(pr)),
    trigger:pr=>translate(queueFocus(pr)),updated:pr=>pr.checked});
  const rows = visible.map(pr => {
    const signal=pr.triggers.at(-1);
    const slackSignal=signal?.kind==='slack'?signal:pr.intake?.kind==='slack'?pr.intake:null;
    const job=running.get(pr.id);
    const retryAt=retrying.get(pr.id);
    const valid=state.drafts[pr.id];
    const draft = valid && valid.head===pr.head && valid.trigger===signal?.id ? valid : null;
    const hasDraft = draft && ['draft','sending','uncertain'].includes(draft.state) && !pr.paused && !pr.approvalDismissed;
    const priority=state.manualPriority.includes(pr.id)?uiCopy("ui.manual-priority-no-quota-charge"):state.followupPriority.includes(pr.id)?uiCopy("ui.author-reply-priority-no-quota-charge"):
      signal?.kind==='reviewDaySlack'?uiCopy("ui.slack-priority-no-quota-charge"):uiCopy("ui.vip-priority-no-quota-charge");
    const sourceKind=signal?.kind==='manual'?'manual':slackSignal || signal?.kind==='reviewDaySlack'?'slack':signal?'github':'';
    const activeRequest=!pr.authorReplyHandled && !pr.paused && !pr.otherReview &&
      ['checking','queued','ready','reviewer','manualReview','oversize'].includes(pr.phase);
    return `<tr ${searchAttributes(pr,{source:sourceKind,quotaFree:quotaFree.has(pr.id),running:Boolean(job),
      extra:[slackSignal?.slackSource?.workspaceName,slackSignal?.slackSource?.channelName].filter(Boolean),
      ...(pr.phase==='draftPR'?{draft:true}:{})})}><td><button class="link-button pr-title" data-action="detail" data-id="${escape(pr.id)}">${escape(pr.title || label(pr))}</button>
      <div class="pr-meta">${escape(label(pr))}${pr.author ? ' · @'+escape(pr.author):''} · ${changedLinesMarkup(pr.changedLines)}</div>
      ${state.config.manualFollowupEpoch && pr.manualFollowupEpoch===state.config.manualFollowupEpoch && !pr.paused?'<small>'+uiCopy('review.manualSelected')+'</small>':''}</td>
      <td>${!job && pr.sourceIncomplete && !pr.paused?chip('sourceIncomplete'):retryAt || deferred.has(pr.id) || positions.has(pr.id)?`<span class="chip queued">${retryAt?filters.retrying:deferred.has(pr.id)?filters.deferred:uiCopy("ui.queued-for-automatic-review")}</span>`:!job && pr.phase==='quiet' && lmcachePendingPolicy(pr)?'':chip(job?job.stage==='publish'?'publishing':'reviewing':queuePhase(pr))}${queuePhase(pr)==='manualReview'?manualReviewExplanation(pr):''}${prStatusMarkup(pr)}
      ${job?`<div class="pr-meta">${uiCopy("ui.started-at")} ${when(job.startedAt)}</div>`:retryAt?`<div class="description">${retryReasons.has(pr.id)?escape(uiCopy(retryReasons.get(pr.id)))+' · ':''}${uiCopy("ui.earliest-retry")} ${when(retryAt)}</div>`:pr.phase==='oversize'?automaticReviewScopeMarkup(pr.changedLines,pr.reviewScope?.lines ?? pr.changedLines,state.config.autoReviewMaxLines):''}</td>
      <td>${waitingOnAuthor(pr) && !pr.paused && !hasCurrentConflict(pr)
        ?external(pr.pendingAuthorReply.url,queueFocus(pr)):escape(queueFocus(pr))}${pr.otherReview?`<div class="pr-meta">${external(pr.otherReview.url,'@'+pr.otherReview.reviewer)}</div>`:''}
      ${activeRequest && signal?.label?`<div class="description">${escape(signal.label)}</div>`:''}${activeRequest && slackSignal && slackSignal!==signal?`<div class="description">${escape(slackSignal.label)}</div>`:''}${activeRequest?slackRequestSource(slackSignal):''}${activeRequest && quotaFree.has(pr.id)?`<div class="description">${priority}</div>`:''}</td><td>${when(pr.checked)}</td>
      <td><div class="row-actions">${action(hasDraft ? uiCopy("ui.view-draft"):uiCopy("ui.details"),'detail',pr.id,'ghost')}${!job && pr.phase==='approvalDismissed'?action(uiCopy("ui.review-again"),'generate-urgent',pr.id,'ghost'):''}${!job && (pr.otherReview || ['queued','oversize','manualReview'].includes(pr.phase)) && (state.trackingPaused || !state.manualPriority.includes(pr.id))?action(uiCopy("ui.review-now"),'generate-urgent',pr.id,'ghost'):''}${!['closed','merged','ignored','own','filtered','old'].includes(pr.phase) ? action(pr.paused?uiCopy("ui.resume"):uiCopy("ui.pause"),'pause',pr.id) : ''}</div></td></tr>`;
  }).join('');
  const {status, config} = state;
  const reviewMode=state.trackingPaused?uiCopy("ui.all-automatic-tracking-paused"):!config.scan?uiCopy("ui.intake-paused"):config.reviewMode==='paused'?uiCopy(config.manualFollowupEpoch?'review.manualOnly':'ui.review-paused-new-requests-still-arrive'):uiCopy("ui.automatic-review-enabled");
  const countInProject=group=>prs.filter(pr=>group.has(pr.id)).length;
  const retryCount=countInProject(retrying);
  const deferredCount=countInProject(deferred);
  const controls=`<div class="panel-heading"><div><h2>${reviewMode}</h2><p class="description">${uiCopy("ui.global-review-slots")} ${running.size} / ${config.reviewConcurrency} ${uiCopy("ui.daily-quota-used")} ${state.budget.used} / ${state.budget.limit}</p></div>
  <div class="actions">${action(uiCopy("ui.in-progress-3")+countInProject(running),'show-running','','primary')}${action(uiCopy("ui.reviewed-prs"),'show-reviewed')} ${action(uiCopy("ui.automatic-review-queue-2")+countInProject(positions),'show-automatic')}${action(uiCopy("ui.requests-without-quota-limit"),'show-quota-free')}
  ${retryCount?action(uiCopy("ui.waiting-to-retry-2")+retryCount,'show-retrying'):''}${deferredCount?action(uiCopy("ui.waiting-for-daily-quota-2")+deferredCount,'show-deferred'):''}
  ${action(uiCopy(config.manualFollowupEpoch?'review.manualOff':'review.manualOn'),'manual-followup')}
  ${action(config.reviewMode==='paused'?uiCopy("ui.resume-review"):uiCopy("ui.pause-review"),config.reviewMode==='paused'?'review-resume':'review-pause')}</div></div>`;
  return hero(uiCopy("ui.review-queue"),uiCopy("ui.automatically-accept-explicit-mentions-or-add-a-pr-yourself"),action(uiCopy("ui.add-a-pr"),'track-open','','primary')) + slackIntakeWarning() + trackForm() +
    `<div class="metrics">${metrics}</div><section class="panel control-panel">${controls}</section>` +
    (status.githubError || status.modelError ? `<div class="notice">${escape([status.githubError,status.modelError].filter(Boolean).map(message=>uiCopy(message) || message).join(' · '))}</div>`:'') +
    `<section class="panel"><div class="panel-heading"><h2>${filter==='all'?uiCopy("ui.tracked-pull-requests"):filters[filter]}</h2><div class="queue-tools">${tableSorts.queue?.key?action(uiCopy("ui.restore-queue-order"),'table-sort-reset','queue'):''}${toolsMarkup()}<select id="filter" aria-label="${uiCopy("ui.filter-by-status")}">
    ${Object.entries(filters).map(([key,name])=>`<option value="${key}" ${key===filter?'selected':''}>${name}</option>`).join('')}</select></div></div>
    ${rows ? `<div class="table-wrap"><table class="queue-table"><thead><tr>${tableHeader('queue','pr',uiCopy('ui.pull-request'))}${tableHeader('queue','status',uiCopy("ui.status"))}${tableHeader('queue','trigger',uiCopy('queue.currentFocus'))}${tableHeader('queue','updated',uiCopy("ui.last-synced"))}<th scope="col">${uiCopy("ui.actions")}</th></tr></thead><tbody>${rows}</tbody></table></div>` :
    `<p class="empty">${uiCopy("ui.no-prs-match-this-filter")}</p>`}</section>
    <p class="sync-note">${config.scan ? uiCopy("ui.github-sync")+when(status.lastPoll) : uiCopy("ui.intake-paused")}</p>`;
}
function profile() {
  const proposals = state.proposals.map(rule => `<div class="rule"><span class="tag">${escape(rule.category)}</span>
    <div><p data-no-translate>${escape(rule.text)}</p><small>${ruleSource(rule.source)}</small></div>
    <div class="actions">${action(uiCopy("ui.accept"),'accept',rule.id,'primary')}${action(uiCopy("ui.skip"),'reject',rule.id)}</div></div>`).join('');
  const entries = state.profile.map(rule => `<div class="rule"><span class="tag">${escape(rule.category)}</span>
    <div><p data-no-translate>${escape(rule.text)}</p><small>${ruleSource(rule.source)}${rule.edited?uiCopy("ui.edited"):''}</small></div>
    <div class="actions">${action(uiCopy("ui.edit"),'rule',rule.id)}${action(uiCopy("ui.delete"),'delete-rule',rule.id,'ghost danger')}</div></div>`).join('');
  const samples=(state.humanComments || []).map(item=>`<div class="rule">
    <span class="tag">${uiCopy("ui.confirmed-by-you")}</span><div>${ruleSource(item.url)}<small>${when(item.at)}</small></div>
    <div class="actions">${action(uiCopy("ui.remove-confirmation"),'human-comment-remove',item.id,'ghost')}</div></div>`).join('');
  return hero(uiCopy("ui.review-profile"),uiCopy("ui.edit-how-the-reviewer-decides-writes-and-follows-up"),action(uiCopy("ui.add-rule"),'rule','','primary')) +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.suggested-rules")} ${state.proposals.length || ''}</h2>
    <div class="actions">${action(uiCopy("ui.learn-from-history"),'learn-history')}${action(uiCopy("ui.learn-from-feedback"),'learn-feedback')}</div></div>
    ${proposals || `<p class="empty">${uiCopy("ui.no-suggestions-pending")}</p>`}</section>
    <section class="panel"><div class="panel-heading"><div><h2>${uiCopy("ui.your-review-examples")}</h2>
    <p class="description">${uiCopy("ui.learning-from-history-uses-only-comments-you-confirm-as")}</p></div></div>
    <form class="form" data-form="human-comment-confirm">
      <label>${uiCopy("ui.github-comment-link")}<input type="url" name="url" required></label>
      <div class="actions"><button class="button primary" type="submit">${uiCopy("ui.i-wrote-this")}</button></div>
    </form>
    ${samples || `<p class="empty">${uiCopy("ui.no-confirmed-comments-yet")}</p>`}</section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.active-rules")}</h2></div>${entries || `<p class="empty">${uiCopy("ui.no-custom-rules-yet")}</p>`}</section>`;
}
const commitTime=value=>new Intl.DateTimeFormat('en-CA',{
  timeZone:state.quotaTimeZone,year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'shortOffset',
}).format(new Date(value));

function updateMessage(update) {
  if (!update.notice?.commit) return '';
  if (update.notice.status!=='scheduled') return uiCopy('update.'+update.notice.status);
  if (!update.supported) return uiCopy('update.manual');
  if (!update.config.enabled) return uiCopy('update.disabled');
  return update.notice.dueAt>Date.now()?uiCopy('update.countdown'):uiCopy('update.waiting');
}
function syncUpdateDialog() {
  const dialog=document.querySelector('#release-update-dialog');
  const update=state?.releaseUpdate;
  const notice=update?.notice;
  const show=update?.supported && (update.config.enabled || notice.manual) && notice.commit &&
    ['scheduled','staging','ready'].includes(notice.status);
  if (!show) {if (dialog.open) dialog.close();return;}
  if (dialog.dataset.commit!==notice.commit || dialog.dataset.status!==notice.status || !dialog.open) {
    dialog.dataset.commit=notice.commit;
    dialog.dataset.status=notice.status;
    dialog.innerHTML=`<h2 id="release-update-title">${uiCopy('update.title')}</h2>
      <p><code>${escape(notice.commit.slice(0,12))}</code></p><p data-update-countdown></p>
      <div class="actions">${notice.status==='scheduled'?action(uiCopy('update.installNow'),'update-install',notice.commit,'primary'):''}${action(uiCopy('update.cancel'),'update-cancel',notice.commit)}</div>`;
    displayLanguage(dialog);
    if (!dialog.open) dialog.showModal();
  }
  dialog.querySelector('[data-update-countdown]').textContent=translate(updateMessage(update)).replace(
    '{seconds}',String(Math.max(0,Math.ceil((notice.dueAt-Date.now())/1000))));
}
function updateControls() {
  const update=state.releaseUpdate;
  if (!update?.configurable) return '';
  return `<section class="panel"><div class="panel-heading"><h2>${uiCopy('update.settings')}</h2></div>
    ${!update.supported?`<p class="description">${uiCopy('update.manual')}</p>`:''}
    <form class="form" data-form="update-settings">
      ${check('enabled',uiCopy('update.enable'),update.config.enabled)}
      <label>${uiCopy('update.delay')}<input type="number" name="delayMinutes" min="1" max="1440" required value="${escape(update.config.delayMinutes)}"></label>
      <div class="actions"><button class="button">${uiCopy('ui.save-all')}</button></div>
    </form>
    ${update.notice.commit?`<p><code>${escape(update.notice.commit.slice(0,12))}</code> · ${updateMessage(update).replace('{seconds}',String(Math.max(0,Math.ceil((update.notice.dueAt-Date.now())/1000))))}
      ${update.notice.error?escape(text(update.notice.error)):''}</p>
      ${update.supported && ['scheduled','failed','cancelled'].includes(update.notice.status)?action(uiCopy('update.installNow'),'update-install',update.notice.commit,'primary'):''}`:''}</section>`;
}

const selectedEvolutionPlans=new Set();
const evolutionStatus=status=>uiCopy('evolution.status.'+status);
const evolutionCommit=commit=>external('https://github.com/opendataio/reviewer/commit/'+commit,commit.slice(0,8));
const evolutionViews={plans:'evolution.plans',reports:'evolution.reports',
  troubleshooting:'evolution.troubleshooting',feedback:'evolution.feedback'};
const evolutionLinkViews={plan:'plans',run:'reports',feedback:'feedback',incident:'troubleshooting'};
let evolutionView='plans';
const evolutionLink=(kind,id,title)=>`<a data-evolution-view="${evolutionLinkViews[kind]}" href="#evolution-${kind}-${escape(id)}">${title}</a>`;

function showEvolutionView(view) {
  evolutionView=view;
  for (const button of content.querySelectorAll('button[data-evolution-view]')) {
    const selected=button.dataset.evolutionView===view;
    button.classList.toggle('primary',selected);
    button.setAttribute('aria-pressed',String(selected));
  }
  for (const panel of content.querySelectorAll('[data-evolution-panel]')) {
    panel.hidden=panel.dataset.evolutionPanel!==view;
  }
}

function evolutionPanel(view,body) {
  return `<section class="panel evolution-panel" data-evolution-panel="${view}" ${view===evolutionView?'':'hidden'}
    aria-labelledby="evolution-heading-${view}"><div class="panel-heading">
    <h2 id="evolution-heading-${view}">${uiCopy(evolutionViews[view])}</h2></div>${body}</section>`;
}
function evolutionInline(value) {
  const source=String(value ?? '');
  const pattern=/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;
  let html='',offset=0;
  for (const token of source.matchAll(pattern)) {
    const [match,code,bold,italic,label,link]=token;
    html+=escape(source.slice(offset,token.index));
    html+=code?`<code>${escape(code)}</code>`:bold?`<strong>${escape(bold)}</strong>`:
      italic?`<em>${escape(italic)}</em>`:external(link,label);
    offset=token.index+match.length;
  }
  return html+escape(source.slice(offset));
}
function evolutionMarkdown(value) {
  const source=String(value ?? '').trim();
  const sections=source.split(/(```[^\n]*\n[\s\S]*?```)/g);
  return sections.map(section=>{
    if (section.startsWith('```') && section.endsWith('```'))
      return `<pre><code>${escape(section.slice(section.indexOf('\n')+1,-3).trimEnd())}</code></pre>`;
    const html=[];
    let listTag='';
    for (const line of section.split('\n')) {
      const item=/^(?:([-*+])|(\d+)\.)\s+(.+)$/.exec(line.trim());
      const tag=item?(item[1]?'ul':'ol'):'';
      if (listTag!==tag) {
        if (listTag) html.push('</'+listTag+'>');
        if (tag) html.push('<'+tag+'>');
        listTag=tag;
      }
      if (item) html.push('<li>'+evolutionInline(item[3])+'</li>');
      else if (/^#{1,6}\s/.test(line)) html.push('<h4>'+evolutionInline(line.replace(/^#+\s+/,''))+'</h4>');
      else if (line.trim()) html.push('<div>'+evolutionInline(line)+'</div>');
      else html.push('<div class="evolution-break"></div>');
    }
    if (listTag) html.push('</'+listTag+'>');
    return html.join('');
  }).join('');
}
function evolutionCopy(value,block=false) {
  if (!value) return '';
  const tag=block?'div':'span';
  return ['zh','en'].map(lang=>`<${tag} lang="${lang}" data-summary-language="${lang}" data-no-translate
    ${block?'class="evolution-markdown"':''} ${lang===language?'':'hidden'}>${block?evolutionMarkdown(value[lang]):evolutionInline(value[lang])}</${tag}>`).join('');
}
const evolutionStamp=value=>value && Number.isFinite(new Date(value).getTime())
  ? `<time datetime="${escape(new Date(value).toISOString())}" data-no-translate>${escape(commitTime(value))}</time>`:'';
const evolutionCategory=item=>uiCopy('evolution.category.'+(item.category || 'unknown'));
const evolutionPlanStatus=plan=>plan.status==='failed' && plan.failureKind==='environment'
  ? uiCopy('evolution.failure.environment'):evolutionStatus(plan.status);
function evolutionPlanLinks(plans,empty='evolution.noPlan') {
  return plans.length?`<ul class="evolution-points evolution-links">${plans.map(plan=>`<li>
    ${evolutionLink('plan',plan.id,evolutionCopy(plan.title))} · ${evolutionCategory(plan)}
    <span class="chip">${evolutionPlanStatus(plan)}</span>
    ${plan.mainCommit?evolutionCommit(plan.mainCommit):''}
  </li>`).join('')}</ul>`:`<p class="description">${uiCopy(empty)}</p>`;
}
function evolutionError(item) {
  if (!item.error) return '';
  return `<details class="evolution-error"><summary>${uiCopy('evolution.failure.'+(item.failureKind || 'validation'))}</summary>
    <pre data-no-translate>${escape(text(item.error))}</pre></details>`;
}
function evolutionSources(sources) {
  return sources.map(source=>{
    if (/^[a-f0-9-]{36}$/.test(source))
      return evolutionLink('feedback',source,uiCopy('evolution.feedback')+' #'+source.slice(0,8));
    if (/^issue:\d+$/.test(source))
      return external('https://github.com/opendataio/reviewer/issues/'+source.slice(6),'GitHub #'+source.slice(6));
    if (/^incident:[a-f0-9]{24}$/.test(source))
      return evolutionLink('incident',source.slice(9),uiCopy('evolution.diagnosisKind')+' #'+source.slice(9,17));
    if (source==='usage') return uiCopy('evolution.usageSource');
    return `<code data-no-translate>${escape(source)}</code>`;
  }).join(' · ');
}
function evolutionPlan(item) {
  return `<li id="evolution-plan-${escape(item.id)}" class="evolution-plan">
    <div class="actions"><strong>${evolutionCopy(item.title)}</strong><span class="chip">${evolutionCategory(item)}</span>
      <span class="chip ${['merged','published'].includes(item.status)?'approved':item.status==='failed'?'running':'checking'}">${evolutionPlanStatus(item)}</span>
      ${item.mainCommit?evolutionCommit(item.mainCommit):item.head && item.status==='published'?evolutionCommit(item.head):''}
      ${item.checkedMain?evolutionCommit(item.checkedMain):''}
      ${item.url?external(item.url,'PR #'+item.pull):''}</div>
    <div class="description evolution-times">
      <span>${uiCopy('evolution.created')} ${evolutionStamp(item.at || item.updated)}</span>
      ${item.updated && item.updated!==item.at?`<span>${uiCopy('evolution.updated')} ${evolutionStamp(item.updated)}</span>`:''}
      ${item.landedAt?`<span>${uiCopy('evolution.landed')} ${evolutionStamp(item.landedAt)}</span>`:''}
    </div>
    <ul class="evolution-points">
      <li>${evolutionCopy(item.change,true)}</li>
      <li><strong>${uiCopy('evolution.verification')}</strong>${evolutionCopy(item.verification,true)}</li>
      ${item.sources?.length?`<li><strong>${uiCopy('evolution.evidence')}</strong> · ${evolutionSources(item.sources)}</li>`:''}
    </ul>
    ${evolutionError(item)}
    ${item.landedVia==='main' && item.pull?`<p class="description">${uiCopy('evolution.landedOutsidePR')}</p>`:''}
    ${item.nextRetryAt?`<p>${uiCopy('evolution.nextRetry')} ${evolutionStamp(item.nextRetryAt)}</p>`:''}
    ${item.canRetry?action(uiCopy('evolution.retryNow'),'evolution-retry',item.id,'ghost'):''}
    ${item.runId?evolutionLink('run',item.runId,uiCopy('evolution.runKind')):''}
    ${item.followup?`<div class="evolution-markdown" data-no-translate>${evolutionMarkdown(text(item.followup))}</div>`:''}
    ${item.validation?`<p><code>${escape(item.validation)}</code></p>`:''}
    ${item.ci?`<p>CI · ${item.ci.pass} ${uiCopy('evolution.checkPass')} · ${item.ci.fail} ${uiCopy('evolution.checkFail')} · ${item.ci.pending} ${uiCopy('evolution.checkPending')}</p>`:''}
    ${item.checked?`<p>${uiCopy('evolution.lastChecked')} · ${evolutionStamp(item.checked)}</p>`:''}
    ${item.history?.length?`<details><summary>${uiCopy('evolution.stageHistory')}</summary><ol class="evolution-points">
      ${item.history.map(stage=>`<li>${evolutionStatus(stage.status)} · ${evolutionStamp(stage.at)}</li>`).join('')}
    </ol></details>`:''}
  </li>`;
}
function evolutionFeedbackStatus(item) {
  if (item.receipt) return 'published';
  const states=(item.plans || []).map(plan=>plan.status);
  if (states.includes('needsDecision')) return 'decision';
  if (states.some(status=>['review','conflict','existingPR'].includes(status))) return 'pr';
  if (states.length && states.every(status=>['published','merged','alreadyOnMain'].includes(status)))
    return states.some(status=>['merged','alreadyOnMain'].includes(status))?'merged':'published';
  if (states.length) return 'planned';
  return item.assessment?'assessed':'received';
}

function evolutionPage() {
  const {schedule,plans=[],feedback=[]}=state.evolutionWork || {};
  const deciding=plans.filter(item=>item.status==='needsDecision');
  const reports=(state.evolution || []).map(item=>{
    const generated=plans.filter(plan=>plan.runId===item.id);
    return `<li id="evolution-run-${escape(item.id)}">${evolutionStamp(item.at)}<div>
    <div class="actions"><strong>${item.title?evolutionCopy(item.title):uiCopy('evolution.runKind')}</strong>
      <span class="chip">${evolutionStatus(item.status)}</span></div>
    ${item.checks?.length?`<ol class="evolution-checks">${item.checks.map(check=>{
      const related=generated.filter(plan=>check.id && plan.checkIds?.includes(check.id));
      return `<li><div class="actions"><strong>${evolutionCopy(check.name)}</strong>
        <span class="chip ${check.outcome==='passed'?'approved':check.outcome==='finding'?'running':'checking'}">${uiCopy('evolution.result.'+(check.outcome || 'legacy'))}</span></div>
        ${evolutionCopy(check.result,true)}
        ${check.sources?.length?`<div class="description">${evolutionSources(check.sources)}</div>`:''}
        ${check.id?evolutionPlanLinks(related):''}
      </li>`;
    }).join('')}</ol>`:''}
    ${item.points?.length?`<ul class="evolution-points">${item.points.map(point=>`<li>${evolutionCopy(point,true)}</li>`).join('')}</ul>`:
      item.report?`<div class="evolution-markdown" data-no-translate>${evolutionMarkdown(item.report)}</div>`:''}
    ${evolutionError(item)}
    ${item.issueTrackingFailed?`<p class="notice">${uiCopy('evolution.issueTrackingUnavailable')}</p>`:''}
    ${generated.length || item.status==='reviewed'?`<h4>${uiCopy('evolution.generatedPlans')}</h4>${evolutionPlanLinks(generated)}`:''}
    ${item.evidence?`<details><summary>${uiCopy('evolution.evidence')}</summary><ul class="evolution-points">
      <li>${uiCopy('evolution.usageSource')} · ${escape(Object.values(item.evidence.usage || {}).join(' / '))}</li>
      ${(item.evidence.issues || []).map(issue=>`<li>${external('https://github.com/opendataio/reviewer/issues/'+issue.number,'#'+issue.number+' '+issue.title)}</li>`).join('')}
      ${(item.evidence.comparisons || []).map(entry=>`<li data-no-translate>${escape(entry.name)} · ${escape(entry.description)}</li>`).join('')}
      ${(item.evidence.recentProductFeedback || []).filter(id=>/^[a-f0-9-]{36}$/.test(id)).map(id=>
        `<li>${evolutionLink('feedback',id,uiCopy('evolution.feedback')+' #'+id.slice(0,8))}</li>`).join('')}</ul></details>`:''}
    ${item.url?external(item.url,'PR #'+item.pull):''}
    ${action(uiCopy('ui.remove'),'evolution-clear',item.id,'ghost')}
    </div></li>`;
  });
  const diagnostics=new Map((state.evolutionWork?.diagnostics || []).map(item=>[item.id,item]));
  const incidents=(state.troubleshooting || []).map(item=>{
    const history=diagnostics.get(item.id);
    const linked=plans.filter(plan=>plan.sources?.includes('incident:'+item.id));
    const assessed=(state.evolution || []).find(run=>run.status==='reviewed' &&
      run.evidence?.incidents?.some(incident=>incident.id===item.id));
    const suggestsCode=item.models?.some(model=>model.disposition==='code');
    return `<li id="evolution-incident-${escape(item.id)}">${evolutionStamp(item.at)}<div>
      <div class="actions"><strong>${uiCopy('evolution.diagnosisKind')}</strong>
        <code>${escape(item.path)}</code>
        <span class="chip ${item.outcome==='recovered'?'approved':'checking'}">${uiCopy('evolution.outcome.'+item.outcome)}</span></div>
      <p class="description">${uiCopy('evolution.incidentDetected')} ${evolutionStamp(history?.firstAt || item.sourceAt)}
        ${history?.count>1?` · ×${escape(history.count)} · ${uiCopy('evolution.lastSeen')} ${evolutionStamp(history.lastAt)}`:''}</p>
      <div class="evolution-markdown" data-no-translate>${evolutionMarkdown(item.error)}</div>
      <p><strong>${uiCopy('evolution.recovery')}</strong> · ${uiCopy('evolution.recovery.'+(item.recovery || 'legacy'))}</p>
      ${item.recoveryError?evolutionError({error:item.recoveryError}):''}
      <ul class="evolution-points">${(item.models || []).map(attempt=>`<li><code>${escape(attempt.provider)}</code>
        ${attempt.error?uiCopy('evolution.modelUnavailable'):attempt.finding?
          ` <span class="chip">${uiCopy('evolution.disposition.'+attempt.disposition)}</span>
          <div><strong>${uiCopy('evolution.finding')}</strong>${evolutionCopy(attempt.finding,true)}</div>
          <div><strong>${uiCopy('evolution.nextStep')}</strong>${evolutionCopy(attempt.nextStep,true)}</div>`:
          attempt.points?.length?`<ul class="evolution-points">${attempt.points.map(point=>`<li>${evolutionCopy(point,true)}</li>`).join('')}</ul>`:
          `<div class="evolution-markdown" data-no-translate>${evolutionMarkdown(attempt.note)}</div>`}</li>`).join('')}</ul>
      <h4>${uiCopy('evolution.generatedPlans')}</h4>
      ${evolutionPlanLinks(linked,assessed?'evolution.noPlan':suggestsCode?'evolution.codeAssessmentPending':
        item.recovery?'evolution.noCodeProposed':'evolution.legacyIncident')}
      ${assessed?evolutionLink('run',assessed.id,uiCopy('evolution.runKind')):''}
      ${action(uiCopy('ui.remove'),'troubleshooting-clear',item.id,'ghost')}
    </div></li>`;
  });
  const timeline=rows=>`<ol class="timeline">${rows.join('') || `<li>${uiCopy('evolution.empty')}</li>`}</ol>`;
  const feedbackRows=feedback.map(item=>`<li id="evolution-feedback-${escape(item.id)}"><time>${when(item.at)}</time><div>
    <code>#${escape(item.id.slice(0,8))}</code> · <strong>${uiCopy('evolution.feedbackState.'+evolutionFeedbackStatus(item))}</strong>
    <div class="evolution-markdown" data-no-translate>${evolutionMarkdown(item.note)}</div>
    ${item.receipt?evolutionCommit(item.receipt.commit):''}
    ${item.assessment?.result?evolutionCopy(item.assessment.result,true):''}
    ${item.assessment?.runId?evolutionLink('run',item.assessment.runId,uiCopy('evolution.runKind')):''}
    ${item.plans?.length?`<ul class="evolution-points">${item.plans.map(plan=>`<li>
      ${evolutionLink('plan',plan.id,evolutionCopy(plan.title))} · ${evolutionPlanStatus(plan)}
      ${plan.head?evolutionCommit(plan.head):''} ${plan.url?external(plan.url,'PR #'+plan.pull):''}
    </li>`).join('')}</ul>`:''}
    </div></li>`).join('');
  const next=!schedule?.enabled?uiCopy('evolution.scheduleOff'):schedule.paused?uiCopy('evolution.schedulePaused'):
    schedule.nextAt && schedule.nextAt>Date.now()?escape(commitTime(schedule.nextAt)):uiCopy('evolution.scheduleDue');
  return hero(uiCopy('evolution.title'),uiCopy('evolution.subtitle'),action(uiCopy('evolution.run'),'evolution-run','','primary'))+
    `<section class="panel evolution-schedule"><strong>${uiCopy('evolution.nextAt')}</strong><p>${next}</p></section>
    <div class="actions evolution-views" role="group" aria-label="${uiCopy('evolution.title')}">
      ${Object.entries(evolutionViews).map(([view,label])=>`<button type="button"
        class="button ${view===evolutionView?'primary':''}" data-evolution-view="${view}"
        aria-pressed="${view===evolutionView}">${uiCopy(label)}</button>`).join('')}
    </div>`+evolutionPanel('plans',`${deciding.length?`<form class="form" data-form="evolution-decide">
        <fieldset><legend>${uiCopy('evolution.decisions')}</legend>
        ${deciding.map(item=>`<label class="check"><input type="checkbox" name="plan" value="${escape(item.id)}"
          ${selectedEvolutionPlans.has(item.id)?'checked':''}> ${evolutionCopy(item.title)}</label>`).join('')}</fieldset>
        <div class="actions"><button class="button primary" value="approve">${uiCopy('evolution.approve')}</button>
          <button class="button ghost" value="reject">${uiCopy('evolution.reject')}</button></div></form>`:''}
      <ol class="evolution-plans">${plans.map(evolutionPlan).join('') || `<li>${uiCopy('evolution.empty')}</li>`}</ol>`)+
    evolutionPanel('reports',timeline(reports))+evolutionPanel('troubleshooting',`<p class="description">${uiCopy('evolution.diagnosisInterval')}</p>`+timeline(incidents))+
    evolutionPanel('feedback',`<form class="form" data-form="evolution-feedback">
      <label>${uiCopy('evolution.feedbackLabel')}<textarea name="note" maxlength="1000" required></textarea></label>
      <div class="actions"><button class="button">${uiCopy('evolution.submit')}</button></div>
    </form><ol class="timeline">${feedbackRows || `<li>${uiCopy('evolution.noFeedback')}</li>`}</ol>`);
}

function updatesPage() {
  const {version,updateLog}=state;
  const repository=updateLog?.repository;
  const commitLink=commit=>{
    const label='<code title="'+escape(commit)+'">'+escape(commit.slice(0,12))+'</code>';
    const url=repository && github('https://github.com/'+repository+'/commit/'+commit);
    return url?`<a href="${url}" target="_blank" rel="noreferrer">${label} ↗</a>`:label;
  };
  const rows=(updateLog?.history || []).map(entry=>`<li>
    <time datetime="${escape(entry.committedAt)}" data-no-translate>${escape(commitTime(entry.committedAt))}</time>
    <div><strong data-no-translate>${escape(entry.subject)}</strong>
    <div class="description">${commitLink(entry.commit)}${entry.committer
      ? ` ${uiCopy("ui.committer")} <span data-committer data-no-translate>${escape(entry.committer)}</span>` : ''}</div></div>
  </li>`).join('');
  const update=state.releaseUpdate;
  const upstream=update?.upstream;
  const busy=['staging','ready','installing'].includes(update?.notice?.status);
  const historyJob=state.periodicJobs?.local.find(job=>job.id==='releaseHistory');
  const remote=(upstream?.rows || []).map((entry,index)=>{
    const current=entry.commit===version?.commit;
    return `<li ${current?'class="running-release" aria-current="true"':''}>
      <time datetime="${escape(entry.committedAt)}" data-no-translate>${escape(commitTime(entry.committedAt))}</time>
      <div><strong data-no-translate>${escape(entry.subject)}</strong>
        ${current?` <span class="chip approved">${uiCopy('ui.running-version')}</span>`:''}
        ${index===0?` <span class="chip checking">${uiCopy('update.latestMain')}</span>`:''}
        <div class="description">${commitLink(entry.commit)} · <span data-no-translate>${escape(entry.committer)}</span></div>
        ${update.supported && !current && !busy?action(uiCopy('update.deployVersion'),'update-deploy',entry.commit):''}
      </div></li>`;
  }).join('');
  return hero(uiCopy("ui.update-log"),uiCopy('update.logDescription'))+updateControls()+
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.running-version")}</h2>
    ${version?'<div>'+commitLink(version.commit)+' · <time data-no-translate>'+escape(commitTime(version.committedAt))+'</time></div>':''}</div>
    ${version?'':`<p class="empty">${uiCopy("ui.deployment-version-unverified")}</p>`}</section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy('update.mainCommits')}</h2>
      ${action(uiCopy('update.refreshHistory'),'update-history-refresh','','ghost')}</div>
      <p class="description">${upstream?.lastAt?uiCopy('update.lastCheck')+' '+escape(when(upstream.lastAt))+' · ':''}
      ${historyJob?.nextAt?uiCopy('update.nextCheck')+' '+escape(when(historyJob.nextAt)):''}</p>
      ${upstream?.status==='failed'?`<p class="notice">${uiCopy('updateHistoryUnavailable')}</p>`:''}
      ${ remote?`<ol class="timeline update-log">${remote}</ol>`:`<p class="empty">${uiCopy('update.noUpstream')}</p>`}</section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.recent-commits")}</h2></div>
    ${rows?`<ol class="timeline update-log">${rows}</ol>`:`<p class="empty">${uiCopy("ui.no-commit-history-for-this-deployment")}</p>`}</section>`;
}
const selectedInstances=new Set();
const deploymentOptions=['local','worker','admin'];
const deploymentChanges=new Set(['preparing','draining','switching']);
function deploymentProfilePanel() {
  const profile=state.deploymentProfile;
  if (!profile?.supported) return '';
  const {notice={},current}=profile;
  const changing=deploymentChanges.has(notice.status);
  const message=notice.error || (notice.status && 'deploymentSwitch.'+notice.status);
  return `<section class="panel"><div class="panel-heading"><h2>${uiCopy('deploymentSwitch.title')}</h2></div>
    <div class="deployment-profile-controls">
      <p class="description">${uiCopy('deploymentSwitch.help')}</p>
      <div class="actions">${deploymentOptions.map(option=>`<button class="button ${current===option?'primary':''}"
        data-action="deployment-profile-select" data-id="${option}" ${changing || current===option?'disabled':''}
        aria-pressed="${current===option}">${uiCopy('deploymentSwitch.'+option)}</button>`).join('')}</div>
      ${message?`<p class="notice" role="status">${uiCopy(message)}</p>`:''}
    </div></section>`;
}
async function selectDeployment(selection,mongoURI) {
  const result=await request('deployment-profile-select',{selection,...(mongoURI?{mongoURI}:{})});
  state.deploymentProfile.notice={selection,status:result.status};
  render();
  void refresh(true).catch(()=>{});
}
function deploymentsPage() {
  const info=state.deployments;
  const heading=hero(uiCopy("ui.deployments"),uiCopy("ui.reviewer-services-sharing-this-mongodb-database-report-every-5"))+deploymentProfilePanel();
  if (!info?.available) {
    const message=info?.reason==='sqlite'?uiCopy("ui.this-service-uses-local-sqlite-a-shared-instance-list"):uiCopy("ui.the-deployment-registry-is-currently-unavailable");
    return heading+`<section class="panel"><p class="empty">${message}</p></section>`;
  }
  const heartbeatTime=value=>value && Number.isFinite(Date.parse(value))?
    `<time datetime="${escape(value)}" data-no-translate>${escape(commitTime(value))}</time>`:'—';
  const platform={darwin:'macOS',linux:'Linux',win32:'Windows'};
  const offline=info.instances.filter(row=>!row.online);
  const allowed=new Set(offline.map(row=>row.id));
  for (const id of selectedInstances) if (!allowed.has(id)) selectedInstances.delete(id);
  const rows=items=>items.map(row=>{
    const current=row.id===info.currentId;
    const isAdmin=row.mode==='admin';
    return `<tr data-instance-id="${escape(row.id)}">
      <td>${!row.online?`<label class="check"><input type="checkbox" data-instance-select="${escape(row.id)}" ${selectedInstances.has(row.id)?'checked':''} aria-label="${escape(translate(uiCopy("ui.select-instance"))+' '+row.machine+' PID '+row.pid)}"></label>`:''}<strong data-no-translate>${escape(row.machine)}</strong>${current?` <span class="chip watching">${uiCopy("ui.current-instance")}</span>`:''}
        <div class="pr-meta">${escape(platform[row.platform] || row.platform)} · PID ${escape(row.pid)} · ${escape(row.port)}</div></td>
      <td><span class="chip ${isAdmin?'queued':'watching'}">${isAdmin?uiCopy("ui.administrator"):uiCopy("ui.worker")}</span></td>
      <td><span class="chip ${row.online?'watching':'paused'}">${row.online?uiCopy("ui.online"):uiCopy("ui.offline")}</span></td>
      <td><span class="instance-label" aria-hidden="true">${uiCopy("ui.last-heartbeat")}</span>${heartbeatTime(row.lastHeartbeat)}</td>
      <td><span class="instance-label" aria-hidden="true">${uiCopy("ui.started")}</span>${heartbeatTime(row.startedAt)}</td>
      <td>${row.version?.commit?`<code title="${escape(row.version.commit)}">${escape(row.version.commit.slice(0,12))}</code>`:'—'}</td>
    </tr>`;
  }).join('');
  const counts=[
    [uiCopy("ui.registered-machines"),info.machineCount],[uiCopy("ui.online-machines"),info.onlineMachineCount],
    [uiCopy("ui.online-instances"),info.onlineInstanceCount],[uiCopy("ui.registered-instances"),info.instances.length],
  ];
  return heading+`<div class="metrics">${counts.map(([label,value])=>`<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join('')}</div>
    <div class="instance-columns">${[true,false].map(online=>{
      const items=info.instances.filter(row=>row.online===online);
      return `<section class="panel" data-instance-group="${online?'online':'offline'}"><div class="panel-heading"><h2>${online?uiCopy("ui.online-instances"):uiCopy("ui.offline-instances")} · ${items.length}</h2></div>
        ${online?'':`<p class="description">${uiCopy("ui.offline-records-are-retained-for-2-days-cleanup-removes")}</p>
          <div class="actions">${action(uiCopy("ui.select-all-offline"),'instances-select-all')}${action(uiCopy("ui.clear-selection"),'instances-select-none')}
          <button class="button" data-action="instances-cleanup" ${selectedInstances.size?'':'disabled'}>${translate(uiCopy("ui.clean-selected"))} (${selectedInstances.size})</button></div>`}
        ${items.length?`<div class="table-wrap"><table class="instance-table"><thead><tr>
          <th scope="col">${uiCopy("ui.machine")}</th><th scope="col">${uiCopy("ui.role")}</th><th scope="col">${uiCopy("ui.status")}</th>
          <th scope="col">${uiCopy("ui.last-heartbeat")}</th><th scope="col">${uiCopy("ui.started")}</th><th scope="col">${uiCopy("ui.version")}</th>
        </tr></thead><tbody>${rows(items)}</tbody></table></div>`:`<p class="empty">${online?uiCopy("ui.no-instances-are-currently-online"):uiCopy("ui.no-offline-instances-in-the-past-2-days")}</p>`}
      </section>`;
    }).join('')}</div>`;

}
let chatMessages=[],chatDraft='',chatContext=true,chatRequestId,chatLoading=false,chatSending=false,chatDirectory='',chatTimeout=60,chatModel,chatEffort,chatProvider='';
const chatStatus={pending:uiCopy("ui.waiting-for-worker"),running:uiCopy("ui.ai-is-executing"),done:uiCopy("ui.execution-finished"),failed:uiCopy("ui.execution-failed"),interrupted:uiCopy("ui.interrupted"),cancelled:uiCopy("ui.cancelled")};
function chatModelSelection() {
  const provider=chatProvider || state.configuredTaskAgent || 'codex';
  const agent=state.taskAgents?.find(item=>item.id===provider);
  const model=chatModel ?? agent?.defaults?.model ?? '';
  const choice=agent?.models?.find(item=>item.id===model);
  const efforts=choice?.efforts || [];
  const savedEffort=model===agent?.defaults?.model?agent.defaults.effort:'';
  const requested=chatEffort ?? savedEffort;
  const effort=efforts.includes(requested) || (!choice && requested===savedEffort)?requested:'';
  return {provider,agent,model,effort,efforts};
}

function chatModelFields({agent,model,effort,efforts}) {
  if (!agent?.modelOptions) {
    return agent?`<p class="description">${uiCopy('taskOptionsUpdateWorker')}</p>`:'';
  }
  if (!agent.acceptsModel) return '';
  const models=agent.models || [];
  return `<label>${uiCopy('ui.task-model')}${models.length?`<select name="model">
    <option value="">${uiCopy('settings.model.providerDefault')}</option>
    ${model && !models.some(item=>item.id===model)?`<option value="${escape(model)}" selected>${escape(model)}</option>`:''}
    ${models.filter(item=>item.id!=='default').map(item=>`<option value="${escape(item.id)}" ${item.id===model?'selected':''}>${escape(item.name || item.id)}</option>`).join('')}
    </select>`:`<input name="model" maxlength="120" value="${escape(model)}" placeholder="${uiCopy('settings.model.providerDefault')}">`}</label>
    ${efforts.length?`<label>${uiCopy('ui.reasoning-effort')}<select name="effort">
    <option value="">${uiCopy('settings.model.providerDefault')}</option>
    ${effortOptions({efforts},effort)}</select></label>`:''}`;
}

function codexChatPage() {
  const selection=chatModelSelection();
  const configured=state.taskAgents?.find(agent=>agent.id===(state.configuredTaskAgent || 'codex'));
  return hero(uiCopy("ui.ai-tasks"),uiCopy("ui.send-tasks-through-mongodb-to-an-ai-agent-on"))+
    `<section class="panel"><form class="form codex-chat-form" data-form="codex-chat">
      <label>${uiCopy("ui.ai-agent")}<select name="provider">
      <option value="">${uiCopy('taskOptions.followSettings')}${configured?' · '+escape(configured.label):''}</option>
      ${(state.taskAgents || []).map(agent=>`<option value="${escape(agent.id)}" ${chatProvider===agent.id?'selected':''} ${!agent.available?'disabled':''}>${escape(agent.label)}${agent.available?'':uiCopy("ui.not-installed-or-configured-on-worker")}</option>`).join('')}</select></label>
      ${chatModelFields(selection)}
      ${state.config.provider==='doubao' && !chatProvider?`<p class="description">${uiCopy('taskOptions.arkUsesCLI')}</p>`:''}
      <p class="description">${uiCopy("ui.available-means-the-worker-found-the-executable-sign-in")}</p>
      <label>${uiCopy("ui.task-instruction")}<textarea name="message" maxlength="16000" rows="5" required placeholder="${uiCopy("ui.describe-the-task-to-execute-on-the-worker")}">${escape(chatDraft)}</textarea></label>
      <label>${uiCopy("ui.worker-directory-optional")}<input name="directory" value="${escape(chatDirectory)}" maxlength="2000" placeholder="${uiCopy("ui.leave-empty-for-a-separate-task-workspace")}"></label>

      <label>${uiCopy("ui.timeout-minutes")}<input name="timeoutMinutes" type="number" min="1" max="1440" value="${chatTimeout}" required></label>
      <label class="checkbox-label"><input type="checkbox" name="context" ${chatContext?'checked':''}> ${uiCopy("ui.include-recent-conversation")}</label>
      <p class="description">${uiCopy("ui.the-selected-ai-agent-executes-with-the-worker-user")}</p>
      ${state.aiTasksSupported===false?`<p class="notice">${uiCopy("ui.the-worker-version-does-not-support-ai-tasks-update")}</p>`:!state.workerOnline?`<p class="notice">${uiCopy("ui.the-worker-is-offline-sent-messages-will-be-queued")}</p>`:''}
      <div class="actions"><button type="submit" class="button primary" ${chatSending || state.aiTasksSupported===false || !selection.agent?.available?'disabled':''}>${uiCopy("ui.send-to-worker")}</button>${action(uiCopy("ui.refresh-chat"),'codex-chat-refresh','','ghost')}</div>
      <p role="status" data-chat-notice></p>
    </form></section><section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.latest-20-tasks")}</h2></div><div data-chat-history aria-live="polite">${chatHistoryMarkup()}</div></section>`;
}
function chatHistoryMarkup() {
  return chatMessages.length?chatMessages.map(row=>`<article class="codex-chat-message" data-chat-id="${escape(row.id)}">
    <header><time>${when(row.at)}</time> <span class="chip">${escape(row.agent || row.progress?.agent || row.provider || 'Codex')}</span> <span class="chip ${row.status==='failed' || row.status==='interrupted'?'error':row.status==='done'?'approved':'checking'}">${chatStatus[row.status] || uiCopy("ui.waiting-for-worker")}</span></header>
    ${row.model && row.model!=='default'?`<p class="description" data-no-translate>${escape(row.model)}${row.effort?' · '+escape(row.effort):''}</p>`:''}
    <h3>${uiCopy("ui.you")}</h3><pre data-no-translate>${escape(row.text)}</pre>
    ${row.reply?`<h3>${escape(row.agent || row.progress?.agent || ({codex:'Codex',claude:'Claude Code',doubao:'Doubao CLI',workbuddy:'WorkBuddy Code'}[row.provider || 'codex']) || row.provider)}</h3><pre data-no-translate>${escape(row.reply)}</pre>`:''}
    ${row.workspace || row.progress?.workspace?`<p class="description">${uiCopy("ui.worker-directory")} <code>${escape(row.workspace || row.progress.workspace)}</code></p>`:''}
    ${(row.commands || row.progress?.commands)?.length?`<details><summary>${uiCopy("ui.executed-commands")}</summary>${(row.commands || row.progress.commands).map(command=>`<pre data-no-translate>${escape(command.command)} · ${escape(command.status)}${command.exitCode!==null?' · exit '+escape(command.exitCode):''}</pre>`).join('')}</details>`:''}
    ${row.outputTail || row.progress?.outputTail?`<details><summary>${uiCopy("ui.execution-output")}</summary><pre data-no-translate>${escape(row.outputTail || row.progress.outputTail)}</pre></details>`:''}
    ${row.exitCode!==undefined && row.exitCode!==null?`<p class="description">${uiCopy('ui.exit-code')} · ${escape(row.exitCode)}</p>`:''}
    ${['pending','running'].includes(row.status)?action(row.cancelRequested?uiCopy("ui.cancellation-requested"):uiCopy("ui.cancel-task"),'codex-task-cancel',row.id,'ghost danger'):''}
    ${row.error?`<p class="notice">${escape(row.error===uiCopy("ui.this-action-is-unavailable-in-administrator-mode")?uiCopy("ui.the-old-worker-did-not-recognize-the-ai-task"):row.error)}</p>`:''}
    </article>`).join(''):`<p class="empty">${uiCopy("ui.no-tasks-yet-send-your-first-instruction")}</p>`;
}
async function loadCodexChat() {
  if (chatLoading) return;
  chatLoading=true;
  try {
    const result=await request('ai-task-history',{});
    const changed=JSON.stringify(chatMessages)!==JSON.stringify(result.messages);
    chatMessages=result.messages;
    const history=content.querySelector('[data-chat-history]');
    if (active==='codexChat' && history && changed) {history.innerHTML=chatHistoryMarkup();displayLanguage(history);}
  } catch(error) {
    const notice=content.querySelector('[data-chat-notice]');
    if (notice) notice.textContent=error.message;
  } finally {chatLoading=false;}
}
setInterval(()=>{if (active==='codexChat') void loadCodexChat();},2000);
let storageData,storageSource='records',storageBucket='',storageOffset=0,storageLoading=false;
const selectedStorage=new Set();
const mb=bytes=>(Number(bytes || 0)/1000000).toFixed(2)+' MB';
function storagePage() {
  return hero(uiCopy("ui.data-management"),uiCopy("ui.monitor-the-whole-cluster-against-a-500-mb-budget"))+
    `<section class="panel storage-manager"><div data-storage-usage></div>
    <p class="description">${uiCopy("ui.records-have-entry-size-and-ttl-limits-running-tasks")}</p>
    <div class="actions">${action(uiCopy("ui.refresh-usage"),'storage-refresh')}${action(uiCopy("ui.apply-retention-cleanup"),'storage-sweep')}</div>
    <label>${uiCopy("ui.data-type")}<select data-storage-source></select></label>
    <form class="form" data-form="retention" hidden><label>${uiCopy("ui.maximum-entries")}<input name="maxEntries" type="number" min="1" max="10000" required></label>
      <label>${uiCopy("ui.ttl-days-0-uses-the-entry-limit")}<input name="ttlDays" type="number" min="0" max="365" required></label><button type="submit" class="button">${uiCopy("ui.save-retention-policy")}</button></form>
    <div class="actions">${action(uiCopy("ui.select-this-page"),'storage-select-page')}${action(uiCopy("ui.clear-selection"),'storage-select-none')}${action(uiCopy("ui.delete-selected-records"),'storage-delete-selected','','danger')}</div>
    <p class="description">${uiCopy("ui.deleting-records-does-not-stop-services-or-delete-worker")}</p>
    <div class="table-wrap"><table><thead><tr><th>${uiCopy("ui.select")}</th><th>${uiCopy("ui.record")}</th><th>${uiCopy("ui.size")}</th><th>${uiCopy("ui.last-stored")}</th></tr></thead><tbody data-storage-rows></tbody></table></div>
    <div class="actions">${action(uiCopy("ui.previous-page"),'storage-prev')}${action(uiCopy("ui.next-page"),'storage-next')}</div>
    <p role="status" data-storage-notice></p></section>`;
}
async function loadStorage() {
  if(storageLoading || active!=='storage') return;
  storageLoading=true;
  try {
    const summary=await request('storage-summary',{force:true});
    if(active!=='storage') return;
    const section=content.querySelector('.storage-manager'),usage=summary.usage;
    const usageNode=section.querySelector('[data-storage-usage]');
    usageNode.innerHTML=usage.available?`<h2>${mb(usage.usedBytes)} / ${mb(usage.budgetBytes)}</h2><progress max="1" value="${Math.min(1,usage.ratio)}"></progress>
      <p>${usage.scope==='cluster'?uiCopy("ui.entire-mongodb-cluster"):uiCopy("ui.current-database-only")} ${uiCopy("ui.remaining-budget")} ${mb(usage.remainingBytes)} · ${when(usage.checkedAt)}</p>
      ${usage.scope!=='cluster'?`<p class="notice">${uiCopy("ui.this-account-cannot-read-usage-for-the-entire-cluster")}</p>`:''}
      ${usage.ratio>=.8?`<p class="notice">${uiCopy("ui.storage-is-nearing-its-limit-clear-history-or-caches")}</p>`:''}`:
      `<p class="notice">${escape(usage.error || uiCopy("ui.storage-statistics-are-unavailable"))}</p>`;
    const groups=summary.records.buckets;
    if(!groups.some(group=>group.bucket===storageBucket)) storageBucket=groups[0]?.bucket || '';
    const select=section.querySelector('[data-storage-source]');
    select.innerHTML=groups.map(group=>`<option value="${escape('records:'+group.bucket)}" ${storageSource==='records' && storageBucket===group.bucket?'selected':''}>${escape(group.bucket)} · ${group.count} / ${group.policy.maxEntries} · ${mb(group.bytes)}</option>`).join('')+
      summary.collections.map(group=>`<option value="${escape(group.collection)}" ${storageSource===group.collection?'selected':''}>${escape(group.collection)} · ${group.count} / ${group.maxEntries}</option>`).join('');
    const source=storageSource,bucket=storageBucket,offset=storageOffset;
    const page=await request('storage-list',{collection:source,bucket,offset});
    if(source!==storageSource || bucket!==storageBucket || offset!==storageOffset) {storageLoading=false;void loadStorage();return;}
    if(!section.isConnected) return;
    storageData=page;
    const policy=source==='records'?groups.find(group=>group.bucket===bucket)?.policy:
      summary.collections.find(group=>group.collection===source)?.policy;
    const form=section.querySelector('[data-form=retention]');form.hidden=!policy;
    form.elements.maxEntries.max=source==='records'?10000:source==='ai_tasks'?20:100;
    if(policy) {form.elements.maxEntries.value=policy.maxEntries;form.elements.ttlDays.value=policy.ttlDays;form.elements.ttlDays.disabled=policy.manualExpiry;}
    section.querySelector('[data-storage-rows]').innerHTML=page.rows.map(row=>`<tr><td><input type="checkbox" data-storage-id="${escape(row.id)}" aria-label="${escape(row.id)}" ${selectedStorage.has(row.id)?'checked':''}></td>
      <td><code>${escape(row.id)}</code><div data-no-translate>${escape(row.label)}</div>${row.status?`<small>${escape(row.status)}</small>`:''}${row.pinned?`<small>${uiCopy("ui.protected-from-automatic-cleanup")}</small>`:''}</td><td>${mb(row.bytes)}</td><td>${when(row.at)}</td></tr>`).join('');
    section.querySelector('[data-action=storage-prev]').disabled=storageOffset===0;
    section.querySelector('[data-action=storage-next]').disabled=page.next===null;
    displayLanguage(section);
  } catch(error) {const notice=content.querySelector('[data-storage-notice]');if(notice) notice.textContent=error.message;}
  finally {storageLoading=false;}
}
function intervalText(ms) {
  if (!Number.isFinite(ms) || ms<=0) return '—';
  const unit=ms%3600000===0?'hour':ms%60000===0?'minute':'second';
  const divisor={hour:3600000,minute:60000,second:1000}[unit];
  return new Intl.NumberFormat(language,{style:'unit',unit,unitDisplay:'short',maximumFractionDigits:3}).format(ms/divisor);
}
function editPeriodicJob(key) {
  const [role,id]=key.split(':');
  const group=state.mode==='admin' && role==='reviewer'?'worker':'local';
  const job=state.periodicJobs?.[group]?.find(item=>item.id===id);
  if (!job?.minInterval) return;
  openDrawer(uiCopy('jobs.editInterval'),uiCopy('jobs.name.'+id),`<form class="form" data-form="periodic-interval-save"
    data-role="${escape(role)}" data-id="${escape(id)}">
    <label>${uiCopy('jobs.intervalSeconds')}<input type="number" name="seconds" step=".001" required
      min="${job.minInterval/1000}" max="${job.maxInterval/1000}" value="${job.interval/1000}"></label>
    <p class="description">${uiCopy('jobs.defaultInterval')} <span data-no-translate>${escape(intervalText(job.defaultInterval))}</span></p>
    <div class="actions"><button class="button primary" value="save">${uiCopy('ui.save')}</button>
      <button class="button ghost" value="default" formnovalidate>${uiCopy('jobs.restoreInterval')}</button></div>
  </form>`);
}

function jobTrafficCounts(bytes) {
  return bytes?`↑ ${trafficSize(bytes.up,language)} · ↓ ${trafficSize(bytes.down,language)}`:'—';
}
function periodicJobsMarkup() {
  const jobs=state.periodicJobs || {};
  const stamp=at=>at===null || at===undefined?'—':escape(when(at));
  const group=(title,items,role)=>{
    if (!items?.length) return '';
    return `<h3>${title}</h3><div class="table-wrap"><table><thead><tr>
      <th>${uiCopy('jobs.job')}</th><th>${uiCopy('jobs.interval')}</th><th>${uiCopy('jobs.lastRun')}</th><th>${uiCopy('jobs.finished')}</th>
      <th>${uiCopy('jobs.nextRun')}</th><th>${uiCopy('ui.status')}</th><th>${uiCopy('jobs.summary')}</th>
      <th>${uiCopy('jobs.traffic')}</th><th>${uiCopy('ui.actions')}</th>
      </tr></thead><tbody>${items.map(job=>`<tr data-periodic-job="${escape(role+':'+job.id)}">
      <td><span class="job-name" tabindex="0" title="${escape(uiCopy('jobs.detail.'+job.id) || uiCopy('jobs.detail.generic'))}">${uiCopy('jobs.name.'+job.id) || escape(job.id)}</span></td>
      <td><span data-no-translate>${escape(intervalText(job.interval))}</span>
        ${job.minInterval?action(uiCopy('ui.edit'),'periodic-interval-edit',role+':'+job.id,'ghost'):''}</td>
      <td>${stamp(job.lastAt)}</td><td>${stamp(job.finishedAt)}</td>
      <td>${stamp(job.nextAt)}</td><td>${uiCopy('jobs.state.'+job.status)}</td>
      <td>${uiCopy('jobs.result.'+job.summary) || uiCopy('jobs.state.'+job.status) || '—'}${job.count===undefined?'':' · '+escape(job.count)}
      ${job.error?`<small data-no-translate>${escape(uiCopy(job.error) || job.error)}</small>`:''}</td>
      <td class="job-traffic">${job.traffic?`<div>${uiCopy('jobs.trafficLast')} <span data-no-translate>${jobTrafficCounts(job.traffic.last)}</span></div>
        <div>${uiCopy('jobs.trafficTotal')} <span data-no-translate>${jobTrafficCounts(job.traffic.total)}</span></div>`:'—'}</td>
      <td><div class="actions">${job.traffic?`<button class="button ghost" type="button" data-action="periodic-job-run"
        data-id="${escape(role+':'+job.id)}" ${['running','cancelling'].includes(job.status)?'disabled':''}>${uiCopy('jobs.run')}</button>
        ${['running','cancelling'].includes(job.status)?`<button class="button ghost" type="button" data-action="periodic-job-cancel"
        data-id="${escape(role+':'+job.id)}" ${job.status==='cancelling'?'disabled':''}>${uiCopy('jobs.cancel')}</button>`:''}`:''}</div></td>
      </tr>`).join('')}</tbody></table></div>`;
  };
  const evolution=state.evolutionWork?.schedule;
  return `<section class="panel"><h2>${uiCopy('jobs.title')}</h2>
    <p class="description">${uiCopy('jobs.trafficEstimate')}</p>
    ${group(uiCopy('jobs.local'),jobs.local,state.mode==='admin'?'admin':'reviewer')}
    ${state.mode==='admin' && !state.workerOnline?`<p class="description">${uiCopy('jobs.workerStale')}</p>`:''}
    ${group(uiCopy('jobs.worker'),jobs.worker,'reviewer')}
    ${evolution?.enabled?`<p class="description">${uiCopy('jobs.evolutionNext')} ${stamp(evolution.nextAt)}</p>`:''}
  </section>`;
}

function activity() {
  const intake=state.intake.map(item=>`<li><time>${when(item.at)}</time><div>${escape(item.repo+'#'+item.number+' · '+item.label+' · '+item.reason)}${item.actor?' · @'+escape(item.actor):''}</div></li>`).join('');
  const incidents=state.maintenance.map(item=>`<li><time>${when(item.at)}</time><div>${escape(item.text)}${item.detail?'<p>'+escape(item.detail)+'</p>':''}</div></li>`).join('');
  return hero(uiCopy("ui.activity"),uiCopy("ui.see-drafts-publishing-feedback-profile-and-maintenance-events")) + periodicJobsMarkup() +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.local-maintenance")}</h2></div><ol class="timeline">${incidents || `<li>${uiCopy("ui.no-incidents")}</li>`}</ol></section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.filtered-requests")}</h2></div><ol class="timeline">${intake || `<li>${uiCopy("ui.no-filtered-requests")}</li>`}</ol></section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.recent-events")}</h2></div><ol class="timeline">
    ${state.activity.map(item => `<li><time datetime="${escape(item.at)}">${when(item.at)}</time>
      <div>${escape(uiCopy(item.text) ?? item.text)}${item.count>1?' · ×'+escape(item.count)+' · '+when(item.lastAt):''}${item.pr ? ' · '+action(item.pr,'detail',item.pr,'ghost'):''}</div></li>`).join('') || `<li>${uiCopy("ui.no-activity")}</li>`}</ol></section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.feedback-history")}</h2></div><ol class="timeline">
    ${state.feedback.map(item => `<li><time datetime="${escape(item.at)}">${when(item.at)}</time><div>${{good:uiCopy("ui.tone-fits"),edit:uiCopy("ui.correction"),discard:uiCopy("ui.skip")}[item.verdict]} · ${escape(item.pr)}
      ${github(item.commentUrl)?` · <a href="${github(item.commentUrl)}" target="_blank" rel="noreferrer">${uiCopy("ui.view-on-github")}</a>`:''}
      ${item.note ? '<p data-no-translate>'+escape(item.note)+'</p>':''}
      ${item.commentUrl && item.after?`<blockquote data-no-translate>${escape(item.after.summary || item.after.comments?.[0]?.body)}</blockquote>`:''}</div></li>`).join('') || `<li>${uiCopy("ui.no-feedback")}</li>`}</ol></section>`;
}
const check = (name,nameText,value) => `<label class="check"><input type="checkbox" name="${name}" ${value?'checked':''}> ${nameText}</label>`;
const effortNames={none:uiCopy("settings.model.none"),minimal:uiCopy("settings.model.minimal"),low:uiCopy("ui.low"),medium:uiCopy("ui.medium-2"),high:uiCopy("ui.high"),xhigh:uiCopy("ui.extra-high"),max:uiCopy("ui.max"),ultra:uiCopy("ui.ultra")};
const effortOptions=(model,selected)=>model.efforts.map(effort=>
  `<option value="${escape(effort)}" ${effort===selected?'selected':''}>${effortNames[effort] || escape(effort)}</option>`).join('');
const connectionToolIds={GitHub:'github',Codex:'codex','Claude Code':'claude',Doubao:'doubao',WorkBuddy:'workbuddy','Jira CLI':'jira','Buildkite CLI':'buildkite'};
function connectionToolStatus(id) {
  const auth=state.connections.toolAuth?.[id];
  if(auth) return auth;
  return (id==='github'?Boolean(state.status.login):state.taskAgents?.some(agent=>agent.id===id && agent.available))
    ? 'manual':'missing';
}
function connectionToolActions(name) {
  const id=connectionToolIds[name];
  if (!id || !state.workerOnline) return '';
  const status=connectionToolStatus(id);
  if (status==='missing') return state.connections.installable?.includes(id)
    ? action(uiCopy('connections.install'),'connection-install',id):'';
  const check=state.connections.toolAuth && status!=='manual'?action(uiCopy('connections.check'),'connection-check',id):'';
  const login=state.mode!=='admin' && state.connections.terminalLogin && status!=='ready'
    ? action(uiCopy('connections.loginButton'),'connection-login',id):'';
  return check+login;
}

function reviewProviders() {
  return state.reviewProviders ?? [
    {id:'codex',label:'Codex',available:true},
    {id:'claude',label:'Claude Code',available:false},
    {id:'doubao-cli',label:uiCopy('settings.model.doubaoCli'),available:false},
    {id:'doubao',label:'Doubao · Volcano Ark',available:state.connections.doubao},
    {id:'workbuddy',label:'WorkBuddy Code',available:false},
  ];
}
function availableReviewModels(provider) {
  return reviewProviders().find(item=>item.id===provider)?.models ?? (provider==='codex'?state.codexModels:[]);
}
function providerModelFields() {
  const {config}=state;
  const models=availableReviewModels(config.provider);
  if (config.provider==='codex') {
    const model=models.find(choice=>choice.id===config.codexModel) || models[0];
    if (!model) return '';
    return `<label>${uiCopy('settings.model.label')}<select name="codexModel">
      ${models.map(choice=>`<option value="${escape(choice.id)}" ${choice.id===model.id?'selected':''}>${escape(choice.name)}</option>`).join('')}
      </select></label>${model.efforts.length?`<label>${uiCopy('ui.reasoning-effort')}<select name="reasoningEffort">${effortOptions(model,config.reasoningEffort)}</select></label>`:''}`;
  }
  if (config.provider==='doubao') {
    return `<label>${uiCopy('settings.model.label')}<input readonly value="${escape(models[0]?.name || '')}"></label>
      <p class="description">${uiCopy('settings.model.arkConfigured')}</p>`;
  }
  const preference=config.reviewModelPreferences?.[config.provider] || {};
  const model=models.find(choice=>choice.id===preference.model);
  return `<label>${uiCopy('settings.model.label')}<select ${models.length?'name="reviewModel"':'disabled'}>
    <option value="">${uiCopy('settings.model.providerDefault')}</option>
    ${preference.model && !model?`<option value="${escape(preference.model)}" selected disabled>${escape(preference.model)} · ${uiCopy('settings.model.catalogUnconfirmed')}</option>`:''}
    ${models.map(choice=>`<option value="${escape(choice.id)}" ${choice.id===model?.id?'selected':''}>${escape(choice.name)}</option>`).join('')}
    </select></label>
    ${model?.efforts.length?`<label>${uiCopy('ui.reasoning-effort')}<select name="reviewEffort">
      <option value="">${uiCopy('settings.model.providerDefault')}</option>${effortOptions(model,preference.effort)}
      </select></label>`:''}
    ${models.length?'':`<p class="description">${uiCopy(config.provider==='claude'?'settings.model.claudeCatalog':'settings.model.catalogUnavailable')}</p>`}`;
}

function settingsPage() {
  const {config,connections,status} = state;
  const providers=reviewProviders();
  const items = [
    ...Object.entries(connectionToolIds).map(([name,id])=>[name,
      uiCopy('connections.auth.'+connectionToolStatus(id))]),
    ['Slack', connections.slackCodex ? uiCopy(connections.slackCodex.connected?'connections.slackCodex.connected':'connections.slackCodex.awaiting')+
      (connections.slackCodex.lastDMCount===null?'':' · '+text('connections.slackCodex.dmCount').replace('{count}',connections.slackCodex.lastDMCount))
      : connections.slackChannel ? uiCopy(connections.slackChannel.connected?'connections.slackChannel.connected':
      connections.slackChannel.configured?'connections.slackChannel.awaiting':'connections.slackChannel.missing')
      : connections.slackStatus.connected ? uiCopy("ui.connected") : connections.slackBridgeRuns?.length
      ? translate(uiCopy("ui.using-the-existing-chatgpt-slack-connection"))+' · '+when(connections.slackBridgeRuns[0].at)
      : connections.slackBridgeConfigured ? uiCopy("ui.chatgpt-slack-connection-configured-awaiting-sync")
      : connections.slackConfigured ? (connections.slackStatus.error || uiCopy("ui.connecting")) : uiCopy("ui.needs-slack-app-credentials")],
    ['Volcano Ark', connections.doubao ? uiCopy("ui.ark-credentials-configured") : uiCopy("ui.needs-volcano-ark-credentials")],
    ['Buildkite', connections.buildkiteConfigured ? uiCopy("ui.log-access-token-configured") : uiCopy("ui.buildkite-not-connected")],
    ['Jira', uiCopy("ui.uses-the-atlassian-connection-in-codex")],
  ];
  return hero(uiCopy("ui.connections-settings"),uiCopy("ui.settings-save-and-take-effect-as-soon-as-you")) +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.current-storage")}</h2></div>
    <div class="connection"><code class="storage-target" data-storage-target></code></div></section>` +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.share-configuration")}</h2></div>
    <div class="form">
      <p class="description">${uiCopy("ui.share-project-review-and-profile-rules-your-teammate-can")}</p>
      <div class="actions">${action(uiCopy("ui.export-configuration"),'config-export')}${action(uiCopy("ui.import-configuration"),'config-picker')}</div>
    </div>
    <form class="form" data-form="config-backup-settings">
      <label>${uiCopy("ui.private-github-backup-repository")}
        <small>${uiCopy("ui.leave-blank-to-use-reviewer-cfg-under-your-github")}</small>
        <input name="repo" value="${escape(state.configBackup?.repo || '')}" placeholder="${escape(status.login?status.login+'/reviewer_cfg':'owner/repo')}">
      </label>
      <small>${uiCopy("ui.backups-include-the-selected-shareable-settings-credentials-stay-local")}</small>
      <div class="actions"><button type="submit" class="button">${uiCopy("ui.save-backup-repository")}</button>
        ${action(uiCopy("ui.back-up-to-github"),'config-backup-open')}${action(uiCopy("ui.restore-from-github"),'config-backup-restore')}</div>
    </form></section>` +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.app-connections")}</h2></div>
    ${state.mode==='admin'?`<p class="description">${uiCopy('connections.admin')}</p>`:''}<div class="connections">
    ${items.map(([name,desc])=>`<div class="connection"><h3>${name}</h3><p>${escape(desc)}</p><div class="actions connection-actions">${action(uiCopy("ui.connection-guide"),'connection',name)}${connectionToolActions(name)}</div></div>`).join('')}</div></section>
    <section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.tracking-rules")}</h2></div>
    <form class="form" data-form="settings">
    <label>${uiCopy("ui.repositories")} <small>${uiCopy("ui.use-one-owner-repo-per-line-use-for-all")}</small><textarea name="repos">${escape(config.repos.join('\n'))}</textarea></label>
    <label>${uiCopy("ui.review-concurrency")} <small>${uiCopy("ui.number-of-prs-processed-at-once-vip-requests-get")}</small><input type="number" name="reviewConcurrency" min="1" max="20" required value="${config.reviewConcurrency}"></label>
    <label>${uiCopy("ui.daily-review-limit")} <small><span>${uiCopy("ui.resets-daily-in-the-configured-time-zone-each-pr")}</span> · ${escape(state.quotaTimeZone)}</small><input type="number" name="dailyLimit" min="1" max="100" required value="${config.dailyLimit}"></label>
    <label>${uiCopy("ui.automatic-review-line-limit")} <small>${uiCopy("ui.counts-added-and-deleted-lines-configured-directories-can-be")}</small><input type="number" name="autoReviewMaxLines" min="1" max="100000" required value="${config.autoReviewMaxLines}"></label>
    ${config.provider==='codex'?'':`<label>${uiCopy("ui.review-diff-budget")} <small>${uiCopy("ui.review-diff-budget-help")}</small><input type="number" name="reviewDiffMaxKiB" min="16" max="1024" required value="${escape(config.reviewDiffMaxKiB)}"></label>`}
    <details><summary>${uiCopy('quality.title')}</summary>
      <p class="description">${uiCopy('quality.help')}</p>
      <label>${uiCopy('quality.reviewRoundLimit')}<input type="number" required name="reviewRoundLimit" min="1" max="20" value="${escape(config.reviewRoundLimit??2)}"></label>
      ${qualityFlags.map(key=>`<label class="check"><input type="checkbox" name="${key}" ${config[key]!==false?'checked':''}>${uiCopy('quality.'+key)}</label>`).join('')}
    </details>
    <label>${uiCopy("ui.activity-window")} <small>${uiCopy("ui.number-of-days-of-recent-pr-activity")}</small><input type="number" name="days" min="1" max="365" required value="${config.days}"></label>
    <label>${uiCopy("ui.ignored-github-users")} <small>${uiCopy("ui.one-github-id-per-line-ignore-prs-and-requests")}</small><textarea name="ignore">${escape(config.ignore.join('\n'))}</textarea></label>
    <p class="description">${uiCopy("ui.vip-requests-are-reviewed-automatically-direct-mentions-and-pr")}</p>
    <label>${uiCopy("ui.vip-members")} <small>${uiCopy("ui.enter-one-github-id-slack-name-or-slack-id")}</small><textarea name="allowedActors">${escape(config.allowedActors.join('\n'))}</textarea></label>
    ${config.allowedActors.length?`<ul class="description">${config.allowedActors.map(value=>{
      const key=identityNameKey(value);
      const linked=state.identities.some(identity=>['manual','email'].includes(identity.source) &&
        [...identity.github,...(identity.aliases || [])].some(name=>identityNameKey(name)===key) && identity.slack.length);
      const status=linked?uiCopy("ui.slack-identity-linked"):/^(?:T[A-Z0-9]{3,}:)?[UW][A-Z0-9]{3,}$/i.test(key)?uiCopy("ui.match-by-slack-id"):uiCopy("ui.match-by-account-or-slack-name");
      return `<li><code>${escape(value)}</code> · ${status}</li>`;
    }).join('')}</ul>`:''}
    <label>${uiCopy("ui.publishing-mode")}<select name="mode"><option value="draft" ${config.mode==='draft'?'selected':''}>${uiCopy("ui.draft-for-me-to-publish")}</option><option value="auto" ${config.mode==='auto'?'selected':''}>${uiCopy("ui.automatically-comment-or-approve")}</option></select></label>
    <label>${uiCopy("ui.model-provider")}<select name="provider">${providers.map(agent=>`<option value="${escape(agent.id)}" ${config.provider===agent.id?'selected':''} ${!agent.available && config.provider!==agent.id?'disabled':''}>${agent.id==='doubao'?uiCopy('ui.doubao-volcano-ark'):agent.id==='doubao-cli'?uiCopy('settings.model.doubaoCli'):escape(agent.label)}${agent.available?'':' · '+uiCopy(agent.id==='doubao'?'settings.model.arkUnavailable':'settings.model.cliUnavailable')}</option>`).join('')}</select></label>
    <div class="form" data-provider-model-fields>${providerModelFields()}</div>
    <label>${uiCopy("ui.my-prs")}
    <select name="authorMode">${[['observe',uiCopy("ui.observe-and-let-me-choose-actions")],['labels',uiCopy("ui.apply-labels-automatically")],['auto',uiCopy("ui.rebase-fix-label-and-reply-automatically")]].map(([key,label])=>`<option value="${key}" ${config.authorMode===key?'selected':''}>${label}</option>`).join('')}</select></label>
    <label>${uiCopy("ui.automatic-push-limit-per-pr")} <small>${uiCopy("ui.applies-to-your-own-prs-each-successful-automatic-push")}</small>
    <input type="number" name="authorAutoPushLimit" min="1" max="${Number.MAX_SAFE_INTEGER}" required value="${config.authorAutoPushLimit}"></label>
    <label>${uiCopy('evolution.title')}<select name="evolutionMode">
      ${['off','report','publish'].map(value=>`<option value="${value}" ${config.evolutionMode===value?'selected':''}>${uiCopy('evolution.mode.'+value)}</option>`).join('')}
    </select></label>
    <label>${uiCopy('evolution.intervalLabel')}<input name="evolutionHours" type="number" min="1" max="168" required value="${escape(config.evolutionHours)}"></label>
    ${check('selfTroubleshooting',uiCopy('evolution.troubleshootingEnabled'),config.selfTroubleshooting)}
    <label>${uiCopy("ui.workspace-maintenance")}
    <select name="maintenance">${[['off',uiCopy("ui.close")],['recover',uiCopy("ui.capture-incidents-and-recover-the-service")],['repair',uiCopy("ui.deploy-supported-repairs-after-validation")]].map(([key,label])=>`<option value="${key}" ${config.maintenance===key?'selected':''}>${label}</option>`).join('')}</select></label>
    <fieldset>${check('authorEnabled',uiCopy("ui.track-my-own-prs"),config.authorEnabled)}${check('scan',uiCopy("ui.receive-github-and-slack-requests-and-update-pr-status"),config.scan)}${check('learn',uiCopy("ui.suggest-rules-from-my-feedback-and-review-history"),config.learn)}
    ${check('notify',uiCopy("ui.macos-notifications"),config.notify)}${check('private',uiCopy("ui.allow-the-chosen-model-to-review-private-repositories-in"),config.private)}</fieldset>
    <div class="actions"><span class="description" role="status" data-settings-status>${escape(settingsStatusMessage)}</span><button class="button">${uiCopy("ui.save-all")}</button></div></form></section>`;
}
const shareableSettings=[
  ['repos',uiCopy("ui.repositories")],
  ['mode',uiCopy("ui.publishing-mode")],['provider',uiCopy("ui.model-provider")],['authorMode',uiCopy("ui.my-prs")],['maintenance',uiCopy("ui.workspace-maintenance")],['reviewMode',uiCopy("ui.review-mode")],
  ['evolutionMode',uiCopy('evolution.title')],['evolutionHours',uiCopy('evolution.intervalLabel')],
  ['selfTroubleshooting',uiCopy('evolution.troubleshootingEnabled')],
  ['scan',uiCopy("ui.receive-github-and-slack-requests-and-update-pr-status")],['learn',uiCopy("ui.suggest-rules-from-my-feedback-and-review-history")],['notify',uiCopy("ui.macos-notifications")],['private',uiCopy("ui.allow-the-chosen-model-to-review-private-repositories-in")],['authorEnabled',uiCopy("ui.track-my-own-prs")],['preferences',uiCopy("ui.interface-preferences")],
  ['days',uiCopy("ui.lookback-window")],['dailyLimit',uiCopy("ui.daily-review-limit")],['autoReviewMaxLines',uiCopy("ui.automatic-review-line-limit-2")],['reviewDiffMaxKiB',uiCopy("ui.review-diff-budget")],
  ['reviewConcurrency',uiCopy("ui.review-concurrency")],['authorAutoPushLimit',uiCopy("ui.automatic-push-limit-per-pr")],
  ['ignore',uiCopy("ui.ignore-list")],['allowedActors',uiCopy("ui.vip-members-and-request-rules"),'restrictActors'],
  ['codexModel',uiCopy("ui.codex-model-and-reasoning-effort"),'reasoningEffort'],
  ['reviewModelPreferences',uiCopy('settings.model.providerPreferences')],
];

function configurationImport() {
  openDrawer(uiCopy("ui.import-configuration"),'',`<form class="form" data-form="config-preview">
    <label>${uiCopy("ui.choose-a-reviewer-json-file")}<input type="file" name="preset" accept=".json,application/json" required></label>
    <div class="actions"><button class="button primary">${uiCopy("ui.preview-configuration")}</button></div></form>`);
}

function configurationChoices(file, importing, fileName='', destination) {
  const backingUp=destination!==undefined;
  const kind=importing?'config-import':backingUp?'config-backup-save':'config-download';
  const title=importing?uiCopy("ui.preview-configuration"):backingUp?uiCopy("ui.back-up-to-github"):uiCopy("ui.export-configuration");
  const submitLabel=importing?uiCopy("ui.confirm-import"):backingUp?uiCopy("ui.back-up-selected-configuration"):uiCopy("ui.download-selected-configuration");
  const choice=(name,value,label)=>`<label class="check"><input type="checkbox" name="${name}" value="${value}" checked>${label}</label>`;
  const group=(title,rows)=>rows.length?`<fieldset><legend>${title}</legend>${rows.join('')}</fieldset>`:'';
  const values=shareableSettings.filter(([key])=>Object.hasOwn(file.settings,key)).map(([key,label])=>{
    const value=file.settings[key];
    const detail=key==='reviewModelPreferences'?Object.values(value).map(item=>item.model).filter(Boolean).join(', '):Array.isArray(value)?String(value.length):key==='codexModel'?`${value} · ${file.settings.reasoningEffort}`:String(value);
    return choice('setting',key,`<span>${label} <small data-no-translate>${escape(detail)}</small></span>`);
  });
  const sections=(file.sections || []).map((row,index)=>choice('section',index,row.bucket==='config' && row.id==='periodicIntervals'
    ?uiCopy('jobs.intervalSettings'):`<span data-no-translate>${escape(row.bucket+' · '+row.id)}</span>`));
  const projects=file.projects.map(({repo},index)=>choice('project',index,`<span data-no-translate>${escape(repo)}</span>`));
  const rules=file.rules.map(({category,text},index)=>choice('rule',index,`<span data-no-translate><strong>${escape(category)}</strong> · ${escape(text)}</span>`));
  openDrawer(title,fileName?`<p class="description" data-no-translate>${escape(fileName)}</p>`:'',
    `<form class="form config-selection" data-form="${kind}" data-destination="${escape(destination || '')}">
      <p class="description">${importing?uiCopy("ui.import-selected-entries-publishing-and-automatic-tracking-and-maintenance"):backingUp?uiCopy("ui.selected-items-replace-the-current-backup-previous-versions-are"):uiCopy("ui.only-selected-items-are-exported")}</p>
      <div class="actions">${action(uiCopy("ui.select-all"),'config-select','all')}${action(uiCopy("ui.clear-selection-2"),'config-select','none')}</div>
      ${group(uiCopy("ui.settings"),values)}${group(uiCopy("ui.projects"),projects)}${group(uiCopy("ui.profile-rules"),rules)}${group(uiCopy("ui.other-configuration"),sections)}
      ${file.modelAvailable===false?`<div class="notice" data-config-model-warning>${file.version===2?uiCopy("ui.model-availability-is-unconfirmed-the-selected-model-will-be"):uiCopy("ui.the-model-or-reasoning-level-in-this-file-is")}</div>`:''}
      <details><summary>${uiCopy("ui.view-all-configuration-contents")}</summary><pre class="config-preview" data-no-translate>${escape(JSON.stringify({settings:file.settings,projects:file.projects,rules:file.rules,sections:file.sections},null,2))}</pre></details>
      <div class="actions"><button type="submit" class="button primary">${submitLabel}</button>
      ${importing?action(uiCopy("ui.choose-another-file"),'config-picker'):''}</div></form>`);
  configFile=file;
  updateConfigurationChoices(drawer.querySelector('.config-selection'));
}

function updateConfigurationChoices(form) {
  form.querySelector('[type=submit]').disabled=!form.querySelector('input:checked');
  const warning=form.querySelector('[data-config-model-warning]');
  if (warning) warning.hidden=!form.querySelector('[value=codexModel]:checked');
}

function selectedConfiguration(file, data) {
  const selected=new Set(data.getAll('setting'));
  const fields=shareableSettings.filter(([key])=>selected.has(key)).flatMap(([key,,paired])=>paired?[key,paired]:[key]);
  const settings=Object.fromEntries(fields.filter(key=>Object.hasOwn(file.settings,key)).map(key=>[key,file.settings[key]]));
  return {format:file.format,version:file.version,settings,
    projects:data.getAll('project').map(index=>file.projects[index]),
    rules:data.getAll('rule').map(index=>file.rules[index]),...(file.version===2?{sections:data.getAll('section').map(index=>file.sections[index])}:{})};
}

function downloadConfiguration(file) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(file,null,2)+'\n'],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;
  link.download='reviewer-settings.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

let configFile;

const fullStatus = {waiting:uiCopy("ui.waiting-for-full-build"),running:uiCopy("ui.full-build-running"),passed:uiCopy("ui.full-build-passed"),failed:uiCopy("ui.full-build-failed"),
  incomplete:uiCopy("ui.full-build-incomplete"),draft:uiCopy("ui.draft-full-build-pending"),unknown:uiCopy("ui.full-build-status-unavailable")};
const authorNeedsAttention=pr=>Boolean(pr.attention);
const authorAttentionText={
  signoff:uiCopy("ui.the-original-author-needs-to-add-or-renew-the"),conflict:uiCopy("ui.conflict-needs-your-input"),noFix:uiCopy("ui.needs-a-decision-on-the-fix"),patchScope:uiCopy("ui.patch-needs-your-approval"),
  tests:uiCopy("ui.local-test-environment-unavailable"),publish:uiCopy("ui.git-push-did-not-complete"),operation:uiCopy("ui.automatic-maintenance-failed"),fetch:uiCopy("ui.git-fetch-failed"),branch:uiCopy("ui.reviewer-cannot-update-this-branch"),
  limit:uiCopy("ui.automatic-push-limit-reached"),ci:uiCopy("ui.ci-needs-your-input"),ciScope:uiCopy("ui.could-not-verify-required-ci-checks"),
  candidate:uiCopy("ui.candidate-ready-for-you-to-publish"),manual:uiCopy("ui.changes-need-your-input"),protected:uiCopy("ui.special-purpose-pr-needs-your-input"),
};
function authorIntervention(pr,showReason=true) {
  const item=pr.attention;
  if (!item) return '';
  const badge=`<span class="chip author">${uiCopy("ui.needs-your-attention")}</span>`;
  if (!showReason) return badge;
  return `${badge}<div class="description">${authorAttentionText[item.kind]}
    ${item.detail?`<div>${escape(item.detail)}</div>`:''}</div>`;
}
const authorValidationText={
  retry:uiCopy("ui.queued-for-revalidation"),unavailable:uiCopy("ui.local-test-environment-unavailable-2"),
  baseline:uiCopy("ui.same-unit-test-failure-on-the-base-branch"),failed:uiCopy("ui.candidate-failed-local-unit-tests"),
};
function authorSelfFollowupText(pr) {
  return pr.selfFollowup ? uiCopy('authorFollowup.self.'+pr.selfFollowup) : '';
}
function authorCISource(pr) {
  return pr.ciDelegation?.head===pr.head && pr.ciDelegation
    ? `<div class="description">${uiCopy('authorFollowup.ciDelegated')}</div>` : '';
}
function authorHandoffText(pr) {
  if (state.config.authorMode!=='auto' || pr.paused || pr.reviewHandoff?.head!==pr.head ||
      !pr.reviewHandoff || pr.feedback?.length || pr.checks?.length || pr.behind || pr.conflict ||
      ['closed','disabled','old','private','paused','protected'].includes(pr.phase)) return '';
  const policy=state.authorFollowupPolicies?.[pr.repo.toLowerCase()] || state.authorFollowupDefaults;
  if (pr.draft) return pr.reviewHandoff.ready && policy.draft==='readyAfterFix' ?
    uiCopy('authorFollowup.waitingReady') : '';
  return pr.reviewHandoff.reviewers.length && policy.reviewRequest==='addressedReviewers' ?
    uiCopy(pr.checksPending?'authorFollowup.waitingCI':'authorFollowup.waitingRequest') : '';
}
function authorStatusText(pr) {
  if (pr.retryingFetch) return uiCopy("ui.waiting-to-retry-git-fetch");
  if (pr.publishRetry) return uiCopy("ui.waiting-to-retry-git-push");
  if (pr.awaitingEvidence) return uiCopy("ui.waiting-for-new-evidence");
  if (pr.followThroughStatus) return uiCopy("ui.automatic-reassessment-queued");
  if (pr.attention) return uiCopy("ui.needs-your-attention");
  if (pr.validationStatus) return authorValidationText[pr.validationStatus.status];
  if (pr.patchStatus) return pr.patchStatus.retry?uiCopy("ui.queued-for-maintenance"):uiCopy("ui.automatic-patch-rejected");
  if (pr.selfFollowup) return authorSelfFollowupText(pr);
  if (pr.phase==='needs' && state.config.authorMode==='auto') return uiCopy("ui.queued-for-maintenance");
  return authorHandoffText(pr) || (pr.draft && pr.phase==='draftPR'?uiCopy('authorFollowup.draft'):phases[pr.phase]);
}
function authorFailureReason(pr) {
  if(pr.localValidation?.summary && pr.localValidation.source===pr.head && pr.localValidation.base===pr.baseSha) return pr.localValidation.summary;
  const detail=pr.followThroughStatus?.detail || pr.error || '';
  return /pre-commit 未通过/.test(detail) && /Passed/.test(detail) && !/Failed/.test(detail)
    ? uiCopy("ui.previous-validation-log-was-incomplete") : detail;
}
function authorPhase(pr,showReason=true) {
  if (pr.retryingFetch) return `<span class="chip reviewing">${uiCopy("ui.waiting-to-retry-git-fetch")}</span>`;
  if (pr.publishRetry) return `<span class="chip reviewing">${uiCopy("ui.waiting-to-retry-git-push")}</span>
    ${showReason && pr.publishRetry.detail?`<div class="description">${escape(pr.publishRetry.detail)}</div>`:''}`;
  if (pr.awaitingEvidence) return `<span class="chip checking">${uiCopy("ui.waiting-for-new-evidence")}</span>
    ${showReason && pr.intervention?.detail?`<div class="description">${escape(pr.intervention.detail)}</div>`:''}`;
  if (pr.followThroughStatus) {
    const reason=authorFailureReason(pr);
    const {at,due}=pr.followThroughStatus;
    return `<span class="chip reviewing">${uiCopy("ui.automatic-reassessment-queued")}</span>
      ${showReason?`<div class="description">${reason?escape(reason)+' · ':''}${at && !due?uiCopy("ui.next-reassessment")+when(at):uiCopy("ui.waiting-for-worker-pickup")}</div>`:''}`;
  }
  if (pr.attention) return authorIntervention(pr,showReason);
  if (pr.validationStatus) return `<span class="chip checking">${authorValidationText[pr.validationStatus.status]}</span>
    ${showReason && pr.validationStatus.detail?`<div class="description">${escape(pr.validationStatus.detail)}</div>`:''}`;
  if (pr.patchStatus && !pr.patchStatus.retry) return `<span class="chip checking">${uiCopy("ui.automatic-patch-rejected")}</span>
    ${showReason?`<div class="description">${escape(pr.patchStatus.detail)}</div>`:''}`;
  if (pr.patchStatus?.retry || (pr.phase==='needs' && state.config.authorMode==='auto')) return `<span class="chip reviewing">${uiCopy("ui.queued-for-maintenance")}</span>`;
  const selfFollowup=authorSelfFollowupText(pr);
  if (selfFollowup) {
    const error=pr.selfFollowupAttempt?.head===pr.head && pr.selfFollowupAttempt?.step===pr.selfFollowup ? pr.selfFollowupAttempt.error : '';
    return `<span class="chip checking">${selfFollowup}</span>${showReason && error?`<div class="description">${escape(error)}</div>`:''}`;
  }
  const handoff=authorHandoffText(pr);
  if (handoff) return `<span class="chip checking">${handoff}</span>
    ${showReason && pr.reviewHandoff.lastError?`<div class="description">${escape(pr.reviewHandoff.lastError)}</div>`:''}`;
  if (pr.draft && pr.phase==='draftPR') return `<span class="chip draftPR">${uiCopy('authorFollowup.draft')}</span>`;
  return chip(pr.phase);
}
const authorConflict=pr=>pr.conflict ?? pr.merge==='DIRTY';
const ciEvidenceStatus={read:uiCopy("ui.log-read"),retry:uiCopy("ui.logs-temporarily-unavailable-will-retry"),unavailable:uiCopy("ui.logs-unavailable"),
  unconfigured:uiCopy("ui.buildkite-not-connected"),unsupported:uiCopy("ui.logs-from-this-ci-provider-are-unsupported")};
const ciOrigin={base:uiCopy("ui.target-branch-also-failed"),shared:uiCopy("ui.other-prs-hit-the-same-error"),pr:uiCopy("ui.introduced-by-this-pr"),transient:uiCopy("ui.transient-failure"),unknown:uiCopy("ui.cause-unconfirmed")};
const ciAction={repair:uiCopy("ui.fix-this-pr"),hold:uiCopy("ui.keep-watching"),awaitRetry:uiCopy("ui.waiting-until-rerun-is-available"),retryUnconfirmed:uiCopy("ui.rerun-unconfirmed"),retried:uiCopy("ui.rerun-requested")};
const ciFixState={notReproduced:uiCopy("ui.same-error-did-not-reproduce-locally"),noSafeFix:uiCopy("ui.no-verified-small-fix-yet"),publishUnconfirmed:uiCopy("ui.separate-pr-publication-unconfirmed")};
function authorPage() {
  const auth=state.authorStatus;
  const history=['old','closed','merged','disabled'];
  const all=state.own.filter(x=>matchesProject(x) && !history.includes(x.phase));
  const filters={all:uiCopy("ui.all"),needs:uiCopy("ui.needs-attention"),failedCI:uiCopy("ui.failed-checks"),conflict:uiCopy("ui.conflicts"),prepared:uiCopy("ui.candidate-verified"),paused:uiCopy("ui.paused"),history:uiCopy("ui.closed-or-outside-window")};
  const result=ownFilter==='history'?state.own.filter(x=>matchesProject(x) && history.includes(x.phase)):
    all.filter(x=>ownFilter==='all' || (ownFilter==='needs'?authorNeedsAttention(x):x.phase===ownFilter) ||
      (ownFilter==='failedCI' && x.checks?.length) || (ownFilter==='conflict' && authorConflict(x)));
  result.sort((a,b)=>dateOrder(a.remoteUpdated,b.remoteUpdated));
  sortTable(result,'author',{pr:pr=>pr.title,status:pr=>translate(authorStatusText(pr)),
    ci:pr=>pr.checks?.length?3:pr.full?.state==='failed'?3:pr.checksPending?2:pr.full?.state==='passed'?1:0,
    merge:pr=>authorConflict(pr)?2:pr.behind?1:0,updated:pr=>pr.remoteUpdated});
  const rows=result.map(pr=>`<tr ${searchAttributes(pr,{author:state.status.login,
    githubState:['closed','merged'].includes(pr.phase)?pr.phase:'open',phase:pr.attention?'needs':pr.phase==='needs'?'queued':pr.phase,source:'github',conflict:authorConflict(pr),
    merge:authorConflict(pr)?'conflicting':pr.mergeable==='MERGEABLE'?'clear':undefined,
    ci:pr.checks?.length?'failed':pr.checksPending?'pending':undefined})}>
    <td><button class="link-button pr-title" data-action="own-detail" data-id="${escape(pr.id)}">${escape(pr.title)}</button>
    <div class="pr-meta">${escape(label(pr))} · ${escape(pr.headRef || '')}</div>${requestSourceMarkup(pr.id,'GitHub')}</td>
    <td>${authorPhase(pr)}${authorCISource(pr)}</td><td>${pr.checks?.length?`<div class="description">${pr.checks.length} ${uiCopy("ui.failed-checks-2")}</div>`:''}
    ${escape(pr.full?fullStatus[pr.full.state]:pr.checksPending?uiCopy("ui.waiting-for-ci"):pr.checks?.length?'':'—')}</td>
    <td>${authorConflict(pr)?`<span class="chip error">${uiCopy("ui.conflicts")}</span>`:pr.behind?uiCopy("ui.behind-base"):'—'}</td>
    <td>${when(pr.remoteUpdated)}</td><td><div class="row-actions">${action(uiCopy("ui.details"),'own-detail',pr.id,'ghost')}${!pr.paused && !['old','closed','merged','draftPR'].includes(pr.phase)?action(uiCopy('ui.review-now'),'own-review',pr.id,'ghost'):''}
    ${['old','closed','merged'].includes(pr.phase)?'':action(pr.paused?uiCopy("ui.resume"):uiCopy("ui.pause"),'own-pause',pr.id)}</div></td></tr>`).join('');
  const mode={observe:uiCopy("ui.observe-mode"),labels:uiCopy("ui.auto-label"),auto:uiCopy("ui.automatic-maintenance")}[state.config.authorMode];
  return hero(uiCopy("ui.my-prs"),`${mode} · ${all.length} ${uiCopy("ui.pr")} ${all.filter(authorNeedsAttention).length} ${uiCopy("ui.label-2")} ${state.config.days} ${uiCopy("ui.label-3")}`,action(uiCopy("ui.sync-my-prs"),'own-sync','','primary')) +
    (auth.error?`<div class="notice">${escape(auth.error)}</div>`:'') +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.author-queue")}</h2><div class="queue-tools">${toolsMarkup()}<select id="own-filter" aria-label="${uiCopy("ui.filter-my-prs")}">
    ${Object.entries(filters).map(([key,name])=>`<option value="${key}" ${key===ownFilter?'selected':''}>${name}</option>`).join('')}</select></div></div>
    ${rows?`<div class="table-wrap"><table><thead><tr>${tableHeader('author','pr',uiCopy('ui.pull-request'))}${tableHeader('author','status',uiCopy("ui.status"))}${tableHeader('author','ci','CI')}${tableHeader('author','merge',uiCopy("ui.merge-status"))}${tableHeader('author','updated',uiCopy("ui.last-activity"))}<th scope="col">${uiCopy("ui.actions")}</th></tr></thead><tbody>${rows}</tbody></table></div>`:`<p class="empty">${uiCopy("ui.no-matching-prs-in-this-activity-window")}</p>`}</section>
    <p class="sync-note">${auth.running?uiCopy("ui.working-on")+escape(auth.running)+' · ':''}${uiCopy("ui.last-synced")} ${when(auth.lastPoll)}</p>`;
}
function authorDetail(key) {
  const pr=state.own.find(item=>item.id===key);
  if (!pr) throw Error(uiCopy("ui.pr-not-found"));
  const preserved=drawer.open && drawer.dataset.own===key ? drawer.querySelector('[data-pr-context]') : null;
  const published=drawer.open && drawer.dataset.own===key ? drawer.querySelector('[data-pr-reviewer-comments]') : null;
  const plan=pr.labelPlan || {add:[],remove:[]};
  const candidate=pr.candidate;
  const terminal=['closed','merged'].includes(pr.phase);
  const active=!terminal && !['paused','old','private','protected','disabled'].includes(pr.phase);
  const list=(heading,items)=>items.length ? `<div><h3>${heading}</h3><ul class="details-list">${items.map(x=>`<li>${x}</li>`).join('')}</ul></div>`:'';
  const external=(url,text)=>github(url)?`<a href="${github(url)}" target="_blank" rel="noreferrer">${escape(text)} ↗</a>`:escape(text);
  const checkItem=check=>{
    const ciLink=url=>github(url) || (/^https:\/\/buildkite\.com\//i.test(url || '') ? escape(url) : '');
    const link=ciLink(check.url);
    const result=pr.ciDiagnosis?.checks.find(item=>item.name===check.name && item.url===check.url);
    const status=result ? ` · ${ciEvidenceStatus[result.logState] || uiCopy("ui.awaiting-diagnosis")}${result.http?` (HTTP ${escape(result.http)})`:''}` : uiCopy("ui.awaiting-diagnosis-2");
    const finding=result?.conclusion;
    const witnesses=(finding?.witnesses || []).map(item=>{
      const href=ciLink(item.url);
      return href?`<a href="${href}" target="_blank" rel="noreferrer">${item.kind==='base'?uiCopy("ui.target-branch-run"):uiCopy("ui.other-pr-run")} ↗</a>`:'';
    }).filter(Boolean);
    const fix=finding && github(finding.fixURL);
    return (link?`<a href="${link}" target="_blank" rel="noreferrer">${escape(check.name)} ↗</a>`:escape(check.name))+status+
      (finding?`<div class="description"><strong>${ciOrigin[finding.origin]}</strong> · ${ciAction[finding.action] || uiCopy("ui.keep-watching")}
      ${finding.reason?`<div>${escape(finding.reason)}</div>`:''}
      ${finding.changedFile?`<div>${escape(finding.changedFile)}</div>`:''}
      ${witnesses.join(' · ')} ${fix?`<a href="${fix}" target="_blank" rel="noreferrer">${uiCopy("ui.separate-fix-pr")}</a>`:ciFixState[finding.fixState] || ''}</div>`:'');
  };
  openDrawer(pr.title,external(pr.url,label(pr)),`
    <div class="actions">${active?action(uiCopy('ui.review-now'),'own-review',key,'primary'):''}${terminal?'':action(pr.paused?uiCopy("ui.resume-maintenance"):uiCopy("ui.pause-maintenance"),'own-pause',key)}
    ${active && pr.canPush ? action(uiCopy("ui.prepare-rebase"),'own-rebase',key)+action(uiCopy("ui.prepare-fix"),'own-repair',key) : ''}
    ${active && (plan.add.length || plan.remove.length)?action(uiCopy("ui.apply-labels"),'own-labels',key):''}
    ${active && candidate?.head && candidate.source===pr.head && candidate.base===pr.baseSha && !['failed','baseline'].includes(candidate.validation?.testStatus)? action(uiCopy("ui.publish-candidate"),'own-publish',key,'primary'):''}</div>
    <p class="description">${escape(pr.headRef)} · ${escape(pr.head?.slice(0,8))}${(pr.approved||pr.decision==='APPROVED')?uiCopy("ui.approved-2"):''}
    ${authorConflict(pr)?uiCopy("ui.conflicts-2"):(pr.merge==='BEHIND'||pr.behind)?uiCopy("ui.behind-base-2"):''}</p>
    ${pr.retryingFetch?`<div class="notice">${uiCopy("ui.waiting-to-retry-git-fetch")}</div>`:pr.attention?`<div class="notice">${authorIntervention(pr)}</div>`:(pr.awaitingEvidence||pr.followThroughStatus||pr.patchStatus||pr.validationStatus||pr.publishRetry)?`<div class="notice">${authorPhase(pr)}</div>`:pr.error?`<div class="notice">${escape(pr.error)}</div>`:''}
    ${pr.lastAction?`<p class="description">${escape(pr.lastAction)}</p>`:''}
    ${pr.full?`<p>${external(pr.full.url,fullStatus[pr.full.state] || 'Full Build')}</p>`:''}
    ${list(uiCopy("ui.current-labels"),(pr.labels||[]).map(escape))}
    ${list(uiCopy("ui.suggested-labels"),[...plan.add.map(x=>escape(x.label+' · '+x.reason)),...plan.remove.map(x=>escape(uiCopy("ui.remove-2")+x))])}
    ${ciPlanMarkup(plan.validation)}
    ${list(uiCopy("ui.failed-checks"),(pr.checks||[]).map(checkItem))}
    ${pr.ciDiagnosis?.note?`<p class="description">${escape(pr.ciDiagnosis.note)}</p>`:''}
    ${list(uiCopy("ui.conflicting-files"),(pr.conflictFiles||[]).map(escape))}
    ${publishedCommentsSection(uiCopy("ui.replies-posted-by-reviewer"))}
    ${list(uiCopy("ui.open-feedback"),(pr.feedback||[]).map(x=>external(x.url,x.author+' · '+x.body.slice(0,160))))}
    ${summaryMarkup(state.approvals.find(x=>x.id===key))}
    ${candidate?.head?`<div><h3>${uiCopy("ui.candidate-commit")} ${escape(candidate.head.slice(0,8))}</h3><p class="description">${escape(candidate.note)}</p>
      <p class="description">${uiCopy("ui.pre-commit-passed")}${candidate.validation.testStatus==='passed'?uiCopy("ui.local-unit-tests-passed"):authorValidationText[candidate.validation.testStatus]?' · '+authorValidationText[candidate.validation.testStatus]:''}</p>
      ${list(uiCopy("ui.changed-files"),(candidate.changed||[]).map(escape))}${list(uiCopy("ui.pending-replies"),(candidate.replies||[]).map(x=>escape(x.body)))}</div>`:''}
    `,authorPhase(pr,false));
  drawer.dataset.own=key;
  attachPRContext(key,preserved);
  if (published) drawer.querySelector('[data-pr-reviewer-comments]').replaceWith(published);
  else loadPublishedComments(key,'author');
}
const identityNameKey=value=>value.trim().replace(/^@/,'').trim().normalize('NFC').toLowerCase();
const nameLines=value=>String(value || '').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
function identityPage() {
  const provenance={manual:uiCopy("ui.manually-verified"),email:uiCopy("ui.public-email-match"),profile:uiCopy("ui.profile-link-needs-confirmation")};
  const entries=state.identities.map(item=>`<div class="rule"><span class="tag">${provenance[item.source]||uiCopy("ui.linked")}</span>
    <div><p>${item.github.map(name=>'@'+escape(name)).join('、')}</p>${item.slack.map(id=>`<small>${slackIdentityText(id,item.slackProfiles)}</small>`).join('<br>')}
    ${item.aliases?.length?`<div class="description">${uiCopy("ui.slack-name")} <span data-no-translate>${escape(item.aliases.join('、'))}</span></div>`:''}</div>
    <div class="actions">${action(item.source==='profile'?uiCopy("ui.confirm-edit"):uiCopy("ui.edit-2"),'identity-edit',item.id)}${action(uiCopy("ui.delete"),'identity-delete',item.id,'ghost danger')}</div></div>`).join('');
  const unlinked=state.slackSeen.filter(seen=>!state.identities.some(x=>x.slack.includes(seen.slackId) || x.slack.includes(seen.slackId.split(':').at(-1))));
  const pending=unlinked.map(item=>`<div class="rule"><div><p><strong>${item.displayName?`<span data-no-translate>${escape(item.displayName)}</span>`:uiCopy("ui.waiting-for-slack-name")}</strong></p>
    <small>${item.workspaceName?`<span data-no-translate>${escape(item.workspaceName)}</span>`:uiCopy("ui.waiting-for-workspace-name")} · <code>${escape(item.slackId)}</code></small></div>
    <div class="actions">${action(uiCopy("ui.link-identity"),'identity-new',item.slackId)}</div></div>`).join('');
  const controls=`<div class="actions">${unlinked.length?action(uiCopy("ui.refresh-slack-identities"),'identity-refresh'):''}
    ${action(uiCopy("ui.add-mapping"),'identity-edit','','primary')}</div>`;
  return hero(uiCopy("ui.people-identities"),uiCopy("ui.link-multiple-github-ids-slack-ids-and-slack-names"),controls) +
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.github-slack-mapping")}</h2></div>${entries || `<p class="empty">${uiCopy("ui.incoming-slack-events-are-matched-automatically-when-possible-you")}</p>`}</section>` + (pending?`<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.slack-contacts-without-a-github-link")}</h2></div>${pending}</section>`:'');
}
function slackIdentityProfile(id,known=[]) {
  const profiles=new Map([...state.slackSeen,...known].map(row=>[row.slackId,row]));
  const matches=[...profiles.values()].filter(row=>row.slackId===id || (!id.includes(':') && row.slackId.endsWith(':'+id)));
  return matches.length===1?matches[0]:null;
}
function slackIdentityText(id,known) {
  const profile=slackIdentityProfile(id,known);
  const description=[profile?.displayName,profile?.workspaceName].filter(Boolean);
  return `${description.length?`<span data-no-translate>${description.map(escape).join(' · ')}</span> · `:''}<code>${escape(id)}</code>`;
}
window.addEventListener('error', event => {
  if (!state?.nonce || !event.filename?.endsWith('/app.js')) return;
  void request('diagnostic',{path:'public/app.js',line:event.lineno,error:event.message}).catch(()=>{});
});
function editIdentity(id, member='') {
  const item=state.identities.find(row=>row.id===id);
  const slackMembers=item?.slack || (member?[member]:[]);
  const aliases=item?.aliases?.length?item.aliases:[...new Set(slackMembers.map(slackId=>
    slackIdentityProfile(slackId,item?.slackProfiles)?.displayName).filter(Boolean))];
  openDrawer(item?uiCopy("ui.edit-identity-mapping"):uiCopy("ui.add-identity-mapping"),'',`${slackMembers.length?`<p class="description">${slackMembers.map(slackId=>slackIdentityText(slackId,item?.slackProfiles)).join('<br>')}</p>`:''}<form class="form" data-form="identity" data-id="${escape(id)}">
    <p class="description">${uiCopy("jobs.identityEvidence")}</p>
    <label>${uiCopy("ui.github-id")} <small>${uiCopy("ui.one-per-line")}</small><textarea name="github" required>${escape(item?.github.join('\n'))}</textarea></label>
    <label>${uiCopy("ui.slack-id")} <small>${uiCopy("ui.one-per-line-use-workspace-member-or-member")}</small><textarea name="slack">${escape(item?.slack.join('\n') || member)}</textarea></label>
    <label>${uiCopy("ui.slack-name-2")} <small>${uiCopy("ui.one-per-line-use-the-slack-name-when-the")}</small><textarea name="aliases">${escape(aliases.join('\n'))}</textarea></label>
    <div><button class="button primary">${uiCopy("ui.save-mapping")}</button></div></form>`);
}

function approvalReviewMarkup(item) {
  if (!Object.hasOwn(item,'reviewEvidence')) return '';
  const evidence=item.reviewEvidence;
  const link=(url,text)=>github(url)?`<a href="${github(url)}" target="_blank" rel="noreferrer">${escape(text)} ↗</a>`:escape(text);
  const assessments={addressed:uiCopy("ui.addressed-in-the-diff"),verified:uiCopy("ui.verified-as-addressed"),tracked:uiCopy("ui.follow-up-tracked"),order:uiCopy("ui.merge-order-documented")};
  const assessment=(url,needsCheck)=>{
    const note=evidence?.status==='ok'?evidence.assessments?.[url]:null;
    if (!note && !needsCheck) return '';
    return `<div class="description"><strong>${assessments[note?.status] || uiCopy("ui.needs-verification")}</strong>
      ${note?`<span data-no-translate> · ${escape(note[language])}</span>`:''}
      ${note?.links?.map(ref=>` · ${link(ref.url,ref.label)}`).join('') || ''}
      ${note?.path?`<details><summary>${uiCopy("ui.view-diff-evidence")}</summary><code>${escape(note.path)}</code><pre><code>${escape(note.quote)}</code></pre></details>`:''}</div>`;
  };
  const opinions={APPROVED:uiCopy("ui.approved"),CHANGES_REQUESTED:uiCopy("ui.changes-requested"),COMMENTED:uiCopy("ui.review-submitted"),DISMISSED:uiCopy("ui.review-dismissed")};
  const rows=(evidence?.reviewers || []).map(person=>{
    const open=person.threads.filter(thread=>!thread.resolved).length;
    const review=person.opinion || person.latest;
    const askAgain=evidence.status==='ok' && [
      ...person.threads.filter(thread=>!thread.resolved && !thread.reply),...person.comments,
    ].some(entry=>!Object.hasOwn(assessments,evidence.assessments?.[entry.url]?.status));
    return `<li><strong data-no-translate>@${escape(person.login)}</strong>
      ${review?` · ${opinions[review.state] || uiCopy("ui.review-submitted")} · ${link(review.url,when(review.at))}`:''}
      ${person.threads.length?`<div>${open} ${uiCopy("ui.open")} ${person.threads.length-open} ${uiCopy("ui.resolved")}</div>`:`<div>${uiCopy("ui.no-inline-discussions")}</div>`}
      ${askAgain?`<div class="description">${uiCopy("ui.some-feedback-needs-verification-consider-requesting-another-review")}</div>`:''}
      ${person.threads.length || person.comments.length?`<ul>${person.threads.map(thread=>`<li>
        <span class="chip ${thread.resolved?'approved':'checking'}">${thread.resolved?uiCopy("ui.resolved-2"):uiCopy("ui.open-2")}</span>
        ${thread.reply?`<span class="description">${uiCopy("ui.replied")}</span>`:''}
        ${thread.outdated?`<span class="description">${uiCopy("ui.outdated")}</span>`:''}
        ${thread.text?`<span data-no-translate>${link(thread.url,thread.text)}</span>`:link(thread.url,uiCopy("ui.view-discussion"))}
        ${assessment(thread.url,!thread.resolved && !thread.reply)}</li>`).join('')}
        ${person.comments.map(review=>`<li>${uiCopy("ui.review-message-no-thread-status")} <span data-no-translate>${link(review.url,review.text)}</span>
          ${assessment(review.url,true)}</li>`).join('')}</ul>`:''}
    </li>`;
  }).join('');
  const message=evidence?.status==='head-changed'?uiCopy("ui.the-pr-head-changed-this-brief-is-for-an"):
    evidence?.status==='unavailable'?uiCopy("ui.could-not-verify-github-discussions"):
    evidence?.status==='ok' && !rows?uiCopy("ui.no-other-reviewers-found"):!evidence?uiCopy("ui.waiting-to-sync-github-discussions"):'';
  return `<section class="approval-review-evidence" data-approval-review="${escape(item.id)}">
    <div class="actions"><h4>${uiCopy("ui.other-reviewers-and-discussions")}</h4>${action(uiCopy("ui.refresh-discussions"),'approval-review-refresh',item.id,'ghost')}</div>
    ${message?`<p class="description">${message}</p>`:''}
    ${evidence?.partial?`<p class="description">${uiCopy("ui.some-long-discussions-have-more-replies-open-github-for")}</p>`:''}
    ${evidence?.checked?`<p class="description">${uiCopy("ui.last-verified")} ${when(evidence.checked)}</p>`:''}
    ${rows?`<ul class="details-list">${rows}</ul>`:''}</section>`;
}

function summaryMarkup(item) {
  if (!item) return '';
  const sections=['background','changes','validation'];
  const labels={background:'ui.background',changes:'ui.what-changed',validation:'ui.validation'};
  const sectionText=value=>value.replace(/^(?:(?:为什么需要|改了什么|验证情况|Why it was needed|What changed|Validation)[:：]\s*)/i,'');
  const group=lang=>`<section class="summary-copy" data-summary-language="${lang}" ${lang===language?'':'hidden'}>
    ${sections.map(key=>`<div><h4 data-no-translate>${text(labels[key],lang)}</h4><p data-no-translate>${escape(sectionText(item.summary[lang][key]))}</p></div>`).join('')}</section>`;
  const results=Object.entries(item.counts || {}).map(([key,n])=>escape(key)+' '+n).join(' · ');
  return `<div class="summary"><h3>${uiCopy("ui.approval-brief-2")} ${escape(item.head.slice(0,8))}</h3>
    <p class="description">${item.available ? uiCopy("ui.github-checks")+(results||uiCopy("ui.no-checks-reported")) : uiCopy("ui.github-checks-unavailable")} · ${when(item.checked)}</p>
    <div class="summary-languages">${group(language)}${group(language==='zh'?'en':'zh')}</div>
    ${approvalReviewMarkup(item)}
    ${item.checks?.length?`<details><summary>${uiCopy("ui.show-github-check-evidence")}</summary><ul class="details-list">${item.checks.map(check=>`<li>${github(check.url)?`<a href="${github(check.url)}" target="_blank" rel="noreferrer">${escape(check.name)}</a>`:escape(check.name)} · ${escape(check.result)}</li>`).join('')}</ul></details>`:''}</div>`;
}
const mergeStates={all:uiCopy("ui.all-merge-statuses"),ready:uiCopy("ui.ready-to-merge"),clear:uiCopy("ui.no-conflicts"),conflicting:uiCopy("ui.conflicts"),unknown:uiCopy("ui.awaiting-confirmation"),ended:uiCopy("ui.closed-or-merged")};
const boardEnded=row=>row.state && row.state!=='OPEN';
const boardMergeRank=row=>boardEnded(row)?0:row.stale || row.draft?1:row.merge==='conflicting'?2:row.merge==='unknown'?3:
    row.ready?7:row.approved && row.ci!=='failed'?6:row.ci!=='failed'?5:4;
const boardReviewRank=row=>row.draft?0:row.approved?3:row.authorFollowup || row.decision==='CHANGES_REQUESTED'?1:2;
const boardCIRank={passed:0,none:0,unknown:1,pending:2,failed:3};
const boardSortOptions={
  pr:(a,b)=>a.title.localeCompare(b.title,language,{numeric:true,sensitivity:'base'}),
  merge:(a,b)=>boardMergeRank(b)-boardMergeRank(a),
  source:(a,b)=>Number(Boolean(b.slackSource))-Number(Boolean(a.slackSource)) ||
    (b.slackSource?.at || '').localeCompare(a.slackSource?.at || ''),
  size:(a,b)=>(a.changedLines ?? Number.MAX_SAFE_INTEGER)-(b.changedLines ?? Number.MAX_SAFE_INTEGER),
  review:(a,b)=>boardReviewRank(b)-boardReviewRank(a),
  ci:(a,b)=>(boardCIRank[b.ci] ?? 1)-(boardCIRank[a.ci] ?? 1),
  updated:(a,b)=>b.updated.localeCompare(a.updated),
};
function boardSortHeader(action,sortKey,reverse,ascending=boardSortAscending) {
  const direction=ascending.has(sortKey)!==reverse?'ascending':'descending';
  return (key,name,view)=>{
    const selected=key===sortKey;
    return `<th scope="col" ${selected?`aria-sort="${direction}"`:''}><button type="button" class="column-sort" data-action="${action}" data-id="${key}"${view?` data-sort-view="${view}"`:''}>
      ${name}<span aria-hidden="true">${selected?(direction==='ascending'?'↑':'↓'):'↕'}</span></button></th>`;
  };
}

function boardReviewProgress(row) {
  const pr=trackedPRs.get(row.id);
  if (!row.head || pr?.head!==row.head || boardEnded(row) || row.removed) return '';
  const job=state.activeReviews.find(item=>item.id===row.id);
  if (job && !pr.sourceIncomplete) return job.stage==='publish'?'publishing':'reviewing';
  const draft=state.drafts[row.id];
  if (draft?.head!==row.head || draft.trigger!==pr.triggers?.at(-1)?.id || pr.approvalDismissed) return '';
  if (pr.phase==='approved' && draft.state==='approved') return 'approved';
  return pr.phase==='ready' && draft.state==='draft' && !pr.paused?'ready':'';
}

function boardReviewStatus(row,progress=boardReviewProgress(row)) {
  const followup=!boardEnded(row) && !row.stale && github(row.authorFollowup?.url);
  const tracked=trackedPRs.get(row.id);
  const incomplete=tracked?.sourceIncomplete && tracked.head===row.head && !boardEnded(row);
  const running=incomplete && state.activeReviews.some(job=>job.id===row.id);
  const status=!boardEnded(row) && tracked?.head===row.head?lmcachePolicyMarkup(tracked):'';
  const gates=status && lmcachePendingPolicy(tracked);
  const reviewers=row.reviewers || [];
  const recentReviews=reviewers.map(item=>{
    const url=github(item.commentUrl || item.reviewUrl);
    const at=when(item.lastCommentAt || item.lastReviewAt);
    return `<div class="description"><strong data-no-translate>@${escape(item.login)}</strong> ·
      ${item.lastCommentAt?uiCopy("ui.last-comment"):uiCopy("ui.last-review")} ${url?`<a href="${url}" target="_blank" rel="noreferrer">${at} ↗</a>`:at}</div>`;
  });
  return `${row.approved || progress==='approved'?`<span class="chip approved">${uiCopy(progress==='approved'?'ui.you-approved':'ui.approved')}</span>`:''}
        ${incomplete?chip(tracked.paused?'paused':running?'reviewing':'sourceIncomplete'):followup?`<a class="chip author" href="${followup}" target="_blank" rel="noreferrer">${uiCopy("ui.commented-waiting-for-author")}</a>`:
          row.decision==='CHANGES_REQUESTED'?`<span class="chip author">${uiCopy("ui.changes-requested-2")}</span>`:row.approved || gates || progress?'':uiCopy("ui.pending-review")}
        ${progress && progress!=='approved'?chip(progress):''}
        ${status}
        ${row.draft?'<span class="chip draftPR">Draft PR</span>':''}
        ${recentReviews.slice(0,3).join('')}${recentReviews.length>3?`<details><summary>${uiCopy("ui.more-reviewers")}</summary>${recentReviews.slice(3).join('')}</details>`:''}`;
}
function boardMergeStatus(row) {
  const status=boardEnded(row)?row.state==='MERGED'?uiCopy("ui.merged"):uiCopy("ui.closed"):row.stale?uiCopy("ui.awaiting-confirmation"):row.ready?uiCopy("ui.ready-to-merge"):mergeStates[row.merge];
  const kind=boardEnded(row)?'closed':row.stale||row.merge==='unknown'?'checking':row.ready?'approved':row.merge==='conflicting'?'error':'watching';
  const autoMerge=boardAutoMerge(row);
  const advice=autoMerge==='suggested'?`<span class="chip watching">${uiCopy("ui.auto-merge-suggested")}</span>`:
    autoMerge==='enabled'?`<span class="chip approved">${uiCopy("ui.auto-merge-enabled")}</span>`:'';
  return `<span class="chip ${kind}">${status}</span>${advice?`<div>${advice}</div>`:''}${autoMerge!=='suggested' && !row.stale && row.approved && !row.ready && row.merge==='clear' && !row.draft?
        `<div class="description">${row.fullMissing?uiCopy("ui.missing-full-label"):uiCopy("ui.merge-requirements-remain")}</div>`:''}`;
}
function boardCIStatus(row) {
  const names=row.ci==='pending'?row.ciPending:row.ciFailures;
  return `<span class="chip ${row.ci==='failed'?'error':row.ci==='passed'?'watching':'checking'}">${{failed:uiCopy("ui.required-checks-failed"),passed:uiCopy("ui.required-checks-passed"),pending:uiCopy("ui.required-checks-pending"),none:uiCopy("ui.no-required-checks-reported"),unknown:uiCopy("ui.required-checks-unconfirmed")}[row.ci] || uiCopy("ui.required-checks-unconfirmed")}</span>
        ${names?.length?`<div class="pr-meta">${escape(names.slice(0,2).join(' · '))}</div>`:''}`;
}
function reviewDayDateTimeFields(name, title, value) {
  const [date='', hour='', minute='']=value.split(/[T :]/);
  const options=(count, selected)=>Array.from({length:count},(_,index)=>{
    const choice=String(index).padStart(2,'0');
    return `<option value="${choice}" ${choice===selected?'selected':''}>${choice}</option>`;
  }).join('');
  return `<fieldset>
    <legend>${title}</legend>
    <div class="review-day-date-time">
      <label>${uiCopy("ui.date")}<input type="date" name="${name}Date" value="${escape(date)}" required></label>
      <label>${uiCopy("ui.hour")}<select name="${name}Hour" required><option value="">—</option>${options(24,hour)}</select></label>
      <label>${uiCopy("ui.minute")}<select name="${name}Minute" required><option value="">—</option>${options(60,minute)}</select></label>
    </div>
  </fieldset>`;
}
function reviewDayWindowMarkup(board) {
  const window=board.window;
  if (!window) return '';
  const statuses={unset:uiCopy("ui.no-window-set"),scheduled:uiCopy("ui.waiting-for-the-window"),active:uiCopy("ui.pr-sync-active"),ended:uiCopy("ui.window-ended-pr-sync-stopped")};
  const reportStatuses={pending:uiCopy("ui.report-queued"),running:uiCopy("ui.generating-report"),blocked:uiCopy("ui.report-blocked"),published:uiCopy("ui.report-published")};
  const jobRows=(board.reports || []).map(job=>`<li>${reportStatuses[job.status]} · ${when(job.requestedAt)}
    ${job.partial?uiCopy("ui.interim-report"):''} ${job.url?`<a href="${escape(job.url)}" target="_blank" rel="noreferrer">${uiCopy("ui.open-report")}</a>`:''}
    ${job.error?`<div class="description">${escape(uiCopy(job.error) || job.error)}</div>`:''}</li>`).join('');
  const reportReady=window.id && window.state!=='scheduled' && window.wiki && window.destination && window.repo && window.displayName;
  return `<details class="panel review-day-source" ${!window.id?'open':''}>
    <summary>${uiCopy("ui.window-and-reports")} <span class="description">· ${statuses[window.state]}
      ${window.id?` · <time>${escape(window.startLocal.replace('T',' '))}</time> → <time>${escape(window.endLocal.replace('T',' '))}</time> · <span data-no-translate>${escape(window.timezone)}</span>`:''}
    </span></summary><form class="form review-day-window-form" data-form="review-day-window">
      <label>${uiCopy("ui.time-zone")} <small>${uiCopy("ui.for-example-asia-shanghai")}</small><input name="timezone" value="${escape(window.timezone)}" required></label>
      <div class="review-day-window-dates">
        ${reviewDayDateTimeFields('start',uiCopy("ui.start-date-and-time"),window.startLocal)}
        ${reviewDayDateTimeFields('end',uiCopy("ui.end-date-and-time"),window.endLocal)}
      </div>
      <label>${uiCopy("ui.report-instructions-wiki")}<input type="url" name="wiki" value="${escape(window.wiki)}"></label>
      <label>${uiCopy("ui.report-destination-page")}<input type="url" name="destination" value="${escape(window.destination)}"></label>
      <div class="actions">
      <label>${uiCopy("ui.github-repository")}<select name="repo"><option value="">${uiCopy("ui.choose-a-repository")}</option>${projectOptions().map(repo=>`<option value="${escape(repo)}" ${window.repo===repo?'selected':''}>${escape(repo)}</option>`).join('')}</select></label>
      <label>${uiCopy("ui.report-display-name")}<input name="displayName" maxlength="80" value="${escape(window.displayName)}"></label></div>
      ${check('autoReport',uiCopy("ui.automatically-generate-and-publish-when-the-window-ends"),window.autoReport)}
      <div class="actions"><button class="button primary">${uiCopy("ui.save-window")}</button>
      ${reportReady?action(uiCopy("ui.generate-and-publish-report"),'review-day-report'):`<button type="button" class="button" disabled>${uiCopy("ui.generate-and-publish-report")}</button>`}</div>
      <small>${uiCopy("ui.reports-publish-through-codex-during-the-window-a-manual")}</small>
      ${window.state==='ended' && window.autoReport && !window.autoReportArmed?
        `<small>${uiCopy("ui.report-ended-before-arming")}</small>`:''}
      ${jobRows?`<ul class="details-list">${jobRows}</ul>`:''}
    </form></details>`;
}
function slackIntakeWarning() {
  const {slack,window}=state.reviewDay;
  if (!window?.windowActive) return '';
  const jobs=state.mode==='admin'?state.periodicJobs?.worker:state.periodicJobs?.local;
  const poll=jobs?.find(job=>['syncSlackCodex','syncSlackChannel'].includes(job.id));
  const lastSync=Date.parse(slack.since);
  const delay=2*(poll?.interval || 15*60000);
  const reason=!slack.enabled?'disabled':state.trackingPaused?'paused':state.workerOnline===false?'offline':
    !poll?'missing':poll.summary==='slackCredentialMissing'?'credential':
    poll.summary==='slackReactionFailed'?'reactions':
    poll.status==='failed' && poll.summary!=='slackCodexDMUnavailable'?'failed':
    !Number.isFinite(lastSync)?'unverified':Date.now()-lastSync>delay?'stale':'';
  if (!reason) return '';
  return `<aside class="notice slack-intake-warning" aria-label="Slack"><strong>${uiCopy('slackIntake.title')}</strong>
    <div>${uiCopy('slackIntake.'+reason)}${slack.channel?' · #'+escape(slack.channel):''}</div>
    ${Number.isFinite(lastSync)?`<div>${uiCopy('ui.last-slack-sync')}${when(lastSync)}</div>`:''}</aside>`;
}
function reviewDayPage() {
  const board=state.reviewDay;
  const projects=board.rows.filter(matchesProject);
  if (trendFilter && (trendFilter.windowId!==board.window?.id || trendFilter.project!==selectedProject)) trendFilter=undefined;
  const live=projects.filter(row=>!row.removed && (!trendFilter || trendFilter.ids.has(row.id)));
  const removed=projects.filter(row=>row.removed && !trendFilter);
  const groups={all:uiCopy("ui.all"),small:uiCopy("ui.small-prs-from-the-past-two-weeks"),approved:uiCopy("ui.approved-and-unmerged"),autoMerge:uiCopy("ui.auto-merge-suggested"),removed:uiCopy("ui.removed")};
  const sortKey=Object.hasOwn(boardSortOptions,reviewDaySort)?reviewDaySort:'merge';
  const header=boardSortHeader('review-day-sort',sortKey,reviewDaySortReverse);
  const suggested=live.filter(row=>boardAutoMerge(row)==='suggested');
  const inGroup=reviewDayGroup==='removed'?removed:reviewDayGroup==='autoMerge'?suggested:
    live.filter(row=>reviewDayGroup==='all' || row[reviewDayGroup]);
  const rows=inGroup.filter(row=>reviewDayMerge==='all' || (reviewDayMerge==='ended'?boardEnded(row):
    !boardEnded(row) && (reviewDayMerge==='ready'?row.ready:row.merge===reviewDayMerge)))
    .sort((a,b)=>boardSortOptions[sortKey](a,b)*(reviewDaySortReverse?-1:1) || boardMergeRank(b)-boardMergeRank(a) ||
      b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  const counts={all:live.length,small:live.filter(row=>row.small).length,approved:live.filter(row=>row.approved).length,autoMerge:suggested.length,removed:removed.length};
  const tabs=Object.entries(groups).map(([id,name])=>action(name+' '+counts[id],'review-day-group',id,reviewDayGroup===id?'primary':'')).join('');
  const select=`<select id="review-day-merge" aria-label="${uiCopy("ui.filter-merge-status")}">${Object.entries(mergeStates).map(([id,name])=>
    `<option value="${id}" ${reviewDayMerge===id?'selected':''}>${name}</option>`).join('')}</select>`;
  const list=rows.map(row=>{
    const link=github(row.url);
    const reminder=github(row.reminder);
    const ciReceipt=github(row.ciReminder);
    const own=row.author?.toLowerCase()===state.status.login?.toLowerCase();
    const source=row.slackSource;
    const sourceLabel=source?'Slack: #'+escape(source.channel):'';
    const slackURL=/^https:\/\/[a-zA-Z0-9-]+\.slack\.com\/archives\/[CG][A-Z0-9]+\/p\d+$/.test(source?.url || '')?escape(source.url):'';
    const tracked=state.pullRequests.find(item=>item.id===row.id && item.head===row.head);
    const scope=row.automaticReviewScope;
    const slackAdmitted=source && tracked?.triggers.some(event=>event.kind==='reviewDaySlack' && event.head===row.head);
    const progress=boardReviewProgress(row);
    const queued=tracked && ['queued','checking'].includes(tracked.phase) && state.quotaExempt.includes(row.id);
    return `<tr ${searchAttributes(row,boardSearch(row,source?['slack', ...(row.githubSource?['github']:[])]:['github']))}>
      <td><input type="checkbox" data-review-day-select="${escape(row.id)}" aria-label="${escape(label(row))}" ${reviewDaySelection.has(row.id)?'checked':''}></td>
      <td><a class="pr-title" href="${link}" target="_blank" rel="noreferrer" data-no-translate>${escape(row.title)} ↗</a>
        <div class="pr-meta">${escape(label(row))}${row.author?' · @'+escape(row.author):''} · ${escape(row.baseRef)}</div>
        ${action(uiCopy("ui.details"),'detail',row.id,'ghost')}${action(row.removed?uiCopy("ui.restore"):uiCopy("ui.remove"),'review-day-remove',row.id,'ghost review-day-row-remove')}</td>
      <td>${source?`${slackURL?`<a href="${slackURL}" target="_blank" rel="noreferrer" data-no-translate>${sourceLabel} ↗</a>`:sourceLabel}
        ${row.githubSource?' · GitHub':''}${source.name?`<div class="pr-meta">${escape(source.name)}</div>`:''}`:'GitHub'}${requestSourceMarkup(row.id)}</td>
      <td>${row.changedLines ?? '—'}</td>
      <td>${scope && !progress?`${chip('oversize')}${automaticReviewScopeMarkup(scope.changedLines,scope.countedLines,scope.limit)}`:boardReviewStatus(row,progress)}</td>
      <td>${boardMergeStatus(row)}</td>
      <td>${boardCIStatus(row)}
        ${ciPlanMarkup(row.validation)}
        ${row.canAnalyzeCI && !row.removed?action(row.validation?uiCopy("ui.reanalyze-ci-scope"):uiCopy("ui.analyze-ci-scope"),'review-day-ci-plan',row.id,'ghost'):''}</td>
      <td>${when(row.updated)}</td>
      <td><div class="row-actions">${row.removed || boardEnded(row)?'':`
        ${progress==='ready'?action(uiCopy('ui.view-draft'),'detail',row.id,'ghost'):
          progress?'':scope && !own?action(uiCopy("ui.review-now"),'review-day-queue',row.id,'ghost'):
          slackAdmitted?action(uiCopy("ui.slack-priority-no-quota-charge"),'show-quota-free','','ghost'):
          queued?`<span class="chip watching">${uiCopy("ui.queued-for-review")}</span>`:!own && !row.draft && !lmcachePendingPolicy(tracked)?action(uiCopy("ui.queue-for-review-no-quota-charge"),'review-day-queue',row.id,'ghost'):''}
        ${row.merge==='conflicting' && !row.stale?(reminder?`<a href="${reminder}" target="_blank" rel="noreferrer">${uiCopy("ui.view-conflict-reminder")}</a>`:
          own?`<a href="${link}" target="_blank" rel="noreferrer">${uiCopy("ui.resolve-conflicts-on-github")}</a>`:action(uiCopy("ui.ask-author-to-resolve-conflicts"),'review-day-conflict',row.id,'ghost')):
          row.ready?`<a href="${link}" target="_blank" rel="noreferrer">${uiCopy("ui.merge-on-github")}</a>`:''}
        ${row.ci==='failed' && !row.stale && !own?(ciReceipt?`<a href="${ciReceipt}" target="_blank" rel="noreferrer">${uiCopy("ui.asked-the-author-to-check-ci-2")}</a>`:
          action(uiCopy("ui.ask-author-to-check-ci"),'review-day-ci',row.id,'ghost')):''}`}</div></td>
      </tr>`;
  }).join('');
  const canSync=board.window?.windowActive && !board.discovering;
  const refresh=`<button type="button" class="button primary" data-action="review-day-sync" ${canSync?'':'disabled'}
    ${board.window?.windowActive?'':`title="${translate(uiCopy("ui.pr-sync-is-available-during-the-review-day-window"))}"`}>
    ${board.discovering?uiCopy("ui.importing-prs"):uiCopy("ui.import-prs")}</button>`;
  const slack=board.slack;
  const slackStatus=!slack.enabled?uiCopy("ui.slack-import-is-off"):!slack.windowActive?uiCopy("ui.outside-the-import-window"):
    slack.since?uiCopy("ui.last-slack-sync")+when(slack.since):uiCopy("ui.waiting-for-the-first-sync-in-this-window");
  const sources=board.slackWorkspaces.length?`<details class="panel review-day-source" ${slack.enabled?'open':''}>
    <summary>${uiCopy("ui.slack-pr-source")} <span class="description">· ${slackStatus}</span></summary>
    <form class="form" data-form="review-day-slack">
      <label><input name="enabled" type="checkbox" ${slack.enabled?'checked':''}>${uiCopy("ui.prioritize-new-prs-shared-in-the-slack-channel")}</label>
      <label>${uiCopy("ui.slack-workspace")}<select name="workspace">${board.slackWorkspaces.map(item=>`<option value="${escape(item.workspace)}" ${slack.workspace===item.workspace?'selected':''}>${escape(item.name)}</option>`).join('')}</select></label>
      <label>${uiCopy("ui.slack-channel")} <small>${uiCopy("ui.channel-name-or-id")}</small><input name="channel" value="${escape(slack.channel)}" required></label>
      <div><button class="button">${uiCopy("ui.save-slack-source")}</button></div>
    </form></details>`:'';
  return hero(uiCopy('ui.review-day-page'),uiCopy("ui.automatically-import-github-and-slack-prs-during-the-configured"),refresh)+slackIntakeWarning()+reviewDayWindowMarkup(board)+sources+
    (board.error?`<p class="notice">${escape(board.error)}</p>`:'')+
    reviewDayCharts(board)+
    (trendFilter?`<div id="trend-filter" tabindex="-1" class="notice actions">${chartModule.seriesNames[trendFilter.key]} · ${uiCopy('ui.through')} ${new Intl.DateTimeFormat(language,{timeZone:board.window.timezone,dateStyle:'short',timeStyle:'short'}).format(trendFilter.through)} · ${live.length}
      ${action(uiCopy('ui.clear-trend'),'clear-trend')}</div>`:'')+
    `<section class="panel"><div class="panel-heading"><div class="actions">${tabs}
      ${list?`<button type="button" id="review-day-remove-selected" class="button" data-action="review-day-remove" disabled>${reviewDayGroup==='removed'?uiCopy("ui.restore-selected"):uiCopy("ui.remove-selected")}<span></span></button>`:''}</div>
      <div class="queue-tools">${select}${toolsMarkup()}</div></div>
      ${list?`<div class="table-wrap"><table class="review-day-table"><thead><tr><th scope="col"><input type="checkbox" id="review-day-select-all" aria-label="${uiCopy("ui.select-visible-prs")}"></th>
        ${header('pr',uiCopy('ui.pull-request'))}${header('source',uiCopy("ui.source"))}${header('size',uiCopy("ui.changed-lines"))}${header('review',uiCopy("ui.review-status"))}
        ${header('merge',uiCopy("ui.merge-status"))}${header('ci','CI')}${header('updated',uiCopy("ui.last-activity"))}<th scope="col">${uiCopy("ui.next-step")}</th></tr></thead><tbody>${list}</tbody></table></div>`:
      `<p class="empty">${!board.configured?uiCopy("ui.add-a-github-repository-in-projects"):board.running?uiCopy("ui.loading-github-pull-requests"):uiCopy("ui.no-prs-match-these-filters")}</p>`}</section>
      <p class="sync-note">${uiCopy("ui.last-import")} ${when(board.lastDiscovery)} ${uiCopy("ui.status-refresh")} ${when(board.lastSync)}</p>`;
}
const approvalBadge=(key,kind)=>`<span class="chip ${kind}">${uiCopy(key)}</span>`;
const approvalManualMerge=status=>status?.ready && status.autoMerge===false;
function approvalNeedsMe(item) {
  const status=item.prStatus;
  if (item.statusUnavailable || status?.state!=='open') return false;
  return item.myReviewRequested || approvalManualMerge(status) || (item.own && (status.conflict ||
    status.requiredCI?.ci==='failed' || status.decision==='CHANGES_REQUESTED'));
}
function approvalMergeMarkup(item) {
  const status=item.prStatus;
  if (!status || status.state==='unknown') return approvalBadge('ui.awaiting-confirmation','checking');
  if (status.state==='merged' || status.state==='closed') return approvalBadge('ui.'+status.state,'closed');
  const merge=status.draft?['ui.still-a-draft','checking']:status.conflict?['ui.conflicts','error']:
    status.decision==='CHANGES_REQUESTED'?['ui.changes-requested','error']:
    status.decision==='REVIEW_REQUIRED'?['ui.pending-review','checking']:
    !item.statusUnavailable && approvalManualMerge(status)?['approval.manualMerge','approved']:
    status.ready?['ui.ready-to-merge','approved']:
    status.requiredCI?.ci==='failed'?['ui.blocked','error']:
    status.requiredCI?.ci==='pending'?['ui.waiting-for-ci','checking']:
    status.merge==='BLOCKED'?['ui.merge-requirements-remain','checking']:['ui.open-2','watching'];
  return approvalBadge(...merge);
}
function approvalAutoMergeMarkup(status) {
  if (['merged','closed'].includes(status?.state)) return '—';
  return status?.autoMerge===true?approvalBadge('ui.auto-merge-enabled','approved'):
    status?.autoMerge===false?approvalBadge('approval.autoMergeOff','watching'):
    approvalBadge('approval.autoMergeUnknown','checking');
}
function approvalCIMarkup(status) {
  const required=status?.requiredCI || {};
  const rollup={FAILURE:'failed',ERROR:'failed',SUCCESS:'passed',PENDING:'pending',EXPECTED:'pending'}[status?.ciRollup] ||
    (required.ci==='none' && !status?.ciRollup?'none':'unknown');
  const tone={failed:'error',passed:'approved',pending:'checking',none:'watching',unknown:'checking'};
  return `<div class="approval-ci">${boardCIStatus(required)}${approvalBadge('approval.ci.'+rollup,tone[rollup])}</div>`;
}
function approvalStatusUpdated(item) {
  const status=item.prStatus;
  if (status?.state==='merged' || status?.state==='closed') {
    const merged=status.state==='merged';
    const at=merged?status.mergedAt:status.closedAt;
    const label=uiCopy(merged?'approval.mergedAt':'approval.closedAt');
    const event=label+' · '+when(at);
    return item.statusUnavailable?event+' · '+uiCopy('approval.lastKnown'):event;
  }
  return item.statusUnavailable?uiCopy(item.prStatus?'approval.lastKnown':'approval.refreshUnavailable'):
    status?.checkedAt?uiCopy('approval.checkedAt')+' · '+when(status.checkedAt):uiCopy('ui.awaiting-confirmation');
}
function approvalsPage() {
  const projectItems=state.approvals.filter(matchesProject);
  const items=hideMergedApprovals ? projectItems.filter(item=>item.prStatus?.state!=='merged') : projectItems;
  const mine=items.filter(item=>item.own);
  const needsMe=items.filter(approvalNeedsMe);
  const views={all:items,mine,needsMe};
  const visible=views[approvalFilter].slice();
  sortTable(visible,'approvals',{pr:item=>item.title || label(item),updated:item=>item.checked});
  const rows=visible.map(item=>`<tr data-approval-row="${escape(item.id)}"><td>
    <button class="link-button pr-title" data-action="approval-detail" data-id="${escape(item.id)}">${escape(item.title || label(item))}</button>
    <div class="pr-meta">${escape(label(item))} ${item.own?approvalBadge('approval.authoredByMe','watching'):''}
    ${item.myReviewRequested && item.prStatus?.state==='open' && !item.statusUnavailable?approvalBadge('approval.reviewRequested','checking'):''}</div>
    ${item.url?external(item.url,'GitHub'):''}${requestSourceMarkup(item.id,'GitHub')}</td>
    <td>${approvalMergeMarkup(item)}<div class="pr-meta">${approvalStatusUpdated(item)}</div></td>
    <td>${approvalAutoMergeMarkup(item.prStatus)}</td><td>${approvalCIMarkup(item.prStatus)}</td>
    <td>${when(item.checked)}</td><td>${action(uiCopy("ui.view-bilingual-brief"),'approval-detail',item.id)}</td></tr>`).join('');
  const filters=Object.entries(views).map(([view,list])=>`<button type="button" data-action="approval-filter" data-id="${view}"
    class="button ${view===approvalFilter?'primary':''}" aria-pressed="${view===approvalFilter}">
    ${uiCopy('approval.filter.'+view)} · ${list.length}</button>`).join('')+
    `<button type="button" data-action="approval-hide-merged" class="button ${hideMergedApprovals?'primary':''}"
      aria-pressed="${hideMergedApprovals}">${uiCopy('approval.filter.hideMerged')}</button>`;
  return hero(uiCopy("ui.approval-brief"),uiCopy("ui.automatically-capture-the-background-changes-and-validation-after-approval"))+
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.available-briefs")}</h2><div class="actions">${filters}</div></div>
    ${rows?`<div class="table-wrap"><table class="approval-table"><thead><tr>
    ${tableHeader('approvals','pr',uiCopy('ui.pull-request'))}<th scope="col">${uiCopy("ui.merge-status")}</th>
    <th scope="col">${uiCopy('approval.autoMerge')}</th><th scope="col">CI</th>
    ${tableHeader('approvals','updated',uiCopy("ui.summary-updated"))}<th scope="col">${uiCopy("ui.actions")}</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`:`<p class="empty">${uiCopy(projectItems.length?'approval.noMatchingBriefs':'ui.briefs-are-generated-after-approval')}</p>`}</section>`;
}
const incidentKinds={all:uiCopy("ui.all"),flaky:uiCopy("ui.likely-flaky"),failure:uiCopy("ui.test-or-build-failure"),unknown:uiCopy("ui.cause-unconfirmed-2")};
function ciIncidentsPage() {
  const groups=(state.ciIncidents || []).filter(matchesProject);
  const filters=Object.entries(incidentKinds).map(([kind,label])=>
    action(label+' '+groups.filter(group=>kind==='all' || group.kind===kind).length,'ci-incident-filter',kind,ciIncidentFilter===kind?'primary':'')).join('');
  const ciLink=url=>github(url) || (/^https:\/\/(?:buildkite\.com\/|[\w-]+\.atlassian\.net\/browse\/)/i.test(url || '')?escape(url):'');
  const external=(url,label)=>ciLink(url)?`<a href="${ciLink(url)}" target="_blank" rel="noreferrer">${label} ↗</a>`:'';
  const task=(group,kind,create,open,available)=>{
    const receipt=group[kind];
    if (receipt?.url) return external(receipt.url,open);
    if (receipt?.pending) return `<span class="chip checking">${kind==='jira'?uiCopy("ui.waiting-for-codex-to-create-jira-issue"):uiCopy("ui.creation-result-needs-verification")}</span>`;
    return available?action(create,'ci-incident-'+kind,group.id,'ghost'):
      `<button class="button ghost" type="button" disabled>${create}</button>`;
  };
  const list=groups.filter(group=>ciIncidentFilter==='all' || group.kind===ciIncidentFilter).map(group=>{
    const prs=new Set(group.rows.map(row=>row.pr));
    return `<details class="ci-incident" data-ci-incident="${escape(group.id)}" ${openCIIncidents.has(group.id)?'open':''}><summary><strong data-no-translate>${escape(group.name)}</strong>
      <span class="chip ${group.kind==='flaky'?'checking':'error'}">${incidentKinds[group.kind]}</span>
      <span class="description">${prs.size} ${uiCopy("ui.affected-prs")} ${when(group.at)}</span></summary>
      ${group.signature?`<p class="description" data-no-translate>${escape(group.signature)}</p>`:''}
      <ul class="details-list">${group.rows.map(row=>{
        const failure=row.check;
        const diagnosis=ciOrigin[failure.conclusion.origin] || ciOrigin.unknown;
        return `<li>${external('https://github.com/'+row.repo+'/pull/'+row.number,escape(label(row)))}
          · <code>${escape(row.head.slice(0,8))}</code> · ${row.active?uiCopy("ui.last-seen-failing"):uiCopy("ui.no-longer-current")}
          · ${diagnosis} ${external(failure.url,uiCopy("ui.open-failure-log"))}
          ${action(uiCopy("ui.details"),'detail',row.pr,'ghost')}${requestSourceMarkup(row.pr)}
          ${failure.step?`<div data-no-translate>${escape(failure.step)}</div>`:''}
          ${failure.test?`<div><code>${escape(failure.test)}</code></div>`:''}
          ${failure.conclusion.changedFile?`<div><code>${escape(failure.conclusion.changedFile)}</code></div>`:''}
          ${(failure.conclusion.witnesses || []).slice(0,3).map(witness=>external(witness.url,witness.kind==='base'?uiCopy("ui.base-branch-run"):uiCopy("ui.other-pr-run-2"))).join(' · ')}
        </li>`;
      }).join('')}</ul>
      <div class="actions">${group.goodSecond?.url?external(group.goodSecond.url,group.goodSecond.linked?uiCopy("ui.view-good-second-sub-issue"):uiCopy("ui.view-created-issue")):''}
        ${group.goodSecond?.linked?'':group.goodSecond?.pending?`<span class="chip checking">${uiCopy("ui.creation-result-needs-verification")}</span>`:group.canIssue && group.goodSecondParent?action(group.goodSecond?.url?uiCopy("ui.retry-sub-issue-link"):uiCopy("ui.create-good-second-sub-issue"),'ci-incident-good-second',group.id,'ghost'):''}
        ${task(group,'issue',uiCopy("ui.create-github-issue"),uiCopy("ui.open-github-issue"),group.canIssue)}
        ${task(group,'fix',uiCopy("ui.submit-fix-pr"),uiCopy("ui.open-fix-pr"),group.canFix)}
        ${task(group,'jira',uiCopy("ui.create-jira-issue"),uiCopy("ui.open-jira-issue"),group.canJira)}</div>
      ${group.goodSecondParent?`<p class="description">${uiCopy('ui.good-second-parent')} · ${external(group.goodSecondParent.url,escape(group.goodSecondParent.repo+'#'+group.goodSecondParent.number))}</p>`:''}
      ${group.goodSecond?.error?`<p class="notice">${escape(group.goodSecond.error)}</p>`:''}
      ${group.jira?.error?`<p class="notice">${escape(group.jira.error)}</p>`:''}
      ${!group.canFix || !group.canJira?`<p class="description">${!group.canFix?uiCopy("ui.automatic-repairs-require-a-reproducible-failure-on-the-base"):''}
        ${!group.canJira?uiCopy("ui.configure-a-jira-destination-project"):''}</p>`:''}
    </details>`;
  }).join('');
  return hero(uiCopy('ui.failed-ci-page'),uiCopy("ui.only-failed-required-checks-expand-a-group-for-affected"),action(uiCopy("ui.configure-good-second-parent"),'ci-good-second-config')+action(uiCopy("ui.configure-jira-destination"),'ci-jira-config'))+
    `<section class="panel"><div class="panel-heading"><div class="actions">${filters}</div></div>
      ${list || `<p class="empty">${uiCopy("ui.no-matching-ci-findings")}</p>`}</section>`;
}
function editGoodSecondParent() {
  const repos=projectOptions(),repo=selectedProject || repos[0] || '';
  openDrawer(uiCopy("ui.configure-good-second-parent"),'',`<form class="form" data-form="ci-good-second-settings">
    <label>${uiCopy("ui.github-repository")}<select name="repo">${repos.map(item=>`<option value="${escape(item)}" ${item===repo?'selected':''}>${escape(item)}</option>`).join('')}</select></label>
    <label>${uiCopy("ui.parent-issue-url")}<input name="url" type="url" value="${escape(state.ciGoodSecondParents?.[repo]?.url || '')}" placeholder="https://github.com/owner/repo/issues/123"></label>
    <button class="button primary">${uiCopy("ui.save")}</button></form>`);
}
function editCIJira() {
  const repos=projectOptions();
  const repo=selectedProject || repos[0];
  const jira=state.ciJiraTargets?.[repo];
  openDrawer(uiCopy("ui.configure-jira-destination"),'',`<form class="form" data-form="ci-jira-settings">
    <label>${uiCopy("ui.github-repository")}<select name="repo" required>${repos.map(item=>`<option ${item===repo?'selected':''} value="${escape(item)}">${escape(item)}</option>`).join('')}</select></label>
    <label>${uiCopy("ui.jira-site")}<input type="url" name="url" value="${escape(jira?.url)}" placeholder="https://example.atlassian.net" required></label>
    <label>${uiCopy("ui.jira-project-key")}<input name="project" value="${escape(jira?.project)}" placeholder="PROJECT" required></label>
    <label>${uiCopy("ui.jira-issue-type")}<input name="issueType" value="${escape(jira?.issueType || 'Bug')}" required></label>
    <p class="description">${uiCopy("ui.uses-the-atlassian-connection-in-codex")}</p>
    <div><button class="button primary">${uiCopy("ui.save-jira-destination")}</button></div></form>`);
}
const assignedAdvice={
  merge:['merge','approved',uiCopy("ui.recommend-merging"),uiCopy("ui.binding-approval-and-merge-requirements-satisfied")],
  empty:['close','error',uiCopy("ui.recommend-closing"),uiCopy("ui.no-file-changes-remain")],
  inactiveDraft:['close','checking',uiCopy("ui.check-before-closing"),uiCopy("ui.draft-inactive-beyond-your-tracking-window")],
  inactiveConflict:['close','checking',uiCopy("ui.check-before-closing"),uiCopy("ui.conflicts-and-no-updates-within-your-tracking-window")],
  unknown:['wait','checking',uiCopy("ui.awaiting-confirmation"),uiCopy("ui.github-status-needs-refreshing")],
  draft:['wait','checking',uiCopy("ui.waiting-for-author"),uiCopy("ui.still-a-draft")],
  conflict:['wait','error',uiCopy("ui.waiting-for-author"),uiCopy("ui.merge-conflicts-need-resolving")],
  failedCI:['wait','error',uiCopy("ui.waiting-for-ci"),uiCopy("ui.required-checks-failed")],
  author:['wait','author',uiCopy("ui.waiting-for-author"),uiCopy("ui.changes-requested-2")],
  pendingCI:['wait','checking',uiCopy("ui.waiting-for-ci"),uiCopy("ui.required-checks-pending")],
  full:['wait','checking',uiCopy("ui.waiting-for-full-validation"),uiCopy("ui.missing-full-label")],
  review:['wait','reviewer',uiCopy("ui.pending-review"),uiCopy("ui.no-binding-approval-yet")],
  blocked:['wait','checking',uiCopy("ui.blocked"),uiCopy("ui.merge-requirements-remain")],
};
const assignedRecommendationRank={merge:4,empty:3,inactiveDraft:2,inactiveConflict:2,unknown:0};
const compareAssignedAdvice=(a,b)=>(assignedRecommendationRank[b.recommendation] ?? 1)-(assignedRecommendationRank[a.recommendation] ?? 1);
function assignedPage() {
  const board=state.assigned;
  const projects=board.rows.filter(matchesProject);
  const groups={all:uiCopy("ui.all"),merge:uiCopy("ui.ready-to-merge"),close:uiCopy("ui.recommend-closing"),wait:uiCopy("ui.needs-follow-up")};
  const group=row=>assignedAdvice[row.recommendation][0];
  const sortKey=Object.hasOwn(boardSortOptions,assignedSort)?assignedSort:'recommendation';
  const sort=sortKey==='recommendation'?compareAssignedAdvice:boardSortOptions[sortKey];
  const header=boardSortHeader('assigned-sort',sortKey,assignedSortReverse);
  const rows=projects.filter(row=>assignedGroup==='all' || group(row)===assignedGroup)
    .sort((a,b)=>sort(a,b)*(assignedSortReverse?-1:1) || compareAssignedAdvice(a,b) ||
      boardMergeRank(b)-boardMergeRank(a) || boardSortOptions.updated(a,b) || a.id.localeCompare(b.id));
  const filters=Object.entries(groups).map(([id,name])=>action(name+' '+projects.filter(row=>id==='all' || group(row)===id).length,
    'assigned-group',id,assignedGroup===id?'primary':'')).join('');
  const jobs=new Map(state.activeReviews.map(item=>[item.id,item]));
  const tracked=new Map(state.pullRequests.map(item=>[item.id,item]));
  const exempt=new Set(state.quotaExempt);
  const list=rows.map(row=>{
    const link=github(row.url);
    const [,tone,title,detail]=assignedAdvice[row.recommendation];
    const job=jobs.get(row.id);
    const pr=tracked.get(row.id);
    const queued=pr && pr.head===row.head && ['queued','checking','ready'].includes(pr.phase) && exempt.has(row.id);
    const own=row.author?.toLowerCase()===board.login.toLowerCase();
    const blocked=pr?.phase==='paused' || state.config.ignore.some(login=>login.toLowerCase()===row.author?.toLowerCase());
    const review=job?`<span class="chip reviewing">${job.stage==='publish'?uiCopy("ui.publishing"):uiCopy("ui.reviewing")}</span>`:
      queued?`<span class="chip watching">${pr.phase==='ready'?uiCopy("ui.draft-ready"):uiCopy("ui.queued-for-review")}</span>`:
      own?`<span class="description">${uiCopy("ui.own-pr")}</span>`:blocked?`<span class="chip paused">${pr?.phase==='paused'?uiCopy("ui.paused"):uiCopy("ui.ignored")}</span>`:
      row.draft?'':action(uiCopy("ui.review-now-no-quota-charge"),'assigned-queue',row.id,'ghost');
    return `<tr ${searchAttributes(row,{...boardSearch(row,['assigned','github'],[board.login]),quotaFree:exempt.has(row.id),running:Boolean(job)})}>
      <td><a class="pr-title" href="${link}" target="_blank" rel="noreferrer" data-no-translate>${escape(row.title)} ↗</a>
        <div class="pr-meta">${escape(label(row))}${row.author?' · @'+escape(row.author):''} · ${escape(row.baseRef)}</div>${requestSourceMarkup(row.id,uiCopy("ui.github-assignment"))}</td>
      <td><span class="chip ${tone}">${title}</span><div class="description">${detail}</div></td>
      <td>${row.changedLines ?? '—'}</td><td>${boardReviewStatus(row)}</td><td>${boardMergeStatus(row)}</td><td>${boardCIStatus(row)}</td>
      <td>${when(row.updated)}</td><td><div class="row-actions">${action(uiCopy("ui.details"),'detail',row.id,'ghost')}${review}
        ${group(row)==='merge'?`<a href="${link}" target="_blank" rel="noreferrer">${uiCopy("ui.merge-on-github")}</a>`:
          group(row)==='close'?`<a href="${link}" target="_blank" rel="noreferrer">${uiCopy("ui.check-on-github")}</a>`:''}</div></td>
    </tr>`;
  }).join('');
  const refresh=`<button type="button" class="button primary" data-action="assigned-sync" ${board.running?'disabled':''}>
    ${board.running?uiCopy("ui.refreshing"):uiCopy("ui.refresh-assigned-prs")}</button>`;
  return hero(uiCopy("ui.assigned-to-me"),uiCopy("ui.track-open-prs-assigned-to-you-and-see-suggested"),refresh)+
    (board.error?`<p class="notice">${escape(board.error)}</p>`:'')+
    `<section class="panel"><div class="panel-heading"><div class="actions">${filters}</div><div class="queue-tools">${toolsMarkup()}</div></div>
      ${list?`<div class="table-wrap"><table class="assigned-table"><thead><tr>
        ${header('pr',uiCopy('ui.pull-request'))}${header('recommendation',uiCopy("ui.recommendation"))}${header('size',uiCopy("ui.changed-lines"))}${header('review',uiCopy("ui.review-status"))}
        ${header('merge',uiCopy("ui.merge-status"))}${header('ci','CI')}${header('updated',uiCopy("ui.last-activity"))}<th scope="col">${uiCopy("ui.next-step")}</th></tr></thead><tbody>${list}</tbody></table></div>`:
        `<p class="empty">${!board.configured?uiCopy("ui.add-a-github-repository-in-projects"):board.running?uiCopy("ui.loading-github-pull-requests"):uiCopy("ui.no-prs-match-these-filters")}</p>`}</section>
      <p class="sync-note">${uiCopy("ui.status-refresh-2")} ${when(board.lastSync)}</p>`;
}
async function updateApprovalReviewDrawer(id,force=false) {
  await request('approval-review-refresh',{id,force});
  await refresh();
  const section=drawer.querySelector('[data-approval-review]');
  const item=state.approvals.find(x=>x.id===id);
  if (drawer.open && section?.dataset.approvalReview===id && item) {
    section.outerHTML=approvalReviewMarkup(item);
    displayLanguage(drawer);
  }
}
function approvalDetail(id) {
  const item=state.approvals.find(x=>x.id===id);
  if (!item) return;
  const link=github(item.url);
  openDrawer(item.title,(link?`<a href="${link}" target="_blank" rel="noreferrer">${escape(label(item))} ↗</a>`:'')+
    requestSourceMarkup(id,'GitHub'),summaryMarkup(item),`<div class="pr-status">
    ${item.own?approvalBadge('approval.authoredByMe','watching'):''}${approvalMergeMarkup(item)}
    ${approvalAutoMergeMarkup(item.prStatus)}${approvalCIMarkup(item.prStatus)}
    <span class="pr-meta">${approvalStatusUpdated(item)}</span></div>`);
  attachPRContext(id);
  if (Object.hasOwn(item,'reviewEvidence')) void updateApprovalReviewDrawer(id).catch(error=>toast(error.message));
}
function connectionGuide(name) {
  const form=(id,fields)=>state.mode==='admin'?'':`<form class="form" data-form="connection" data-id="${id}">${fields}
    <p class="description">${uiCopy("ui.credentials-stay-on-this-mac-blank-fields-keep-saved")}</p><div><button class="button primary">${uiCopy("ui.save-and-reconnect")}</button></div></form>`;
  const guide={
    GitHub:[uiCopy("ui.run-gh-auth-login-in-terminal-follow-the-prompts"),'https://cli.github.com/manual/gh_auth_login'],
    Codex:[uiCopy("ui.run-codex-login-in-terminal-then-choose-codex-as"),'https://developers.openai.com/codex/cli'],
    'Claude Code':[uiCopy('connections.claudeGuide'),'https://code.claude.com/docs/en/setup'],
    Doubao:[uiCopy('connections.doubaoGuide'),'https://www.npmjs.com/package/@bytedance/doubao-cli'],
    Slack:state.connections.slackBridgeConfigured
      ? [uiCopy("ui.sync-pr-links-from-channel-mentions-and-one-to"),'']
      : [uiCopy("ui.create-a-slack-app-enable-socket-mode-and-create"),'https://docs.slack.dev/apis/events-api/using-socket-mode/',
      form('slack',`<label>${uiCopy("ui.slack-app-token")}<input name="app" type="password" placeholder="xapp-…" autocomplete="off"></label>
        <label>${uiCopy("ui.my-slack-ids")} <small>${uiCopy("ui.use-commas-between-ids")}</small><input name="members" value="${escape(state.connections.slackMembers)}"></label>
        <label>${uiCopy("ui.slack-bot-token")} <small>${uiCopy("ui.optional-for-matching-github-identities")}</small><input name="bot" type="password" placeholder="xoxb-…" autocomplete="off"></label>`)],
    'Volcano Ark':[uiCopy("ui.enable-a-model-and-create-an-api-key-in"),'https://console.volcengine.com/ark/region%3Acn-beijing/docs/compatible-with-openai-sdk',
      form('doubao',`<label>${uiCopy("ui.api-key")}<input name="key" type="password" autocomplete="off"></label><label>${uiCopy("ui.model-or-endpoint-id")}<input name="model"></label>`)],
    Buildkite:[uiCopy("ui.create-an-api-token-with-read-access-to-builds"),'https://buildkite.com/docs/apis/managing-api-tokens',
      form('buildkite','<label>Buildkite API Token<input name="token" type="password" autocomplete="off"></label>')],
    Jira:[uiCopy("ui.uses-the-atlassian-connection-in-codex"),'',action(uiCopy("ui.configure-jira-destination"),'ci-jira-config')],
    'Jira CLI':[uiCopy('connections.jiraCliGuide'),'https://developer.atlassian.com/cloud/acli/guides/install-macos/'],
    'Buildkite CLI':[uiCopy('connections.buildkiteCliGuide'),'https://buildkite.com/docs/platform/cli/installation'],
    WorkBuddy:[uiCopy('connections.workbuddyGuide'),'https://www.codebuddy.cn/docs/cli/installation'],
  }[name];
  if (!guide) return;
  const toolId=connectionToolIds[name];
  const cliNames={github:'gh',codex:'codex',claude:'claude',doubao:'doubao',workbuddy:'codebuddy',jira:'acli',buildkite:'bk'};
  const installedPath=state.connections.installedTools?.[toolId] || cliNames[toolId];
  const loginArguments={github:' auth login --hostname github.com --web',codex:' login',claude:' auth login',doubao:' login',workbuddy:'',jira:' jira auth login --web',buildkite:' auth login'};
  const loginCommand=installedPath ? "'"+installedPath.replaceAll("'","'\\''")+"'"+loginArguments[toolId] : '';
  openDrawer(name,'',`<p class="description">${escape(guide[0])}</p>
    <p class="description">${uiCopy('connections.aiHelp')}</p>
    ${state.mode==='admin'?`<p class="description">${uiCopy('connections.admin')}</p>`:''}
    ${toolId?`<p>${uiCopy('connections.auth.'+connectionToolStatus(toolId))}</p>`:''}
    <div class="actions">${connectionToolActions(name)}</div>
    ${loginCommand?`<p><code>${escape(loginCommand)}</code></p>`:''}
    ${guide[1]?`<a href="${guide[1]}" target="_blank" rel="noreferrer">${uiCopy("ui.open-official-setup-guide")}</a>`:''}${guide[2]||''}`);
}
function projectPage() {
  const rows=projectOptions().map(repo=>{
    const item=state.config.projects[repo.toLowerCase()] || {repo,review:true,author:true,days:null};
    return `<div class="rule"><span class="tag">${item.days || state.config.days} ${uiCopy("ui.label-3")}</span>
      <div><p><strong>${escape(repo)}</strong></p><small>${item.review?uiCopy("ui.review-enabled"):uiCopy("ui.review-disabled")} · ${item.author?uiCopy("ui.author-tracking-enabled"):uiCopy("ui.author-tracking-disabled")}</small></div>
      <div class="actions">${action(uiCopy("ui.edit"),'project-edit',repo)}${action(uiCopy("ui.remove"),'project-remove',repo,'ghost danger')}</div></div>`;
  }).join('');
  return hero(uiCopy("ui.projects"),uiCopy("ui.set-tracking-options-for-each-github-repository"),action(uiCopy("ui.add-project"),'project-edit','','primary'))+
    `<section class="panel"><div class="panel-heading"><h2>${uiCopy("ui.github-projects")}</h2></div>${rows||`<p class="empty">${uiCopy("ui.no-projects-configured")}</p>`}</section>`;
}
function editProject(repo) {
  const item=state.config.projects[repo.toLowerCase()] || {repo,review:true,author:true};
  const followup=state.authorFollowupPolicies?.[repo.toLowerCase()] || state.authorFollowupDefaults;
  const selectFollowup=(name,label,values)=>`<label>${uiCopy('authorFollowup.'+label)}<select name="${name}">
    ${values.map(value=>`<option value="${value}" ${followup?.[name]===value?'selected':''}>${uiCopy('authorFollowup.'+(name==='selfReview' && value==='off'?'selfOff':value))}</option>`).join('')}
  </select></label>`;
  openDrawer(repo?uiCopy("ui.edit-project"):uiCopy("ui.add-project-2"),'',`<form class="form" data-form="project">
    <label>${uiCopy("ui.github-repository")}<input name="repo" required placeholder="owner/repo" ${repo?'readonly':''} value="${escape(repo)}"></label>
    <label>${uiCopy("ui.project-activity-window-in-days")} <small>${uiCopy("ui.leave-blank-to-use-the-global-default")}</small><input type="number" name="days" min="1" max="365" value="${escape(item.days)}"></label>
    ${check('review',uiCopy("ui.track-other-people-s-prs"),item.review)}${check('author',uiCopy("ui.track-my-own-prs"),item.author)}
    ${selectFollowup('draft','draftPolicy',['readyAfterFix','keepDraft'])}
    ${selectFollowup('selfReview','selfPolicy',['automatic','off'])}
    ${selectFollowup('reviewRequest','requestPolicy',['addressedReviewers','off'])}
    <div><button class="button primary">${uiCopy("ui.save-project")}</button></div></form>`);
}
function updateMode() {
  const mode=document.querySelector('#mode');
  mode.classList.toggle('auto',state.config.mode==='auto');
  mode.textContent=state.config.mode==='auto'?uiCopy("ui.auto-publish"):uiCopy("ui.draft-mode");
  displayLanguage(mode);
}
let trafficData;
let trafficLoading;
let trafficRange=60;
let trafficFailed=false;

function trafficPage() {
  return hero(uiCopy('traffic.title'),uiCopy(state.mode==='admin'?'traffic.sharedScope':'traffic.scope'))+
    '<div id="traffic-content"></div>';
}
function renderTraffic() {
  const root=document.querySelector('#traffic-content');
  if (!root) return;
  const data=trafficData;
  if (!data) {
    root.innerHTML=`<p class="empty">${uiCopy(trafficFailed?'traffic.unavailable':'ui.loading')}</p>`;
    displayLanguage(root);
    return;
  }
  const metric=(key,value,speed=false)=>`<div class="metric"><span>${uiCopy('traffic.'+key)}</span>
    <strong data-no-translate>${trafficSize(value,language)}${speed && Number.isFinite(value)?text('traffic.perSecond'):''}</strong></div>`;
  const minutes=Math.min(trafficRange,data.historyMinutes || 60);
  const samples=data.samples.some(point=>point.at>=Math.floor(Date.now()/60000)*60000-(minutes-1)*60000);
  const ranges=[15,60,1440].filter(value=>value<=(data.historyMinutes || 60) || value===1440);
  root.innerHTML=`<div class="metrics">
    ${metric('downloadSpeed',data.rates?.down,true)}${metric('uploadSpeed',data.rates?.up,true)}
    ${metric('downloadTotal',data.totals?.down)}${metric('uploadTotal',data.totals?.up)}
    </div>
    <section class="panel traffic-panel">
      <div class="panel-heading"><div><h2>${uiCopy('traffic.chart')}</h2>
        <p class="description">${uiCopy('traffic.'+(trafficFailed?'unavailable':data.status))}${data.at?' · '+escape(commitTime(data.at)):''}</p>
      </div>
      <div class="actions">${ranges.map(range=>`<button type="button" class="button ${range===trafficRange?'primary':''}"
        data-action="traffic-range" data-id="${range}" aria-pressed="${range===trafficRange}">${uiCopy(range===1440 && data.historyMinutes<1440?'traffic.range.retained':'traffic.range.'+range)}</button>`).join('')}</div></div>
      ${samples?`<div class="traffic-plot"><div class="actions traffic-legend">
        <span class="traffic-download">${uiCopy('traffic.download')}</span><span class="traffic-upload">${uiCopy('traffic.upload')}</span></div>
        <canvas aria-label="${uiCopy('traffic.chart')}" role="img"></canvas></div>`:
        `<p class="empty">${uiCopy('traffic.empty')}</p>`}
      <div class="panel-heading traffic-footer"><p class="description">${uiCopy('traffic.estimate')}
        ${data.since?`<br>${uiCopy('traffic.since')} ${escape(commitTime(data.since))}
          · ${uiCopy('traffic.total')} <strong data-no-translate>${trafficSize(data.totals.down+data.totals.up,language)}</strong>`:''}</p>
        ${data.source?action(uiCopy('traffic.reset'),'traffic-reset',data.source,'ghost'):''}</div>
    </section>`;
  displayLanguage(root);
  const canvas=root.querySelector('canvas');
  if (canvas) drawTrafficChart(canvas,data,{minutes,language,timeZone:state.quotaTimeZone,rateSuffix:text('traffic.perSecond')});
}
async function loadTraffic() {
  if (active!=='traffic' || trafficLoading || document.hidden) return;
  const query=new URLSearchParams();
  if (trafficData?.source && trafficData.samples.length) {
    query.set('source',trafficData.source);
    query.set('since',trafficData.since);
    query.set('after',trafficData.samples.at(-1).at);
  }
  trafficLoading=request('traffic?'+query);
  try {
    const incoming=await trafficLoading;
    const prior=trafficData && trafficData.source===incoming.source && trafficData.since===incoming.since?trafficData.samples:[];
    const cutoff=Math.floor(Date.now()/60000)*60000-((incoming.historyMinutes || 60)-1)*60000;
    const merged=new Map([...prior,...incoming.samples].filter(row=>row.at>=cutoff).map(row=>[row.at,row]));
    trafficData={...incoming,samples:[...merged.values()].sort((a,b)=>a.at-b.at)};
    trafficFailed=false;
  } catch {
    trafficFailed=true;
    if (trafficData) trafficData={...trafficData,rates:null};
  } finally {
    trafficLoading=null;
    if (active==='traffic') renderTraffic();
  }
}

function render() {
  setLanguage(language);
  closeFilterMenu();
  document.querySelector('#reviewed-count').textContent=state.reviewHistory.filter(item=>!item.removed).length || '';
  document.querySelector('#approval-count').textContent=state.approvals.length || '';
  document.querySelector('#author-count').textContent = state.own.filter(authorNeedsAttention).length || '';
  document.querySelector('#assigned-count').textContent = state.assigned.rows.length || '';
  const incidentCount=document.querySelector('#ci-incident-count');
  if (incidentCount) incidentCount.textContent=(state.ciIncidents || []).filter(group=>group.rows.some(row=>row.active)).length || '';

  document.querySelector('#breadcrumb').textContent = navNames[active];
  document.querySelector('#sidebar-account').textContent = state.status.login ? '@'+state.status.login : uiCopy("ui.connecting-to-github");
  document.querySelector('#nav-count').textContent = state.pullRequests.filter(x=>bucket(x)==='review').length || '';
  document.querySelector('#deployment-count').textContent = state.deployments?.available ? state.deployments.onlineInstanceCount : '';
  document.querySelector('#learn-count').textContent = state.proposals.length || '';
  updateMode();
  document.querySelectorAll('nav button').forEach(node => {
    const history=active==='queue' && filter==='reviewed';
    const selected=node.classList.contains('reviewed-nav') ? history : node.dataset.tab===active && !history;
    node.classList.toggle('active',selected);
    if (selected) node.setAttribute('aria-current','page'); else node.removeAttribute('aria-current');
  });
  searchRows.clear();
  trackedPRs=new Map(state.pullRequests.map(pr=>[pr.id,pr]));
  searchEvidence=new Map([...state.assigned.rows,...state.reviewDay.rows].map(row=>[row.id,row]));
  content.innerHTML = ({queue,reviewDay:reviewDayPage,assigned:assignedPage,approvals:approvalsPage,author:authorPage,failedCI:ciIncidentsPage,codexChat:codexChatPage,traffic:trafficPage,storage:storagePage,identity:identityPage,projects:projectPage,profile,activity,updates:updatesPage,evolution:evolutionPage,deployments:deploymentsPage,settings:settingsPage})[active]();
  if (active!=='settings') settingsVerificationRequested=false;
  if (active==='settings' && !settingsVerificationRequested && (state.mode!=='admin' || state.workerOnline)) {
    settingsVerificationRequested=true;
    void request('connection-verify-now',{}).then(()=>refresh()).catch(()=>{});
  }
  if (active==='codexChat') void loadCodexChat();
  if (active==='storage') void loadStorage();
  if (active==='traffic') {renderTraffic();if (!trafficData) void loadTraffic();}
  applyRowSearch();
  display();
  renderedState=state;
}

function openDrawer(title, subline, body, titleMarkup) {
  delete drawer.dataset.own;
  delete drawer.dataset.prContext;
  drawer.innerHTML = `<header class="drawer-title"><div>${titleMarkup || ''}<h2 id="detail-title" ${titleMarkup?'data-no-translate':''}>${escape(title)}</h2>${subline || ''}</div>${action(uiCopy("ui.close"),'close','','ghost')}</header><section class="drawer-body">${body}</section>`;
  displayLanguage(drawer);
  if (!drawer.open) drawer.showModal();
}
function detail(key) {
  if (state.own.some(item=>item.id===key)) {authorDetail(key);return;}
  const pr=state.pullRequests.find(item=>item.id===key);
  const reviewed=state.reviewHistory.some(item=>item.id===key);
  if (!pr && reviewed) {
    reviewerCommentsDrawer(key);
    drawer.querySelector('form').requestSubmit();
    return;
  }
  if (!pr) {
    const item=[...(state.reviewDay?.rows || []),...(state.assigned?.rows || []),...state.reviewHistory].find(item=>item.id===key);
    if (!item) throw Error(uiCopy("ui.pr-not-found-2"));
    openDrawer(item.title || key,external(item.url || 'https://github.com/'+key.replace('#','/pull/'),key),'<p class="description">'+escape(item.reason || '')+'</p>');
    attachPRContext(key);
    return;
  }
  const draft=state.drafts[key];
  const draftText=draft?.saved || draft;
  const stale = draft && (draft.head !== pr.head || draft.trigger !== pr.triggers.at(-1)?.id);
  const writable = draft && draft.state === 'draft' && !stale && !pr.approvalDismissed && !['paused','closed','merged','approved','old','filtered','own','ignored','private','draftPR','manualReview'].includes(pr.phase);
  const uncertain = draft && ['sending','uncertain'].includes(draft.state) && !stale && !pr.approvalDismissed;
  const latestTrigger=pr.triggers.at(-1);
  const replyId=pr.authorReplyHandled && latestTrigger?.id?.match(/:followup:(\d+)$/)?.[1];
  const replyUrl=replyId && pr.url ? pr.url+(latestTrigger.replyTo?'#discussion_r':'#issuecomment-')+replyId : '';
  const resolveOnly=draft?.resolutions?.length && !draft.approve && !draft.comments.length && !draft.summary;
  const threadRows=items=>items.map(item=>`<li>${github(item.url)?`<a href="${github(item.url)}" target="_blank" rel="noreferrer">${escape(item.path)} ↗</a>`:escape(item.path)} <span data-no-translate>${escape(item.reason)}</span></li>`).join('');
  const form = draft ? `<form class="form" data-form="draft" data-id="${escape(key)}" data-version="${escape(draft.version)}">
    <div><span class="description">${uiCopy(draft.reviewSession?.incomplete?"ui.last-review-attempt":"ui.last-reviewed")}</span> · ${when(draft.at)}${reviewRunDetails(draft)}</div>
    ${reviewSessionDetails(draft.reviewSession)}
    ${draft.limited?`<p class="notice">${uiCopy("ui.some-files-or-diffs-were-truncated-comments-cover-the")}</p>`:''}
    ${stale?`<p class="notice">${uiCopy("ui.this-draft-is-for-an-older-commit-or-request")}</p>`:''}
    ${uncertain?`<p class="notice">${uiCopy("ui.the-last-publish-could-not-be-confirmed-continuing-checks")}</p>`:''}
    ${qualityDetails(draft.quality)}
    ${draft.reason?`<div><span class="description">${uiCopy("ui.review-rationale")}</span><p>${escape(draft.reason)}</p></div>`:''}
    ${ciPlanMarkup(draft.ciValidation)}
    ${draft.resolvedThreads?.length?`<div><span class="description">${uiCopy("ui.review-threads-resolved")}</span><ul>${threadRows(draft.resolvedThreads)}</ul></div>`:''}
    ${(writable || uncertain) && draft.resolutions?.length?`<div><span class="description">${uiCopy("ui.suggested-thread-resolutions")}</span><ul>${threadRows(draft.resolutions.filter(item=>!draft.resolvedThreads?.some(done=>done.id===item.id)))}</ul></div>`:''}
    ${draft.approve?`<p class="description">${draft.state==='approved'?(draft.approvalOrigin==='account-unmarked'?uiCopy("ui.verified-existing-account-approval"):uiCopy("ui.approved-on-github")):uiCopy("ui.approval-recommended")}</p>`:
      draft.reviewSession?.incomplete?'':draft.state==='quiet'?(lmcachePendingPolicy(pr)?'':`<p class="description">${uiCopy("ui.reviewed-no-feedback-to-post")}</p>`):resolveOnly?'':`<label>${draft.replyTo ? uiCopy("ui.inline-reply") : uiCopy("ui.summary")}<textarea name="summary" ${writable?'':'readonly'}>${escape(draftText.summary)}</textarea></label>`}
    ${draft.comments.map((comment,i)=>`<label>${escape(comment.path)} · ${comment.line}<textarea name="comment${i}" ${writable?'':'readonly'}>${escape(draft.saved ? draft.saved.comments.find(x=>x.path===comment.path&&x.line===comment.line)?.body || '' : comment.body)}</textarea></label>`).join('')}
    <label>${uiCopy("ui.feedback-for-the-reviewer")} <small>${uiCopy("ui.for-example-ask-why-before-suggesting-a-change")}</small><textarea name="note" placeholder="${uiCopy("ui.what-sounds-like-you-what-would-you-change")}"></textarea></label>
    <div class="actions">${writable ? (draft.approve ? `<button name="submit" value="publish" class="button primary">${uiCopy("ui.approve-on-github")}</button>` :
      resolveOnly ? `<button name="submit" value="publish" class="button primary">${uiCopy("ui.resolve-on-github")}</button>` :
      `<button name="submit" value="save" class="button">${uiCopy("ui.save-draft")}</button><button name="submit" value="publish" class="button primary">${uiCopy("ui.publish-to-github")}</button>`) : ''}
    ${uncertain && pr.phase==='ready' ? `<button name="submit" value="continue" class="button primary">${uiCopy("ui.check-and-continue")}</button>` : ''}
    <button name="submit" value="good" class="button">${uiCopy("ui.tone-fits")}</button><button name="submit" value="edit" class="button">${uiCopy("ui.save-correction")}</button>
    ${writable?`<button name="submit" value="discard" class="button danger">${uiCopy("ui.skip-draft")}</button>`:''}</div></form>` :
    `<p class="description">${uiCopy("ui.draft-comments-for-the-current-commit-will-appear-here")}</p>`;
  openDrawer(pr.title || label(pr), github(pr.url) ? `<a href="${github(pr.url)}" target="_blank" rel="noreferrer">${escape(label(pr))} ↗</a>` : escape(label(pr)),
    `<div class="actions">${action(uiCopy("ui.view-reviewer-comments"),'reviewer-comments',key)}${pr.head && !pr.paused ? action(uiCopy("ui.review-again"),'generate',key)+action(uiCopy("ui.review-now-no-quota-charge"),'generate-urgent',key,'primary') : ''}
    ${pr.githubState==='open' && !pr.paused && pr.phase!=='draftPR'?action(uiCopy("ui.check-required-ci"),'ci-incident-scan',key,'ghost'):''}
    ${action(pr.paused?uiCopy("ui.resume-tracking"):uiCopy("ui.pause-tracking"),'pause',key)}</div>
    <p class="description">${uiCopy("ui.latest-trigger")} · ${pr.authorReplyHandled
      ? external(replyUrl,uiCopy('reviewFollowup.replyHandled'))+' · '+when(latestTrigger?.at)
      :escape(latestTrigger?.label || '—')}${pr.head?' · '+escape(pr.head.slice(0,8)):''}</p>
    ${slackRequestSource(pr.triggers.findLast(signal=>signal.kind==='slack') || pr.intake)}
    ${Number.isSafeInteger(pr.changedLines)?`<p class="description">${uiCopy("ui.changed-lines")} ${pr.changedLines}${pr.reviewScope && pr.reviewScope.lines!==pr.changedLines?` ${uiCopy("ui.lines-counted-toward-automatic-review")} ${pr.reviewScope.lines}`:''} ${uiCopy("ui.automatic-review-limit")} ${state.config.autoReviewMaxLines}</p>`:''}
    ${reviewed?publishedCommentsSection(uiCopy("ui.comments-posted-by-reviewer")):''}
    ${form}${summaryMarkup(state.approvals.find(x=>x.id===key))}`,(pr.sourceIncomplete && !pr.paused?chip(state.activeReviews.some(job=>job.id===key)?'reviewing':'sourceIncomplete'):
      pr.phase==='quiet' && lmcachePendingPolicy(pr)?'':chip(pr.phase))+manualReviewExplanation(pr)+prStatusMarkup(pr));
  attachPRContext(key);
  if (reviewed) loadPublishedComments(key);
}
function attachPRContext(id,preserved) {
  drawer.dataset.prContext=id;
  if (preserved) {drawer.querySelector('.drawer-body').append(preserved);return;}
  drawer.querySelector('[data-pr-context]')?.remove();
  const section=document.createElement('section');
  section.dataset.prContext=id;
  section.innerHTML=`<h3>${uiCopy("ui.pr-activity-ci")}</h3><p class="description">${uiCopy("ui.loading-activity-and-ci")}</p>`;
  drawer.querySelector('.drawer-body').append(section);
  void loadPRContext(id,{refreshCI:true}).catch(error=>{if (section.isConnected) section.textContent=error.message;});
}
const contextState=new Map();
const failureResult=check=>{
  const result=String(check.result).toUpperCase();
  return ['FAILURE','FAILED','ERROR','TIMED_OUT','STARTUP_FAILURE','ACTION_REQUIRED'].includes(result) ||
    check.required===true && ['CANCELLED','CANCELED'].includes(result);
};
async function loadPRContext(id,{offset=0,refreshCI=false}={}) {
  const section=drawer.querySelector('[data-pr-context]');
  if (!section || section.dataset.prContext!==id) return;
  const data=await request('pr-details',{id,offset});
  if (!section.isConnected || drawer.dataset.prContext!==id) return;
  const previous=contextState.get(id);
  if (offset) data.activity=[...(previous?.activity || []),...data.activity];
  contextState.set(id,data);
  const ci=data.ci,watch=new Set(data.watch),ignored=new Set(data.ignored || []);
  const rows=(ci?.checks || []).filter(check=>data.own
    ? data.scope!=='required' || check.required || watch.has(check.id) || ignored.has(check.id)
    : failureResult(check) || !check.required && watch.has(check.id));
  const failures=rows.filter(check=>failureResult(check) && !ignored.has(check.id));
  section.innerHTML=`<h3>${uiCopy(data.own?'ownCI.title':'ui.current-failing-ci')}</h3>
    <p class="description">${ci?escape(ci.head.slice(0,8))+' · '+when(ci.at):uiCopy("ui.current-head-ci-has-not-been-loaded")} ${uiCopy(data.own?'ownCI.description':'ui.required-ci-is-always-followed-automatically')}</p>
    <div class="actions">${action(uiCopy("ui.refresh-ci"),'pr-ci-refresh',id,'ghost')}</div>
    ${ci?`<form class="form" data-pr-ci-form data-head="${escape(ci.head)}">
      ${data.own?`<label>${uiCopy('ownCI.scope')}<select name="ciScope">
        <option value="all" ${data.scope==='all'?'selected':''}>${uiCopy('ownCI.all')}</option>
        <option value="required" ${data.scope==='required'?'selected':''}>${uiCopy('ownCI.required')}</option>
      </select></label>`:''}
      ${rows.length?rows.map(check=>{
        const failed=failureResult(check),skip=ignored.has(check.id),incident=data.incidentActions?.[check.id];
        return `<div class="pr-ci-check">
          <label>${failed && !skip?`<input type="checkbox" name="repair" value="${escape(check.id)}">`:''}
            <span data-no-translate>${escape(check.name)}</span> · ${escape(check.result)}
            ${check.required?uiCopy('ownCI.requiredBadge'):''}</label>
          ${external(check.url,uiCopy("ui.ci-logs"))}
          ${skip?`<small>${uiCopy('ownCI.ignored')}</small>${action(uiCopy('ownCI.restore'),'pr-ci-restore',check.id,'ghost')}`:
            check.required || data.own && data.scope==='all'?`<small>${uiCopy("ui.automatically-followed")}</small>`:
            `<label><input type="checkbox" name="watch" value="${escape(check.id)}" ${watch.has(check.id)?'checked':''}> ${uiCopy("ui.automatically-follow-this-ci")}</label>`}
          ${incident && !skip?`<small>${uiCopy('ownCI.'+incident.origin)}</small><div class="actions">
            ${incident.fixURL?external(incident.fixURL,uiCopy('ownCI.openFix')):incident.fix?action(uiCopy('ownCI.fix'),'pr-ci-fix',check.id):''}
            ${incident.issueURL?external(incident.issueURL,uiCopy('ui.open-issue')):incident.goodSecond?action(uiCopy('ownCI.goodSecond'),'pr-ci-good-second',check.id):''}
            ${action(uiCopy('ownCI.ignore'),'pr-ci-ignore',check.id,'ghost')}
          </div>`:''}
        </div>`;
      }).join(''):`<p class="description">${uiCopy(data.own?'ownCI.empty':'ui.no-known-failing-ci-on-this-commit')}</p>`}
      ${data.watch.filter(key=>!rows.some(check=>check.id===key && !ignored.has(key) && !(data.own && data.scope==='all'))).map(key=>
        data.own && ci.checks.some(check=>check.id===key)?`<input type="hidden" name="watch" value="${escape(key)}">`:
        `<label><input type="checkbox" name="watch" value="${escape(key)}" checked> ${uiCopy("ui.automatic-follow-up")} <span data-no-translate>${escape(data.watchNames[key] || key)}</span> ${uiCopy("ui.not-found-on-the-current-commit-yet")}</label>`).join('')}
      <div class="actions">${failures.length?action(uiCopy("ui.ask-ai-to-fix-selected-ci"),'pr-ci-repair',id,'primary'):''}${action(uiCopy("ui.save-automatic-follow-up"),'pr-ci-watch',id)}</div>
      <p class="description">${uiCopy("ui.ai-reads-the-logs-and-classifies-the-failure-first")}</p>
    </form>`:''}
    ${data.review?`<h3>${uiCopy("ui.review-of-your-pr")} ${when(data.review.at)}</h3><p class="description">${uiCopy("ui.results-are-kept-privately-in-reviewer")}</p><p data-no-translate>${escape(data.review.reason)}</p><p data-no-translate>${escape(data.review.summary)}</p>${(data.review.comments || []).map(item=>`<p data-no-translate><code>${escape(item.path)}:${escape(item.line)}</code> · ${escape(item.body)}</p>`).join('')}`:''}
    <h3>${uiCopy("ui.activity-history")}</h3><ol class="activity" data-pr-activity>${data.activity.map(item=>`<li><time>${when(item.at)}</time><span>${escape(uiCopy(item.text) ?? item.text)}${item.count>1?' · ×'+escape(item.count)+' · '+when(item.lastAt):''}</span></li>`).join('')}</ol>
    ${data.activity.length?'':`<p class="description">${uiCopy("ui.no-retained-activity-yet")}</p>`}
    ${data.next!==null?action(uiCopy("ui.load-earlier-activity"),'pr-activity-more',id,'ghost'):''}`;
  displayLanguage(section);
  if (refreshCI) {
    // Opening a drawer reads shared state immediately; only the worker queries GitHub.
    try {
      await request('pr-ci-refresh',{id});
      if (section.isConnected && drawer.dataset.prContext===id) await loadPRContext(id);
    } catch(error) {
      if (section.isConnected) {const notice=document.createElement('p');notice.className='description';notice.textContent=error.message;section.append(notice);}
    }
  }
}
function publishedCommentsSection(title) {
  return `<section><h3>${title}</h3><div data-pr-reviewer-comments><p class="description">${uiCopy("ui.loading-github-comments")}</p></div></section>`;
}
function loadPublishedComments(key,scope) {
  const published=drawer.querySelector('[data-pr-reviewer-comments]');
  void request('reviewer-comments',{query:key,scope}).then(result=>{
    if (!drawer.open || !drawer.contains(published)) return;
    published.innerHTML=reviewerCommentCards(result.comments,scope);
    displayLanguage(published);
  }).catch(error=>{
    if (drawer.contains(published)) {
      published.replaceChildren();
      const message=document.createElement('p');
      message.className='notice';
      message.textContent=translate(error.message);
      published.append(message);
    }
  });
}
function reviewerCommentsDrawer(query='',result) {
  openDrawer(uiCopy("ui.find-reviewer-comments"),'',`<form class="form" data-form="reviewer-comments">
    <label>${uiCopy("ui.pr-number-or-github-comment-link")}<input name="query" type="text" value="${escape(query)}" placeholder="owner/repo#123" maxlength="500" required></label>
    <div><button class="button primary">${uiCopy("ui.find")}</button></div>
    </form>
    ${result?`<h3 data-no-translate>${escape(result.title || result.id)}</h3>${reviewerCommentCards(result.comments)}`:''}`);
  if (/^[\w.-]+\/[\w.-]+#\d+$/.test(result?.id || query)) attachPRContext(result?.id || query);
}
function reviewerCommentCards(comments,scope) {
  if (!comments.length) return `<p class="empty">${scope==='author'?uiCopy("ui.reviewer-has-not-posted-any-replies-for-you-yet"):uiCopy("ui.no-verified-reviewer-comments-found")}</p>`;
  return comments.map(comment=>`<article class="reviewer-comment">
    <div class="description">${comment.path?`<code>${escape(comment.path)}${comment.line?':'+escape(comment.line):''}</code> · `:''}
      ${when(comment.at)} · <a href="${github(comment.url)}" target="_blank" rel="noreferrer">${uiCopy("ui.view-on-github")}</a></div>
    <blockquote data-no-translate>${escape(comment.body)}</blockquote>
    <details><summary>${uiCopy("ui.correct-this-comment")}</summary>
      <form class="form" data-form="reviewer-comment-feedback" data-url="${escape(comment.url)}" data-hash="${escape(comment.hash)}" ${scope?'data-scope="author"':''}>
        <label>${uiCopy("ui.revised-comment")}<textarea name="replacement" maxlength="6000" required>${escape(comment.body)}</textarea></label>
        <label>${uiCopy("ui.what-should-change-next-time")}<textarea name="note" maxlength="1500"></textarea></label>
        <div class="actions"><button class="button primary" value="github">${uiCopy("ui.update-github-comment")}</button>
          <button class="button" value="feedback" formnovalidate>${uiCopy("ui.save-guidance-only")}</button></div>
        <p class="description" role="status" data-comment-result hidden></p>
      </form>
    </details>
  </article>`).join('');
}
function editRule(id) {
  const rule = state.profile.find(item=>item.id===id);
  openDrawer(rule?uiCopy("ui.edit-rule"):uiCopy("ui.add-rule-2"),'',`<form class="form" data-form="rule" data-id="${escape(id)}">
    <label>${uiCopy("ui.category")}<input name="category" value="${escape(rule?.category)}" required maxlength="30" placeholder="${uiCopy("ui.e-g-review-focus")}"></label>
    <label>${uiCopy("ui.rule")}<textarea name="text" required maxlength="500">${escape(rule?.text)}</textarea></label>
    <div><button class="button primary">${uiCopy("ui.save-rule")}</button></div></form>`);
}

document.addEventListener('click', async event => {
  const evolutionControl=event.target.closest('[data-evolution-view]');
  if (evolutionControl) {
    showEvolutionView(evolutionControl.dataset.evolutionView);
    return;
  }
  const button = event.target.closest('button');
  if (!button) return;
  const {tab,filter:chosen,action:name,id} = button.dataset;
  if (tab) {
    leaveLinkedSearch();
    active=tab;
    if (tab==='queue' && filter==='reviewed') filter='all';
    persistPreference({view:active,filter}); render();
    return;
  }
  if (chosen) { leaveLinkedSearch();filter=chosen; persistPreference({filter}); render(); return; }
  if (!name) return;
  if (name==='periodic-job-run' || name==='periodic-job-cancel') {
    const [role,job]=id.split(':');
    try {
      const result=await request(name,{role,id:job});
      if (result.status==='busy' || result.status==='unavailable') toast(uiCopy('jobs.control.'+result.status));
      await refresh(true);
    } catch(error) {toast(text(error.message));}
    return;
  }
  if (name==='periodic-interval-edit') {editPeriodicJob(id);return;}
  if (name==='traffic-range') {trafficRange=Number(id);renderTraffic();return;}
  if (name==='traffic-reset') {
    if (!confirmUI(uiCopy('traffic.confirmReset'))) return;
    try {
      await request('traffic-reset',{source:id});
      if (trafficLoading) await trafficLoading.catch(()=>{});
      trafficData=null;
      await loadTraffic();
    } catch (error) {toast(text(error.message));}
    return;
  }
  if (name==='deployment-profile-select') {
    if (!deploymentOptions.includes(id)) return;
    if (id!=='local' && !state.deploymentProfile?.mongoConfigured) {
      openDrawer(uiCopy('deploymentSwitch.'+id),uiCopy('deploymentSwitch.connectionHelp'),`<form class="form"
        data-form="deployment-profile" data-id="${id}"><label>${uiCopy('deploymentSwitch.connection')}
        <input name="mongoURI" type="password" maxlength="4096" autocomplete="off" required></label>
        <div><button class="button primary" type="submit">${uiCopy('deploymentSwitch.switch')}</button></div></form>`);
      return;
    }
    button.disabled=true;
    try {await selectDeployment(id);}
    catch (error) {toast(uiCopy(error.message) || error.message);}
    finally {if (button.isConnected) button.disabled=false;}
    return;
  }
  if (name==='approval-filter') { approvalFilter=id;render();return; }
  if (name==='approval-hide-merged') {
    hideMergedApprovals=!hideMergedApprovals;
    render();
    document.querySelector('[data-action=approval-hide-merged]')?.focus();
    return;
  }
  if (name==='instances-select-all' || name==='instances-select-none') {
    selectedInstances.clear();
    if (name==='instances-select-all') for (const row of state.deployments.instances.filter(row=>!row.online).slice(0,200)) selectedInstances.add(row.id);
    render();return;
  }
  if (name==='instances-cleanup') {
    const ids=[...selectedInstances].slice(0,200);
    if (!ids.length) return;
    const result=await request('instance-cleanup',{ids});
    selectedInstances.clear();await refresh();
    toast(translate(uiCopy("ui.offline-records-removed"))+' · '+result.deleted);return;
  }
  if (name==='theme') { theme=theme==='dark'?'light':'dark';persistPreference({theme});display();return; }
  if (name==='language') { language=language==='en'?'zh':'en';persistPreference({language});display();return; }
  if (name==='project-edit') { editProject(id);return; }
  if(name==='ci-good-second-config') {editGoodSecondParent();return;}
  if (name==='ci-jira-config') { editCIJira();return; }
  if(name==='open-storage') {
    const buckets={queue:'pr',author:'own',approvals:'approval',activity:'activity',profile:'profile',identity:'identity',projects:'repositoryPolicy',failedCI:'ciOccurrence',reviewDay:'reviewDayBoard',assigned:'assignedPRs',codexChat:'codexChat'};
    storageSource=active==='deployments'?'instances':active==='codexChat' && state.mode==='admin'?'ai_tasks':'records';
    storageBucket=buckets[active] || storageBucket;active='storage';storageOffset=0;selectedStorage.clear();render();return;
  }
  if(name?.startsWith('storage-')) {
    if(name==='storage-select-page') for(const row of storageData?.rows || []) selectedStorage.add(row.id);
    if(name==='storage-select-none') selectedStorage.clear();
    if(name==='storage-prev') storageOffset=Math.max(0,storageOffset-50);
    if(name==='storage-next' && storageData?.next!==null) storageOffset=storageData.next;
    try {
      if(name==='storage-sweep') await request('storage-sweep-records',{});
      if(name==='storage-delete-selected') {
        if(!selectedStorage.size) {toast(uiCopy("ui.select-records-first"));return;}
        if(!confirmUI(uiCopy("ui.delete-selected-database-records-this-is-permanent-prs-are"))) return;
        const result=await request(storageSource==='records'?'storage-delete-records':'storage-delete',{collection:storageSource,bucket:storageBucket,ids:[...selectedStorage]});
        selectedStorage.clear();toast(uiCopy("ui.deleted")+result.deleted+uiCopy("ui.label-4")+(result.blocked?uiCopy("ui.running-or-missing-records-were-skipped"):''));
      }
      await loadStorage();
    } catch(error) {toast(error.message);}
    return;
  }
  if (name==='codex-task-cancel') {await request('ai-task-cancel',{id});await loadCodexChat();return;}
  if (name==='codex-chat-refresh') {void loadCodexChat();return;}
  if (name==='close') { drawer.close(); return; }
  if (name==='rule') { editRule(id); return; }
  if (name==='track-open') {
    trackOpen=!trackOpen;
    render();
    content.querySelector('input[name=pr]')?.focus();
    return;
  }
  if (name==='detail') { if (state.own.some(x=>x.id===id)) authorDetail(id); else detail(id); return; }
  if (name==='show-reviewed' || name==='history-back') {
    leaveLinkedSearch();
    active='queue'; filter=name==='show-reviewed'?'reviewed':'all';
    if (name==='show-reviewed') reviewedFilter='all';
    persistPreference({filter,view:active,reviewedFilter});render();return;
  }
  if (name==='clear-search') {
    leaveLinkedSearch();
    clearTimeout(searchTimer);
    queries[searchView(active,filter)]='';
    persistPreference({queries});
    render();
    content.querySelector('#queue-search')?.focus();
    return;
  }
  if (name==='history-filter') { reviewedFilter=id;persistPreference({reviewedFilter});render();return; }
  if (name==='assigned-group') { assignedGroup=id;persistPreference({assignedGroup});render();return; }
  if (name==='ci-incident-filter') { ciIncidentFilter=id;persistPreference({ciIncidentFilter});render();return; }
  if (name==='table-sort' || name==='table-sort-reset') {
    const view=button.dataset.sortView || id;
    const current=tableSorts[view];
    tableSorts={...tableSorts,[view]:name==='table-sort-reset'?null:{key:id,reverse:current?.key===id && !current.reverse}};
    persistPreference({tableSorts:{[view]:tableSorts[view]}});
    render();
    if (name==='table-sort') content.querySelector(`[data-action="table-sort"][data-id="${id}"]`)?.focus({preventScroll:true});
    return;
  }
  if (name==='assigned-sort') {
    assignedSortReverse=assignedSort===id && !assignedSortReverse;
    assignedSort=id;
    persistPreference({assignedSort,assignedSortReverse});
    render();
    content.querySelector(`[data-action="assigned-sort"][data-id="${id}"]`)?.focus({preventScroll:true});
    return;
  }
  if (name==='clear-trend') { trendFilter=undefined;reviewDaySelection.clear();render();return; }
  if (name==='review-day-group') { reviewDaySelection.clear();reviewDayGroup=id;persistPreference({reviewDayGroup});render();return; }
  if (name==='review-day-sort') {
    reviewDaySortReverse=reviewDaySort===id && !reviewDaySortReverse;
    reviewDaySort=id;
    persistPreference({reviewDaySort,reviewDaySortReverse});
    render();
    content.querySelector(`[data-action="review-day-sort"][data-id="${id}"]`)?.focus({preventScroll:true});
    return;
  }
  if (name==='show-running') {active='queue';filter='running';persistPreference({filter,view:active});render();return;}
  if (name==='show-automatic') { active='queue';filter='automatic';persistPreference({filter,view:active});render();return; }
  if (name==='show-quota-free') { leaveLinkedSearch();active='queue';filter='quotaFree';persistPreference({filter,view:active});render();return; }
  if (name==='show-deferred') { active='queue';filter='deferred';persistPreference({filter,view:active});render();return; }
  if (name==='show-retrying') { active='queue';filter='retrying';persistPreference({filter,view:active});render();return; }
  if (name==='config-picker') { configFile=undefined; configurationImport();return; }
  if (name==='config-select') {
    const form=button.closest('.config-selection');
    for (const input of form.querySelectorAll('input[type=checkbox]')) input.checked=id==='all';
    updateConfigurationChoices(form);
    return;
  }
  if (name==='connection') { connectionGuide(id);return; }
  if (['connection-install','connection-check','connection-login'].includes(name)) {
    button.disabled=true;
    if(name==='connection-install') toast(text('connections.installing'));
    try {
      const result=await request(name,{id});
      if(name==='connection-login') {
        toast(text('connections.terminalOpened'));
        return;
      }
      await refresh(true);
      if(drawer.open && drawer.contains(button)) connectionGuide(Object.keys(connectionToolIds).find(name=>connectionToolIds[name]===id));
      toast(text('connections.auth.'+result.status));
    } catch(error) {toast(text(error.message));}
    finally {button.disabled=false;}
    return;
  }
  if (name==='approval-detail') { approvalDetail(id);return; }
  if (name==='reviewer-comments') {
    reviewerCommentsDrawer(id);
    if (id) drawer.querySelector('form').requestSubmit();
    return;
  }
  if (name==='own-detail') { authorDetail(id); return; }
  if (name==='identity-edit') { editIdentity(id); return; }
  if (name==='identity-refresh') {
    button.disabled=true;
    try {
      const linked=new Set(state.identities.flatMap(row=>row.slack));
      const ids=state.slackSeen.filter(row=>!linked.has(row.slackId) && !linked.has(row.slackId.split(':').at(-1)))
        .sort((left,right)=>Number(Boolean(left.displayName))-Number(Boolean(right.displayName))).slice(0,10).map(row=>row.slackId);
      const result=await request('identity-probe',{ids});
      await refresh(true);
      toast(uiCopy("ui.slack-identities-refreshed")+' · '+result.named+'/'+result.total);
    } catch(error) {toast(error.message);}
    finally {button.disabled=false;}
    return;
  }
  if (name==='identity-new') {
    try {await request('identity-probe',{id});await refresh(true);} catch(error) {toast(error.message);}
    const suggestion=state.identities.find(row=>row.slack.includes(id));
    editIdentity(suggestion?.id || '',id);
    return;
  }
  button.disabled = true;
  try {
    if (name==='own-review') {
      toast(uiCopy("ui.reviewing-your-pr-results-are-stored-in-the-workspace"));
      await request(name,{id});
      if (drawer.dataset.prContext===id) await loadPRContext(id);
      else authorDetail(id);
      return;
    }
    if (name==='update-history-refresh') {
      await request(name,{});
      await refresh(true);
      return;
    }
    if (name==='update-deploy') {
      if (!confirmUI(uiCopy('update.confirmDeploy').replace('{commit}',id.slice(0,12)))) return;
      await request('update-install',{commit:id});
      await refresh(true);
      return;
    }
    if (name==='update-install' || name==='update-cancel') {
      await request(name,{commit:id});
      await refresh(true);
      return;
    }
    if (['evolution-run','evolution-retry','evolution-clear','troubleshooting-clear'].includes(name)) {
      await request(name,{id});
      if (name==='evolution-run' || name==='evolution-retry') toast(uiCopy('evolution.started'));
      await refresh(true);
      return;
    }
    if (name==='pr-activity-more') {await loadPRContext(id,{offset:contextState.get(id)?.next || 0});return;}
    if (['pr-ci-fix','pr-ci-good-second','pr-ci-ignore','pr-ci-restore'].includes(name)) {
      const pr=drawer.dataset.prContext;
      const current=contextState.get(pr);
      if (!current?.ci) return;
      const kind=name.slice('pr-ci-'.length);
      if (kind==='restore') await request('pr-ci-watch',{id:pr,head:current.ci.head,checks:current.watch,restore:id});
      else await request('pr-ci-disposition',{id:pr,head:current.ci.head,check:id,kind});
      if (drawer.dataset.prContext===pr) await loadPRContext(pr);
      return;
    }
    if (['pr-ci-refresh','pr-ci-watch','pr-ci-repair'].includes(name)) {
      const section=drawer.querySelector('[data-pr-context]');
      if (section?.dataset.prContext!==id) return;
      const form=section.querySelector('[data-pr-ci-form]');
      const input={id,head:form?.dataset.head};
      if (name==='pr-ci-watch') {
        input.checks=[...section.querySelectorAll('input[name="watch"]:checked,input[type=hidden][name="watch"]')].map(item=>item.value);
        if (form.elements.ciScope) input.scope=form.elements.ciScope.value;
      }
      if (name==='pr-ci-repair') {
        input.checks=[...section.querySelectorAll('input[name="repair"]:checked')].map(item=>item.value);
        if (!input.checks.length) {toast(uiCopy("ui.select-failed-ci-checks-first"));return;}
        toast(uiCopy("ui.asked-ai-to-analyze-selected-ci-checks"));
      }
      await request(name,input);
      if (drawer.dataset.prContext===id) await loadPRContext(id);
      toast(name==='pr-ci-watch'?uiCopy("ui.automatic-follow-up-settings-saved"):name==='pr-ci-repair'?uiCopy("ui.ci-analysis-finished-see-the-activity-log-for-the"):uiCopy("ui.ci-refreshed"));
      return;
    }
    if (name==='config-export' || name==='config-backup-open') {
      await settingsWrites.catch(()=>{});
      const file=await request('config-export',{});
      const destination=state.configBackup?.repo || '';
      if (name==='config-export') configurationChoices(file,false);
      else configurationChoices(file,false,destination || (state.status.login?state.status.login+'/reviewer_cfg':'reviewer_cfg'),destination);
      return;
    }
    if (name==='config-backup-restore') {
      const {file,repo}=await request(name,{});
      configurationChoices(file,true,repo+'/reviewer-settings.json');
      return;
    }
    if (name==='review-day-report') {
      const result=await request(name,{});
      await refresh(true);
      toast(uiCopy(result.status==='published'?"ui.report-published":"ui.report-queued"));
      return;
    }
    if (['ci-incident-issue','ci-incident-fix','ci-incident-jira','ci-incident-good-second'].includes(name)) {
      await request('ci-incident-action',{id,kind:name.slice('ci-incident-'.length)});
      await refresh(true);
      toast(name==='ci-incident-jira'?uiCopy("ui.jira-issue-queued"):uiCopy("ui.created-ci-follow-up"));
      return;
    }
    if (name==='ci-incident-scan') {
      await request(name,{id});
      drawer.close();
      active='failedCI';
      persistPreference({view:active});
      await refresh(true);
      return;
    }
    if (name==='approval-review-refresh') { await updateApprovalReviewDrawer(id,true); return; }
    if (name==='assigned-sync' || name==='assigned-queue') {
      await request(name,{id});
      await refresh(true);
      if (name==='assigned-queue') toast(uiCopy("ui.queued-for-review-no-quota-charge"));
      return;
    }
    if (['review-day-sync','review-day-conflict','review-day-ci','review-day-ci-plan','review-day-queue','review-day-remove'].includes(name)) {
      if (name==='review-day-remove') {
        const ids=id?[id]:[...content.querySelectorAll('tr:not([hidden]) [data-review-day-select]:checked')].map(box=>box.dataset.reviewDaySelect);
        if (!ids.length) return;
        for (let offset=0;offset<ids.length;offset+=200)
          await request(name,{ids:ids.slice(offset,offset+200),removed:reviewDayGroup!=='removed'});
        ids.forEach(key=>reviewDaySelection.delete(key));
      } else await request(name==='review-day-ci'?'review-day-conflict':name,{id,kind:name==='review-day-ci'?'ci':'conflict'});
      await refresh(true);
      if (name==='review-day-conflict') toast(uiCopy("ui.asked-the-author-to-resolve-merge-conflicts"));
      if (name==='review-day-ci') toast(uiCopy("ui.asked-the-author-to-check-ci"));
      if (name==='review-day-queue') toast(uiCopy("ui.queued-for-review-no-quota-charge"));
      if (name==='review-day-remove') toast(reviewDayGroup==='removed'?uiCopy("ui.restored"):uiCopy("ui.removed-from-the-list-restore-it-under-removed"));
      return;
    }
    if (['history-up','history-down','history-remove','history-restore'].includes(name)) {
      const op=name.slice('history-'.length);
      let neighbor;
      if (op==='up' || op==='down') {
        const rows=[...content.querySelectorAll('[data-review-id]:not([hidden])')];
        const index=rows.findIndex(row=>row.dataset.reviewId===id);
        neighbor=rows[index+(op==='up'?-1:1)]?.dataset.reviewId;
        if (!neighbor) return;
      }
      await request('review-history',{id,op,neighbor});
      if (op==='remove') toast(uiCopy("ui.removed-from-the-list-restore-it-under-removed"));
      if (op==='restore') toast(uiCopy("ui.restored"));
    }
    if (name==='manual-followup') {
      const manualFollowup=!state.config.manualFollowupEpoch;
      if (manualFollowup && !confirmUI(uiCopy('review.manualConfirm'))) return;
      await request('review-control',{manualFollowup,confirmAuto:manualFollowup});
    }
    if (['review-resume','review-pause'].includes(name)) {
      const mode=name==='review-resume'?'running':'paused';
      await request('review-control',{mode});
      if (mode!=='paused') filter='automatic';
      toast(mode==='paused'?uiCopy("ui.review-paused"):uiCopy("ui.review-resumed"));
    }
    if (name==='tracking-toggle') {
      const paused=!state.trackingPaused;
      await request('tracking-control',{paused});
      toast(paused?uiCopy("ui.all-automatic-tracking-paused"):uiCopy("ui.all-automatic-tracking-resumed"));
    }
    if (name==='project-remove' && confirmUI(uiCopy("ui.remove-this-project-configuration-existing-records-will-be-kept"))) {
      await request('project-delete',{repo:id,review:true,author:true});
      if (selectedProject===id) {selectedProject='';persistPreference({project:selectedProject});}
      toast(uiCopy("ui.project-configuration-removed"));
    }
    if (name==='own-sync') { await request('own-sync',{}); toast(uiCopy("ui.author-sync-requested")); }
    if (name==='own-pause') {
      const item=state.own.find(item=>item.id===id);
      await request('own-pause',{id,paused:!item.paused});
      toast(item.paused?uiCopy("ui.resume-maintenance"):uiCopy("ui.pause-maintenance"));
    }
    if (name==='own-labels') {
      if (!confirmUI(uiCopy("ui.apply-the-suggested-github-labels"))) return;
      await request('own-labels',{id}); toast(uiCopy("ui.labels-updated"));
    }
    if (['repair','rebase','publish'].some(kind=>name==='own-'+kind)) {
      const kind=name.slice(4);
      if (kind==='publish' && !confirmUI(uiCopy("ui.push-the-candidate-to-the-pr-s-fork-branch"))) return;
      await request('own-run',{id,kind});
      toast(kind==='publish'?uiCopy("ui.candidate-published"):uiCopy("ui.preparing-locally"));
    }
    if (name==='identity-delete' && confirmUI(uiCopy("ui.delete-this-identity-mapping"))) await request('identity-delete',{id});
    if (name==='sync') { await request('sync',{}); toast(uiCopy("ui.sync-requested")); }
    if (name==='pause') {
      const item = state.pullRequests.find(item=>item.id===id);
      await request('pause',{id,paused:!item.paused});
      toast(item.paused?uiCopy("ui.tracking-resumed"):uiCopy("ui.tracking-paused"));
    }
    if (name==='generate' || name==='generate-urgent') {
      const urgent=name==='generate-urgent';
      await request('generate',{id,urgent}); toast(urgent?(state.trackingPaused?uiCopy("ui.started-reviewing-this-pr-results-stay-in-the-workspace"):uiCopy("ui.added-to-the-priority-queue-without-a-quota-charge")):uiCopy("ui.added-to-review-queue"));
    }
    if (name==='delete-rule' && confirmUI(uiCopy("ui.delete-this-profile-rule"))) await request('rule-delete',{id});
    if (name==='accept' || name==='reject') await request('proposal',{id,accept:name==='accept'});
    if (name==='human-comment-remove') {
      await request(name,{id});
      toast(uiCopy("ui.comment-confirmation-removed"));
    }
    if (name.startsWith('learn-')) {
      toast(uiCopy("ui.preparing-suggestions"));
      await request('learn',{history:name==='learn-history'});
      toast(uiCopy("ui.learning-complete"));
    }
    await refresh(true);
    if (drawer.open && ['pause','generate','generate-urgent'].includes(name)) detail(id);
    if (drawer.open && name.startsWith('own-') && id) authorDetail(id);
  } catch (error) { toast(error.message); }
  finally { button.disabled=false; }
});
const settingsNames=new Set([...qualityFlags,'reviewRoundLimit','repos','ignore','allowedActors','days','dailyLimit','autoReviewMaxLines','reviewDiffMaxKiB','reviewConcurrency','mode','provider','scan','learn','notify',
  'private','authorEnabled','authorMode','authorAutoPushLimit','maintenance','evolutionMode','evolutionHours','selfTroubleshooting','codexModel','reasoningEffort','reviewModel','reviewEffort']);
const listSettings=new Set(['repos','ignore']);
const booleanSettings=new Set([...qualityFlags,'scan','learn','notify','private','authorEnabled','selfTroubleshooting']);
const numericSettings=new Set(['reviewRoundLimit','days','dailyLimit','autoReviewMaxLines','reviewDiffMaxKiB','reviewConcurrency','authorAutoPushLimit','evolutionHours']);
const pendingFields=new WeakMap();
const fieldTimers=new WeakMap();

function saveField(field) {
  clearTimeout(fieldTimers.get(field));
  if (!field.isConnected || !field.checkValidity()) return;
  const value=field.type==='checkbox'?field.checked:field.value;
  if (pendingFields.has(field) && pendingFields.get(field)===value) return;
  pendingFields.set(field,value);
  void saveSettings(field.form,[field.name]).then(saved=>{
    if (!saved && pendingFields.get(field)===value) pendingFields.delete(field);
  });
}

function settingsStatus(form,message) {
  settingsStatusMessage=message;
  const feedback=form.querySelector('[data-settings-status]');
  if (feedback) feedback.textContent=translate(message);
}

function saveSettings(form,names) {
  const values=new FormData(form);
  const payload={};
  for (const name of names) {
    const value=values.get(name);
    if (['codexModel','reasoningEffort','reviewModel','reviewEffort','reviewDiffMaxKiB'].includes(name) && value===null) continue;
    payload[name]=name==='allowedActors'?nameLines(value):listSettings.has(name)?String(value||'').split(/[\s,]+/).filter(Boolean):
      booleanSettings.has(name)?values.has(name):numericSettings.has(name)?Number(value):value;
  }
  if (payload.mode==='auto') payload.confirmAuto=true;
  if (payload.authorMode && payload.authorMode!=='observe' && payload.authorMode!==state.config.authorMode) {
    if (!confirmUI(payload.authorMode==='auto' ? uiCopy("ui.allow-the-service-to-label-your-prs-push-verified"):
      uiCopy("ui.allow-automatic-label-updates-on-your-prs"))) {
      form.elements.authorMode.value=state.config.authorMode;
      return Promise.resolve(false);
    }
    payload.confirmAuthor=true;
  }
  if (payload.maintenance==='repair' && payload.maintenance!==state.config.maintenance) {
    if (!confirmUI(uiCopy("ui.allow-the-workspace-to-deploy-verified-repairs-and-restart"))) {
      form.elements.maintenance.value=state.config.maintenance;
      return Promise.resolve(false);
    }
    payload.confirmMaintenance=true;
  }
  const revision=form.dataset.revision;
  settingsStatus(form,uiCopy("ui.saving"));
  const write=settingsWrites.catch(()=>{}).then(async()=>{
    await request('settings',payload);
    const unchanged=form.dataset.revision===revision;
    if (unchanged) delete form.dataset.dirty;
    settingsStatus(form,uiCopy("ui.applied-immediately"));
    state=await request('state');
    if (unchanged && (Object.hasOwn(payload,'provider') || Object.hasOwn(payload,'reviewModel') || Object.hasOwn(payload,'codexModel'))) {
      const fields=form.querySelector('[data-provider-model-fields]');
      if (fields) {
        fields.innerHTML=providerModelFields();
        displayLanguage(fields);
      }
    }
    updateMode();
    return true;
  });
  settingsWrites=write;
  return write.catch(error=>{
    settingsStatus(form,error.message);
    toast(error.message);
    return false;
  });
}

document.addEventListener('change', event => {
  const field=event.target;
  if (field.name==='plan' && field.form?.dataset.form==='evolution-decide') {
    if (field.checked) selectedEvolutionPlans.add(field.value);else selectedEvolutionPlans.delete(field.value);
    return;
  }
  if (field.dataset.instanceSelect) {
    if (field.checked && selectedInstances.size<200) selectedInstances.add(field.dataset.instanceSelect);else selectedInstances.delete(field.dataset.instanceSelect);
    render();return;
  }
  if (field.form?.matches('.config-selection')) updateConfigurationChoices(field.form);
  if(field.name==='repo' && field.form?.dataset.form==='ci-good-second-settings') field.form.elements.url.value=state.ciGoodSecondParents?.[field.value]?.url || '';
  if (field.name==='repo' && field.form?.dataset.form==='ci-jira-settings') {
    const target=state.ciJiraTargets?.[field.value];
    field.form.elements.url.value=target?.url || '';
    field.form.elements.project.value=target?.project || '';
    field.form.elements.issueType.value=target?.issueType || 'Bug';
    return;
  }
  if (field.dataset.reviewDaySeries) {
    const hidden=new Set(hiddenReviewDaySeries);
    if (field.checked) hidden.delete(field.dataset.reviewDaySeries);
    else hidden.add(field.dataset.reviewDaySeries);
    hiddenReviewDaySeries=[...hidden];
    persistPreference({hiddenReviewDaySeries});
    updateReviewDayCharts();
    return;
  }
  const settingsForm=field.closest('[data-form=settings]');
  if (settingsForm && settingsNames.has(field.name)) {
    if (field.checkValidity()) saveField(field);
    else field.reportValidity();
    return;
  }
  if (event.target.id==='own-filter') { ownFilter=event.target.value; persistPreference({ownFilter}); render(); }
  if (event.target.id==='review-day-merge') { reviewDayMerge=event.target.value; persistPreference({reviewDayMerge}); render(); }
  if (event.target.id==='review-day-select-all') {
    for (const box of content.querySelectorAll('tr:not([hidden]) [data-review-day-select]')) {
      if (event.target.checked) reviewDaySelection.add(box.dataset.reviewDaySelect);
      else reviewDaySelection.delete(box.dataset.reviewDaySelect);
    }
    render();
  }
  if (event.target.dataset.reviewDaySelect) {
    const id=event.target.dataset.reviewDaySelect;
    if (event.target.checked) reviewDaySelection.add(id);
    else reviewDaySelection.delete(id);
    render();
  }
  if (event.target.id==='filter') { leaveLinkedSearch();filter=event.target.value; persistPreference({filter}); render(); }
  if (event.target.id==='project-filter') { leaveLinkedSearch();selectedProject=event.target.value; persistPreference({project:selectedProject}); render(); }
});
content.addEventListener('input', event => {
  const boardForm=event.target.closest('[data-form=review-day-slack],[data-form=review-day-window]');
  if (boardForm) boardForm.dataset.dirty='1';
  if (event.target.id==='queue-search') {
    const hadLinkedQuery=linkedQuery!==undefined;
    leaveLinkedSearch();
    queries[searchView(active,filter)]=event.target.value;
    if (hadLinkedQuery && selectedProject) {
      render();
      content.querySelector('#queue-search')?.focus();
    }
    applyRowSearch();
    if (!event.isComposing && document.activeElement?.id==='queue-search') showFilterMenu(document.activeElement);
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>persistPreference({queries}),250);
  }
  const form = event.target.closest('[data-form=settings]');
  if (form) {
    form.dataset.dirty='1';
    form.dataset.revision=String(Number(form.dataset.revision || 0)+1);
    const field=event.target;
    if (!settingsNames.has(field.name)) return;
    if (field.matches('select,input[type=checkbox]')) saveField(field);
    if (numericSettings.has(field.name)) {
      clearTimeout(fieldTimers.get(field));
      fieldTimers.set(field,setTimeout(()=>saveField(field),250));
    }
  }
});
content.addEventListener('toggle',event=>{
  const id=event.target.dataset?.ciIncident;
  if (id) {
    if (event.target.open) openCIIncidents.add(id);
    else openCIIncidents.delete(id);
  }
},true);
content.addEventListener('focusin',event=>{
  if (event.target.id==='queue-search') showFilterMenu(event.target);
});
content.addEventListener('focusout',event=>{
  if (event.target.id==='queue-search') closeFilterMenu();
});
content.addEventListener('click',event=>{
  if (event.target.id==='queue-search') showFilterMenu(event.target);
});
content.addEventListener('keydown',event=>{
  const input=event.target;
  if (input.id!=='queue-search' || event.isComposing) return;
  if (event.key==='Escape' && !filterMenu.hidden) {
    event.preventDefault();
    closeFilterMenu();
    return;
  }
  if (event.key==='Enter' && !filterMenu.hidden && activeSuggestion>=0) {
    event.preventDefault();
    selectFilterOption(activeSuggestion);
    return;
  }
  if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
  event.preventDefault();
  if (filterMenu.hidden) showFilterMenu(input);
  if (filterMenu.hidden) return;
  const options=[...filterMenu.children];
  options[activeSuggestion]?.setAttribute('aria-selected','false');
  const direction=event.key==='ArrowDown'?1:-1;
  activeSuggestion=activeSuggestion<0?(direction===1?0:options.length-1):(activeSuggestion+direction+options.length)%options.length;
  const selected=options[activeSuggestion];
  selected.setAttribute('aria-selected','true');
  input.setAttribute('aria-activedescendant',selected.id);
  selected.scrollIntoView({block:'nearest'});
});
filterMenu.addEventListener('pointerdown',event=>event.preventDefault());
filterMenu.addEventListener('click',event=>{
  const option=event.target.closest('[data-option]');
  if (option) selectFilterOption(Number(option.dataset.option));
});
window.addEventListener('resize',positionFilterMenu);
window.addEventListener('scroll',positionFilterMenu,true);
window.visualViewport?.addEventListener('resize',positionFilterMenu);
content.addEventListener('focusout',event=>{
  const field=event.target;
  if (field.form?.matches('[data-form=settings]') && settingsNames.has(field.name) && field.form.dataset.dirty)
    saveField(field);
});
content.addEventListener('input',event=>{
  if (!event.target.closest('[data-form=codex-chat]')) return;
  if (event.target.name==='message') chatDraft=event.target.value;
  if (event.target.name==='model') chatModel=event.target.value;
  if (event.target.name==='effort') chatEffort=event.target.value;
  if (event.target.name==='directory') chatDirectory=event.target.value;
  if (event.target.name==='timeoutMinutes') chatTimeout=Number(event.target.value);
  if (event.target.name==='context') chatContext=event.target.checked;
  chatRequestId=undefined;
});
content.addEventListener('change',event=>{
  if(event.target.closest('[data-form=codex-chat]')) {
    if (event.target.name==='provider') {
      chatProvider=event.target.value;
      chatModel=chatEffort=undefined;
      chatRequestId=undefined;
      render();
    }
    if (event.target.name==='model' && event.target.tagName==='SELECT') {
      chatModel=event.target.value;
      chatEffort=undefined;
      chatRequestId=undefined;
      render();
    }
  }
  if(event.target.matches('[data-storage-id]')) {if(event.target.checked) selectedStorage.add(event.target.dataset.storageId);else selectedStorage.delete(event.target.dataset.storageId);}
  if(event.target.matches('[data-storage-source]')) {
    const value=event.target.value;storageSource=value.startsWith('records:')?'records':value;
    if(storageSource==='records') storageBucket=value.slice(8);
    storageOffset=0;selectedStorage.clear();const rows=content.querySelector('[data-storage-rows]');if(rows) rows.innerHTML='';void loadStorage();
  }
});
document.addEventListener('submit',async event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const button = event.submitter || form.querySelector('button[type=submit]') || form.querySelector('button');
  if (form.dataset.form==='deployment-profile') {
    button.disabled=true;
    try {
      await selectDeployment(form.dataset.id,form.elements.mongoURI.value.trim());
      if (drawer.contains(form)) drawer.close();
    } catch (error) {toast(uiCopy(error.message) || error.message);}
    finally {button.disabled=false;}
    return;
  }
  if(form.dataset.form==='retention') {
    button.disabled=true;
    try {await request('retention-save',{...(storageSource==='records'?{bucket:storageBucket}:{collection:storageSource}),maxEntries:Number(form.elements.maxEntries.value),ttlDays:Number(form.elements.ttlDays.value)});await loadStorage();toast(uiCopy("ui.retention-policy-saved"));}
    catch(error) {toast(error.message);}finally {button.disabled=false;}
    return;
  }
  if (form.dataset.form==='codex-chat') {
    if (chatSending) return;
    const text=form.elements.message.value,context=form.elements.context.checked;
    chatRequestId ??= crypto.randomUUID();
    chatSending=true;button.disabled=true;
    try {
      const {provider,model,effort,agent}=chatModelSelection();
      await request('ai-task-send',{id:chatRequestId,text,context,provider,mode:'task',
        directory:form.elements.directory.value,timeoutMinutes:Number(form.elements.timeoutMinutes.value),
        ...(agent?.modelOptions?{model,effort}:{})});
      if (chatDraft===text) {chatDraft='';form.elements.message.value='';}
      chatRequestId=undefined;
      chatProvider='';chatModel=chatEffort=undefined;
      toast(uiCopy("ui.task-saved-waiting-for-the-worker-to-execute"));
      render();
    } catch(error) {
      const notice=form.querySelector('[data-chat-notice]');if (notice) notice.textContent=translate(error.message);
    } finally {
      chatSending=false;
      const send=content.querySelector('[data-form=codex-chat] button[type=submit]');
      if (send) send.disabled=state.aiTasksSupported===false || !chatModelSelection().agent?.available;
    }
    return;
  }
  if (form.dataset.form==='review-day-slack') {
    if (button) button.disabled=true;
    try {
      const fields=new FormData(form);
      await request('review-day-slack-settings',{enabled:fields.has('enabled'),workspace:fields.get('workspace'),channel:fields.get('channel'),
        startTime:fields.get('startTime'),endTime:fields.get('endTime')});
      await refresh(true);
      toast(uiCopy("ui.saved-slack-source"));
    } catch(error) { toast(error.message); }
    finally { if (button) button.disabled=false; }
    return;
  }
  const data = new FormData(form);
  const {form:kind,id,version} = form.dataset;
  button.disabled = true;
  try {
    if (kind==='periodic-interval-save') {
      const interval=event.submitter?.value==='default'?null:Math.round(Number(data.get('seconds'))*1000);
      try {await request(kind,{role:form.dataset.role,id:form.dataset.id,interval});}
      catch(error) {toast(text(error.message));return;}
      if (drawer.contains(form)) drawer.close();
      await refresh(true);
      toast(uiCopy('jobs.intervalSaved'));
      return;
    }
    if (kind==='config-backup-settings') {
      const saved=await request(kind,{repo:data.get('repo')});
      form.elements.repo.value=saved.repo;
      await refresh(true);
      toast(uiCopy("ui.backup-repository-saved"));
      return;
    }
    if (kind==='config-backup-save') {
      const file=selectedConfiguration(configFile,data);
      const result=await request(kind,{file,destination:form.dataset.destination});
      if (drawer.contains(form)) drawer.close();
      await refresh(true);
      toast(translate(result.changed?uiCopy("ui.backed-up-to-github"):uiCopy("ui.github-backup-is-up-to-date"))+' · '+result.repo);
      return;
    }
    if (kind==='config-preview') {
      const file=data.get('preset');
      if (file.size>256000) throw Error(uiCopy("ui.the-configuration-file-is-too-large"));
      let payload;
      try { payload=JSON.parse(await file.text()); } catch { throw Error(uiCopy("ui.the-configuration-file-contains-invalid-data")); }
      const preview=await request(kind,payload);
      if (drawer.open && drawer.contains(form)) configurationChoices({format:payload.format,version:payload.version,...preview},true,file.name);
      return;
    }
    if (kind==='config-download') {
      downloadConfiguration(selectedConfiguration(configFile,data));
      drawer.close();
      return;
    }
    if (kind==='config-import') {
      const selected=selectedConfiguration(configFile,data);
      await settingsWrites.catch(()=>{});
      const result=await request(kind,selected);
      configFile=undefined;
      drawer.close();
      await refresh(true);
      toast(result.modelAvailable===false && selected.version===1?uiCopy("ui.configuration-imported-your-model-settings-were-kept"):uiCopy("ui.shared-configuration-imported"));
      return;
    }
    if (kind==='reviewer-comments') {
      const query=data.get('query');
      const result=await request(kind,{query,repo:selectedProject});
      if (drawer.open && drawer.contains(form)) reviewerCommentsDrawer(query,result);
      return;
    }
    if (kind==='reviewer-comment-feedback') {
      if (form.dataset.saving) return;
      form.dataset.saving='1';
      const buttons=[...form.querySelectorAll('button')];
      for (const control of buttons) control.disabled=true;
      try {
        const article=form.closest('.reviewer-comment');
        const replacement=data.get('replacement');
        const update=button.value==='github';
        const {comment,updated}=await request(update?'reviewer-comment-edit':kind,{url:form.dataset.url,hash:form.dataset.hash,
          scope:form.dataset.scope,note:data.get('note'),replacement:update || replacement!==article.querySelector('blockquote').textContent?replacement:''});
        form.dataset.hash=comment.hash;
        article.querySelector('blockquote').textContent=comment.body;
        if (update) form.elements.replacement.value=comment.body;
        form.elements.note.value='';
        const result=form.querySelector('[data-comment-result]');
        result.hidden=false;
        result.textContent=translate(updated?uiCopy("ui.updated-github-comment-and-saved-feedback"):uiCopy("ui.feedback-recorded"));
      } finally {
        delete form.dataset.saving;
        for (const control of buttons) control.disabled=false;
      }
      return;
    }
    if (kind==='review-day-window') {
      const localTime=name=>`${data.get(name+'Date')}T${data.get(name+'Hour')}:${data.get(name+'Minute')}`;
      await request(kind,{timezone:data.get('timezone'),startLocal:localTime('start'),endLocal:localTime('end'),
        wiki:data.get('wiki'),destination:data.get('destination'),repo:data.get('repo'),
        displayName:data.get('displayName'),autoReport:data.has('autoReport')});
      toast(uiCopy("ui.saved-review-window"));
    }
    if(kind==='ci-good-second-settings') {await request(kind,Object.fromEntries(data));drawer.close();}
    if (kind==='ci-jira-settings') {
      await request(kind,Object.fromEntries(data));
      drawer.close();
      toast(uiCopy("ui.saved-jira-destination"));
    }
    if (kind==='track') {
      const urgent=button.value==='urgent';
      await request('track',{pr:data.get('pr'),urgent,repo:selectedProject});
      leaveLinkedSearch();
      trackOpen=false; filter='all'; persistPreference({filter}); toast(urgent?(state.trackingPaused?uiCopy("ui.started-reviewing-this-pr-results-stay-in-the-workspace"):uiCopy("ui.added-to-the-priority-queue-without-a-quota-charge")):uiCopy("ui.added-to-queue"));
    }
    if (kind==='connection') {
      await request('connection-save',{app:id,...Object.fromEntries(data)});
      drawer.close();toast(uiCopy("ui.saved-reconnecting-the-local-service"));
    }
    if (kind==='project') {
      await request('project-save',{repo:data.get('repo'),days:data.get('days'),review:data.has('review'),author:data.has('author'),
        authorFollowup:{selfReview:data.get('selfReview'),draft:data.get('draft'),reviewRequest:data.get('reviewRequest')}});
      drawer.close(); toast(uiCopy("ui.project-saved"));
    }
    if (kind==='identity') {
      const words=name=>String(data.get(name)||'').split(/[\s,]+/).filter(Boolean);
      await request('identity-save',{id,github:words('github'),slack:words('slack'),aliases:nameLines(data.get('aliases'))});
      drawer.close(); toast(uiCopy("ui.identity-mapping-saved"));
    }
    if (kind==='update-settings') {
      await request(kind,{enabled:data.has('enabled'),delayMinutes:Number(data.get('delayMinutes'))});
      await refresh(true);
      return;
    }
    if (kind==='evolution-feedback') {
      const saved=await request(kind,{note:data.get('note')});
      form.reset();
      await refresh(true);
      document.getElementById('evolution-feedback-'+saved.id)?.scrollIntoView({block:'nearest'});
      toast(uiCopy('evolution.feedbackSaved')+(saved.id?' #'+saved.id.slice(0,8):''));
      return;
    }
    if (kind==='evolution-decide') {
      const ids=data.getAll('plan');
      if (!ids.length) throw Error(uiCopy('evolution.selectPlan'));
      await request(kind,{ids,decision:button.value});
      for (const plan of ids) selectedEvolutionPlans.delete(plan);
      await refresh(true);
      return;
    }
    if (kind==='settings') {
      await saveSettings(form,[...settingsNames]);
      return;
    }
    if (kind==='human-comment-confirm') {
      await request(kind,{url:data.get('url')});
      toast(uiCopy("ui.confirmed-as-your-comment"));
    }
    if (kind==='rule') {
      await request('rule-save',{id,category:data.get('category'),text:data.get('text')});
      drawer.close(); toast(uiCopy("ui.profile-rule-saved"));
    }
    if (kind==='draft') {
      const draft = state.drafts[id];
      const edited = {summary:data.get('summary') ?? draft.summary,comments:draft.comments.map((item,i)=>({...item,body:data.get('comment'+i)})).filter(item=>item.body.trim())};
      const verdict = button.value;
      const changed = JSON.stringify(edited)!==JSON.stringify({summary:draft.summary,comments:draft.comments});
      if (verdict==='save') {
        await request('draft-save',{id,version,edited});
        toast(uiCopy("ui.draft-saved"));
      } else if (verdict==='publish' || verdict==='continue') {
        await request('publish',{id,version,edited:verdict==='publish'?edited:null});
        toast(draft.approve?uiCopy("ui.approved-on-github"):draft.resolutions?.length && !edited.summary && !edited.comments.length?uiCopy("ui.checked-github-review-threads"):uiCopy("ui.published-to-github"));
      } else {
        await request('feedback',{id,version,verdict,note:data.get('note'),after:changed?edited:null});
        toast(uiCopy("ui.feedback-recorded"));
      }
    }
    await refresh(true);
    if (kind==='draft') detail(id);
  } catch (error) { toast(error.message); }
  finally { button.disabled=false; }
});
display();
refresh(true).catch(error=>toast(error.message));
setInterval(()=>refresh().catch(()=>{}),6500);

document.querySelector('#release-update-dialog').addEventListener('cancel',event=>event.preventDefault());
setInterval(syncUpdateDialog,1000);
setInterval(loadTraffic,5000);
window.addEventListener('resize',()=>{if(active==='traffic') renderTraffic();});
