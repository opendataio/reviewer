import { translate, setLanguage, displayLanguage } from '/i18n.js';
import { compilePRFilter, indexPR, suggestPRFilters } from '/pr-filter.js';
const chartModule=await import('/review-day-charts.js').catch(()=>null);
const content = document.querySelector('#content');
const drawer = document.querySelector('#detail');
const connectionStatus = document.querySelector('#connection-status');
const navNames = {queue:'PR 队列',reviewDay:'Review Day',assigned:'分配给我',approvals:'批准总结',author:'我的 PR',failedCI:'Failed CI',codexChat:'AI 任务',storage:'数据管理',identity:'人物与身份',projects:'项目',profile:'审查画像',activity:'活动记录',updates:'更新记录',deployments:'部署实例',settings:'连接与设置'};
const phases = {checking:'读取中',queued:'等我 Review',ready:'草稿待看',reviewer:'等我 Review',manualReview:'待人工审查',author:'等作者',quiet:'已审查，无评论',
  approved:'已批准',merged:'已合并',paused:'已暂停',ignored:'已忽略',closed:'已关闭',draftPR:'Draft PR',private:'私有仓库',own:'自己的 PR',
  old:'超出时间范围',disabled:'项目已停用',filtered:'人物规则未通过',needs:'等我处理',prepared:'候选已验证',running:'等 CI',watching:'跟进中',
  labels:'有标签建议',working:'处理中',reviewing:'正在审查',publishing:'正在发布',error:'需查看现场',protected:'专项验证',oversize:'超出自动审查范围'};
const filters = {all:'全部',automatic:'自动审查队列',quotaFree:'免额度审查请求',reviewed:'已自动审查',running:'进行中',deferred:'等待额度',retrying:'等待重试',oversize:'超出自动审查范围',manualReview:'待人工审查',review:'等我 Review',author:'等作者',paused:'已暂停',complete:'其他'};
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
const chip = phase => `<span class="chip ${phase}">${phases[phase] || '读取中'}</span>`;
function prStatusMarkup(pr) {
  if (!pr || ['merged','closed'].includes(pr.phase)) return '';
  const ci=pr.ciStatusHead===pr.head?pr.requiredCI?.ci:'unknown';
  const labels={failed:['error','必需 CI 失败'],pending:['checking','必需 CI 进行中'],passed:['approved','必需 CI 已通过'],
    none:['watching','无必需 CI'],unknown:['checking','必需 CI 待核对']};
  const [kind,text]=labels[ci] || labels.unknown;
  const failures=ci==='failed'?(pr.requiredCI?.ciFailures || []):[];
  return `<div class="pr-status"><span class="chip ${kind}">${text}</span>${pr.autoMergeEnabled===true?
    '<span class="chip watching">已开启自动合并</span>':''}${failures.length?`<div class="pr-meta">${failures.map(escape).join(' · ')}</div>`:''}</div>`;
}

const label = pr => pr.repo + '#' + pr.number;
const ciPlanText={skip:'可跳过昂贵 CI',smoke:'保留 smoke',full:'需要完整验证',standard:'保留默认 CI'};
function ciPlanMarkup(plan) {
  if (!plan) return '';
  return `<div class="description"><strong>${ciPlanText[plan.kind] || ''}</strong> · ${escape(plan.reason)}
    ${plan.hasSkip && plan.kind!=='skip'?`<div>已有跳过标签，建议先核对 smoke 覆盖</div>`:''}</div>`;
}
const action = (label,name,id='',variant='') =>
  `<button type="button" class="button ${variant}" data-action="${name}" data-id="${escape(id)}">${escape(label)}</button>`;
const bucket = pr => ['queued','ready','reviewer','checking','manualReview'].includes(pr.phase) ? 'review' :
  ['author','paused','oversize'].includes(pr.phase) ? pr.phase : 'complete';
