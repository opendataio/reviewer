import { localConfig } from './local-config.mjs';
import { get } from './store.mjs';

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
export const rawRepositoryPolicy=repo=>({...localPolicies.get(repo.toLowerCase()),...get('repositoryPolicy',repo.toLowerCase())});
export function repositoryPolicy(repo) {
  const key=repo.toLowerCase();
  const raw=rawRepositoryPolicy(key);
  if (!Object.keys(raw).length) return;
  const fingerprint=JSON.stringify(raw);
  if (cache.get(key)?.fingerprint!==fingerprint) cache.set(key,{fingerprint,policy:compilePolicy(raw)});
  return cache.get(key).policy;
}
