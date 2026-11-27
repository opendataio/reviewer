import { settings } from './store.mjs';
export const validRepo = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const settingsKey=repo=>repo.toLowerCase();
export function project(repo) {
  return settings().projects[settingsKey(repo)] || {};
}
export function projectAllowed(repo, workflow) {
  const config=settings();
  const selected=config.repos.some(item=>item==='*' || settingsKey(item)===settingsKey(repo));
  return selected && project(repo)[workflow]!==false;
}
export function projectRepos(workflow) {
  return settings().repos.filter(repo=>repo==='*' || projectAllowed(repo,workflow));
}
export function projectDays(repo) {
  return (repo && project(repo).days) || settings().days;
}
export function discoveryDays(workflow) {
  return Math.max(settings().days,...projectRepos(workflow).filter(x=>x!=='*').map(projectDays));
}
export function checkedProject(input) {
  const repo=String(input.repo || '').trim();
  if (!validRepo.test(repo)) throw Error('请输入有效的 owner/repo');
  const days=input.days===null || input.days==='' || input.days===undefined ? null : Number(input.days);
  if (days!==null && (!Number.isInteger(days)||days<1||days>365)) throw Error('关注范围为 1 到 365 天');
  if (typeof input.review!=='boolean' || typeof input.author!=='boolean') throw Error('项目开关无效');
  return {repo,days,review:input.review,author:input.author};
}
