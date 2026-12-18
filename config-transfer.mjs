import {qualityFlags} from './review-quality.mjs';
import {doubaoEfforts} from './doubao-review.mjs';
import {modelIdPattern,cliEfforts} from './provider-models.mjs';
import {reviewProviderIds} from './model.mjs';
import {validPolicy,policyFor,validCollectionPolicy} from './retention-policy.mjs';
import { randomBytes } from 'node:crypto';
import { cleanVipNames, githubId, normalizeSlack } from './identity.mjs';
import { codexModels } from './model-options.mjs';
import { checkedProject, validRepo } from './projects.mjs';
import { checkedPeriodicIntervals } from './periodic-job-policy.mjs';
import { rawRepositoryPolicy, checkedAuthorFollowup } from './repository-policy.mjs';
import {reviewDiffBudget,validReviewDiffBudget} from './local-config.mjs';
import { get, list, put, record, settings, transaction,storageRecords } from './store.mjs';

const format='reviewer-settings';
export const configTransferLimit=256000;
const limits={reviewRoundLimit:20,days:365,dailyLimit:100,autoReviewMaxLines:100000,reviewDiffMaxKiB:reviewDiffBudget.max,reviewConcurrency:20,authorAutoPushLimit:Number.MAX_SAFE_INTEGER,evolutionHours:168};
const booleanSettings=[...qualityFlags,'scan','learn','notify','private','authorEnabled','selfTroubleshooting'];
const enumSettings={mode:['draft','auto'],provider:reviewProviderIds,authorMode:['observe','labels','auto'],maintenance:['off','recover','repair'],evolutionMode:['off','report','publish'],reviewMode:['running','paused']};
const settingKeys=['repos',...Object.keys(limits),'ignore','allowedActors','restrictActors','codexModel','reasoningEffort','reviewModelPreferences',...booleanSettings,...Object.keys(enumSettings),'preferences'];
function bucketEntries(bucket) {let offset=0,result=[];do {const page=storageRecords({bucket,offset});result.push(...page.rows.map(({id})=>({bucket,id,value:get(bucket,id)})));if(page.next===null) break;offset=page.next;}while(result.length<10000);return result;}
const sectionIDs={config:['retention','trackingPaused','githubBackup','periodicIntervals'],reviewDayBoard:['window','slack'],identity:null,prCIPolicy:null,ciJiraConfig:null};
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
    ...keys(raw,[...paths,'labels','ciTriage','validation','authorFollowup']),
    ...(object(raw.full)?{full:keys(raw.full,fullKeys)}:{}),
    ...(object(raw.skip)?{skip:keys(raw.skip,skipKeys)}:{}),
  };
}

