import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const file=process.env.REVIEWER_CONFIG || (process.env.REVIEWER_STATE && join(process.env.REVIEWER_STATE,'config.json'));
if (!file) throw Error('Set REVIEWER_CONFIG or REVIEWER_STATE to locate the local configuration');
export const localConfig=JSON.parse(readFileSync(file,'utf8'));
if (!localConfig.runtime || !localConfig.defaults || !Array.isArray(localConfig.profile) || !Array.isArray(localConfig.models) ||
    !Array.isArray(localConfig.defaults.repos) || !Array.isArray(localConfig.defaults.ignore) ||
    !Array.isArray(localConfig.defaults.allowedActors) || !localConfig.defaults.preferences || !localConfig.defaults.projects)
  throw Error('Invalid Reviewer configuration structure');

export const runtime=localConfig.runtime;
export const codexReviewTimeoutMs=runtime.codexReviewTimeoutMs ?? 600000;
if (!Number.isInteger(codexReviewTimeoutMs) || codexReviewTimeoutMs<1000 || codexReviewTimeoutMs>3600000)
  throw Error('Invalid Codex review timeout');
export const port=Number(process.env.REVIEWER_PORT || runtime.port);
if (!Number.isInteger(port) || port<1 || port>65535) throw Error('Invalid Reviewer port');
if (typeof runtime.quotaTimeZone!=='string') throw Error('Missing Reviewer quota time zone');
new Intl.DateTimeFormat('en',{timeZone:runtime.quotaTimeZone});
if (runtime.groupMentionReviewDays!==undefined && (!Number.isInteger(runtime.groupMentionReviewDays) ||
    runtime.groupMentionReviewDays<1 || runtime.groupMentionReviewDays>365)) throw Error('Invalid grouped mention review window');
for (const key of ['authorSync','author','reviewSync','review','learning','approval']) {
  const interval=runtime.intervals?.[key];
  if (!Number.isInteger(interval) || interval<1000 || interval>2147483647)
    throw Error('Invalid Reviewer interval '+key);
}
if (runtime.intervals?.releaseHistory!==undefined && (!Number.isInteger(runtime.intervals.releaseHistory) ||
    runtime.intervals.releaseHistory<60000 || runtime.intervals.releaseHistory>2147483647))
  throw Error('Invalid Reviewer interval releaseHistory');
export const reviewDiffBudget={min:16,max:1024,default:320};
export const validReviewDiffBudget=value=>Number.isSafeInteger(value) &&
  value>=reviewDiffBudget.min && value<=reviewDiffBudget.max;
const legacyDiffBudget=runtime.reviewDiffMaxBytes;
if (legacyDiffBudget!==undefined && (!Number.isSafeInteger(legacyDiffBudget) || legacyDiffBudget<16000 || legacyDiffBudget>512000))
  throw Error('Invalid Reviewer review diff byte limit');
localConfig.defaults.reviewDiffMaxKiB ??= legacyDiffBudget===undefined?reviewDiffBudget.default:Math.ceil(legacyDiffBudget/1024);
if (!validReviewDiffBudget(localConfig.defaults.reviewDiffMaxKiB)) throw Error('Invalid Reviewer review diff budget');
export const endpoint='http://127.0.0.1:'+port;
export const reviewDayPolicy={days:14,lineLimit:100,refreshMs:120000,...runtime.reviewDay};
for (const [key,min,max] of [['days',1,365],['lineLimit',1,100000],['refreshMs',1000,2147483647]]) {
  const value=reviewDayPolicy[key];
  if (!Number.isInteger(value) || value<min || value>max) throw Error('Invalid Reviewer Review Day setting '+key);
}
if (runtime.ciLogs!==undefined && (!runtime.ciLogs || typeof runtime.ciLogs!=='object' || Array.isArray(runtime.ciLogs)))
  throw Error('Invalid Reviewer CI log configuration');
for (const [key,min,max] of [['maxEntries',1,1024],['maxBytes',1024,16777216],['ttlMs',60000,172800000]]) {
  const value=runtime.ciLogs?.[key];
  if (value!==undefined && (!Number.isInteger(value) || value<min || value>max))
    throw Error('Invalid Reviewer CI log setting '+key);
}
export const trafficPolicy={enabled:true,sampleSeconds:2,historyMinutes:1440,proxyPorts:[],...runtime.traffic};
if (typeof trafficPolicy.enabled!=='boolean' || !Number.isInteger(trafficPolicy.sampleSeconds) ||
    trafficPolicy.sampleSeconds<1 || trafficPolicy.sampleSeconds>10 ||
    !Array.isArray(trafficPolicy.proxyPorts) || trafficPolicy.proxyPorts.length>16 ||
    trafficPolicy.proxyPorts.some(port=>!Number.isInteger(port) || port<1 || port>65535) ||
    !Number.isInteger(trafficPolicy.historyMinutes) || trafficPolicy.historyMinutes<15 || trafficPolicy.historyMinutes>1440)
  throw Error('Invalid Reviewer traffic configuration');
export const launchTarget=()=>runtime.launchJob && 'gui/'+process.getuid()+'/'+runtime.launchJob;
export const mobileServe=runtime.mobileServe;
if (mobileServe) {
  const origin=new URL(mobileServe.origin);
  if (origin.protocol!=='https:' || !origin.hostname.endsWith('.ts.net') || origin.origin!==mobileServe.origin ||
      !Number.isInteger(mobileServe.port) || mobileServe.port<1 || mobileServe.port>65535 || mobileServe.port===port ||
      typeof mobileServe.login!=='string' || !mobileServe.login.trim()) throw Error('Invalid private mobile access configuration');
}
