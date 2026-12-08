import { createHash } from 'node:crypto';
import { get, list, put, storedAt, time } from './store.mjs';
import { localConfig, runtime } from './local-config.mjs';
import { validRepo, projectAllowed } from './projects.mjs';

const board='reviewDayBoard';
const jobs='reviewDayReport';
const selected=(job,window)=>job.windowId===window.id && job.destination===window.destination &&
  job.wiki===window.wiki && job.repo===window.repo && job.displayName===window.displayName;
const reportArmedAt=window=>window?.autoReport && (Object.hasOwn(window,'reportArmedAt')?
  window.reportArmedAt:storedAt(board,'window'));
const reportArmed=window=>{
  const at=reportArmedAt(window);
  return Number.isFinite(at) && at<Date.parse(window.windowEnd);
};
const eligible=(job,window)=>selected(job,window) && (job.manual===true || job.partial || reportArmed(window));
const queued=job=>['pending','running'].includes(job.status);
const minute=60000;
const day=86400000;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const pageURL=/^https:\/\/[a-z0-9-]+\.atlassian\.net\/wiki\/(?:spaces\/[\w~-]+\/)?pages\/\d+(?:\/[\w+%.-]+)?\/?$/i;

export function localWindowInstant(value, zone) {
  if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}[ T](?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error('请输入 24 小时制的日期和时间');
  const iso=value.replace(' ','T')+':00.000Z';
  const wall=Date.parse(iso);
  if (!Number.isFinite(wall) || new Date(wall).toISOString()!==iso) throw Error('请输入有效日期');
  const format=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const local=at=>{
    const parts=Object.fromEntries(format.formatToParts(at).map(({type,value})=>[type,Number(value)]));
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second);
  };
  const candidates=new Set([wall-day,wall,wall+day].map(at=>wall-(local(at)-at)).filter(at=>local(at)===wall));
  if (candidates.size!==1) throw Error('该时间因夏令时不存在或重复，请选择明确的时间');
  return new Date(...candidates).toISOString();
}

export function reviewDayWindow(now=Date.now()) {
  const saved=get(board,'window');
  const defaults=localConfig.reviewDayReport || {};
  if (!saved) return {timezone:runtime.quotaTimeZone,startLocal:'',endLocal:'',windowActive:false,state:'unset',
    autoReport:false,wiki:defaults.wiki || '',destination:defaults.destination || '',displayName:defaults.displayName || '',repo:defaults.repo || ''};
  const state=now<Date.parse(saved.windowStart)?'scheduled':now<Date.parse(saved.windowEnd)?'active':'ended';
  const autoReportArmed=reportArmed(saved);
  return {...saved,state,windowActive:state==='active',autoReportArmed,autoReportDue:state==='ended' && autoReportArmed};
}

export function saveReviewDayWindow(input,now=Date.now()) {
  const timezone=String(input.timezone || '').trim();
  if (!timezone || timezone.length>80) throw Error('请输入有效时区');
  try { new Intl.DateTimeFormat('en',{timeZone:timezone}); } catch { throw Error('请输入有效时区'); }
  const startLocal=String(input.startLocal || '').trim().replace(' ','T');
  const endLocal=String(input.endLocal || '').trim().replace(' ','T');
  const windowStart=localWindowInstant(startLocal,timezone),windowEnd=localWindowInstant(endLocal,timezone);
  if (windowEnd<=windowStart) throw Error('结束时间必须晚于开始时间');
  const wiki=String(input.wiki || '').trim(),destination=String(input.destination || '').trim();
  const displayName=String(input.displayName || '').trim(),repo=String(input.repo || '').trim();
  if ((wiki && !pageURL.test(wiki)) || (destination && !pageURL.test(destination)) || (wiki && wiki===destination))
    throw Error('请填写不同的 Confluence Wiki 和报告目标页面');
  if (displayName.length>80 || /[\r\n]/.test(displayName) || (repo && (!validRepo.test(repo) || !projectAllowed(repo,'review'))))
    throw Error('请选择报告仓库并输入有效的显示名称');
  const autoReport=input.autoReport===true;
  if (autoReport && !(wiki && destination && repo && displayName)) throw Error('请先填写报告 Wiki、目标页面、仓库和显示名称');
  const id=digest([windowStart,windowEnd,timezone]);
  const previous=get(board,'window');
  const sameReport=previous && previous.id===id && previous.wiki===wiki && previous.destination===destination &&
    previous.repo===repo && previous.displayName===displayName;
  const armedAt=autoReport?(now<Date.parse(windowEnd)?now:
    sameReport && reportArmed(previous)?reportArmedAt(previous):null):null;
  const saved={id,timezone,startLocal,endLocal,windowStart,windowEnd,wiki,destination,displayName,repo,autoReport,reportArmedAt:armedAt};
  put(board,'window',saved);
  for (const job of list(jobs)) {
    if (job.status==='pending' && !eligible(job,saved)) put(jobs,job.id,{...job,status:'blocked',error:'reportSettingsChanged'});
  }
  return saved;
}