function checkedPolicy(raw) {
  if (!object(raw)) invalid();
  const policy=portablePolicy(raw);
  if (Object.hasOwn(policy,'authorFollowup')) checkedAuthorFollowup(policy.authorFollowup);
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
  for(const name of ['ciTriage','validation']) if(policy[name]!==undefined) {
    if(!object(policy[name]) || JSON.stringify(policy[name]).length>40000) invalid();
    for(const [key,value] of Object.entries(policy[name])) if(key.endsWith('Pattern') && !validPattern(value)) invalid();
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
  return {format,version:2,settings:keys(config,settingKeys),
    projects,rules:list('profile').map(rule=>keys(rule,['category','text'])).reverse(),
    sections:Object.entries(sectionIDs).flatMap(([bucket,ids])=>ids?ids.flatMap(id=>{const value=get(bucket,id);return value?[{bucket,id,value}]:[];}):bucketEntries(bucket)).filter(row=>row.id)};
}

function checkedConfiguration(file) {
  if (!object(file) || file.format!==format || ![1,2].includes(file.version)) throw Error('不支持这个配置文件版本');
  const {settings:input,projects,rules}=file;
  if (!object(input) || !Array.isArray(projects) || projects.length>40 || !Array.isArray(rules) || rules.length>400) invalid();
  const changes=keys(input,Object.keys(limits));
  if(file.version===2) {
    if(input.repos!==undefined) {if(!Array.isArray(input.repos) || input.repos.length>40 || input.repos.some(repo=>repo!=='*' && !validRepo.test(repo))) invalid();changes.repos=input.repos;}
    if(Object.keys(input).some(key=>!settingKeys.includes(key))) throw Error('配置含不支持的设置项，请更新 Reviewer 后导入');
    for(const key of booleanSettings) if(Object.hasOwn(input,key)) {if(typeof input[key]!=='boolean') invalid();changes[key]=input[key];}
    for(const [key,values] of Object.entries(enumSettings)) if(Object.hasOwn(input,key)) {if(!values.includes(input[key])) invalid();changes[key]=input[key];}
    if(input.reviewModelPreferences!==undefined) {
      if (!object(input.reviewModelPreferences)) invalid();
      for (const [id,entry] of Object.entries(input.reviewModelPreferences)) {
        const efforts=id==='doubao-cli'?doubaoEfforts:Object.hasOwn(cliEfforts,id)?cliEfforts[id]:null;
        if (!efforts || !object(entry) || Object.keys(entry).length!==2 ||
            typeof entry.model!=='string' || (entry.model!=='' && !modelIdPattern.test(entry.model)) ||
            typeof entry.effort!=='string' || (entry.effort!=='' && (!entry.model || !efforts.includes(entry.effort)))) invalid();
      }
      changes.reviewModelPreferences=input.reviewModelPreferences;
    }
    if(input.preferences!==undefined) {if(!object(input.preferences) || JSON.stringify(input.preferences).length>32000 || !['en','zh'].includes(input.preferences.language) || !['light','dark'].includes(input.preferences.theme)) invalid();changes.preferences=input.preferences;}
  }
  for (const [key,max] of Object.entries(limits)) {
    if (!Object.hasOwn(changes,key)) continue;
    if (!Number.isSafeInteger(changes[key]) || changes[key]<1 || changes[key]>max) invalid();
  }
  if (Object.hasOwn(changes,'reviewDiffMaxKiB') && !validReviewDiffBudget(changes.reviewDiffMaxKiB)) invalid();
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
  const sections=file.version===2?(file.sections || []):[];
  if(!Array.isArray(sections) || sections.length>2000) invalid();
  for(const section of sections) {
    if(!object(section) || !Object.hasOwn(sectionIDs,section.bucket) || typeof section.id!=='string' || !section.id || section.id.length>300 ||
      sectionIDs[section.bucket] && !sectionIDs[section.bucket].includes(section.id) || !object(section.value) || JSON.stringify(section.value).length>64000) invalid();
    const value=section.value;
    if(section.bucket==='config' && section.id==='githubBackup' && (typeof value.repo!=='string' || value.repo && !validRepo.test(value.repo))) invalid();
    if(section.bucket==='prCIPolicy' && (!/^[\w.-]+\/[\w.-]+#\d+$/.test(section.id) || !Array.isArray(value.checks) || value.checks.length>200 || value.checks.some(check=>!string(check,200)) ||
        (value.scope!==undefined && !['all','required'].includes(value.scope)) ||
        (value.ignored!==undefined && (!Array.isArray(value.ignored) || value.ignored.length>200 ||
          value.ignored.some(id=>typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id)))))) invalid();
    if(section.bucket==='identity' && (!Array.isArray(value.github) || !value.github.length || value.github.some(id=>typeof id!=='string' || !githubId.test(id)) || !Array.isArray(value.slack) || value.slack.some(id=>!normalizeSlack(id)) || value.aliases!==undefined && (!Array.isArray(value.aliases) || value.aliases.some(alias=>!string(alias,200))) || !['manual','email','profile'].includes(value.source))) invalid();
    if(section.bucket==='ciJiraConfig' && (!validRepo.test(section.id) || !/^https:\/\/[\w-]+\.atlassian\.net$/i.test(value.url) || !/^[A-Z][A-Z0-9_]{1,30}$/.test(value.project) || !string(value.issueType,60))) invalid();
    if(section.bucket==='reviewDayBoard' && section.id==='slack' && (typeof value.enabled!=='boolean' || typeof value.workspace!=='string' || value.workspace.length>80 || typeof value.channel!=='string' || value.channel.length>100 || value.startTime!==undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.startTime) || value.endTime!==undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.endTime))) invalid();
    if(section.bucket==='reviewDayBoard' && section.id==='window') {
      try {new Intl.DateTimeFormat('en',{timeZone:value.timezone});}catch {invalid();}
      if(!string(value.id,80) || !Number.isFinite(Date.parse(value.windowStart)) || !(Date.parse(value.windowEnd)>Date.parse(value.windowStart)) || typeof value.autoReport!=='boolean') invalid();
      if(value.reportArmedAt!==undefined && value.reportArmedAt!==null &&
        (!Number.isSafeInteger(value.reportArmedAt) || value.reportArmedAt<1 || value.reportArmedAt>=Date.parse(value.windowEnd))) invalid();
      for(const key of ['wiki','destination']) if(value[key] && !/^https:\/\/[\w-]+\.atlassian\.net\/wiki\//.test(value[key])) invalid();
    }
    if(section.bucket==='config' && section.id==='trackingPaused' && typeof section.value.paused!=='boolean') invalid();
    if(section.bucket==='config' && section.id==='periodicIntervals') checkedPeriodicIntervals(value);
    if(section.bucket==='config' && section.id==='retention') {
      if(!object(section.value.policies)) invalid();
      if (value.collections!==undefined) {
        if (!object(value.collections)) invalid();
        for (const [collection,policy] of Object.entries(value.collections)) validCollectionPolicy({...policy,collection});
      }
      for(const [bucket,policy] of Object.entries(section.value.policies)) {validPolicy({bucket,...policy});if(policyFor(bucket).manualExpiry && policy.ttlDays) invalid();}
    }
  }
  if (!sections.length && !Object.keys(changes).length && !normalized.length && !profile.length) throw Error('请至少选择一项配置');
  return {settings:changes,projects:normalized,rules:profile,...(file.version===2?{sections}:{} )};
}

