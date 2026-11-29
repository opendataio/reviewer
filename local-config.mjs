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
export const endpoint='http://127.0.0.1:'+port;
export const reviewDayPolicy={days:14,lineLimit:100,refreshMs:120000,...runtime.reviewDay};
for (const [key,min,max] of [['days',1,365],['lineLimit',1,100000],['refreshMs',1000,2147483647]]) {
  const value=reviewDayPolicy[key];
  if (!Number.isInteger(value) || value<min || value>max) throw Error('Invalid Reviewer Review Day setting '+key);
}
export const launchTarget=()=>runtime.launchJob && 'gui/'+process.getuid()+'/'+runtime.launchJob;
export const mobileServe=runtime.mobileServe;
if (mobileServe) {
  const origin=new URL(mobileServe.origin);
  if (origin.protocol!=='https:' || !origin.hostname.endsWith('.ts.net') || origin.origin!==mobileServe.origin ||
      !Number.isInteger(mobileServe.port) || mobileServe.port<1 || mobileServe.port>65535 || mobileServe.port===port ||
      typeof mobileServe.login!=='string' || !mobileServe.login.trim()) throw Error('Invalid private mobile access configuration');
}

const policies=new Map(Object.entries(localConfig.repositoryPolicies || {}).map(([repo,policy])=>{
  const regex=(source,flags)=>source ? new RegExp(source,flags) : null;
  return [repo.toLowerCase(),{
    ...policy,
    documentationPattern:regex(policy.documentationPattern,'i'),
    packagingPattern:regex(policy.packagingPattern,'i'),
    focusedPathPattern:regex(policy.focusedPathPattern,'i'),
    reviewSizeExcludePattern:regex(policy.reviewSizeExcludePattern),
    labels:(policy.labels || []).map(([label,pattern,reason,flags])=>({label,pattern:regex(pattern,flags),reason})),
    full:policy.full && {...policy.full,basePattern:regex(policy.full.basePattern),sourcePattern:regex(policy.full.sourcePattern)},
    skip:policy.skip && {...policy.skip,smokePattern:regex(policy.skip.smokePattern,'i'),
      smokeBlockPattern:regex(policy.skip.smokeBlockPattern,'i')},
    validation:{
      ...policy.validation,
      logPathPattern:regex(policy.validation?.logPathPattern,'g'),
      failureNameIgnorePattern:regex(policy.validation?.failureNameIgnorePattern,'i'),
    },
  }];
}));
export const repositoryPolicy=repo=>policies.get(repo.toLowerCase());
