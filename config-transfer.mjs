import { randomBytes } from 'node:crypto';
import { cleanVipNames, githubId } from './identity.mjs';
import { codexModels } from './model-options.mjs';
import { checkedProject, validRepo } from './projects.mjs';
import { rawRepositoryPolicy } from './repository-policy.mjs';
import { get, list, put, record, settings, transaction } from './store.mjs';

const format='reviewer-settings';
export const configTransferLimit=256000;
const limits={days:365,dailyLimit:100,autoReviewMaxLines:100000,reviewConcurrency:20,authorAutoPushLimit:Number.MAX_SAFE_INTEGER};
const paths=['documentationPattern','packagingPattern','focusedPathPattern','reviewSizeExcludePattern'];
const fullKeys=['label','workflow','jobs','basePattern','sourcePattern'];
const skipKeys=['label','overrideLabels','smokePattern','smokeBlockPattern'];
const keys=(obj,names)=>Object.fromEntries(names.filter(key=>Object.hasOwn(obj,key)).map(key=>[key,obj[key]]));
const object=value=>value && typeof value==='object' && !Array.isArray(value);
const invalid=()=>{throw Error('配置文件的内容或格式无效');};
const string=(value,max)=>typeof value==='string' && value.trim() && value.length<=max;
const validPattern=(value,flags='')=>{
  if (!string(value,500) || typeof flags!=='string' || !/^[imsu]*$/.test(flags)) return false;
  try { new RegExp(value,flags); return true; } catch { return false; }
};

function portablePolicy(raw) {
  return {
    ...keys(raw,[...paths,'labels']),
    ...(object(raw.full)?{full:keys(raw.full,fullKeys)}:{}),
    ...(object(raw.skip)?{skip:keys(raw.skip,skipKeys)}:{}),
  };
}

function checkedPolicy(raw) {
  if (!object(raw)) invalid();
  const policy=portablePolicy(raw);
  for (const key of paths) if (Object.hasOwn(policy,key) && !validPattern(policy[key])) invalid();
  if (Object.hasOwn(policy,'labels') && (!Array.isArray(policy.labels) || policy.labels.length>50 ||
      policy.labels.some(entry=>!Array.isArray(entry) || ![3,4].includes(entry.length) ||
        !string(entry[0],100) || !validPattern(entry[1],entry[3]) || !string(entry[2],300)))) invalid();
  for (const [name,patterns,listKey] of [
    ['full',['basePattern','sourcePattern'],'jobs'],['skip',['smokePattern','smokeBlockPattern'],'overrideLabels'],
  ]) {
    if (!Object.hasOwn(raw,name)) continue;
    const value=policy[name];
    if (!value || !string(value.label,100)) invalid();
    for (const key of patterns) if (Object.hasOwn(value,key) && !validPattern(value[key])) invalid();
    if (Object.hasOwn(value,listKey) && (!Array.isArray(value[listKey]) || value[listKey].length>50 ||
        value[listKey].some(entry=>!string(entry,160)))) invalid();
    if (name==='full' && Object.hasOwn(value,'workflow') && !string(value.workflow,160)) invalid();
  }
  return policy;
}

export function exportConfiguration() {
  const config=settings();
  const repos=config.repos.filter(repo=>validRepo.test(repo));
  const projects=repos.map(repo=>{
    const item=config.projects[repo.toLowerCase()];
    return {repo,days:item?.days ?? null,review:item?.review!==false,author:item?.author!==false,
      policy:portablePolicy(rawRepositoryPolicy(repo))};
  });
  return {format,version:1,settings:keys(config,[...Object.keys(limits),'ignore','allowedActors','restrictActors','codexModel','reasoningEffort']),
    projects,rules:list('profile').map(rule=>keys(rule,['category','text'])).reverse()};
}

function checkedConfiguration(file) {
  if (!object(file) || file.format!==format || file.version!==1) throw Error('不支持这个配置文件版本');
  const {settings:input,projects,rules}=file;
  if (!object(input) || !Array.isArray(projects) || projects.length>40 || !Array.isArray(rules) || rules.length>400) invalid();
  const changes=keys(input,Object.keys(limits));
  for (const [key,max] of Object.entries(limits)) {
    if (!Object.hasOwn(changes,key)) continue;
    if (!Number.isSafeInteger(changes[key]) || changes[key]<1 || changes[key]>max) invalid();
  }
  if (Object.hasOwn(input,'ignore')) {
    if (!Array.isArray(input.ignore) || input.ignore.length>40 ||
        input.ignore.some(login=>typeof login!=='string' || !githubId.test(login))) invalid();
    changes.ignore=input.ignore;
  }
  if (Object.hasOwn(input,'allowedActors') || Object.hasOwn(input,'restrictActors')) {
    if (typeof input.restrictActors!=='boolean') invalid();
    changes.allowedActors=cleanVipNames(input.allowedActors);
    changes.restrictActors=input.restrictActors;
  }
  if (Object.hasOwn(input,'codexModel') || Object.hasOwn(input,'reasoningEffort')) {
    if (!string(input.codexModel,120) || !string(input.reasoningEffort,30)) invalid();
    Object.assign(changes,keys(input,['codexModel','reasoningEffort']));
  }
  const normalized=projects.map(item=>{
    if (!object(item) || typeof item.repo!=='string') invalid();
    return {...checkedProject(item),policy:checkedPolicy(item.policy)};
  });
  if (new Set(normalized.map(item=>item.repo.toLowerCase())).size!==normalized.length) invalid();
  const profile=rules.map(rule=>{
    if (!object(rule) || !string(rule.category,30) || !string(rule.text,500)) invalid();
    return {category:rule.category.trim(),text:rule.text.trim()};
  });
  if (!Object.keys(changes).length && !normalized.length && !profile.length) throw Error('请至少选择一项配置');
  return {settings:changes,projects:normalized,rules:profile};
}

export function importConfiguration(file, apply=false) {
  const preset=checkedConfiguration(file);
  const model=codexModels.find(item=>item.id===preset.settings.codexModel);
  const modelAvailable=preset.settings.codexModel===undefined ? undefined : Boolean(model?.efforts.includes(preset.settings.reasoningEffort));
  if (!apply) return {...preset,modelAvailable};
  return transaction(()=>{
    const current=settings();
    const repos=new Map(current.repos.map(repo=>[repo.toLowerCase(),repo]));
    for (const {repo} of preset.projects) repos.set(repo.toLowerCase(),repo);
    if (repos.size>40) throw Error('导入后仓库数量不能超过 40 个');
    const {codexModel,reasoningEffort,...changes}=preset.settings;
    if (modelAvailable) {
      Object.assign(changes,{codexModel,reasoningEffort});
      if (codexModel!==current.codexModel || reasoningEffort!==current.reasoningEffort)
        changes.reviewEpoch=randomBytes(8).toString('hex');
    }
    const projects={...current.projects};
    for (const {policy,...project} of preset.projects) {
      const key=project.repo.toLowerCase();
      projects[key]=project;
      if (Object.keys(policy).length) put('repositoryPolicy',key,{...get('repositoryPolicy',key),...policy});
    }
    put('config','settings',{...current,...changes,repos:[...repos.values()],projects});
    const ruleKey=({category,text})=>JSON.stringify([category,text]);
    const existing=new Set(list('profile').map(ruleKey));
    for (const rule of preset.rules) {
      if (existing.has(ruleKey(rule))) continue;
      record('profile',{...rule,source:'导入配置'});
      existing.add(ruleKey(rule));
    }
    return {ok:true,modelAvailable};
  });
}
