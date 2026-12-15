export const usesLMCachePolicy = repo => repo?.toLowerCase()==='lmcache/lmcache';
const sha=/^[a-f0-9]{40}$/i;
const run=/^https:\/\/bench\.tensormesh\.ai\/runs\/[a-z0-9-]+$/i;
export const lmcacheWorkload='InferenceX-AgentX';
export const lmcachePresets={
  H200:{model:'MiniMax M3.1 Flash',tp:4,concurrency:40},
  B300:{model:'Kimi K3.1 Pro',dcp:8,concurrency:64},
};
export const hasBenchmarkResult = (result,head,base) => Boolean(sha.test(head) && sha.test(base) &&
  result?.head===head && result.base===base && run.test(result.baselineRun) && run.test(result.candidateRun) &&
  result.baselineRun!==result.candidateRun && result.workload===lmcacheWorkload && result.launchScript===true);

const maintainer = item => ['OWNER','MEMBER','COLLABORATOR'].includes(item.author_association);
const performancePolicyVersion=2;
export const needsLMCachePerformanceRecheck = policy => policy?.benchmark===true &&
  policy.performancePolicyVersion!==performancePolicyVersion;

export function lmcachePolicy(head,base,assessment,discussion,benchmark,runner='unconfigured') {
  const confirmations=discussion.filter(maintainer).flatMap(item=>String(item.body || '').split('\n'));
  const designNeeded=assessment?.corePublicInterface!==false;
  const l1ApiChanged=assessment?.l1ApiChanged===true;
  const claimsPerformanceImprovement=assessment?.claimsPerformanceImprovement===true;
  const benchmarkRequested=l1ApiChanged && claimsPerformanceImprovement;
  const designConfirmed=confirmations.includes('Reviewer-Design-Approved: '+head);
  const verifiedBenchmark=benchmarkRequested && (hasBenchmarkResult(benchmark,head,base) || confirmations.some(line=>{
    const match=line.match(/^Reviewer-Tmbench-Verified: (\S+) (\S+) (\S+) (\S+)$/);
    return match && hasBenchmarkResult({
      head:match[1],base:match[2],baselineRun:match[3],candidateRun:match[4],workload:lmcacheWorkload,launchScript:true,
    },head,base);
  }));
  const unavailable=benchmark?.head===head && benchmark.base===base && benchmark.status==='unavailable';
  const benchmarkSkipped=benchmarkRequested && !verifiedBenchmark &&
    (runner!=='configured'?runner:unavailable?'unavailable':null);
  return {head,base,corePublicInterface:assessment?.corePublicInterface,l1ApiChanged,claimsPerformanceImprovement,
    performancePolicyVersion,benchmarkRequested,benchmarkRunner:runner,
    design:designNeeded && !designConfirmed,benchmark:benchmarkRequested && !verifiedBenchmark && !benchmarkSkipped,
    benchmarkSkipped:benchmarkSkipped || null};
}