const ruleSource = source => github(source) ? `<a href="${github(source)}" target="_blank" rel="noreferrer">查看历史评论 ↗</a>` :
  escape(state.feedback.some(item => item.id === source) ? '来自你的反馈' : (/^[a-f\d-]{36}$/i.test(source) ? '来自你的反馈' : source));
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
    for (let attempt=0;attempt<(['own-review','pr-ci-repair'].includes(path)?720:24);attempt++) {
      const command=await request('admin-command-status',{id:result.commandId});
      if (command.status==='done') return command.result ?? {ok:true};
      if (command.status==='failed') throw Error(command.error);
      if (!state.workerOnline) break;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    throw Error('请求已保存，等待执行服务处理');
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
  let detail=translate('存储目标未知');
  if (!connectionStatus.hidden) detail=translate('存储状态未确认');
  else if (storage?.engine==='sqlite') detail=translate('本地 SQLite')+' · '+storage.target;
  else if (storage?.engine==='mongodb') {
    const name=storage.hosts.some(host=>/\.mongodb\.net(?::\d+)?$/i.test(host))?'MongoDB Atlas':'MongoDB';
    detail=[name,storage.target,...storage.hosts].join(' · ');
    const usage=state.databaseUsage;
    if(usage?.available) detail+=' · '+mb(usage.usedBytes)+' / '+mb(usage.budgetBytes)+(usage.scope==='cluster'?' · cluster':' · database only')+(usage.ratio>=.8?' ⚠':'');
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
  label.textContent=translate(admin?'管理员模式':'执行模式');
  tracking.textContent=translate(state.trackingPaused?'恢复所有自动跟进':'暂停所有自动跟进');
  tracking.setAttribute('aria-pressed',String(state.trackingPaused===true));
  if (admin) banner.textContent=translate(state.workerOnline?'执行服务在线':'执行服务离线')+' · '+
    translate('此界面读取数据库，手动请求交给执行服务处理。');
}
function display() {
  document.querySelector('#workspace-title').textContent=state?.workspaceTitle?.[language] || '';
  const versionLabel=document.querySelector('#app-version');
  const version=state?.version;
  versionLabel.hidden=!state;
  versionLabel.title=version?.commit || '';
  if (version) {
    versionLabel.textContent=(language==='en'?'Commit ':'提交 ')+version.commit.slice(0,12)+' · '+commitTime(version.committedAt);
  } else versionLabel.textContent=language==='en'?'Deployment version unverified':'部署版本未核验';
  document.documentElement.dataset.theme=theme;
  document.documentElement.lang=language==='en'?'en':'zh-CN';
  document.title=language==='en'?'Reviewer · Review workspace':'Reviewer · 审查工作台';
  const languageButton=document.querySelector('[data-action=language]');
  languageButton.textContent=language==='en'?'中文':'EN';
  languageButton.setAttribute('aria-label',language==='en'?'Switch to Chinese':'切换英文');
  const themeButton=document.querySelector('[data-action=theme]');
  themeButton.setAttribute('aria-label',theme==='dark'?'切换浅色主题':'切换深色主题');
  setLanguage(language);
  updateStorageStatus();
  updateServiceMode();
  displayLanguage(document.body);
  if (state && active==='reviewDay') updateReviewDayCharts();
}

function updateReviewDayCharts() {
  if (!chartModule) return;
  const {drawReviewDayCharts,hourlyReviewDay}=chartModule;
  const board=state.reviewDay;
  const bins=hourlyReviewDay(board.rows.filter(matchesProject),board.window,state.status.login);
  drawReviewDayCharts(content,bins,{language,timeZone:board.window?.timezone || state.quotaTimeZone,dark:theme==='dark',throughLabel:translate('截至')});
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
  return `<section class="review-day-trends"><div class="trend-heading"><h2>累计趋势</h2>
    <span>${time.formatRange(new Date(windowStart),new Date(windowEnd))} · ${escape(timezone)}</span></div>
    <div class="trend-grid">${chart('合并 PR',['merged','myMerges'])}${chart('审查 PR',['reviewed'])}
      ${chart('批准 PR',['approved','myApprovals'])}${chart('Slack PR 进度',['slackShared','slackReviewed','slackMerged'])}</div></section>`;
}
const projectOptions = () => state.config.repos.filter(repo=>repo!=='*');
function toolsMarkup() {
  const projects=projectOptions();
  const project=linkedQuery===undefined?selectedProject:'';
  return `<div class="pr-filter-field"><input id="queue-search" class="queue-search" type="search" maxlength="150"
    aria-label="筛选 PR" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="pr-filter-options"
    autocomplete="off" placeholder='筛选 PR，如 is:open ci:failed' value="${escape(searchQuery())}">
    <details class="pr-filter-guide"><summary>筛选语法</summary>
      <p>空格连接多个条件，加引号匹配带空格的文字，前缀 - 排除条件。</p>
      <div><code>is:open ci:failed -is:draft</code></div>
      <div><code>author:@me label:"needs review"</code></div>
      <p>条件取决于当前列表已同步的数据。</p>
      <div><code>repo:</code> <code>author:</code> <code>reviewer:</code> <code>assignee:</code> <code>base:</code> <code>label:</code>
      <code>is:</code> <code>status:</code> <code>ci:</code> <code>merge:</code> <code>source:</code> <code>recommendation:</code> <code>result:</code></div>
    </details></div>
    <button type="button" class="button ghost" data-action="clear-search" hidden>清除搜索</button>
    <span class="description" data-search-empty role="status" hidden>没有匹配的 PR</span>
    ${projects.length>1?`<select id="project-filter" aria-label="筛选项目"><option value="">所有项目</option>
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
    <label>PR 链接或编号<input type="text" name="pr" required maxlength="500" placeholder="owner/repo#123"></label>
    <div class="actions"><button class="button" value="normal">加入队列</button>
    <button class="button primary" value="urgent">立即审查 · 免额度</button></div></form></section>` : '';
}
function reviewHistory() {
  const history=state.reviewHistory.filter(matchesProject);
  const activeRows=history.filter(item=>!item.removed);
  const choices={all:'全部已审',sent:'已发评论',quiet:'无评论',removed:'已移除'};
  const results={draft:'已生成草稿',sent:'已发评论',approved:'已批准',resolved:'已解决审查讨论',quiet:'无评论',sending:'发送中',uncertain:'发送待确认',discarded:'略过草稿'};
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
      <div class="pr-meta">${escape(label(item))}</div>${requestSourceMarkup(item.id,'GitHub')}</td>
      <td>${chip(item.phase)}${prStatusMarkup(current)}</td>
      <td><div class="review-outcome"><span class="chip ${item.result==='draft'?'reviewer':item.result}">${results[item.result] || '已审查'}</span>
        ${item.approvalUrl && github(item.approvalUrl)?`<a href="${github(item.approvalUrl)}" target="_blank" rel="noreferrer">${item.approvalOrigin==='account-unmarked'?'看已有批准 ↗':'看批准 ↗'}</a>`:''}
        ${item.sentAt?action('查看 Reviewer 评论','reviewer-comments',item.id,'ghost'):''}
        ${item.sentAt && link?`<a href="${link}" target="_blank" rel="noreferrer">去 GitHub ↗</a>`:''}
        ${item.resolvedThreads?.length && item.result!=='resolved'?'<span class="chip quiet">已解决审查讨论</span>':''}</div></td>
      <td>${when(item.reviewedAt || item.sentAt)}${reviewRunDetails(item)}</td>
      <td><div class="row-actions history-actions">${item.removed?action('恢复显示','history-restore',item.id):
        (['author','quiet','reviewer','queued','approved','ready'].includes(item.phase)?action('立即复审','generate-urgent',item.id,'ghost'):'')+
        (sorted?'':action('上移','history-up',item.id,'ghost')+action('下移','history-down',item.id,'ghost'))+action('移除','history-remove',item.id,'ghost danger')}</div></td>
    </tr>`;
  }).join('');
  return hero('已自动审查','查看审查结果与 PR 当前状态。顺序和移除记录会保存。',
    `<div class="actions">${action('查找 Reviewer 评论','reviewer-comments')}${action('指定 PR','track-open')}${action('返回 PR 队列','history-back')}</div>`)+trackForm()+
    `<section class="panel"><div class="panel-heading"><div class="actions">
      ${Object.entries(choices).map(([key,name])=>action(name,'history-filter',key,reviewedFilter===key?'primary':'')).join('')}
      ${sorted?action('恢复自定义顺序','table-sort-reset','reviewed'):''}
      </div><div class="queue-tools">${toolsMarkup()}</div></div>
      ${tableRows?`<div class="table-wrap"><table><thead><tr>${tableHeader('reviewed','pr','Pull request')}${tableHeader('reviewed','status','当前状态')}${tableHeader('reviewed','result','审查结果')}${tableHeader('reviewed','updated','最近审查')}<th scope="col">操作</th></tr></thead><tbody>${tableRows}</tbody></table></div>`:'<p class="empty">这个筛选下没有审查记录。</p>'}</section>`;
}
function queue() {
  if (filter==='reviewed') return reviewHistory();
  const prs=state.pullRequests.filter(matchesProject);
  const tracked = prs.filter(pr => !['closed','merged','ignored','own','filtered','old'].includes(pr.phase)).length;
  const counts = {all:tracked,review:prs.filter(pr => bucket(pr) === 'review').length,
    author:prs.filter(pr => bucket(pr) === 'author').length,paused:prs.filter(pr => pr.paused).length};
  counts.manualReview=prs.filter(pr=>pr.phase==='manualReview').length;
  if (prs.some(pr=>pr.phase==='oversize')) counts.oversize=prs.filter(pr=>pr.phase==='oversize').length;
  const positions=new Map(state.automaticQueue.map((key,index)=>[key,index]));
  const running=new Map(state.activeReviews.map(job=>[job.id,job]));
  const deferred=new Set(state.deferredQueue);
  const retrying=new Map(state.retryingQueue.map(job=>[job.id,job.after]));
  const quotaFree=new Set(state.quotaExempt);
  const terminal=new Set(['closed','merged','ignored','own','filtered','old']);
  const quotaPosition=id=>running.has(id)?0:positions.has(id)?positions.get(id)+1:Infinity;
  const visible = prs.filter(pr => filter==='manualReview' ? pr.phase==='manualReview' : filter === 'automatic' ? positions.has(pr.id) :
    filter==='running' ? running.has(pr.id) : filter==='deferred' ? deferred.has(pr.id) :
    filter==='retrying' ? retrying.has(pr.id) :
    filter==='quotaFree' ? quotaFree.has(pr.id) && !terminal.has(pr.phase) :
    filter === 'all' ? !terminal.has(pr.phase) : bucket(pr) === filter)
    .sort((a,b) => filter==='automatic'?positions.get(a.id)-positions.get(b.id):
      filter==='running'?running.get(a.id).startedAt.localeCompare(running.get(b.id).startedAt):
      filter==='retrying'?retrying.get(a.id)-retrying.get(b.id):
      (filter==='quotaFree'?quotaPosition(a.id)-quotaPosition(b.id):0) || String(b.updated || '').localeCompare(a.updated || ''));
  const metrics = Object.entries(counts).map(([key,count]) => `<button class="metric ${filter===key?'selected':''}" data-filter="${key}">
    <span>${key==='all'?'跟进 PR':filters[key]}</span><strong>${count}</strong></button>`).join('');
  const queueStatus=pr=>{
    const job=running.get(pr.id);
    if (job) return phases[job.stage==='publish'?'publishing':'reviewing'];
    if (retrying.has(pr.id)) return filters.retrying;
    if (deferred.has(pr.id)) return filters.deferred;
    return positions.has(pr.id)?'等待自动审查':phases[pr.phase];
  };
  sortTable(visible,'queue',{pr:pr=>pr.title || label(pr),status:pr=>translate(queueStatus(pr)),
    trigger:pr=>translate(pr.triggers.at(-1)?.label),updated:pr=>pr.updated});
  const rows = visible.map(pr => {
    const signal=pr.triggers.at(-1);
    const slackSignal=signal?.kind==='slack'?signal:pr.intake?.kind==='slack'?pr.intake:null;
    const job=running.get(pr.id);
    const retryAt=retrying.get(pr.id);
    const valid=state.drafts[pr.id];
    const draft = valid && valid.head===pr.head && valid.trigger===signal?.id ? valid : null;
    const hasDraft = draft && ['draft','sending','uncertain'].includes(draft.state) && !pr.paused;
    const priority=state.manualPriority.includes(pr.id)?'手动优先 · 免额度':state.followupPriority.includes(pr.id)?'作者回复优先 · 免额度':
      signal?.kind==='reviewDaySlack'?'Slack 优先 · 免额度':'VIP 优先 · 免额度';
    const sourceKind=signal?.kind==='manual'?'manual':slackSignal || signal?.kind==='reviewDaySlack'?'slack':signal?'github':'';
    return `<tr ${searchAttributes(pr,{source:sourceKind,quotaFree:quotaFree.has(pr.id),running:Boolean(job),
      extra:[slackSignal?.slackSource?.workspaceName,slackSignal?.slackSource?.channelName].filter(Boolean),
      ...(pr.phase==='draftPR'?{draft:true}:{})})}><td><button class="link-button pr-title" data-action="detail" data-id="${escape(pr.id)}">${escape(pr.title || label(pr))}</button>
      <div class="pr-meta">${escape(label(pr))}${pr.author ? ' · @'+escape(pr.author):''}</div></td>
      <td>${retryAt || deferred.has(pr.id) || positions.has(pr.id)?`<span class="chip queued">${retryAt?filters.retrying:deferred.has(pr.id)?filters.deferred:'等待自动审查'}</span>`:chip(job?job.stage==='publish'?'publishing':'reviewing':pr.phase)}${prStatusMarkup(pr)}
      ${job?`<div class="pr-meta">开始于 ${when(job.startedAt)}</div>`:retryAt?`<div class="description">最早重试时间 · ${when(retryAt)}</div>`:pr.phase==='oversize'?`<div class="pr-meta">${pr.reviewScope?.lines ?? pr.changedLines} / ${state.config.autoReviewMaxLines} 行</div>`:''}</td><td>${escape(signal?.label || '—')}${slackSignal && slackSignal!==signal?`<div class="description">${escape(slackSignal.label)}</div>`:''}${slackRequestSource(slackSignal)}${quotaFree.has(pr.id)?`<div class="description">${priority}</div>`:''}</td><td>${when(pr.updated)}</td>
      <td><div class="row-actions">${action(hasDraft ? '查看草稿':'详情','detail',pr.id,'ghost')}${!job && ['queued','oversize','manualReview'].includes(pr.phase) && (state.trackingPaused || !state.manualPriority.includes(pr.id))?action('立即审查','generate-urgent',pr.id,'ghost'):''}${!['closed','merged','ignored','own','filtered','old'].includes(pr.phase) ? action(pr.paused?'恢复':'暂停','pause',pr.id) : ''}</div></td></tr>`;
  }).join('');
  const {status, config} = state;
  const reviewMode=state.trackingPaused?'已暂停所有自动跟进':!config.scan?'后台跟进已暂停':config.reviewMode==='paused'?'审查已暂停，继续接收入队':'自动审查已开启';
  const countInProject=group=>prs.filter(pr=>group.has(pr.id)).length;
  const retryCount=countInProject(retrying);
  const deferredCount=countInProject(deferred);
  const controls=`<div class="panel-heading"><div><h2>${reviewMode}</h2><p class="description">全局并发 ${running.size} / ${config.reviewConcurrency} · 今日额度已用 ${state.budget.used} / ${state.budget.limit}</p></div>
  <div class="actions">${action('进行中 · '+countInProject(running),'show-running','','primary')}${action('已自动审查','show-reviewed')} ${action('自动审查队列 · '+countInProject(positions),'show-automatic')}${action('免额度审查请求','show-quota-free')}
  ${retryCount?action('等待重试 · '+retryCount,'show-retrying'):''}${deferredCount?action('等待额度 · '+deferredCount,'show-deferred'):''}
  ${action(config.reviewMode==='paused'?'恢复审查':'暂停审查',config.reviewMode==='paused'?'review-resume':'review-pause')}</div></div>`;
  return hero('PR 队列','自动接收明确 @ 你的请求，也可以手动指定 PR。',action('指定 PR','track-open','','primary')) + trackForm() +
    `<div class="metrics">${metrics}</div><section class="panel control-panel">${controls}</section>` +
    (status.githubError || status.modelError ? `<div class="notice">${escape([status.githubError,status.modelError].filter(Boolean).join(' · '))}</div>`:'') +
    `<section class="panel"><div class="panel-heading"><h2>${filter==='all'?'跟进列表':filters[filter]}</h2><div class="queue-tools">${tableSorts.queue?.key?action('恢复队列顺序','table-sort-reset','queue'):''}${toolsMarkup()}<select id="filter" aria-label="筛选状态">
    ${Object.entries(filters).map(([key,name])=>`<option value="${key}" ${key===filter?'selected':''}>${name}</option>`).join('')}</select></div></div>
    ${rows ? `<div class="table-wrap"><table class="queue-table"><thead><tr>${tableHeader('queue','pr','Pull request')}${tableHeader('queue','status','状态')}${tableHeader('queue','trigger','最近触发')}${tableHeader('queue','updated','入队时间')}<th scope="col">操作</th></tr></thead><tbody>${rows}</tbody></table></div>` :
    '<p class="empty">这个筛选下还没有 PR。</p>'}</section>
    <p class="sync-note">${config.scan ? 'GitHub 同步 · '+when(status.lastPoll) : '后台跟进已暂停'}</p>`;
}
function profile() {
  const proposals = state.proposals.map(rule => `<div class="rule"><span class="tag">${escape(rule.category)}</span>
    <div><p data-no-translate>${escape(rule.text)}</p><small>${ruleSource(rule.source)}</small></div>
    <div class="actions">${action('采纳','accept',rule.id,'primary')}${action('略过','reject',rule.id)}</div></div>`).join('');
  const entries = state.profile.map(rule => `<div class="rule"><span class="tag">${escape(rule.category)}</span>
    <div><p data-no-translate>${escape(rule.text)}</p><small>${ruleSource(rule.source)}${rule.edited?' · 已编辑':''}</small></div>
    <div class="actions">${action('编辑','rule',rule.id)}${action('删除','delete-rule',rule.id,'ghost danger')}</div></div>`).join('');
  const samples=(state.humanComments || []).map(item=>`<div class="rule">
    <span class="tag">本人确认</span><div>${ruleSource(item.url)}<small>${when(item.at)}</small></div>
    <div class="actions">${action('取消确认','human-comment-remove',item.id,'ghost')}</div></div>`).join('');
  return hero('审查画像','调整替身如何判断、措辞和跟进。',action('＋ 添加规则','rule','','primary')) +
    `<section class="panel"><div class="panel-heading"><h2>学习建议 ${state.proposals.length || ''}</h2>
    <div class="actions">${action('学习历史','learn-history')}${action('学习反馈','learn-feedback')}</div></div>
    ${proposals || '<p class="empty">目前没有待确认的学习建议。</p>'}</section>
    <section class="panel"><div class="panel-heading"><div><h2>本人评论样本</h2>
    <p class="description">历史学习只使用你确认过的本人评论。请粘贴 GitHub 评论或审查的链接。</p></div></div>
    <form class="form" data-form="human-comment-confirm">
      <label>GitHub 评论链接<input type="url" name="url" required></label>
      <div class="actions"><button class="button primary" type="submit">这是我发的</button></div>
    </form>
    ${samples || '<p class="empty">还没有确认过的本人评论。</p>'}</section>
    <section class="panel"><div class="panel-heading"><h2>当前规则</h2></div>${entries || '<p class="empty">目前没有自定义规则。</p>'}</section>`;
}
const commitTime=value=>new Intl.DateTimeFormat('en-CA',{
  timeZone:state.quotaTimeZone,year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'shortOffset',
}).format(new Date(value));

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
      ? ` · 提交者 <span data-committer data-no-translate>${escape(entry.committer)}</span>` : ''}</div></div>
  </li>`).join('');
  return hero('更新记录','查看当前部署包含的最近提交。')+
    `<section class="panel"><div class="panel-heading"><h2>本机运行版本</h2>
    ${version?'<div>'+commitLink(version.commit)+' · <time data-no-translate>'+escape(commitTime(version.committedAt))+'</time></div>':''}</div>
    ${version?'':'<p class="empty">部署版本未核验</p>'}</section>
    <section class="panel"><div class="panel-heading"><h2>最近提交</h2></div>
    ${rows?`<ol class="timeline update-log">${rows}</ol>`:'<p class="empty">当前部署没有提交记录。</p>'}</section>`;
}
const selectedInstances=new Set();
function deploymentsPage() {
  const info=state.deployments;
  const heading=hero('部署实例','显示连接同一 MongoDB 的 Reviewer 服务。每 5 秒上报一次心跳，超过 20 秒未上报即视为离线。');
  if (!info?.available) {
    const message=info?.reason==='sqlite'?'当前使用本地 SQLite，共享实例列表需要 MongoDB。':'暂时无法读取部署实例。';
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
      <td>${!row.online?`<label class="check"><input type="checkbox" data-instance-select="${escape(row.id)}" ${selectedInstances.has(row.id)?'checked':''} aria-label="${escape(translate('选择实例')+' '+row.machine+' PID '+row.pid)}"></label>`:''}<strong data-no-translate>${escape(row.machine)}</strong>${current?' <span class="chip watching">当前实例</span>':''}
        <div class="pr-meta">${escape(platform[row.platform] || row.platform)} · PID ${escape(row.pid)} · ${escape(row.port)}</div></td>
      <td><span class="chip ${isAdmin?'queued':'watching'}">${isAdmin?'管理员':'执行端'}</span></td>
      <td><span class="chip ${row.online?'watching':'paused'}">${row.online?'在线':'离线'}</span></td>
      <td><span class="instance-label" aria-hidden="true">上次心跳</span>${heartbeatTime(row.lastHeartbeat)}</td>
      <td><span class="instance-label" aria-hidden="true">启动时间</span>${heartbeatTime(row.startedAt)}</td>
      <td>${row.version?.commit?`<code title="${escape(row.version.commit)}">${escape(row.version.commit.slice(0,12))}</code>`:'—'}</td>
    </tr>`;
  }).join('');
  const counts=[
    ['已登记机器',info.machineCount],['在线机器',info.onlineMachineCount],
    ['在线实例',info.onlineInstanceCount],['已登记实例',info.instances.length],
  ];
  return heading+`<div class="metrics">${counts.map(([label,value])=>`<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join('')}</div>
    <div class="instance-columns">${[true,false].map(online=>{
      const items=info.instances.filter(row=>row.online===online);
      return `<section class="panel" data-instance-group="${online?'online':'offline'}"><div class="panel-heading"><h2>${online?'在线实例':'离线实例'} · ${items.length}</h2></div>
        ${online?'':`<p class="description">离线记录仅保留最近 2 天。清理只移除记录，不停止任何服务。</p>
          <div class="actions">${action('全选离线','instances-select-all')}${action('清空选择','instances-select-none')}
          <button class="button" data-action="instances-cleanup" ${selectedInstances.size?'':'disabled'}>${translate('清理所选')} (${selectedInstances.size})</button></div>`}
        ${items.length?`<div class="table-wrap"><table class="instance-table"><thead><tr>
          <th scope="col">机器</th><th scope="col">角色</th><th scope="col">状态</th>
          <th scope="col">上次心跳</th><th scope="col">启动时间</th><th scope="col">版本</th>
        </tr></thead><tbody>${rows(items)}</tbody></table></div>`:`<p class="empty">${online?'当前没有在线实例。':'最近两天没有离线实例。'}</p>`}
      </section>`;
    }).join('')}</div>`;

}
let chatMessages=[],chatDraft='',chatContext=true,chatRequestId,chatLoading=false,chatSending=false,chatDirectory='',chatTimeout=60,chatModel='',chatProvider='codex';
const chatStatus={pending:'等待 Worker',running:'AI 正在执行',done:'执行结束',failed:'执行失败',interrupted:'执行已中断',cancelled:'已取消'};
function codexChatPage() {
  return hero('AI 任务','通过 MongoDB 把任务交给 Worker 的 AI 工具执行，保存最近 20 条任务及结果。')+
    `<section class="panel"><form class="form codex-chat-form" data-form="codex-chat">
      <label>AI 工具<select name="provider">${(state.taskAgents?.length?state.taskAgents:[{id:'codex',label:'Codex',available:false},{id:'claude',label:'Claude Code',available:false},{id:'doubao',label:'Doubao CLI',available:false},{id:'workbuddy',label:'WorkBuddy Code',available:false}]).map(agent=>`<option value="${escape(agent.id)}" ${chatProvider===agent.id?'selected':''} ${!agent.available?'disabled':''}>${escape(agent.label)}${agent.available?'':' · Worker 未安装或未配置'}</option>`).join('')}</select></label>
      <p class="description">可用表示 Worker 已找到命令行工具；使用前需在 Worker 登录对应账号。</p>
      <label>任务指令<textarea name="message" maxlength="16000" rows="5" required placeholder="描述要在 Worker 上执行的任务…">${escape(chatDraft)}</textarea></label>
      <label>Worker 工作目录（可选）<input name="directory" value="${escape(chatDirectory)}" maxlength="2000" placeholder="留空使用此任务的独立工作目录"></label>
      <label>任务模型<input name="model" list="task-models" value="${escape(chatModel)}" maxlength="80" placeholder="${chatProvider==='codex'?'沿用 Reviewer 设置 · '+escape(state.config.codexModel || 'default'):'留空使用工具默认模型'}"><datalist id="task-models">${(chatProvider==='codex'?state.codexModels || []:[]).map(model=>`<option value="${escape(model.id)}">${escape(model.name || model.id)}</option>`).join('')}</datalist></label>
      <label>超时（分钟）<input name="timeoutMinutes" type="number" min="1" max="1440" value="${chatTimeout}" required></label>
      <label class="checkbox-label"><input type="checkbox" name="context" ${chatContext?'checked':''}> 携带最近对话</label>
      <p class="description">所选 AI 工具使用 Worker 当前用户的权限执行命令、读写文件和联网。管理员端只读写 MongoDB。</p>
      ${state.aiTasksSupported===false?'<p class="notice">当前 Worker 版本不支持 AI 任务，请先更新执行器；管理员端无需切换角色</p>':!state.workerOnline?'<p class="notice">Worker 当前离线，发送后将排队等待。</p>':''}
      <div class="actions"><button type="submit" class="button primary" ${chatSending || state.aiTasksSupported===false?'disabled':''}>发送到 Worker</button>${action('刷新对话','codex-chat-refresh','','ghost')}</div>
      <p role="status" data-chat-notice></p>
    </form></section><section class="panel"><div class="panel-heading"><h2>最近 20 条任务</h2></div><div data-chat-history aria-live="polite">${chatHistoryMarkup()}</div></section>`;
}
function chatHistoryMarkup() {
  return chatMessages.length?chatMessages.map(row=>`<article class="codex-chat-message" data-chat-id="${escape(row.id)}">
    <header><time>${when(row.at)}</time> <span class="chip">${escape(row.agent || row.progress?.agent || row.provider || 'Codex')}</span> <span class="chip ${row.status==='failed' || row.status==='interrupted'?'error':row.status==='done'?'approved':'checking'}">${chatStatus[row.status] || '等待 Worker'}</span></header>
    <h3>你</h3><pre data-no-translate>${escape(row.text)}</pre>
    ${row.reply?`<h3>${escape(row.agent || row.progress?.agent || ({codex:'Codex',claude:'Claude Code',doubao:'Doubao CLI',workbuddy:'WorkBuddy Code'}[row.provider || 'codex']) || row.provider)}</h3><pre data-no-translate>${escape(row.reply)}</pre>`:''}
    ${row.workspace || row.progress?.workspace?`<p class="description">Worker 工作目录 <code>${escape(row.workspace || row.progress.workspace)}</code></p>`:''}
    ${(row.commands || row.progress?.commands)?.length?`<details><summary>执行的命令</summary>${(row.commands || row.progress.commands).map(command=>`<pre data-no-translate>${escape(command.command)} · ${escape(command.status)}${command.exitCode!==null?' · exit '+escape(command.exitCode):''}</pre>`).join('')}</details>`:''}
    ${row.outputTail || row.progress?.outputTail?`<details><summary>执行输出</summary><pre data-no-translate>${escape(row.outputTail || row.progress.outputTail)}</pre></details>`:''}
    ${row.exitCode!==undefined && row.exitCode!==null?`<p class="description">Exit code: ${escape(row.exitCode)}</p>`:''}
    ${['pending','running'].includes(row.status)?action(row.cancelRequested?'已请求取消':'取消任务','codex-task-cancel',row.id,'ghost danger'):''}
    ${row.error?`<p class="notice" data-no-translate>${escape(row.error==='管理员模式不支持此操作'?'旧版 Worker 不认识 AI 任务指令，任务未执行。请更新执行器后重新发送。':row.error)}</p>`:''}
    </article>`).join(''):'<p class="empty">暂无任务，发送第一条指令。</p>';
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
  return hero('数据管理','按 500 MB 预算监控整个集群，设置保留上限并清理记录。')+
    `<section class="panel storage-manager"><div data-storage-usage></div>
    <p class="description">所有记录受条数、大小和 TTL 限制。进行中的任务不自动删除；配置和去重记录达到上限后需手工清理。删除仍在跟进的 PR 数据会先暂停该 PR，缓存可能在后续同步重新生成。</p>
    <div class="actions">${action('刷新容量','storage-refresh')}${action('按保留规则清理','storage-sweep')}</div>
    <label>数据类型<select data-storage-source></select></label>
    <form class="form" data-form="retention" hidden><label>最多保留条数<input name="maxEntries" type="number" min="1" max="10000" required></label>
      <label>TTL（天，0 表示使用条数上限）<input name="ttlDays" type="number" min="0" max="365" required></label><button type="submit" class="button">保存保留规则</button></form>
    <div class="actions">${action('全选本页','storage-select-page')}${action('清空选择','storage-select-none')}${action('删除所选记录','storage-delete-selected','','danger')}</div>
    <p class="description">删除记录不停止服务，也不删除 Worker 本机文件。正在运行的任务请先取消或等待结束。</p>
    <div class="table-wrap"><table><thead><tr><th>选择</th><th>记录</th><th>大小</th><th>最近存储</th></tr></thead><tbody data-storage-rows></tbody></table></div>
    <div class="actions">${action('上一页','storage-prev')}${action('下一页','storage-next')}</div>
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
      <p>${usage.scope==='cluster'?'整个 MongoDB 集群':'仅当前数据库'} · 剩余预算 ${mb(usage.remainingBytes)} · ${when(usage.checkedAt)}</p>
      ${usage.scope!=='cluster'?'<p class="notice">当前账号无法读取集群总量，其他数据库用量未计入，剩余预算可能被高估。</p>':''}
      ${usage.ratio>=.8?'<p class="notice">容量已接近上限，请清理历史与缓存；95% 起限制新增指令。</p>':''}`:
      `<p class="notice">${escape(usage.error || '容量统计暂不可用')}</p>`;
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
    const policy=groups.find(group=>group.bucket===storageBucket)?.policy;
    const form=section.querySelector('[data-form=retention]');form.hidden=storageSource!=='records' || !policy;
    if(policy) {form.elements.maxEntries.value=policy.maxEntries;form.elements.ttlDays.value=policy.ttlDays;form.elements.ttlDays.disabled=policy.manualExpiry;}
    section.querySelector('[data-storage-rows]').innerHTML=page.rows.map(row=>`<tr><td><input type="checkbox" data-storage-id="${escape(row.id)}" aria-label="${escape(row.id)}" ${selectedStorage.has(row.id)?'checked':''}></td>
      <td><code>${escape(row.id)}</code><div data-no-translate>${escape(row.label)}</div>${row.status?`<small>${escape(row.status)}</small>`:''}${row.pinned?'<small>自动清理保护</small>':''}</td><td>${mb(row.bytes)}</td><td>${when(row.at)}</td></tr>`).join('');
    section.querySelector('[data-action=storage-prev]').disabled=storageOffset===0;
    section.querySelector('[data-action=storage-next]').disabled=page.next===null;
    displayLanguage(section);
  } catch(error) {const notice=content.querySelector('[data-storage-notice]');if(notice) notice.textContent=error.message;}
  finally {storageLoading=false;}
}
function activity() {
  const intake=state.intake.map(item=>`<li><time>${when(item.at)}</time><div>${escape(item.repo+'#'+item.number+' · '+item.label+' · '+item.reason)}${item.actor?' · @'+escape(item.actor):''}</div></li>`).join('');
  const incidents=state.maintenance.map(item=>`<li><time>${when(item.at)}</time><div>${escape(item.text)}${item.detail?'<p>'+escape(item.detail)+'</p>':''}</div></li>`).join('');
  return hero('活动记录','查看草稿、发布、反馈、画像和本机自维护记录。') +
    `<section class="panel"><div class="panel-heading"><h2>本机自维护</h2></div><ol class="timeline">${incidents || '<li>暂无故障记录</li>'}</ol></section>
    <section class="panel"><div class="panel-heading"><h2>未入队触发</h2></div><ol class="timeline">${intake || '<li>暂无被拦下的触发</li>'}</ol></section>
    <section class="panel"><div class="panel-heading"><h2>最近事件</h2></div><ol class="timeline">
    ${state.activity.map(item => `<li><time datetime="${escape(item.at)}">${when(item.at)}</time>
      <div>${escape(item.text)}${item.count>1?' · ×'+escape(item.count)+' · '+when(item.lastAt):''}${item.pr ? ' · '+action(item.pr,'detail',item.pr,'ghost'):''}</div></li>`).join('') || '<li>暂无活动</li>'}</ol></section>
    <section class="panel"><div class="panel-heading"><h2>反馈记录</h2></div><ol class="timeline">
    ${state.feedback.map(item => `<li><time datetime="${escape(item.at)}">${when(item.at)}</time><div>${{good:'语气合适',edit:'改法',discard:'略过'}[item.verdict]} · ${escape(item.pr)}
      ${github(item.commentUrl)?` · <a href="${github(item.commentUrl)}" target="_blank" rel="noreferrer">在 GitHub 查看 ↗</a>`:''}
      ${item.note ? '<p data-no-translate>'+escape(item.note)+'</p>':''}
      ${item.commentUrl && item.after?`<blockquote data-no-translate>${escape(item.after.summary || item.after.comments?.[0]?.body)}</blockquote>`:''}</div></li>`).join('') || '<li>暂无反馈</li>'}</ol></section>`;
}
const check = (name,nameText,value) => `<label class="check"><input type="checkbox" name="${name}" ${value?'checked':''}> ${nameText}</label>`;
const effortNames={low:'低',medium:'中',high:'高',xhigh:'很高',max:'最大',ultra:'极限'};
const effortOptions=(model,selected)=>model.efforts.map(effort=>
  `<option value="${effort}" ${effort===selected?'selected':''}>${effortNames[effort]}</option>`).join('');
function settingsPage() {
  const {config,connections,status} = state;
  const model=state.codexModels.find(choice=>choice.id===config.codexModel) || state.codexModels[0];
  const providers=state.reviewProviders ?? [
    {id:'codex',label:'Codex',available:true},
    {id:'claude',label:'Claude Code',available:false},
    {id:'doubao',label:'豆包 · 火山方舟',available:connections.doubao},
    {id:'workbuddy',label:'WorkBuddy Code',available:false},
  ];
  const selectedProvider=providers.find(agent=>agent.id===config.provider);
  const items = [
    ['GitHub', status.login ? '@'+status.login+' · 仅接收 @ 提及' : '等待 gh 登录验证'],
    [selectedProvider?.label || '审查工具', status.modelError || (config.provider==='codex'
      ? model.name+' · '+config.reasoningEffort
      : selectedProvider?.available?'沿用工具配置':'Worker 未安装或未配置')],
    ['Slack', connections.slackStatus.connected ? '已连接' : connections.slackBridgeRuns?.length
      ? translate('复用 ChatGPT Slack 连接')+' · '+when(connections.slackBridgeRuns[0].at)
      : connections.slackBridgeConfigured ? '已配置 ChatGPT Slack 连接，等待同步'
      : connections.slackConfigured ? (connections.slackStatus.error || '正在连接') : '待配置 Slack App 凭证'],
    ['豆包', connections.doubao ? '方舟凭证已配置' : '待配置火山方舟凭证'],
    ['Buildkite', connections.buildkiteConfigured ? '日志凭证已配置' : 'Buildkite 尚未连接'],
    ['Jira', '通过 Codex 的 Atlassian 连接创建'],
    ['WorkBuddy', '本机 MCP 可读取队列和画像，支持提交反馈'],
  ];
  return hero('连接与设置','设置更改后自动保存并立即生效。') +
    `<section class="panel"><div class="panel-heading"><h2>当前存储</h2></div>
    <div class="connection"><code class="storage-target" data-storage-target></code></div></section>` +
    `<section class="panel"><div class="panel-heading"><h2>共享配置</h2></div>
    <div class="form">
      <p class="description">把项目规则、审查设置和画像规则分享给同事。同事在自己的 Reviewer 中导入，再连接自己的账号。</p>
      <div class="actions">${action('导出配置','config-export')}${action('导入配置','config-picker')}</div>
    </div>
    <form class="form" data-form="config-backup-settings">
      <label>GitHub 私有备份仓库
        <small>留空使用当前 GitHub 账号下的 reviewer_cfg。首次备份时会创建缺少的个人仓库。</small>
        <input name="repo" value="${escape(state.configBackup?.repo || '')}" placeholder="${escape(status.login?status.login+'/reviewer_cfg':'owner/repo')}">
      </label>
      <small>备份包含选中的共享配置。账号凭证保存在本机，运行记录由当前存储保存。</small>
      <div class="actions"><button type="submit" class="button">保存备份地址</button>
        ${action('备份到 GitHub','config-backup-open')}${action('从 GitHub 恢复','config-backup-restore')}</div>
    </form></section>` +
    `<section class="panel"><div class="panel-heading"><h2>应用连接</h2></div><div class="connections">
    ${items.map(([name,desc])=>`<div class="connection"><h3>${name}</h3><p>${escape(desc)}</p><div class="actions connection-actions">${action('连接指南','connection',name)}</div></div>`).join('')}</div></section>
    <section class="panel"><div class="panel-heading"><h2>跟进规则</h2></div>
    <form class="form" data-form="settings">
    <label>仓库范围 <small>每行一个 owner/repo。填 * 可覆盖账号可见的仓库。</small><textarea name="repos">${escape(config.repos.join('\n'))}</textarea></label>
    <label>审查并发度 <small>同时处理的 PR 数。VIP 请求优先进入空位。</small><input type="number" name="reviewConcurrency" min="1" max="20" required value="${config.reviewConcurrency}"></label>
    <label>每日审查上限 <small><span>按配置的时区按日计数。同一个 PR 当天只计一次。VIP 请求免额度。</span> · ${escape(state.quotaTimeZone)}</small><input type="number" name="dailyLimit" min="1" max="100" required value="${config.dailyLimit}"></label>
    <label>自动审查改动行数上限 <small>新增行加删除行。已配置的目录可免计行数。超出上限仍会跟进，VIP 和手动请求可以直接入队。</small><input type="number" name="autoReviewMaxLines" min="1" max="100000" required value="${config.autoReviewMaxLines}"></label>
    <label>最近活动范围 <small>最近多少天内有活动的 PR</small><input type="number" name="days" min="1" max="365" required value="${config.days}"></label>
    <label>忽略的 GitHub 用户 <small>每行一个 GitHub ID。忽略这些作者发起的 PR，以及他们触发的消息。</small><textarea name="ignore">${escape(config.ignore.join('\n'))}</textarea></label>
    <p class="description">VIP 请求自动审查。其他人单独 @ 你或私聊发来 PR 链接时，只进入待人工审查。</p>
    <label>VIP 成员 <small>每行填一个 GitHub ID、Slack 名称或 Slack ID。名称可以包含空格。</small><textarea name="allowedActors">${escape(config.allowedActors.join('\n'))}</textarea></label>
    ${config.allowedActors.length?`<ul class="description">${config.allowedActors.map(value=>{
      const key=identityNameKey(value);
      const linked=state.identities.some(identity=>['manual','email'].includes(identity.source) &&
        [...identity.github,...(identity.aliases || [])].some(name=>identityNameKey(name)===key) && identity.slack.length);
      const status=linked?'已关联 Slack 身份':/^(?:T[A-Z0-9]{3,}:)?[UW][A-Z0-9]{3,}$/i.test(key)?'按 Slack ID 匹配':'按账号或 Slack 名称匹配';
      return `<li><code>${escape(value)}</code> · ${status}</li>`;
    }).join('')}</ul>`:''}
    <label>发布方式<select name="mode"><option value="draft" ${config.mode==='draft'?'selected':''}>生成草稿，由我发布</option><option value="auto" ${config.mode==='auto'?'selected':''}>自动评论或批准</option></select></label>
    <label>模型提供方<select name="provider">${providers.map(agent=>`<option value="${escape(agent.id)}" ${config.provider===agent.id?'selected':''} ${!agent.available && config.provider!==agent.id?'disabled':''}>${escape(agent.label)}${agent.available?'':' · Worker 未安装或未配置'}</option>`).join('')}</select></label>
    <label>Codex 模型 <small>以下模型和思考深度仅在使用 Codex 时生效。</small><select name="codexModel">
    ${state.codexModels.map(choice=>`<option value="${escape(choice.id)}" ${choice.id===model.id?'selected':''}>${escape(choice.name)}</option>`).join('')}
    </select></label>
    <label>思考深度<select name="reasoningEffort">${effortOptions(model,config.reasoningEffort)}</select></label>
    <label>我的 PR
    <select name="authorMode">${[['observe','观察，由我选择操作'],['labels','自动打标签'],['auto','自动 rebase、修复、打标和回复']].map(([key,label])=>`<option value="${key}" ${config.authorMode===key?'selected':''}>${label}</option>`).join('')}</select></label>
    <label>每个 PR 的自动推送上限 <small>仅用于我自己的 PR。自动 rebase 和修复成功推送后各计一次。</small>
    <input type="number" name="authorAutoPushLimit" min="1" max="${Number.MAX_SAFE_INTEGER}" required value="${config.authorAutoPushLimit}"></label>
    <label>工作台自维护
    <select name="maintenance">${[['off','关闭'],['recover','收集现场并恢复服务'],['repair','验证后自动部署支持的修复']].map(([key,label])=>`<option value="${key}" ${config.maintenance===key?'selected':''}>${label}</option>`).join('')}</select></label>
    <fieldset>${check('authorEnabled','跟进我自己的 PR',config.authorEnabled)}${check('scan','接收 GitHub / Slack 触发并更新 PR 状态',config.scan)}${check('learn','根据我的反馈和历史评论主动提出规则',config.learn)}
    ${check('notify','macOS 通知',config.notify)}${check('private','允许模型审查名单内的私有仓库',config.private)}</fieldset>
    <div class="actions"><span class="description" role="status" data-settings-status>${escape(settingsStatusMessage)}</span><button class="button">保存全部</button></div></form></section>`;
}
const shareableSettings=[
  ['repos','仓库范围'],
  ['mode','发布方式'],['provider','模型提供方'],['authorMode','我的 PR'],['maintenance','工作台自维护'],['reviewMode','审查模式'],
  ['scan','接收 GitHub / Slack 触发并更新 PR 状态'],['learn','根据我的反馈和历史评论主动提出规则'],['notify','macOS 通知'],['private','允许模型审查名单内的私有仓库'],['authorEnabled','跟进我自己的 PR'],['preferences','界面偏好'],
  ['days','关注时间范围'],['dailyLimit','每日审查上限'],['autoReviewMaxLines','自动审查行数上限'],
  ['reviewConcurrency','审查并发度'],['authorAutoPushLimit','每个 PR 的自动推送上限'],
  ['ignore','忽略名单'],['allowedActors','VIP 成员与接收规则','restrictActors'],
  ['codexModel','Codex 模型与思考深度','reasoningEffort'],
];

function configurationImport() {
  openDrawer('导入配置','',`<form class="form" data-form="config-preview">
    <label>选择 Reviewer JSON 文件<input type="file" name="preset" accept=".json,application/json" required></label>
    <div class="actions"><button class="button primary">预览配置</button></div></form>`);
}

function configurationChoices(file, importing, fileName='', destination) {
  const backingUp=destination!==undefined;
  const kind=importing?'config-import':backingUp?'config-backup-save':'config-download';
  const title=importing?'预览配置':backingUp?'备份到 GitHub':'导出配置';
  const submitLabel=importing?'确认导入':backingUp?'备份选中的配置':'下载选中的配置';
  const choice=(name,value,label)=>`<label class="check"><input type="checkbox" name="${name}" value="${value}" checked>${label}</label>`;
  const group=(title,rows)=>rows.length?`<fieldset><legend>${title}</legend>${rows.join('')}</fieldset>`:'';
  const values=shareableSettings.filter(([key])=>Object.hasOwn(file.settings,key)).map(([key,label])=>{
    const value=file.settings[key];
    const detail=Array.isArray(value)?String(value.length):key==='codexModel'?`${value} · ${file.settings.reasoningEffort}`:String(value);
    return choice('setting',key,`<span>${label} <small data-no-translate>${escape(detail)}</small></span>`);
  });
  const sections=(file.sections || []).map((row,index)=>choice('section',index,`<span data-no-translate>${escape(row.bucket+' · '+row.id)}</span>`));
  const projects=file.projects.map(({repo},index)=>choice('project',index,`<span data-no-translate>${escape(repo)}</span>`));
  const rules=file.rules.map(({category,text},index)=>choice('rule',index,`<span data-no-translate><strong>${escape(category)}</strong> · ${escape(text)}</span>`));
  openDrawer(title,fileName?`<p class="description" data-no-translate>${escape(fileName)}</p>`:'',
    `<form class="form config-selection" data-form="${kind}" data-destination="${escape(destination || '')}">
      <p class="description">${importing?'只导入勾选的内容。发布方式、自动跟进和自动维护开关将按所选配置恢复。重复的画像规则只保留一条。':backingUp?'勾选内容将替换仓库中的当前备份。历史版本保留在 GitHub 提交记录中。':'只导出勾选的内容。'}</p>
      <div class="actions">${action('全选','config-select','all')}${action('取消全选','config-select','none')}</div>
      ${group('设置',values)}${group('项目',projects)}${group('画像规则',rules)}${group('其它配置',sections)}
      ${file.modelAvailable===false?`<div class="notice" data-config-model-warning>${file.version===2?'模型可用性未确认；导入会保留所选模型，执行前请确认 Worker 支持。':'当前设备没有文件中指定的模型或思考深度，将保留现有模型设置。'}</div>`:''}
      <details><summary>查看全部配置内容</summary><pre class="config-preview" data-no-translate>${escape(JSON.stringify({settings:file.settings,projects:file.projects,rules:file.rules,sections:file.sections},null,2))}</pre></details>
      <div class="actions"><button type="submit" class="button primary">${submitLabel}</button>
      ${importing?action('选择其他文件','config-picker'):''}</div></form>`);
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

const fullStatus = {waiting:'等 Full Build',running:'Full Build 运行中',passed:'Full Build 通过',failed:'Full Build 失败',
  incomplete:'Full Build 不完整',draft:'Draft，等待 Full Build',unknown:'Full Build 待核对'};
const authorNeedsAttention=pr=>Boolean(pr.attention);
const authorAttentionText={
  signoff:'需要原作者补签或重新签名',conflict:'冲突需要你处理',noFix:'需要你判断如何修改',patchScope:'候选改动需要你确认',
  tests:'本机测试环境未就绪',publish:'Git 推送未完成',operation:'自动维护遇到问题',fetch:'Git 拉取失败',branch:'分支无法由 Reviewer 更新',
  limit:'已达本轮自动推送上限',ci:'CI 需要你核对',ciScope:'无法确认哪些 CI 是必需的',
  candidate:'候选补丁待你发布',manual:'有待你处理的改动',protected:'专项验证需要你处理',
};
function authorIntervention(pr,showReason=true) {
  const item=pr.attention;
  if (!item) return '';
  const badge='<span class="chip author">需要你介入</span>';
  if (!showReason) return badge;
  return `${badge}<div class="description">${authorAttentionText[item.kind]}
    ${item.detail?`<div>${escape(item.detail)}</div>`:''}</div>`;
}
const authorValidationText={
  retry:'等待重新验证',unavailable:'本机验证环境未就绪',
  baseline:'目标分支同样未通过单测',failed:'候选提交未通过本机单测',
};
function authorStatusText(pr) {
  if (pr.retryingFetch) return 'Git 拉取待重试';
  if (pr.publishRetry) return 'Git 推送待重试';
  if (pr.awaitingEvidence) return '等待新证据';
  if (pr.followThroughStatus) return '等待自动复查';
  if (pr.attention) return '需要你介入';
  if (pr.validationStatus) return authorValidationText[pr.validationStatus.status];
  if (pr.patchStatus) return pr.patchStatus.retry?'等待自动处理':'自动补丁未通过校验';
  if (pr.phase==='needs' && state.config.authorMode==='auto') return '等待自动处理';
  return phases[pr.phase];
}
function authorFailureReason(pr) {
  if(pr.localValidation?.summary && pr.localValidation.source===pr.head && pr.localValidation.base===pr.baseSha) return pr.localValidation.summary;
  const detail=pr.followThroughStatus?.detail || pr.error || '';
  return /pre-commit 未通过/.test(detail) && /Passed/.test(detail) && !/Failed/.test(detail)
    ? '上次校验日志不完整' : detail;
}
function authorPhase(pr,showReason=true) {
  if (pr.retryingFetch) return '<span class="chip reviewing">Git 拉取待重试</span>';
  if (pr.publishRetry) return `<span class="chip reviewing">Git 推送待重试</span>
    ${showReason && pr.publishRetry.detail?`<div class="description">${escape(pr.publishRetry.detail)}</div>`:''}`;
  if (pr.awaitingEvidence) return `<span class="chip checking">等待新证据</span>
    ${showReason && pr.intervention?.detail?`<div class="description">${escape(pr.intervention.detail)}</div>`:''}`;
  if (pr.followThroughStatus) {
    const reason=authorFailureReason(pr);
    const {at,due}=pr.followThroughStatus;
    return `<span class="chip reviewing">等待自动复查</span>
      ${showReason?`<div class="description">${reason?escape(reason)+' · ':''}${at && !due?'下次复查 '+when(at):'等待执行器接单'}</div>`:''}`;
  }
  if (pr.attention) return authorIntervention(pr,showReason);
  if (pr.validationStatus) return `<span class="chip checking">${authorValidationText[pr.validationStatus.status]}</span>
    ${showReason && pr.validationStatus.detail?`<div class="description">${escape(pr.validationStatus.detail)}</div>`:''}`;
  if (pr.patchStatus && !pr.patchStatus.retry) return `<span class="chip checking">自动补丁未通过校验</span>
    ${showReason?`<div class="description">${escape(pr.patchStatus.detail)}</div>`:''}`;
  if (pr.patchStatus?.retry || (pr.phase==='needs' && state.config.authorMode==='auto')) return '<span class="chip reviewing">等待自动处理</span>';
  return chip(pr.phase);
}
const authorConflict=pr=>pr.conflict ?? pr.merge==='DIRTY';
const ciEvidenceStatus={read:'已读取日志',retry:'日志暂不可用，将重试',unavailable:'日志不可访问',
  unconfigured:'Buildkite 尚未连接',unsupported:'此 CI 来源暂无日志接入'};
const ciOrigin={base:'目标分支也失败',shared:'其他 PR 有相同错误',pr:'由当前 PR 引入',transient:'暂时性失败',unknown:'归因未确认'};
const ciAction={repair:'修当前 PR',hold:'继续观察',awaitRetry:'等待可重跑',retryUnconfirmed:'重跑结果待核对',retried:'已重跑'};
const ciFixState={notReproduced:'本机未复现相同错误',noSafeFix:'暂无通过验证的小修复',publishUnconfirmed:'独立 PR 发布结果待核对'};
function authorPage() {
  const auth=state.authorStatus;
  const all=state.own.filter(x=>matchesProject(x) && !['old','closed','disabled'].includes(x.phase));
  const filters={all:'全部',needs:'等我处理',failedCI:'失败检查',conflict:'有冲突',prepared:'候选已验证',paused:'已暂停',history:'已关闭或超期'};
  const result=ownFilter==='history'?state.own.filter(x=>matchesProject(x) && ['old','closed','disabled'].includes(x.phase)):
    all.filter(x=>ownFilter==='all' || (ownFilter==='needs'?authorNeedsAttention(x):x.phase===ownFilter) ||
      (ownFilter==='failedCI' && x.checks?.length) || (ownFilter==='conflict' && authorConflict(x)));
  result.sort((a,b)=>dateOrder(a.remoteUpdated,b.remoteUpdated));
  sortTable(result,'author',{pr:pr=>pr.title,status:pr=>translate(authorStatusText(pr)),
    ci:pr=>pr.checks?.length?3:pr.full?.state==='failed'?3:pr.checksPending?2:pr.full?.state==='passed'?1:0,
    merge:pr=>authorConflict(pr)?2:pr.behind?1:0,updated:pr=>pr.remoteUpdated});
  const rows=result.map(pr=>`<tr ${searchAttributes(pr,{author:state.status.login,
    githubState:pr.phase==='closed'?'closed':'open',phase:pr.attention?'needs':pr.phase==='needs'?'queued':pr.phase,source:'github',conflict:authorConflict(pr),
    merge:authorConflict(pr)?'conflicting':pr.mergeable==='MERGEABLE'?'clear':undefined,
    ci:pr.checks?.length?'failed':pr.checksPending?'pending':undefined})}>
    <td><button class="link-button pr-title" data-action="own-detail" data-id="${escape(pr.id)}">${escape(pr.title)}</button>
    <div class="pr-meta">${escape(label(pr))} · ${escape(pr.headRef || '')}</div>${requestSourceMarkup(pr.id,'GitHub')}</td>
    <td>${authorPhase(pr)}</td><td>${pr.checks?.length?`<div class="description">${pr.checks.length} · 失败检查</div>`:''}
    ${escape(pr.full?fullStatus[pr.full.state]:pr.checksPending?'等 CI':pr.checks?.length?'':'—')}</td>
    <td>${authorConflict(pr)?'<span class="chip error">有冲突</span>':pr.behind?'落后基线':'—'}</td>
    <td>${when(pr.remoteUpdated)}</td><td><div class="row-actions">${action('详情','own-detail',pr.id,'ghost')}${!pr.paused && !['old','closed','merged','draftPR'].includes(pr.phase)?action('Review now','own-review',pr.id,'ghost'):''}
    ${['old','closed'].includes(pr.phase)?'':action(pr.paused?'恢复':'暂停','own-pause',pr.id)}</div></td></tr>`).join('');
  const mode={observe:'观察模式',labels:'自动打标',auto:'自动维护'}[state.config.authorMode];
  return hero('我的 PR',`${mode} · ${all.length} 个 PR · ${all.filter(authorNeedsAttention).length} 个待处理 · 最近 ${state.config.days} 天`,action('同步我的 PR','own-sync','','primary')) +
    (auth.error?`<div class="notice">${escape(auth.error)}</div>`:'') +
    `<section class="panel"><div class="panel-heading"><h2>作者队列</h2><div class="queue-tools">${toolsMarkup()}<select id="own-filter" aria-label="筛选我的 PR">
    ${Object.entries(filters).map(([key,name])=>`<option value="${key}" ${key===ownFilter?'selected':''}>${name}</option>`).join('')}</select></div></div>
    ${rows?`<div class="table-wrap"><table><thead><tr>${tableHeader('author','pr','Pull request')}${tableHeader('author','status','状态')}${tableHeader('author','ci','CI')}${tableHeader('author','merge','合并状态')}${tableHeader('author','updated','最近活动')}<th scope="col">操作</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p class="empty">当前范围内没有匹配的 PR。</p>'}</section>
    <p class="sync-note">${auth.running?'正在处理 '+escape(auth.running)+' · ':''}上次同步 ${when(auth.lastPoll)}</p>`;
}
function authorDetail(key) {
  const pr=state.own.find(item=>item.id===key);
  if (!pr) throw Error('找不到这个 PR');
  const preserved=drawer.open && drawer.dataset.own===key ? drawer.querySelector('[data-pr-context]') : null;
  const published=drawer.open && drawer.dataset.own===key ? drawer.querySelector('[data-pr-reviewer-comments]') : null;
  const plan=pr.labelPlan || {add:[],remove:[]};
  const candidate=pr.candidate;
  const active=!['paused','old','closed','private','protected','disabled'].includes(pr.phase);
  const list=(heading,items)=>items.length ? `<div><h3>${heading}</h3><ul class="details-list">${items.map(x=>`<li>${x}</li>`).join('')}</ul></div>`:'';
  const external=(url,text)=>github(url)?`<a href="${github(url)}" target="_blank" rel="noreferrer">${escape(text)} ↗</a>`:escape(text);
  const checkItem=check=>{
    const ciLink=url=>github(url) || (/^https:\/\/buildkite\.com\//i.test(url || '') ? escape(url) : '');
    const link=ciLink(check.url);
    const result=pr.ciDiagnosis?.checks.find(item=>item.name===check.name && item.url===check.url);
    const status=result ? ` · ${ciEvidenceStatus[result.logState] || '待诊断'}${result.http?` (HTTP ${escape(result.http)})`:''}` : ' · 待诊断';
    const finding=result?.conclusion;
    const witnesses=(finding?.witnesses || []).map(item=>{
      const href=ciLink(item.url);
      return href?`<a href="${href}" target="_blank" rel="noreferrer">${item.kind==='base'?'目标分支记录':'其他 PR 记录'} ↗</a>`:'';
    }).filter(Boolean);
    const fix=finding && github(finding.fixURL);
    return (link?`<a href="${link}" target="_blank" rel="noreferrer">${escape(check.name)} ↗</a>`:escape(check.name))+status+
      (finding?`<div class="description"><strong>${ciOrigin[finding.origin]}</strong> · ${ciAction[finding.action] || '继续观察'}
      ${finding.reason?`<div>${escape(finding.reason)}</div>`:''}
      ${finding.changedFile?`<div>${escape(finding.changedFile)}</div>`:''}
      ${witnesses.join(' · ')} ${fix?`<a href="${fix}" target="_blank" rel="noreferrer">独立修复 PR ↗</a>`:ciFixState[finding.fixState] || ''}</div>`:'');
  };
  openDrawer(pr.title,external(pr.url,label(pr)),`
    <div class="actions">${active?action('Review now','own-review',key,'primary'):''}${action(pr.paused?'恢复维护':'暂停维护','own-pause',key)}
    ${active && pr.canPush ? action('准备 rebase','own-rebase',key)+action('准备修复','own-repair',key) : ''}
    ${active && (plan.add.length || plan.remove.length)?action('应用标签','own-labels',key):''}
    ${active && candidate?.head && candidate.source===pr.head && candidate.base===pr.baseSha && !['failed','baseline'].includes(candidate.validation?.testStatus)? action('发布候选补丁','own-publish',key,'primary'):''}</div>
    <p class="description">${escape(pr.headRef)} · ${escape(pr.head?.slice(0,8))}${(pr.approved||pr.decision==='APPROVED')?' · 已批准':''}
    ${authorConflict(pr)?' · 有冲突':(pr.merge==='BEHIND'||pr.behind)?' · 落后基线':''}</p>
    ${pr.retryingFetch?'<div class="notice">Git 拉取待重试</div>':pr.attention?`<div class="notice">${authorIntervention(pr)}</div>`:(pr.awaitingEvidence||pr.followThroughStatus||pr.patchStatus||pr.validationStatus||pr.publishRetry)?`<div class="notice">${authorPhase(pr)}</div>`:pr.error?`<div class="notice">${escape(pr.error)}</div>`:''}
    ${pr.lastAction?`<p class="description">${escape(pr.lastAction)}</p>`:''}
    ${pr.full?`<p>${external(pr.full.url,fullStatus[pr.full.state] || 'Full Build')}</p>`:''}
    ${list('当前标签',(pr.labels||[]).map(escape))}
    ${list('标签建议',[...plan.add.map(x=>escape(x.label+' · '+x.reason)),...plan.remove.map(x=>escape('移除 '+x))])}
    ${ciPlanMarkup(plan.validation)}
    ${list('失败检查',(pr.checks||[]).map(checkItem))}
    ${pr.ciDiagnosis?.note?`<p class="description">${escape(pr.ciDiagnosis.note)}</p>`:''}
    ${list('冲突文件',(pr.conflictFiles||[]).map(escape))}
    ${publishedCommentsSection('Reviewer 已发布的回复')}
    ${list('待处理反馈',(pr.feedback||[]).map(x=>external(x.url,x.author+' · '+x.body.slice(0,160))))}
    ${summaryMarkup(state.approvals.find(x=>x.id===key))}
    ${candidate?.head?`<div><h3>候选提交 ${escape(candidate.head.slice(0,8))}</h3><p class="description">${escape(candidate.note)}</p>
      <p class="description">pre-commit 通过${candidate.validation.testStatus==='passed'?' · 本机 UT 通过':authorValidationText[candidate.validation.testStatus]?' · '+authorValidationText[candidate.validation.testStatus]:''}</p>
      ${list('候选文件',(candidate.changed||[]).map(escape))}${list('待发回复',(candidate.replies||[]).map(x=>escape(x.body)))}</div>`:''}
    `,authorPhase(pr,false));
  drawer.dataset.own=key;
  attachPRContext(key,preserved);
  if (published) drawer.querySelector('[data-pr-reviewer-comments]').replaceWith(published);
  else loadPublishedComments(key,'author');
}
const identityNameKey=value=>value.trim().replace(/^@/,'').trim().normalize('NFC').toLowerCase();
const nameLines=value=>String(value || '').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
function identityPage() {
  const provenance={manual:'手动确认',email:'公开邮箱匹配',profile:'资料链接 · 待确认'};
  const entries=state.identities.map(item=>`<div class="rule"><span class="tag">${provenance[item.source]||'已关联'}</span>
    <div><p>${item.github.map(name=>'@'+escape(name)).join('、')}</p>${item.slack.map(id=>`<small>${slackIdentityText(id)}</small>`).join('<br>')}
    ${item.aliases?.length?`<div class="description">Slack 名称 · <span data-no-translate>${escape(item.aliases.join('、'))}</span></div>`:''}</div>
    <div class="actions">${action(item.source==='profile'?'确认 / 修改':'修改','identity-edit',item.id)}${action('删除','identity-delete',item.id,'ghost danger')}</div></div>`).join('');
  const unlinked=state.slackSeen.filter(seen=>!state.identities.some(x=>x.slack.includes(seen.slackId) || x.slack.includes(seen.slackId.split(':').at(-1))));
  const pending=unlinked.map(item=>`<div class="rule"><div><p><strong>${item.displayName?`<span data-no-translate>${escape(item.displayName)}</span>`:'Slack 名称待同步'}</strong></p>
    <small>${item.workspaceName?`<span data-no-translate>${escape(item.workspaceName)}</span>`:'工作区名称待同步'} · <code>${escape(item.slackId)}</code></small></div>
    <div class="actions">${action('建立映射','identity-new',item.slackId)}</div></div>`).join('');
  return hero('人物与身份','同一个人可以关联多个 GitHub ID、Slack ID 和 Slack 名称。',action('＋ 添加映射','identity-edit','','primary')) +
    `<section class="panel"><div class="panel-heading"><h2>GitHub / Slack 映射</h2></div>${entries || '<p class="empty">收到 Slack 事件后会尝试匹配，也可以手动添加。</p>'}</section>` + (pending?`<section class="panel"><div class="panel-heading"><h2>尚未关联 GitHub 的 Slack 联系人</h2></div>${pending}</section>`:'');
}
function slackIdentityText(id) {
  const matches=state.slackSeen.filter(row=>row.slackId===id || (!id.includes(':') && row.slackId.endsWith(':'+id)));
  const profile=matches.length===1?matches[0]:null;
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
  openDrawer(item?'编辑身份映射':'添加身份映射','',`${slackMembers.length?`<p class="description">${slackMembers.map(slackIdentityText).join('<br>')}</p>`:''}<form class="form" data-form="identity" data-id="${escape(id)}">
    <label>GitHub ID <small>每行一个</small><textarea name="github" required>${escape(item?.github.join('\n'))}</textarea></label>
    <label>Slack ID <small>每行一个，支持 workspace:member 或 member</small><textarea name="slack">${escape(item?.slack.join('\n') || member)}</textarea></label>
    <label>Slack 名称 <small>每行一个。没有 Slack ID 时，使用名称匹配。</small><textarea name="aliases">${escape(item?.aliases?.join('\n'))}</textarea></label>
    <div><button class="button primary">保存映射</button></div></form>`);
}

function approvalReviewMarkup(item) {
  if (!Object.hasOwn(item,'reviewEvidence')) return '';
  const evidence=item.reviewEvidence;
  const link=(url,text)=>github(url)?`<a href="${github(url)}" target="_blank" rel="noreferrer">${escape(text)} ↗</a>`:escape(text);
  const assessments={addressed:'改动支持已处理',verified:'已核对处理结果',tracked:'后续事项已跟踪',order:'合并顺序已明确'};
  const assessment=(url,needsCheck)=>{
    const note=evidence?.status==='ok'?evidence.assessments?.[url]:null;
    if (!note && !needsCheck) return '';
    return `<div class="description"><strong>${assessments[note?.status] || '是否已处理待确认'}</strong>
      ${note?`<span data-no-translate> · ${escape(note[language])}</span>`:''}
      ${note?.links?.map(ref=>` · ${link(ref.url,ref.label)}`).join('') || ''}
      ${note?.path?`<details><summary>查看改动依据</summary><code>${escape(note.path)}</code><pre><code>${escape(note.quote)}</code></pre></details>`:''}</div>`;
  };
  const opinions={APPROVED:'已批准',CHANGES_REQUESTED:'要求修改',COMMENTED:'已提交审查',DISMISSED:'审查已撤销'};
  const rows=(evidence?.reviewers || []).map(person=>{
    const open=person.threads.filter(thread=>!thread.resolved).length;
    const review=person.opinion || person.latest;
    const askAgain=evidence.status==='ok' && [
      ...person.threads.filter(thread=>!thread.resolved && !thread.reply),...person.comments,
    ].some(entry=>!Object.hasOwn(assessments,evidence.assessments?.[entry.url]?.status));
    return `<li><strong data-no-translate>@${escape(person.login)}</strong>
      ${review?` · ${opinions[review.state] || '已提交审查'} · ${link(review.url,when(review.at))}`:''}
      ${person.threads.length?`<div>${open} 条未解决 · ${person.threads.length-open} 条已解决</div>`:'<div>未参与行内讨论</div>'}
      ${askAgain?'<div class="description">有反馈待确认，可邀请该 reviewer 复审。</div>':''}
      ${person.threads.length || person.comments.length?`<ul>${person.threads.map(thread=>`<li>
        <span class="chip ${thread.resolved?'approved':'checking'}">${thread.resolved?'已解决':'未解决'}</span>
        ${thread.reply?'<span class="description">参与回复</span>':''}
        ${thread.outdated?'<span class="description">位置已过时</span>':''}
        ${thread.text?`<span data-no-translate>${link(thread.url,thread.text)}</span>`:link(thread.url,'查看讨论')}
        ${assessment(thread.url,!thread.resolved && !thread.reply)}</li>`).join('')}
        ${person.comments.map(review=>`<li>审查总评 · 无讨论状态 <span data-no-translate>${link(review.url,review.text)}</span>
          ${assessment(review.url,true)}</li>`).join('')}</ul>`:''}
    </li>`;
  }).join('');
  const message=evidence?.status==='head-changed'?'PR 已有新提交，当前批准总结对应旧提交。':
    evidence?.status==='unavailable'?'GitHub 讨论暂时无法核实。':
    evidence?.status==='ok' && !rows?'未发现其他 reviewer 参与。':!evidence?'等待同步 GitHub 审查讨论。':'';
  return `<section class="approval-review-evidence" data-approval-review="${escape(item.id)}">
    <div class="actions"><h4>其他审查者与讨论</h4>${action('刷新讨论状态','approval-review-refresh',item.id,'ghost')}</div>
    ${message?`<p class="description">${message}</p>`:''}
    ${evidence?.partial?'<p class="description">部分较长讨论有更多回复，请在 GitHub 查看完整记录。</p>':''}
    ${evidence?.checked?`<p class="description">上次核实 ${when(evidence.checked)}</p>`:''}
    ${rows?`<ul class="details-list">${rows}</ul>`:''}</section>`;
}

function summaryMarkup(item) {
  if (!item) return '';
  const sections=['background','changes','validation'];
  const labels={
    zh:{background:'背景',changes:'如何修改',validation:'验证情况'},
    en:{background:'Background',changes:'What changed',validation:'Validation'},
  };
  const sectionText=value=>value.replace(/^(?:(?:为什么需要|改了什么|验证情况|Why it was needed|What changed|Validation)[:：]\s*)/i,'');
  const group=lang=>`<section class="summary-copy"><h3>${lang==='zh'?'中文':'English'}</h3>
    ${sections.map(key=>`<div><h4 data-no-translate>${labels[lang][key]}</h4><p data-no-translate>${escape(sectionText(item.summary[lang][key]))}</p></div>`).join('')}</section>`;
  const results=Object.entries(item.counts || {}).map(([key,n])=>escape(key)+' '+n).join(' · ');
  return `<div class="summary"><h3>批准总结 · ${escape(item.head.slice(0,8))}</h3>
    <p class="description">${item.available ? 'GitHub 检查 · '+(results||'无已报告检查') : 'GitHub 检查暂不可用'} · ${when(item.checked)}</p>
    <div class="summary-languages">${group(language)}${group(language==='zh'?'en':'zh')}</div>
    ${approvalReviewMarkup(item)}
    ${item.checks?.length?`<details><summary>查看 GitHub 检查证据</summary><ul class="details-list">${item.checks.map(check=>`<li>${github(check.url)?`<a href="${github(check.url)}" target="_blank" rel="noreferrer">${escape(check.name)}</a>`:escape(check.name)} · ${escape(check.result)}</li>`).join('')}</ul></details>`:''}</div>`;
}
const mergeStates={all:'所有合并状态',ready:'可合并',clear:'无冲突',conflicting:'有冲突',unknown:'待核对',ended:'已关闭或已合并'};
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

function boardReviewStatus(row) {
  const followup=!boardEnded(row) && !row.stale && github(row.authorFollowup?.url);
  const reviewers=row.reviewers || [];
  const recentReviews=reviewers.map(item=>{
    const url=github(item.commentUrl || item.reviewUrl);
    const at=when(item.lastCommentAt || item.lastReviewAt);
    return `<div class="description"><strong data-no-translate>@${escape(item.login)}</strong> ·
      ${item.lastCommentAt?'上次评论':'上次审查'} ${url?`<a href="${url}" target="_blank" rel="noreferrer">${at} ↗</a>`:at}</div>`;
  });
  return `${row.approved?'<span class="chip approved">已批准</span>':''}
        ${followup?`<a class="chip author" href="${followup}" target="_blank" rel="noreferrer">已评论，等作者修改 ↗</a>`:
          row.decision==='CHANGES_REQUESTED'?'<span class="chip author">还有修改请求</span>':row.approved?'':'待审查'}
        ${row.draft?'<span class="chip draftPR">Draft PR</span>':''}
        ${recentReviews.slice(0,3).join('')}${recentReviews.length>3?`<details><summary>更多审查者</summary>${recentReviews.slice(3).join('')}</details>`:''}`;
}
function boardMergeStatus(row) {
  const status=boardEnded(row)?row.state==='MERGED'?'已合并':'已关闭':row.stale?'待核对':row.ready?'可合并':mergeStates[row.merge];
  const kind=boardEnded(row)?'closed':row.stale||row.merge==='unknown'?'checking':row.ready?'approved':row.merge==='conflicting'?'error':'watching';
  const autoMerge=boardAutoMerge(row);
  const advice=autoMerge==='suggested'?'<span class="chip watching">建议自动合并</span>':
    autoMerge==='enabled'?'<span class="chip approved">已开启自动合并</span>':'';
  return `<span class="chip ${kind}">${status}</span>${advice?`<div>${advice}</div>`:''}${autoMerge!=='suggested' && !row.stale && row.approved && !row.ready && row.merge==='clear' && !row.draft?
        `<div class="description">${row.fullMissing?'缺少 full 标签':'还有合并条件待满足'}</div>`:''}`;
}
function boardCIStatus(row) {
  return `<span class="chip ${row.ci==='failed'?'error':row.ci==='passed'?'watching':'checking'}">${{failed:'必需检查失败',passed:'必需检查通过',pending:'必需检查进行中',none:'暂无必需检查',unknown:'必需检查待核对'}[row.ci] || '必需检查待核对'}</span>
        ${row.ciFailures?.length?`<div class="pr-meta">${escape(row.ciFailures.slice(0,2).join(' · '))}</div>`:''}`;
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
      <label>日期<input type="date" name="${name}Date" value="${escape(date)}" required></label>
      <label>小时<select name="${name}Hour" required><option value="">—</option>${options(24,hour)}</select></label>
      <label>分钟<select name="${name}Minute" required><option value="">—</option>${options(60,minute)}</select></label>
    </div>
  </fieldset>`;
}
function reviewDayWindowMarkup(board) {
  const window=board.window;
  if (!window) return '';
  const statuses={unset:'尚未设置窗口',scheduled:'等待窗口开始',active:'正在同步 PR',ended:'窗口已结束，PR 同步已停止'};
  const reportStatuses={pending:'报告已排队',running:'正在生成报告',blocked:'报告生成受阻',published:'报告已发布'};
  const jobRows=(board.reports || []).map(job=>`<li>${reportStatuses[job.status]} · ${when(job.requestedAt)}
    ${job.partial?' · 阶段报告':''} ${job.url?`<a href="${escape(job.url)}" target="_blank" rel="noreferrer">查看报告 ↗</a>`:''}
    ${job.error?`<div class="description">${escape(job.error)}</div>`:''}</li>`).join('');
  const reportReady=window.id && window.state!=='scheduled' && window.wiki && window.destination && window.repo && window.displayName;
  return `<details class="panel review-day-source" ${!window.id?'open':''}>
    <summary>时间窗口与报告 <span class="description">· ${statuses[window.state]}
      ${window.id?` · <time>${escape(window.startLocal.replace('T',' '))}</time> → <time>${escape(window.endLocal.replace('T',' '))}</time> · <span data-no-translate>${escape(window.timezone)}</span>`:''}
    </span></summary><form class="form review-day-window-form" data-form="review-day-window">
      <label>时区 <small>例如 Asia/Shanghai</small><input name="timezone" value="${escape(window.timezone)}" required></label>
      <div class="review-day-window-dates">
        ${reviewDayDateTimeFields('start','开始日期和时间',window.startLocal)}
        ${reviewDayDateTimeFields('end','结束日期和时间',window.endLocal)}
      </div>
      <label>报告规范 Wiki<input type="url" name="wiki" value="${escape(window.wiki)}"></label>
      <label>报告目标页面<input type="url" name="destination" value="${escape(window.destination)}"></label>
      <div class="actions">
      <label>GitHub 仓库<select name="repo"><option value="">选择仓库</option>${projectOptions().map(repo=>`<option value="${escape(repo)}" ${window.repo===repo?'selected':''}>${escape(repo)}</option>`).join('')}</select></label>
      <label>报告显示名称<input name="displayName" maxlength="80" value="${escape(window.displayName)}"></label></div>
      ${check('autoReport','窗口结束后自动生成并发布报告',window.autoReport)}
      <div class="actions"><button class="button primary">保存时间窗口</button>
      ${reportReady?action('生成并发布报告','review-day-report'):'<button type="button" class="button" disabled>生成并发布报告</button>'}</div>
      <small>报告通过 Codex 连接发布。窗口内手动生成时，统计截至当前时间。</small>
      ${jobRows?`<ul class="details-list">${jobRows}</ul>`:''}
    </form></details>`;
}
function reviewDayPage() {
  const board=state.reviewDay;
  const projects=board.rows.filter(matchesProject);
  const live=projects.filter(row=>!row.removed);
  const removed=projects.filter(row=>row.removed);
  const groups={all:'全部',small:'近两周小 PR',approved:'已批准未合并',autoMerge:'建议自动合并',removed:'已移除'};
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
  const select=`<select id="review-day-merge" aria-label="筛选合并状态">${Object.entries(mergeStates).map(([id,name])=>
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
    const slackAdmitted=source && tracked?.triggers.some(event=>event.kind==='reviewDaySlack' && event.head===row.head);
    const queued=tracked && ['queued','checking','ready'].includes(tracked.phase) && state.quotaExempt.includes(row.id);
    return `<tr ${searchAttributes(row,boardSearch(row,source?['slack', ...(row.githubSource?['github']:[])]:['github']))}>
      <td><input type="checkbox" data-review-day-select="${escape(row.id)}" aria-label="${escape(label(row))}" ${reviewDaySelection.has(row.id)?'checked':''}></td>
      <td><a class="pr-title" href="${link}" target="_blank" rel="noreferrer" data-no-translate>${escape(row.title)} ↗</a>
        <div class="pr-meta">${escape(label(row))}${row.author?' · @'+escape(row.author):''} · ${escape(row.baseRef)}</div>
        ${action('详情','detail',row.id,'ghost')}${action(row.removed?'恢复显示':'移除','review-day-remove',row.id,'ghost review-day-row-remove')}</td>
      <td>${source?`${slackURL?`<a href="${slackURL}" target="_blank" rel="noreferrer" data-no-translate>${sourceLabel} ↗</a>`:sourceLabel}
        ${row.githubSource?' · GitHub':''}${source.name?`<div class="pr-meta">${escape(source.name)}</div>`:''}`:'GitHub'}${requestSourceMarkup(row.id)}</td>
      <td>${row.changedLines ?? '—'}</td>
      <td>${boardReviewStatus(row)}</td>
      <td>${boardMergeStatus(row)}</td>
      <td>${boardCIStatus(row)}
        ${ciPlanMarkup(row.validation)}
        ${row.canAnalyzeCI && !row.removed?action(row.validation?'重新分析 CI 范围':'分析 CI 范围','review-day-ci-plan',row.id,'ghost'):''}</td>
      <td>${when(row.updated)}</td>
      <td><div class="row-actions">${row.removed || boardEnded(row)?'':`
        ${slackAdmitted?action('Slack 优先 · 免额度','show-quota-free','','ghost'):
          queued?'<span class="chip watching">已转入审查队列</span>':!own && !row.draft?action('转入审查队列 · 免额度','review-day-queue',row.id,'ghost'):''}
        ${row.merge==='conflicting' && !row.stale?(reminder?`<a href="${reminder}" target="_blank" rel="noreferrer">已提醒作者 ↗</a>`:
          own?`<a href="${link}" target="_blank" rel="noreferrer">去 GitHub 处理冲突 ↗</a>`:action('请作者解决冲突','review-day-conflict',row.id,'ghost')):
          row.ready?`<a href="${link}" target="_blank" rel="noreferrer">去 GitHub 合并 ↗</a>`:''}
        ${row.ci==='failed' && !row.stale && !own?(ciReceipt?`<a href="${ciReceipt}" target="_blank" rel="noreferrer">已提醒作者查看 CI ↗</a>`:
          action('提醒作者查看 CI','review-day-ci',row.id,'ghost')):''}`}</div></td>
      </tr>`;
  }).join('');
  const canSync=board.window?.windowActive && !board.discovering;
  const refresh=`<button type="button" class="button primary" data-action="review-day-sync" ${canSync?'':'disabled'}
    ${board.window?.windowActive?'':`title="${translate('只能在 Review Day 时间窗口内同步 PR')}"`}>
    ${board.discovering?'正在收录 PR':'手动收录 PR'}</button>`;
  const slack=board.slack;
  const slackStatus=!slack.enabled?'Slack 收录未开启':!slack.windowActive?'当前不在收录时段':
    slack.since?'上次 Slack 同步 '+when(slack.since):'等待本时段首次同步';
  const sources=board.slackWorkspaces.length?`<details class="panel review-day-source" ${slack.enabled?'open':''}>
    <summary>Slack PR 来源 <span class="description">· ${slackStatus}</span></summary>
    <form class="form" data-form="review-day-slack">
      <label><input name="enabled" type="checkbox" ${slack.enabled?'checked':''}>优先审查 Slack 频道新发的 PR</label>
      <label>Slack 工作区<select name="workspace">${board.slackWorkspaces.map(item=>`<option value="${escape(item.workspace)}" ${slack.workspace===item.workspace?'selected':''}>${escape(item.name)}</option>`).join('')}</select></label>
      <label>Slack 频道 <small>频道名称或 ID</small><input name="channel" value="${escape(slack.channel)}" required></label>
      <div><button class="button">保存 Slack 来源</button></div>
    </form></details>`:'';
  return hero('Review Day','在指定时间窗口内自动收录 GitHub 和 Slack 的 PR。',refresh)+reviewDayWindowMarkup(board)+sources+
    (board.error?`<p class="notice">${escape(board.error)}</p>`:'')+
    reviewDayCharts(board)+
    `<section class="panel"><div class="panel-heading"><div class="actions">${tabs}
      ${list?`<button type="button" id="review-day-remove-selected" class="button" data-action="review-day-remove" disabled>${reviewDayGroup==='removed'?'恢复已选':'移除已选'}<span></span></button>`:''}</div>
      <div class="queue-tools">${select}${toolsMarkup()}</div></div>
      ${list?`<div class="table-wrap"><table class="review-day-table"><thead><tr><th scope="col"><input type="checkbox" id="review-day-select-all" aria-label="选择可见 PR"></th>
        ${header('pr','Pull request')}${header('source','来源')}${header('size','改动行数')}${header('review','审查状态')}
        ${header('merge','合并状态')}${header('ci','CI')}${header('updated','最近活动')}<th scope="col">下一步</th></tr></thead><tbody>${list}</tbody></table></div>`:
      `<p class="empty">${!board.configured?'请在项目中添加要跟进的 GitHub 仓库。':board.running?'正在读取 GitHub PR…':'当前筛选下没有 PR。'}</p>`}</section>
      <p class="sync-note">上次收录 ${when(board.lastDiscovery)} · 状态更新 ${when(board.lastSync)}</p>`;
}
function approvalsPage() {
  const items=state.approvals.filter(matchesProject);
  sortTable(items,'approvals',{pr:item=>item.title || label(item),updated:item=>item.checked});
  const rows=items.map(item=>`<tr><td><button class="link-button pr-title" data-action="approval-detail" data-id="${escape(item.id)}">${escape(item.title || label(item))}</button>
    <div class="pr-meta">${escape(label(item))}</div>${requestSourceMarkup(item.id,'GitHub')}</td><td>${prStatusMarkup(state.pullRequests.find(pr=>pr.id===item.id) || {...item,phase:'approved'})}</td><td>${when(item.checked)}</td><td>${action('查看双语总结','approval-detail',item.id)}</td></tr>`).join('');
  return hero('批准总结','批准后自动整理背景、修改方式和验证证据。')+
    `<section class="panel"><div class="panel-heading"><h2>已生成的总结</h2></div>
    ${rows?`<div class="table-wrap"><table><thead><tr>${tableHeader('approvals','pr','Pull request')}<th scope="col">当前状态</th>${tableHeader('approvals','updated','总结更新时间')}<th scope="col">操作</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`:'<p class="empty">批准后会自动生成总结。</p>'}</section>`;
}
const incidentKinds={all:'全部',flaky:'疑似 Flaky',failure:'测试或构建失败',unknown:'原因待确认'};
function ciIncidentsPage() {
  const groups=(state.ciIncidents || []).filter(matchesProject);
  const filters=Object.entries(incidentKinds).map(([kind,label])=>
    action(label+' '+groups.filter(group=>kind==='all' || group.kind===kind).length,'ci-incident-filter',kind,ciIncidentFilter===kind?'primary':'')).join('');
  const ciLink=url=>github(url) || (/^https:\/\/(?:buildkite\.com\/|[\w-]+\.atlassian\.net\/browse\/)/i.test(url || '')?escape(url):'');
  const external=(url,label)=>ciLink(url)?`<a href="${ciLink(url)}" target="_blank" rel="noreferrer">${label} ↗</a>`:'';
  const task=(group,kind,create,open,available)=>{
    const receipt=group[kind];
    if (receipt?.url) return external(receipt.url,open);
    if (receipt?.pending) return `<span class="chip checking">${kind==='jira'?'等待 Codex 创建 Jira':'创建结果待核对'}</span>`;
    return available?action(create,'ci-incident-'+kind,group.id,'ghost'):
      `<button class="button ghost" type="button" disabled>${create}</button>`;
  };
  const list=groups.filter(group=>ciIncidentFilter==='all' || group.kind===ciIncidentFilter).map(group=>{
    const prs=new Set(group.rows.map(row=>row.pr));
    return `<details class="ci-incident" data-ci-incident="${escape(group.id)}" ${openCIIncidents.has(group.id)?'open':''}><summary><strong data-no-translate>${escape(group.name)}</strong>
      <span class="chip ${group.kind==='flaky'?'checking':'error'}">${incidentKinds[group.kind]}</span>
      <span class="description">${prs.size} 个受影响的 PR · ${when(group.at)}</span></summary>
      ${group.signature?`<p class="description" data-no-translate>${escape(group.signature)}</p>`:''}
      <ul class="details-list">${group.rows.map(row=>{
        const failure=row.check;
        const diagnosis=ciOrigin[failure.conclusion.origin] || ciOrigin.unknown;
        return `<li>${external('https://github.com/'+row.repo+'/pull/'+row.number,escape(label(row)))}
          · <code>${escape(row.head.slice(0,8))}</code> · ${row.active?'仍记录为失败':'非当前失败'}
          · ${diagnosis} ${external(failure.url,'查看失败日志')}
          ${action('详情','detail',row.pr,'ghost')}${requestSourceMarkup(row.pr)}
          ${failure.step?`<div data-no-translate>${escape(failure.step)}</div>`:''}
          ${failure.test?`<div><code>${escape(failure.test)}</code></div>`:''}
          ${failure.conclusion.changedFile?`<div><code>${escape(failure.conclusion.changedFile)}</code></div>`:''}
          ${(failure.conclusion.witnesses || []).slice(0,3).map(witness=>external(witness.url,witness.kind==='base'?'目标分支检查':'其他 PR 检查')).join(' · ')}
        </li>`;
      }).join('')}</ul>
      <div class="actions">${group.goodSecond?.url?external(group.goodSecond.url,group.goodSecond.linked?'查看 Good second 子 Issue':'查看已创建的 Issue'):''}
        ${group.goodSecond?.linked?'':group.goodSecond?.pending?'<span class="chip checking">创建结果待核对</span>':group.canIssue && group.goodSecondParent?action(group.goodSecond?.url?'重试关联子 Issue':'提交 Good second 子 Issue','ci-incident-good-second',group.id,'ghost'):''}
        ${task(group,'issue','创建 GitHub Issue','查看 GitHub Issue',group.canIssue)}
        ${task(group,'fix','提交修复 PR','查看修复 PR',group.canFix)}
        ${task(group,'jira','创建 Jira','查看 Jira',group.canJira)}</div>
      ${group.goodSecondParent?`<p class="description">Good second parent: ${external(group.goodSecondParent.url,escape(group.goodSecondParent.repo+'#'+group.goodSecondParent.number))}</p>`:''}
      ${group.goodSecond?.error?`<p class="notice">${escape(group.goodSecond.error)}</p>`:''}
      ${group.jira?.error?`<p class="notice">${escape(group.jira.error)}</p>`:''}
      ${!group.canFix || !group.canJira?`<p class="description">${!group.canFix?'自动修复需能在目标分支复现，并配置可写 fork。':''}
        ${!group.canJira?'Jira 需要配置目标项目。':''}</p>`:''}
    </details>`;
  }).join('');
  return hero('Failed CI','仅收录必需检查的失败。展开查看受影响的 PR、分类依据和修复入口。',action('配置 Good second 父 Issue','ci-good-second-config')+action('配置 Jira 目标','ci-jira-config'))+
    `<section class="panel"><div class="panel-heading"><div class="actions">${filters}</div></div>
      ${list || '<p class="empty">当前没有符合条件的 CI 记录。</p>'}</section>`;
}
function editGoodSecondParent() {
  const repos=projectOptions(),repo=selectedProject || repos[0] || '';
  openDrawer('配置 Good second 父 Issue','',`<form class="form" data-form="ci-good-second-settings">
    <label>GitHub 仓库<select name="repo">${repos.map(item=>`<option value="${escape(item)}" ${item===repo?'selected':''}>${escape(item)}</option>`).join('')}</select></label>
    <label>父 Issue 地址<input name="url" type="url" value="${escape(state.ciGoodSecondParents?.[repo]?.url || '')}" placeholder="https://github.com/owner/repo/issues/123"></label>
    <button class="button primary">保存</button></form>`);
}
function editCIJira() {
  const repos=projectOptions();
  const repo=selectedProject || repos[0];
  const jira=state.ciJiraTargets?.[repo];
  openDrawer('配置 Jira 目标','',`<form class="form" data-form="ci-jira-settings">
    <label>GitHub 仓库<select name="repo" required>${repos.map(item=>`<option ${item===repo?'selected':''} value="${escape(item)}">${escape(item)}</option>`).join('')}</select></label>
    <label>Jira 站点<input type="url" name="url" value="${escape(jira?.url)}" placeholder="https://example.atlassian.net" required></label>
    <label>Jira 项目键<input name="project" value="${escape(jira?.project)}" placeholder="PROJECT" required></label>
    <label>Jira 工单类型<input name="issueType" value="${escape(jira?.issueType || 'Bug')}" required></label>
    <p class="description">通过 Codex 的 Atlassian 连接创建</p>
    <div><button class="button primary">保存 Jira 目标</button></div></form>`);
}
const assignedAdvice={
  merge:['merge','approved','建议合并','有效批准，合并条件已满足'],
  empty:['close','error','建议关闭','当前没有文件改动'],
  inactiveDraft:['close','checking','确认后关闭','草稿已超过关注时限未更新'],
  inactiveConflict:['close','checking','确认后关闭','有冲突且已超过关注时限未更新'],
  unknown:['wait','checking','待核对','GitHub 状态需要刷新'],
  draft:['wait','checking','等作者','仍为草稿'],
  conflict:['wait','error','等作者','需要解决合并冲突'],
  failedCI:['wait','error','等 CI','必需检查失败'],
  author:['wait','author','等作者','还有修改请求'],
  pendingCI:['wait','checking','等 CI','必需检查进行中'],
  full:['wait','checking','等完整验证','缺少 full 标签'],
  review:['wait','reviewer','待审查','尚无具备合并效力的批准'],
  blocked:['wait','checking','待满足条件','还有合并条件待满足'],
};
const assignedRecommendationRank={merge:4,empty:3,inactiveDraft:2,inactiveConflict:2,unknown:0};
const compareAssignedAdvice=(a,b)=>(assignedRecommendationRank[b.recommendation] ?? 1)-(assignedRecommendationRank[a.recommendation] ?? 1);
function assignedPage() {
  const board=state.assigned;
  const projects=board.rows.filter(matchesProject);
  const groups={all:'全部',merge:'可合并',close:'建议关闭',wait:'待跟进'};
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
    const review=job?`<span class="chip reviewing">${job.stage==='publish'?'正在发布':'正在审查'}</span>`:
      queued?`<span class="chip watching">${pr.phase==='ready'?'草稿待看':'已转入审查队列'}</span>`:
      own?'<span class="description">自己的 PR</span>':blocked?`<span class="chip paused">${pr?.phase==='paused'?'已暂停':'已忽略'}</span>`:
      row.draft?'':action('立即审查 · 免额度','assigned-queue',row.id,'ghost');
    return `<tr ${searchAttributes(row,{...boardSearch(row,['assigned','github'],[board.login]),quotaFree:exempt.has(row.id),running:Boolean(job)})}>
      <td><a class="pr-title" href="${link}" target="_blank" rel="noreferrer" data-no-translate>${escape(row.title)} ↗</a>
        <div class="pr-meta">${escape(label(row))}${row.author?' · @'+escape(row.author):''} · ${escape(row.baseRef)}</div>${requestSourceMarkup(row.id,'GitHub 分配')}</td>
      <td><span class="chip ${tone}">${title}</span><div class="description">${detail}</div></td>
      <td>${row.changedLines ?? '—'}</td><td>${boardReviewStatus(row)}</td><td>${boardMergeStatus(row)}</td><td>${boardCIStatus(row)}</td>
      <td>${when(row.updated)}</td><td><div class="row-actions">${action('详情','detail',row.id,'ghost')}${review}
        ${group(row)==='merge'?`<a href="${link}" target="_blank" rel="noreferrer">去 GitHub 合并 ↗</a>`:
          group(row)==='close'?`<a href="${link}" target="_blank" rel="noreferrer">去 GitHub 核对 ↗</a>`:''}</div></td>
    </tr>`;
  }).join('');
  const refresh=`<button type="button" class="button primary" data-action="assigned-sync" ${board.running?'disabled':''}>
    ${board.running?'正在刷新':'刷新分配给我的 PR'}</button>`;
  return hero('分配给我','自动跟进分配给你的开放 PR，并按当前状态推荐下一步。',refresh)+
    (board.error?`<p class="notice">${escape(board.error)}</p>`:'')+
    `<section class="panel"><div class="panel-heading"><div class="actions">${filters}</div><div class="queue-tools">${toolsMarkup()}</div></div>
      ${list?`<div class="table-wrap"><table class="assigned-table"><thead><tr>
        ${header('pr','Pull request')}${header('recommendation','建议')}${header('size','改动行数')}${header('review','审查状态')}
        ${header('merge','合并状态')}${header('ci','CI')}${header('updated','最近活动')}<th scope="col">下一步</th></tr></thead><tbody>${list}</tbody></table></div>`:
        `<p class="empty">${!board.configured?'请在项目中添加要跟进的 GitHub 仓库。':board.running?'正在读取 GitHub PR…':'当前筛选下没有 PR。'}</p>`}</section>
      <p class="sync-note">状态更新 ${when(board.lastSync)}</p>`;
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
    requestSourceMarkup(id,'GitHub'),summaryMarkup(item),chip('approved')+prStatusMarkup(state.pullRequests.find(pr=>pr.id===id) || {...item,phase:'approved'}));
  attachPRContext(id);
  if (Object.hasOwn(item,'reviewEvidence')) void updateApprovalReviewDrawer(id).catch(error=>toast(error.message));
}
function connectionGuide(name) {
  const form=(id,fields)=>`<form class="form" data-form="connection" data-id="${id}">${fields}
    <p class="description">凭证只保存在本机。空白字段保留原值。</p><div><button class="button primary">保存并重连</button></div></form>`;
  const guide={
    GitHub:['在终端运行 gh auth login，按提示登录，然后回工作台点立即同步。','https://cli.github.com/manual/gh_auth_login'],
    Codex:['在终端运行 codex login，完成登录后在审查模型里选 Codex。',''],
    Slack:state.connections.slackBridgeConfigured
      ? ['同步频道 @ 提及和一对一私聊里的 PR 链接。Slack 的 VIP 身份通过 GitHub 账号映射识别。','']
      : ['创建 Slack App，打开 Socket Mode 并创建带 connections:write 的 App Token。安装到工作区，订阅对应频道的消息事件，再填写下方信息。','https://docs.slack.dev/apis/events-api/using-socket-mode/',
      form('slack',`<label>Slack App Token<input name="app" type="password" placeholder="xapp-…" autocomplete="off"></label>
        <label>我的 Slack ID <small>多个 ID 可用逗号分隔。</small><input name="members" value="${escape(state.connections.slackMembers)}"></label>
        <label>Slack Bot Token <small>可选，用来匹配 GitHub 身份。</small><input name="bot" type="password" placeholder="xoxb-…" autocomplete="off"></label>`)],
    豆包:['在火山方舟开通模型并创建 API Key。填写后保存，再在设置里切换审查模型。','https://console.volcengine.com/ark/region%3Acn-beijing/docs/compatible-with-openai-sdk',
      form('doubao','<label>API Key<input name="key" type="password" autocomplete="off"></label><label>模型或接入点 ID<input name="model"></label>')],
    Buildkite:['创建允许读取目标组织 builds 的 API Token。保存后，Reviewer 会读取失败 job 的日志。','https://buildkite.com/docs/apis/managing-api-tokens',
      form('buildkite','<label>Buildkite API Token<input name="token" type="password" autocomplete="off"></label>')],
    Jira:['通过 Codex 的 Atlassian 连接创建','',action('配置 Jira 目标','ci-jira-config')],
    WorkBuddy:['打开 WorkBuddy 的自定义连接器，找到 local-reviewer，首次使用点信任。','https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide'],
  }[name];
  if (!guide) return;
  openDrawer(name,'',`<p class="description">${escape(guide[0])}</p>
    ${guide[1]?`<a href="${guide[1]}" target="_blank" rel="noreferrer">打开官方配置说明 ↗</a>`:''}${guide[2]||''}`);
}
function projectPage() {
  const rows=projectOptions().map(repo=>{
    const item=state.config.projects[repo.toLowerCase()] || {repo,review:true,author:true,days:null};
    return `<div class="rule"><span class="tag">${item.days || state.config.days} 天</span>
      <div><p><strong>${escape(repo)}</strong></p><small>${item.review?'Reviewer 开启':'Reviewer 停用'} · ${item.author?'作者跟进开启':'作者跟进停用'}</small></div>
      <div class="actions">${action('编辑','project-edit',repo)}${action('移除','project-remove',repo,'ghost danger')}</div></div>`;
  }).join('');
  return hero('项目','每个 GitHub 仓库可以单独设置跟进范围。',action('＋ 添加项目','project-edit','','primary'))+
    `<section class="panel"><div class="panel-heading"><h2>GitHub 项目</h2></div>${rows||'<p class="empty">尚未添加项目。</p>'}</section>`;
}
function editProject(repo) {
  const item=state.config.projects[repo.toLowerCase()] || {repo,review:true,author:true};
  openDrawer(repo?'编辑项目':'添加项目','',`<form class="form" data-form="project">
    <label>GitHub 仓库<input name="repo" required placeholder="owner/repo" ${repo?'readonly':''} value="${escape(repo)}"></label>
    <label>项目关注天数 <small>留空使用全局范围</small><input type="number" name="days" min="1" max="365" value="${escape(item.days)}"></label>
    ${check('review','跟进别人的 PR',item.review)}${check('author','跟进我自己的 PR',item.author)}
    <div><button class="button primary">保存项目</button></div></form>`);
}
function updateMode() {
  const mode=document.querySelector('#mode');
  mode.classList.toggle('auto',state.config.mode==='auto');
  mode.textContent=state.config.mode==='auto'?'自动发布':'草稿模式';
  displayLanguage(mode);
}
function render() {
  closeFilterMenu();
  document.querySelector('#reviewed-count').textContent=state.reviewHistory.filter(item=>!item.removed).length || '';
  document.querySelector('#approval-count').textContent=state.approvals.length || '';
  document.querySelector('#author-count').textContent = state.own.filter(authorNeedsAttention).length || '';
  document.querySelector('#assigned-count').textContent = state.assigned.rows.length || '';
  const incidentCount=document.querySelector('#ci-incident-count');
  if (incidentCount) incidentCount.textContent=(state.ciIncidents || []).filter(group=>group.rows.some(row=>row.active)).length || '';

  document.querySelector('#breadcrumb').textContent = navNames[active];
  document.querySelector('#sidebar-account').textContent = state.status.login ? '@'+state.status.login : '正在连接 GitHub';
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
  content.innerHTML = ({queue,reviewDay:reviewDayPage,assigned:assignedPage,approvals:approvalsPage,author:authorPage,failedCI:ciIncidentsPage,codexChat:codexChatPage,storage:storagePage,identity:identityPage,projects:projectPage,profile,activity,updates:updatesPage,deployments:deploymentsPage,settings:settingsPage})[active]();
  if (active==='codexChat') void loadCodexChat();
  if (active==='storage') void loadStorage();
  applyRowSearch();
  display();
  renderedState=state;
}

