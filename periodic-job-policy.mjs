const hour=3600000;
const limits={
  releaseUpdate:[30000,hour],releaseHandoff:[1000,60000],releaseHistory:[60000,24*hour],traffic:[2000,15000],
  databaseRecovery:[1000,60000],instanceHeartbeat:[1000,10000],workerHeartbeat:[1000,5000],
  adminPriority:[500,10000],adminCommands:[500,60000],sharedTasks:[500,60000],localTasks:[500,60000],
  reviewCatalogs:[60000,24*hour],connectionAuth:[30000,24*hour],retentionSweep:[10000,24*hour],authorWorkspaceSweep:[60000,24*hour],
  evolve:[10000,hour],diagnoseService:[60000,24*hour],verifyGitHubLogin:[10000,hour],poll:[30000,hour],
  pollAuthor:[30000,hour],syncReviewDay:[30000,hour],syncSlackChannel:[60000,hour],syncSlackCodex:[60000,hour],requestReviewDayReport:[10000,30*60000],syncAssignedPRs:[30000,hour],
  nextAuthor:[1000,hour],nextReview:[1000,hour],nextReviewMaintenance:[1000,hour],nextLMCacheBenchmark:[30000,hour],learn:[60000,24*hour],
  nextApproval:[10000,hour],nextApprovalReviews:[10000,hour],refreshApprovalStatuses:[10000,hour],scanCI:[10000,hour],
};
export const periodicIntervalLimits=id=>Object.hasOwn(limits,id)?limits[id]:null;

const roles=new Set(['admin','reviewer']);
function object(value) {return value && typeof value==='object' && !Array.isArray(value);}
export function checkedPeriodicInterval(id,value) {
  const bounds=periodicIntervalLimits(id);
  if (!bounds || (value!==null && (!Number.isSafeInteger(value) || value<bounds[0] || value>bounds[1]))) {
    throw Error('jobs.invalidInterval');
  }
  return value;
}
export function checkedPeriodicIntervals(settings) {
  if (!object(settings)) throw Error('jobs.invalidInterval');
  for (const [role,values] of Object.entries(settings)) {
    if (!roles.has(role) || !object(values)) throw Error('jobs.invalidInterval');
    for (const [id,value] of Object.entries(values)) {
      if (value===null) throw Error('jobs.invalidInterval');
      checkedPeriodicInterval(id,value);
    }
  }
  return settings;
}