export function importConfiguration(file, apply=false) {
  const preset=checkedConfiguration(file);
  const model=codexModels.find(item=>item.id===preset.settings.codexModel);
  const modelAvailable=preset.settings.codexModel===undefined ? undefined : Boolean(model && (!model.efforts.length || model.efforts.includes(preset.settings.reasoningEffort)));
  if (!apply) return {...preset,modelAvailable};
  return transaction(()=>{
    const current=settings();
    const repos=new Map((preset.settings.repos || current.repos).map(repo=>[repo.toLowerCase(),repo]));
    for (const {repo} of preset.projects) repos.set(repo.toLowerCase(),repo);
    if (repos.size>40) throw Error('导入后仓库数量不能超过 40 个');
    const {codexModel,reasoningEffort,...changes}=preset.settings;
    if (modelAvailable || file.version===2 && codexModel!==undefined) {
      Object.assign(changes,{codexModel,reasoningEffort});
      if (codexModel!==current.codexModel || reasoningEffort!==current.reasoningEffort)
        changes.reviewEpoch=randomBytes(8).toString('hex');
    }
    if ((changes.provider!==undefined && changes.provider!==current.provider) ||
        (changes.reviewModelPreferences!==undefined &&
          JSON.stringify(changes.reviewModelPreferences)!==JSON.stringify(current.reviewModelPreferences || {})))
      changes.reviewEpoch=randomBytes(8).toString('hex');
    const projects={...current.projects};
    for (const {policy,...project} of preset.projects) {
      const key=project.repo.toLowerCase();
      projects[key]=project;
      if (Object.keys(policy).length) {
        const current=get('repositoryPolicy',key);
        put('repositoryPolicy',key,{...current,...policy,...(policy.authorFollowup
          ? {authorFollowup:{...current?.authorFollowup,...policy.authorFollowup}} : {})});
      }
    }
    if(changes.mode!==undefined) changes.autoSince=changes.mode==='auto'?(current.mode==='auto' && current.autoSince || new Date().toISOString()):null;
    put('config','settings',{...current,...changes,repos:[...repos.values()],projects});
    for(const section of preset.sections || []) put(section.bucket,section.id,section.value);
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