function openDrawer(title, subline, body, titleMarkup) {
  delete drawer.dataset.own;
  delete drawer.dataset.prContext;
  drawer.innerHTML = `<header class="drawer-title"><div>${titleMarkup || ''}<h2 id="detail-title" ${titleMarkup?'data-no-translate':''}>${escape(title)}</h2>${subline || ''}</div>${action('关闭','close','','ghost')}</header><section class="drawer-body">${body}</section>`;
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
    if (!item) throw Error('PR 不存在');
    openDrawer(item.title || key,external(item.url || 'https://github.com/'+key.replace('#','/pull/'),key),'<p class="description">'+escape(item.reason || '')+'</p>');
    attachPRContext(key);
    return;
  }
  const draft=state.drafts[key];
  const draftText=draft?.saved || draft;
  const stale = draft && (draft.head !== pr.head || draft.trigger !== pr.triggers.at(-1)?.id);
  const writable = draft && draft.state === 'draft' && !stale && !['paused','closed','merged','approved','old','filtered','own','ignored','private','draftPR','manualReview'].includes(pr.phase);
  const uncertain = draft && ['sending','uncertain'].includes(draft.state) && !stale;
  const resolveOnly=draft?.resolutions?.length && !draft.approve && !draft.comments.length && !draft.summary;
  const threadRows=items=>items.map(item=>`<li>${github(item.url)?`<a href="${github(item.url)}" target="_blank" rel="noreferrer">${escape(item.path)} ↗</a>`:escape(item.path)} <span data-no-translate>${escape(item.reason)}</span></li>`).join('');
  const form = draft ? `<form class="form" data-form="draft" data-id="${escape(key)}" data-version="${escape(draft.version)}">
    <div><span class="description">最近审查</span> · ${when(draft.at)}${reviewRunDetails(draft)}</div>
    ${draft.limited?'<p class="notice">部分文件或 diff 过大，评论只覆盖可读范围。</p>':''}
    ${stale?'<p class="notice">此草稿对应旧的提交或触发。</p>':''}
    ${uncertain?'<p class="notice">上次发布结果待核对。继续时会检查 GitHub 上是否已经发过。</p>':''}
    ${draft.reason?`<div><span class="description">审查依据</span><p>${escape(draft.reason)}</p></div>`:''}
    ${ciPlanMarkup(draft.ciValidation)}
    ${draft.resolvedThreads?.length?`<div><span class="description">已解决审查讨论</span><ul>${threadRows(draft.resolvedThreads)}</ul></div>`:''}
    ${(writable || uncertain) && draft.resolutions?.length?`<div><span class="description">建议标记为已解决</span><ul>${threadRows(draft.resolutions.filter(item=>!draft.resolvedThreads?.some(done=>done.id===item.id)))}</ul></div>`:''}
    ${draft.approve?`<p class="description">${draft.state==='approved'?(draft.approvalOrigin==='account-unmarked'?'已核对账号已有的批准':'已在 GitHub 批准'):'建议批准'}</p>`:
      draft.state==='quiet'?'<p class="description">已审查，暂无可反馈的问题。</p>':resolveOnly?'':`<label>${draft.replyTo ? '行内回复' : '总评'}<textarea name="summary" ${writable?'':'readonly'}>${escape(draftText.summary)}</textarea></label>`}
    ${draft.comments.map((comment,i)=>`<label>${escape(comment.path)} · ${comment.line}<textarea name="comment${i}" ${writable?'':'readonly'}>${escape(draft.saved ? draft.saved.comments.find(x=>x.path===comment.path&&x.line===comment.line)?.body || '' : comment.body)}</textarea></label>`).join('')}
    <label>给替身的反馈 <small>例如，这里先问原因，别断定作者需要修改。</small><textarea name="note" placeholder="这一条哪里像我，哪里需要改？"></textarea></label>
    <div class="actions">${writable ? (draft.approve ? '<button name="submit" value="publish" class="button primary">在 GitHub 批准</button>' :
      resolveOnly ? '<button name="submit" value="publish" class="button primary">在 GitHub 标记为已解决</button>' :
      '<button name="submit" value="save" class="button">保存草稿</button><button name="submit" value="publish" class="button primary">发布到 GitHub</button>') : ''}
    ${uncertain && pr.phase==='ready' ? '<button name="submit" value="continue" class="button primary">核对并继续</button>' : ''}
    <button name="submit" value="good" class="button">语气合适</button><button name="submit" value="edit" class="button">记住改法</button>
    ${writable?'<button name="submit" value="discard" class="button danger">略过草稿</button>':''}</div></form>` :
    '<p class="description">这里会显示针对当前提交的审查草稿。</p>';
  openDrawer(pr.title || label(pr), github(pr.url) ? `<a href="${github(pr.url)}" target="_blank" rel="noreferrer">${escape(label(pr))} ↗</a>` : escape(label(pr)),
    `<div class="actions">${action('查看 Reviewer 评论','reviewer-comments',key)}${pr.head && !pr.paused ? action('重新审查','generate',key)+action('立即审查 · 免额度','generate-urgent',key,'primary') : ''}
    ${pr.githubState==='open' && !pr.paused && pr.phase!=='draftPR'?action('检查必需 CI','ci-incident-scan',key,'ghost'):''}
    ${action(pr.paused?'恢复跟进':'暂停跟进','pause',key)}</div>
    <p class="description">${escape(pr.triggers.slice(-4).map(x=>x.label).join(' · '))}${pr.head?' · '+escape(pr.head.slice(0,8)):''}</p>
    ${slackRequestSource(pr.triggers.findLast(signal=>signal.kind==='slack') || pr.intake)}
    ${Number.isSafeInteger(pr.changedLines)?`<p class="description">改动行数 ${pr.changedLines}${pr.reviewScope && pr.reviewScope.lines!==pr.changedLines?` · 计入自动审查范围 ${pr.reviewScope.lines}`:''} · 自动审查上限 ${state.config.autoReviewMaxLines}</p>`:''}
    ${reviewed?publishedCommentsSection('Reviewer 已发布的评论'):''}
    ${form}${summaryMarkup(state.approvals.find(x=>x.id===key))}`,chip(pr.phase)+prStatusMarkup(pr));
  attachPRContext(key);
  if (reviewed) loadPublishedComments(key);
}
function attachPRContext(id,preserved) {
  drawer.dataset.prContext=id;
  if (preserved) {drawer.querySelector('.drawer-body').append(preserved);return;}
  drawer.querySelector('[data-pr-context]')?.remove();
  const section=document.createElement('section');
  section.dataset.prContext=id;
  section.innerHTML='<h3>PR Activity & CI</h3><p class="description">正在读取活动与 CI…</p>';
  drawer.querySelector('.drawer-body').append(section);
  void loadPRContext(id,{refreshCI:true}).catch(error=>{if (section.isConnected) section.textContent=error.message;});
}
const contextState=new Map();
const failureResult=check=>['FAILURE','FAILED','ERROR','TIMED_OUT','STARTUP_FAILURE','CANCELLED','CANCELED','ACTION_REQUIRED'].includes(String(check.result).toUpperCase());
async function loadPRContext(id,{offset=0,refreshCI=false}={}) {
  const section=drawer.querySelector('[data-pr-context]');
  if (!section || section.dataset.prContext!==id) return;
  const data=await request('pr-details',{id,offset});
  if (!section.isConnected || drawer.dataset.prContext!==id) return;
  const previous=contextState.get(id);
  if (offset) data.activity=[...(previous?.activity || []),...data.activity];
  contextState.set(id,data);
  const ci=data.ci,watch=new Set(data.watch),failures=(ci?.checks || []).filter(failureResult);
  section.innerHTML=`<h3>当前失败 CI</h3>
    <p class="description">${ci?escape(ci.head.slice(0,8))+' · '+when(ci.at):'尚未读取当前提交的 CI'} · Required CI 始终自动跟进。</p>
    <div class="actions">${action('刷新 CI','pr-ci-refresh',id,'ghost')}</div>
    ${ci?`<form class="form" data-pr-ci-form data-head="${escape(ci.head)}">
      ${failures.length?failures.map(check=>`<div class="pr-ci-check">
        <label><input type="checkbox" name="repair" value="${escape(check.id)}"> <span data-no-translate>${escape(check.name)}</span> · ${escape(check.result)} ${check.required?'(required)':''}</label>
        ${external(check.url,'CI 日志 ↗')}
        ${check.required?'<small>默认自动跟进</small>':`<label><input type="checkbox" name="watch" value="${escape(check.id)}" ${watch.has(check.id)?'checked':''}> 自动跟进此 CI</label>`}
      </div>`).join(''):'<p class="description">当前提交没有已知失败 CI。</p>'}
      ${(ci.checks || []).filter(check=>!failureResult(check) && !check.required && watch.has(check.id)).map(check=>`<label><input type="checkbox" name="watch" value="${escape(check.id)}" checked> 自动跟进 <span data-no-translate>${escape(check.name)}</span> · ${escape(check.result)}</label>`).join('')}
      ${data.watch.filter(key=>!ci.checks.some(check=>check.id===key)).map(key=>`<label><input type="checkbox" name="watch" value="${escape(key)}" checked> 自动跟进 <span data-no-translate>${escape(data.watchNames[key] || key)}</span> · 当前提交尚未出现</label>`).join('')}
      <div class="actions">${failures.length?action('让 AI 修复所选 CI','pr-ci-repair',id,'primary'):''}${action('保存自动跟进范围','pr-ci-watch',id)}</div>
      <p class="description">AI 会先读取日志并归因。有证据的 flaky CI 会重跑；自己的分支沿用验证后发布流程，其他人的 PR 只会尝试独立修复，不会向作者连续留言。</p>
    </form>`:''}
    ${data.review?`<h3>自己的 PR 审查 · ${when(data.review.at)}</h3><p class="description">结果仅保存在系统内。</p><p data-no-translate>${escape(data.review.reason)}</p><p data-no-translate>${escape(data.review.summary)}</p>${(data.review.comments || []).map(item=>`<p data-no-translate><code>${escape(item.path)}:${escape(item.line)}</code> · ${escape(item.body)}</p>`).join('')}`:''}
    <h3>Activity 历史</h3><ol class="activity" data-pr-activity>${data.activity.map(item=>`<li><time>${when(item.at)}</time><span data-no-translate>${escape(item.text)}${item.count>1?' · ×'+escape(item.count)+' · '+when(item.lastAt):''}</span></li>`).join('')}</ol>
    ${data.activity.length?'':'<p class="description">暂无保留的活动记录。</p>'}
    ${data.next!==null?action('加载更早的活动','pr-activity-more',id,'ghost'):''}`;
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
  return `<section><h3>${title}</h3><div data-pr-reviewer-comments><p class="description">正在读取 GitHub 评论…</p></div></section>`;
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
  openDrawer('查找 Reviewer 评论','',`<form class="form" data-form="reviewer-comments">
    <label>PR 编号或 GitHub 评论链接<input name="query" type="text" value="${escape(query)}" placeholder="owner/repo#123" maxlength="500" required></label>
    <div><button class="button primary">查找</button></div>
    </form>
    ${result?`<h3 data-no-translate>${escape(result.title || result.id)}</h3>${reviewerCommentCards(result.comments)}`:''}`);
  if (/^[\w.-]+\/[\w.-]+#\d+$/.test(result?.id || query)) attachPRContext(result?.id || query);
}
function reviewerCommentCards(comments,scope) {
  if (!comments.length) return `<p class="empty">${scope==='author'?'Reviewer 还没有代你回复。':'没有找到可确认由 Reviewer 发布的评论。'}</p>`;
  return comments.map(comment=>`<article class="reviewer-comment">
    <div class="description">${comment.path?`<code>${escape(comment.path)}${comment.line?':'+escape(comment.line):''}</code> · `:''}
      ${when(comment.at)} · <a href="${github(comment.url)}" target="_blank" rel="noreferrer">在 GitHub 查看 ↗</a></div>
    <blockquote data-no-translate>${escape(comment.body)}</blockquote>
    <details><summary>纠正这条评论</summary>
      <form class="form" data-form="reviewer-comment-feedback" data-url="${escape(comment.url)}" data-hash="${escape(comment.hash)}" ${scope?'data-scope="author"':''}>
        <label>修改后的评论<textarea name="replacement" maxlength="6000" required>${escape(comment.body)}</textarea></label>
        <label>哪里有问题，以后怎么改<textarea name="note" maxlength="1500"></textarea></label>
        <div class="actions"><button class="button primary" value="github">更新 GitHub 评论</button>
          <button class="button" value="feedback" formnovalidate>仅保存改进说明</button></div>
        <p class="description" role="status" data-comment-result hidden></p>
      </form>
    </details>
  </article>`).join('');
}
function editRule(id) {
  const rule = state.profile.find(item=>item.id===id);
  openDrawer(rule?'编辑规则':'添加规则','',`<form class="form" data-form="rule" data-id="${escape(id)}">
    <label>分类<input name="category" value="${escape(rule?.category)}" required maxlength="30" placeholder="例如 关注点"></label>
    <label>规则<textarea name="text" required maxlength="500">${escape(rule?.text)}</textarea></label>
    <div><button class="button primary">保存规则</button></div></form>`);
}

document.addEventListener('click', async event => {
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
    toast(translate('已清理离线记录')+' · '+result.deleted);return;
  }
  if (name==='theme') { theme=theme==='dark'?'light':'dark';persistPreference({theme});display();return; }
  if (name==='language') { language=language==='en'?'zh':'en';persistPreference({language});display();return; }
  if (name==='project-edit') { editProject(id);return; }
  if(name==='ci-good-second-config') {editGoodSecondParent();return;}
  if (name==='ci-jira-config') { editCIJira();return; }
  if(name==='open-storage') {
    const buckets={queue:'pr',author:'own',approvals:'approval',activity:'activity',profile:'profile',identity:'identity',projects:'repositoryPolicy',failedCI:'ciOccurrence',reviewDay:'reviewDayBoard',assigned:'assignedPRs',codexChat:'codexChat'};
    storageSource=active==='deployments'?'instances':active==='codexChat' && state.mode==='admin'?'admin_commands':'records';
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
        if(!selectedStorage.size) {toast('请先选择记录');return;}
        if(!confirmUI('删除所选数据库记录？此操作不可恢复。PR 会先暂停；删除配置会暂停全部自动跟进并恢复对应默认值；清除去重记录可能重新处理旧通知。')) return;
        const result=await request(storageSource==='records'?'storage-delete-records':'storage-delete',{collection:storageSource,bucket:storageBucket,ids:[...selectedStorage]});
        selectedStorage.clear();toast('已删除 '+result.deleted+' 条'+(result.blocked?'，运行中或已不存在的记录未删除':''));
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
  if (name==='approval-detail') { approvalDetail(id);return; }
  if (name==='reviewer-comments') {
    reviewerCommentsDrawer(id);
    if (id) drawer.querySelector('form').requestSubmit();
    return;
  }
  if (name==='own-detail') { authorDetail(id); return; }
  if (name==='identity-edit') { editIdentity(id); return; }
  if (name==='identity-new') { editIdentity('',id); return; }
  button.disabled = true;
  try {
    if (name==='own-review') {
      toast('正在审查自己的 PR，结果仅保存在系统内');
      await request(name,{id});
      if (drawer.dataset.prContext===id) await loadPRContext(id);
      else authorDetail(id);
      return;
    }
    if (name==='pr-activity-more') {await loadPRContext(id,{offset:contextState.get(id)?.next || 0});return;}
    if (['pr-ci-refresh','pr-ci-watch','pr-ci-repair'].includes(name)) {
      const section=drawer.querySelector('[data-pr-context]');
      if (section?.dataset.prContext!==id) return;
      const form=section.querySelector('[data-pr-ci-form]');
      const current=contextState.get(id);
      const input={id,head:form?.dataset.head};
      if (name==='pr-ci-watch') {
        input.checks=[...section.querySelectorAll('input[name="watch"]:checked')].map(item=>item.value);
      }
      if (name==='pr-ci-repair') {
        input.checks=[...section.querySelectorAll('input[name="repair"]:checked')].map(item=>item.value);
        if (!input.checks.length) {toast('请先勾选失败 CI');return;}
        toast('已请求 AI 分析所选 CI');
      }
      await request(name,input);
      if (drawer.dataset.prContext===id) await loadPRContext(id);
      toast(name==='pr-ci-watch'?'自动跟进范围已保存':name==='pr-ci-repair'?'CI 分析已完成，修复结果见活动历史':'CI 已刷新');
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
      await request(name,{});
      await refresh(true);
      toast('报告已排队');
      return;
    }
    if (['ci-incident-issue','ci-incident-fix','ci-incident-jira','ci-incident-good-second'].includes(name)) {
      await request('ci-incident-action',{id,kind:name.slice('ci-incident-'.length)});
      await refresh(true);
      toast(name==='ci-incident-jira'?'Jira 任务已排队':'已创建 CI 修复任务');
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
      if (name==='assigned-queue') toast('已转入审查队列 · 免额度');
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
      if (name==='review-day-conflict') toast('已请作者解决合并冲突');
      if (name==='review-day-ci') toast('已提醒作者查看 CI');
      if (name==='review-day-queue') toast('已转入审查队列 · 免额度');
      if (name==='review-day-remove') toast(reviewDayGroup==='removed'?'已恢复显示':'已从列表移除，可在「已移除」恢复');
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
      if (op==='remove') toast('已从列表移除，可在「已移除」恢复');
      if (op==='restore') toast('已恢复显示');
    }
    if (['review-resume','review-pause'].includes(name)) {
      const mode=name==='review-resume'?'running':'paused';
      await request('review-control',{mode});
      if (mode!=='paused') filter='automatic';
      toast(mode==='paused'?'已暂停审查':'已恢复审查');
    }
    if (name==='tracking-toggle') {
      const paused=!state.trackingPaused;
      await request('tracking-control',{paused});
      toast(paused?'已暂停所有自动跟进':'已恢复所有自动跟进');
    }
    if (name==='project-remove' && confirmUI('移除这个项目配置？现有记录仍保留。')) {
      await request('project-delete',{repo:id,review:true,author:true});
      if (selectedProject===id) {selectedProject='';persistPreference({project:selectedProject});}
      toast('已移除项目配置');
    }
    if (name==='own-sync') { await request('own-sync',{}); toast('已请求同步我的 PR'); }
    if (name==='own-pause') {
      const item=state.own.find(item=>item.id===id);
      await request('own-pause',{id,paused:!item.paused});
      toast(item.paused?'恢复维护':'暂停维护');
    }
    if (name==='own-labels') {
      if (!confirmUI('应用本页显示的 GitHub 标签建议？')) return;
      await request('own-labels',{id}); toast('标签已更新');
    }
    if (['repair','rebase','publish'].some(kind=>name==='own-'+kind)) {
      const kind=name.slice(4);
      if (kind==='publish' && !confirmUI('将候选提交推送到此 PR 的 fork 分支，并发送已准备的回复？')) return;
      await request('own-run',{id,kind});
      toast(kind==='publish'?'候选已发布':'已启动本机准备');
    }
    if (name==='identity-delete' && confirmUI('删除这组身份映射？')) await request('identity-delete',{id});
    if (name==='sync') { await request('sync',{}); toast('已请求同步'); }
    if (name==='pause') {
      const item = state.pullRequests.find(item=>item.id===id);
      await request('pause',{id,paused:!item.paused});
      toast(item.paused?'已恢复跟进':'已暂停跟进');
    }
    if (name==='generate' || name==='generate-urgent') {
      const urgent=name==='generate-urgent';
      await request('generate',{id,urgent}); toast(urgent?(state.trackingPaused?'已开始审查此 PR，结果仅保存到工作台':'已优先入队 · 免额度'):'已加入审查队列');
    }
    if (name==='delete-rule' && confirmUI('删除这条画像规则？')) await request('rule-delete',{id});
    if (name==='accept' || name==='reject') await request('proposal',{id,accept:name==='accept'});
    if (name==='human-comment-remove') {
      await request(name,{id});
      toast('已取消评论确认');
    }
    if (name.startsWith('learn-')) {
      toast('正在整理学习建议');
      await request('learn',{history:name==='learn-history'});
      toast('学习完成');
    }
    await refresh(true);
    if (drawer.open && ['pause','generate','generate-urgent'].includes(name)) detail(id);
    if (drawer.open && name.startsWith('own-') && id) authorDetail(id);
  } catch (error) { toast(error.message); }
  finally { button.disabled=false; }
});
const settingsNames=new Set(['repos','ignore','allowedActors','days','dailyLimit','autoReviewMaxLines','reviewConcurrency','mode','provider','scan','learn','notify',
  'private','authorEnabled','authorMode','authorAutoPushLimit','maintenance','codexModel','reasoningEffort']);
const listSettings=new Set(['repos','ignore']);
const booleanSettings=new Set(['scan','learn','notify','private','authorEnabled']);
const numericSettings=new Set(['days','dailyLimit','autoReviewMaxLines','reviewConcurrency','authorAutoPushLimit']);
const pendingFields=new WeakMap();
const fieldTimers=new WeakMap();

function saveField(field) {
  clearTimeout(fieldTimers.get(field));
  if (!field.isConnected || !field.checkValidity()) return;
  if (field.name==='codexModel') {
    const choice=state.codexModels.find(model=>model.id===field.value);
    const effort=field.form.elements.reasoningEffort;
    const selected=choice.efforts.includes(effort.value) ? effort.value : choice.defaultEffort;
    effort.innerHTML=effortOptions(choice,selected);
    displayLanguage(effort);
  }
  const value=field.type==='checkbox'?field.checked:field.value;
  if (pendingFields.has(field) && pendingFields.get(field)===value) return;
  pendingFields.set(field,value);
  const names=['codexModel','reasoningEffort'].includes(field.name) ? ['codexModel','reasoningEffort'] : [field.name];
  void saveSettings(field.form,names).then(saved=>{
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
    payload[name]=name==='allowedActors'?nameLines(value):listSettings.has(name)?String(value||'').split(/[\s,]+/).filter(Boolean):
      booleanSettings.has(name)?values.has(name):numericSettings.has(name)?Number(value):value;
  }
  if (payload.mode==='auto') payload.confirmAuto=true;
  if (payload.authorMode && payload.authorMode!=='observe' && payload.authorMode!==state.config.authorMode) {
    if (!confirmUI(payload.authorMode==='auto' ? '允许替身给自己的 PR 打标签、推送通过验证的修改，并简短回复 reviewer？':
      '允许替身自动给自己的 PR 更新标签？')) {
      form.elements.authorMode.value=state.config.authorMode;
      return Promise.resolve(false);
    }
    payload.confirmAuthor=true;
  }
  if (payload.maintenance==='repair' && payload.maintenance!==state.config.maintenance) {
    if (!confirmUI('允许替身对工作台本身应用通过验证的候选修复并重启？')) {
      form.elements.maintenance.value=state.config.maintenance;
      return Promise.resolve(false);
    }
    payload.confirmMaintenance=true;
  }
  const revision=form.dataset.revision;
  settingsStatus(form,'正在保存');
  const write=settingsWrites.catch(()=>{}).then(async()=>{
    await request('settings',payload);
    if (form.dataset.revision===revision) delete form.dataset.dirty;
    settingsStatus(form,'已即时生效');
    state=await request('state');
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
  if (event.target.name==='directory') chatDirectory=event.target.value;
  if (event.target.name==='timeoutMinutes') chatTimeout=Number(event.target.value);
  if (event.target.name==='context') chatContext=event.target.checked;
  chatRequestId=undefined;
});
content.addEventListener('change',event=>{
  if(event.target.name==='provider' && event.target.closest('[data-form=codex-chat]')) {chatProvider=event.target.value;chatModel='';chatRequestId=undefined;render();}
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
  if(form.dataset.form==='retention') {
    button.disabled=true;
    try {await request('retention-save',{bucket:storageBucket,maxEntries:Number(form.elements.maxEntries.value),ttlDays:Number(form.elements.ttlDays.value)});await loadStorage();toast('保留规则已保存');}
    catch(error) {toast(error.message);}finally {button.disabled=false;}
    return;
  }
  if (form.dataset.form==='codex-chat') {
    if (chatSending) return;
    const text=form.elements.message.value,context=form.elements.context.checked;
    chatRequestId ??= crypto.randomUUID();
    chatSending=true;button.disabled=true;
    try {
      await request('ai-task-send',{id:chatRequestId,text,context,provider:chatProvider,mode:'task',directory:form.elements.directory.value,timeoutMinutes:Number(form.elements.timeoutMinutes.value),model:form.elements.model.value});
      if (chatDraft===text) {chatDraft='';form.elements.message.value='';}
      chatRequestId=undefined;
      toast('任务已保存，等待 Worker 执行');
      await loadCodexChat();
    } catch(error) {
      const notice=form.querySelector('[data-chat-notice]');if (notice) notice.textContent=error.message;
    } finally {chatSending=false;button.disabled=false;}
    return;
  }
  if (form.dataset.form==='review-day-slack') {
    if (button) button.disabled=true;
    try {
      const fields=new FormData(form);
      await request('review-day-slack-settings',{enabled:fields.has('enabled'),workspace:fields.get('workspace'),channel:fields.get('channel'),
        startTime:fields.get('startTime'),endTime:fields.get('endTime')});
      await refresh(true);
      toast('已保存 Slack 来源');
    } catch(error) { toast(error.message); }
    finally { if (button) button.disabled=false; }
    return;
  }
  const data = new FormData(form);
  const {form:kind,id,version} = form.dataset;
  button.disabled = true;
  try {
    if (kind==='config-backup-settings') {
      const saved=await request(kind,{repo:data.get('repo')});
      form.elements.repo.value=saved.repo;
      await refresh(true);
      toast('已保存备份地址');
      return;
    }
    if (kind==='config-backup-save') {
      const file=selectedConfiguration(configFile,data);
      const result=await request(kind,{file,destination:form.dataset.destination});
      if (drawer.contains(form)) drawer.close();
      await refresh(true);
      toast(translate(result.changed?'已备份到 GitHub':'GitHub 备份已是最新')+' · '+result.repo);
      return;
    }
    if (kind==='config-preview') {
      const file=data.get('preset');
      if (file.size>256000) throw Error('配置文件过大');
      let payload;
      try { payload=JSON.parse(await file.text()); } catch { throw Error('配置文件的内容或格式无效'); }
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
      toast(result.modelAvailable===false && selected.version===1?'已导入共享配置，保留本机模型设置':'已导入共享配置');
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
        result.textContent=translate(updated?'已更新 GitHub 评论并记录反馈':'已记录反馈');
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
      toast('已保存时间窗口');
    }
    if(kind==='ci-good-second-settings') {await request(kind,Object.fromEntries(data));drawer.close();}
    if (kind==='ci-jira-settings') {
      await request(kind,Object.fromEntries(data));
      drawer.close();
      toast('已保存 Jira 目标');
    }
    if (kind==='track') {
      const urgent=button.value==='urgent';
      await request('track',{pr:data.get('pr'),urgent,repo:selectedProject});
      leaveLinkedSearch();
      trackOpen=false; filter='all'; persistPreference({filter}); toast(urgent?(state.trackingPaused?'已开始审查此 PR，结果仅保存到工作台':'已优先入队 · 免额度'):'已加入队列');
    }
    if (kind==='connection') {
      await request('connection-save',{app:id,...Object.fromEntries(data)});
      drawer.close();toast('已保存，本机服务正在重连');
    }
    if (kind==='project') {
      await request('project-save',{repo:data.get('repo'),days:data.get('days'),review:data.has('review'),author:data.has('author')});
      drawer.close(); toast('已保存项目配置');
    }
    if (kind==='identity') {
      const words=name=>String(data.get(name)||'').split(/[\s,]+/).filter(Boolean);
      await request('identity-save',{id,github:words('github'),slack:words('slack'),aliases:nameLines(data.get('aliases'))});
      drawer.close(); toast('已保存身份映射');
    }
    if (kind==='settings') {
      await saveSettings(form,[...settingsNames]);
      return;
    }
    if (kind==='human-comment-confirm') {
      await request(kind,{url:data.get('url')});
      toast('已确认是你的评论');
    }
    if (kind==='rule') {
      await request('rule-save',{id,category:data.get('category'),text:data.get('text')});
      drawer.close(); toast('已保存画像规则');
    }
    if (kind==='draft') {
      const draft = state.drafts[id];
      const edited = {summary:data.get('summary') ?? draft.summary,comments:draft.comments.map((item,i)=>({...item,body:data.get('comment'+i)})).filter(item=>item.body.trim())};
      const verdict = button.value;
      const changed = JSON.stringify(edited)!==JSON.stringify({summary:draft.summary,comments:draft.comments});
      if (verdict==='save') {
        await request('draft-save',{id,version,edited});
        toast('草稿已保存');
      } else if (verdict==='publish' || verdict==='continue') {
        await request('publish',{id,version,edited:verdict==='publish'?edited:null});
        toast(draft.approve?'已在 GitHub 批准':draft.resolutions?.length && !edited.summary && !edited.comments.length?'已核对 GitHub 审查讨论':'已发布到 GitHub');
      } else {
        await request('feedback',{id,version,verdict,note:data.get('note'),after:changed?edited:null});
        toast('已记录反馈');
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
