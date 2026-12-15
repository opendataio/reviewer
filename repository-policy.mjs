import { localConfig } from './local-config.mjs';
import { get } from './store.mjs';
import defaults from './pr-policies.json' with {type:'json'};

function compilePolicy(policy) {
  const regex=(source,flags)=>source ? new RegExp(source,flags) : null;
  return {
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
  };
}

const localPolicies=new Map(Object.entries(localConfig.repositoryPolicies || {}).map(([repo,policy])=>[repo.toLowerCase(),policy]));
const cache=new Map();
export const rawRepositoryPolicy=repo=>{
  const key=repo.toLowerCase();
  const local=localPolicies.get(key);
  const stored=get('repositoryPolicy',key);
  return {...local,...stored,...(local?.authorFollowup || stored?.authorFollowup
    ? {authorFollowup:{...local?.authorFollowup,...stored?.authorFollowup}} : {})};
};
export function repositoryPolicy(repo) {
  const key=repo.toLowerCase();
  const raw=rawRepositoryPolicy(key);
  if (!Object.keys(raw).length) return;
  const fingerprint=JSON.stringify(raw);
  if (cache.get(key)?.fingerprint!==fingerprint) cache.set(key,{fingerprint,policy:compilePolicy(raw)});
  return cache.get(key).policy;
}

export function workflowApprovalPolicy(repo) {
  const key=repo.toLowerCase();
  return rawRepositoryPolicy(key).workflowApproval ?? defaults.workflowApproval?.[key];
}

export function authorFollowupPolicy(repo) {
  return {...defaults.authorFollowup,...localPolicies.get(repo.toLowerCase())?.authorFollowup,
    ...get('repositoryPolicy',repo.toLowerCase())?.authorFollowup};
}
export function checkedAuthorFollowup(input) {
  if (!input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(key=>!['selfReview','draft','reviewRequest','protectedTitlePattern'].includes(key)) ||
      (input.selfReview!==undefined && !['automatic','off'].includes(input.selfReview)) ||
      (input.draft!==undefined && !['readyAfterFix','keepDraft'].includes(input.draft)) ||
      (input.reviewRequest!==undefined && !['addressedReviewers','off'].includes(input.reviewRequest)) ||
      (input.protectedTitlePattern!==undefined && (typeof input.protectedTitlePattern!=='string' ||
        input.protectedTitlePattern.length>500))) throw Error('authorFollowup.invalidPolicy');
  try { if (input.protectedTitlePattern) new RegExp(input.protectedTitlePattern,'i'); }
  catch { throw Error('authorFollowup.invalidPolicy'); }
  return input;
}