export function reviewDayReports() {
  return list(jobs).slice(0,10);
}

export function queueReviewDayReport(manual=false,login='',now=Date.now()) {
  const window=reviewDayWindow(now);
  if (!window.id || window.state==='scheduled' || (!manual && !window.autoReportDue)) return;
  if (!window.wiki || !window.destination || !window.repo || !window.displayName || !projectAllowed(window.repo,'review') ||
      !login) {
    if (manual) throw Error('请先填写报告 Wiki、目标页面、仓库和显示名称，并连接 GitHub');
    return;
  }
  const through=window.state==='ended'?window.windowEnd:new Date(now).toISOString();
  if (through<=window.windowStart) return;
  if (window.state==='active') {
    const pending=list(jobs).find(job=>job.partial && queued(job) && selected(job,window) && job.login===login);
    if (pending) return pending;
  }
  const id=digest([window.id,window.state==='ended'?through:through.slice(0,16),window.wiki,window.destination,window.repo,login]);
  const existing=get(jobs,id);
  if (existing?.status==='published') return existing;
  if (existing && existing.displayName===window.displayName && !(manual && (existing.status==='blocked' || !eligible(existing,window)))) return existing;
  return put(jobs,id,{id,windowId:window.id,start:window.windowStart,end:through,timezone:window.timezone,repo:window.repo,
    wiki:window.wiki,destination:window.destination,login,displayName:window.displayName,partial:through!==window.windowEnd,
    manual,status:'pending',requestedAt:time()});
}

export function pendingReviewDayReport(now=Date.now()) {
  const window=reviewDayWindow(now);
  return list(jobs).find(job=>eligible(job,window) && projectAllowed(job.repo,'review') &&
    (job.status==='pending' || (job.status==='running' && now-Date.parse(job.startedAt)>=25*minute))) || null;
}

export function reviewDayReportActive(id) {
  const window=reviewDayWindow();
  const job=get(jobs,id);
  return Boolean(job?.status==='running' && eligible(job,window) && projectAllowed(job.repo,'review'));
}

export function updateReviewDayReport({id,status,url,version,error}) {
  const job=get(jobs,id);
  if (!job || job.status==='published') return;
  if (status==='running' && pendingReviewDayReport()?.id===id) {
    return put(jobs,id,{...job,status,startedAt:time()});
  }
  if (job.status!=='running') throw Error('报告任务未在处理中');
  if (status==='pending') return put(jobs,id,{...job,status,startedAt:undefined});
  if (status==='blocked') return put(jobs,id,{...job,status,error:String(error || '').slice(0,350)});
  const target=job.destination.match(/\/pages\/(\d+)/)?.[1];
  const actual=typeof url==='string'?url.match(/\/pages\/(\d+)/)?.[1]:null;
  if (status!=='published' || !pageURL.test(url || '') || actual!==target ||
      new URL(url).origin!==new URL(job.destination).origin || !Number.isSafeInteger(version) || version<1)
    throw Error('报告发布回执无效');
  return put(jobs,id,{...job,status,url,version,publishedAt:time()});
}
