import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

const designDirectory='docs/design';
const renderFiles=['public/app.js','public/index.html','cloud-runtime.mjs','server.mjs'];
const messageFiles=['public/locale-en.js','public/locale-zh.js'];
const designSources={
  'configuration.md':['local-config.mjs','config.example.json'],
  'deployment-profiles.md':['deployment-profile.mjs','start.mjs','server.mjs'],
  'internationalization.md':['public/i18n.js',...renderFiles,...messageFiles],
  'retention.md':['retention-policy.mjs','mongo-retention.mjs'],
  'periodic-jobs.md':['periodic-job-policy.mjs','periodic-jobs.mjs'],
  'pr-workflow-policy.md':['pr-policies.json','review-policy.mjs','author-policy.mjs'],
  'traffic-monitoring.md':['traffic-monitor.mjs','public/traffic-chart.js'],
  'self-evolution.md':['evolution.mjs','evolution-audit.mjs','test/browser.mjs'],
};
export const designTestFiles=['test/config-transfer.test.mjs','test/retention.test.mjs','test/periodic-jobs.test.mjs',
  'test/follow-through.test.mjs','test/pr-details.test.mjs','test/cloud-admin.test.mjs','test/deployment-profile.test.mjs'];

const invariantExamples=new Set([
  'owner/repo#123','owner/repo','https://github.com/owner/repo/issues/123',
  'https://example.atlassian.net','PROJECT','xapp-…','xoxb-…',
]);

const listLiteral=(sources,path,body,pattern,group=2,ignored=new Set())=>{
  for (const match of body.matchAll(pattern)) {
    const value=match[group]?.trim();
    if (!value || ignored.has(value) || !/\p{L}/u.test(value) || /[{}$]|^[+'"]/.test(value)) continue;
    const line=body.slice(0,match.index).split('\n').length;
    sources.push({path,line,text:value.slice(0,160)});
  }
};
export function hardcodedCopy(path,body) {
  const findings=[];
  listLiteral(findings,path,body,/\b(?:action|hero|toast)\(\s*(['"])([^'"\\\n]{2,160})\1(?=\s*[,)])/g);
  listLiteral(findings,path,body,/\.(?:textContent|innerText)\s*=\s*(['"])([^'"\\\n]{2,160})\1/g);
  listLiteral(findings,path,body,/<(?:button|label|h1|h2|h3|p|option)\b[^>\n]*>([^<{\n]{2,160})<\//gi,1);
  listLiteral(findings,path,body,/\baria-label="([^"{$\n]{2,160})"/g,1);
  listLiteral(findings,path,body,/\bplaceholder="([^"{$\n]{2,160})"/g,1,invariantExamples);
  listLiteral(findings,path,body,/<button\b[^>\n]*><span\b[^>]*>[^<]*<\/span>\s*([^<{\n]{2,160})(?=<)/gi,1);
  if (path==='server.mjs')
    listLiteral(findings,path,body,/\bthrow Error\(\s*(['"])([^'"\\\n]*\p{Script=Han}[^'"\\\n]*)\1/gu);
  for (const block of body.matchAll(/^const (?:navNames|phases)\s*=\s*\{[\s\S]*?};/gm)) {
    const offset=body.slice(0,block.index).split('\n').length-1;
    const literals=[];
    listLiteral(literals,path,block[0],/\b\w+:\s*(['"])([^'"\\\n]+)\1/g);
    for (const row of literals) findings.push({...row,line:row.line+offset});
  }
  return [...new Map(findings.map(row=>[row.line+':'+row.text,row])).values()];
}

function localeMessages(body) {
  const start=body.indexOf('export const messages = {');
  const end=body.indexOf('\n};',start);
  if (start<0 || end<0) throw Error('evolutionInvalidReport');
  const contents=body.slice(start+'export const messages = '.length,end)+'\n}';
  return JSON.parse(contents.replace(/,(\s*})$/,'$1'));
}

export async function designEvidence(directory) {
  const files=(await readdir(join(directory,designDirectory))).filter(name=>name.endsWith('.md') && name!=='README.md').sort();
  const read=path=>readFile(join(directory,path),'utf8');
  const designs=await Promise.all(files.slice(0,24).map(async file=>{
    const path=designDirectory+'/'+file;
    const doc=(await read(path)).slice(0,4800);
    const sources=await Promise.all((designSources[file] || []).map(async file=>({path:file,excerpt:(await read(file)).slice(0,900)})));
    return {path,doc,sources};
  }));
  const copy=(await Promise.all(renderFiles.map(async path=>hardcodedCopy(path,await read(path))))).flat();
  const [en,zh]=await Promise.all(messageFiles.map(async path=>localeMessages(await read(path))));
  const differingKeys=[...new Set([...Object.keys(en),...Object.keys(zh)])].filter(key=>!Object.hasOwn(en,key) || !Object.hasOwn(zh,key));
  return {designs,unmappedDocuments:files.filter(file=>!designSources[file]),documentCount:files.length,
    copyCount:copy.length,copy:copy.slice(0,28),localeKeyDifferences:differingKeys.slice(0,20),localeKeyDifferenceCount:differingKeys.length};
}

export function workspaceAudit(stdout) {
  const line=stdout.split('\n').find(line=>line.startsWith('Reviewer workspace audit: '));
  if (!line) throw Error('evolutionInvalidReport');
  const rows=JSON.parse(line.slice('Reviewer workspace audit: '.length));
  if (!Array.isArray(rows) || !rows.length || rows.length>120 || rows.some(row=>
      typeof row?.page!=='string' || !/^[a-z][\w-]+$/i.test(row.page) || row.active!==row.page ||
      !['en','zh'].includes(row.locale) || !['desktop','mobile'].includes(row.viewport) ||
      typeof row.title!=='string' || !Array.isArray(row.labels) ||
      ![row.controls,row.unnamed,row.horizontalOverflow,row.runtimeErrors].every(Number.isFinite))) throw Error('evolutionInvalidReport');
  for (const page of Map.groupBy(rows,row=>row.page).values())
    if (page.length!==4 || new Set(page.map(row=>row.locale+':'+row.viewport)).size!==4) throw Error('evolutionInvalidReport');
  return rows;
}

export async function localizedActionMigration(directory,before,after) {
  if (before===after || hardcodedCopy('public/app.js',after).length>=hardcodedCopy('public/app.js',before).length) return false;
  const [en,zh]=await Promise.all(messageFiles.map(async path=>localeMessages(await readFile(join(directory,path),'utf8'))));
  const canonicalize=body=>body.replace(/\b(action|hero|toast)\(\s*(?:(['"])([^'"\\\n]+)\2|uiCopy\((['"])([^'"\\\n]+)\4\))(?=\s*[,)])/g,
    (original,call,quote,literal,keyQuote,key)=>{
      if (key && Object.hasOwn(en,key) && Object.hasOwn(zh,key))
        return call+'('+JSON.stringify(en[key]);
      if (!literal) return original;
      const equivalents=[...new Set(Object.keys(zh).filter(key=>zh[key]===literal).map(key=>en[key]).filter(Boolean))];
      return call+'('+JSON.stringify(equivalents.length===1?equivalents[0]:literal);
    });
  return canonicalize(before)===canonicalize(after);
}

const auditKey=/^(?:i18n|page:[a-z][\w-]{0,40}|design:[a-z][\w-]{0,60}\.md)$/i;
const auditMarker=key=>'<!-- reviewer-audit:'+key+' -->';
const validIssue=issue=>!issue?.pull_request && Number.isSafeInteger(issue?.number) && issue.number>0;

export async function publishAuditFindings({checks,previous=[],runId,base,repository,request}) {
  const candidates=checks.filter(check=>check.outcome==='finding' && auditKey.test(check.auditKey || ''));
  if (!candidates.length) return {checks,issues:[],failed:false};
  const known=new Map(previous.flatMap(report=>(report.checks || []).flatMap(check=>
    check.issue && auditKey.test(check.auditKey || '') && validIssue(check.issue) ? [[check.auditKey,check.issue]] : [])));
  let findFailed=false;
  if (candidates.some(check=>!known.has(check.auditKey))) {
    try {
      const recent=await request(`repos/${repository}/issues?state=all&per_page=100`);
      for (const issue of recent.filter(validIssue)) {
        const key=issue.body?.match(/<!-- reviewer-audit:([^ ]+) -->/)?.[1];
        if (key && auditKey.test(key)) known.set(key,{number:issue.number,title:issue.title,state:issue.state});
      }
    } catch {findFailed=true;}
  }
  const root='https://github.com/'+repository;
  let attempts=0,failed=findFailed;
  for (const check of candidates) {
    const key=check.auditKey;
    if (known.has(key) || findFailed || attempts>=8) continue;
    attempts++;
    try {
      const files=key==='i18n'?['evolution-audit.mjs','docs/design/internationalization.md']:
        key.startsWith('design:')?['evolution-audit.mjs','docs/design/'+key.slice(7)]:['test/browser.mjs','public/app.js'];
      const links=files.map(file=>'- ['+file+']('+root+'/blob/'+base+'/'+file+')');
      const title='Reviewer audit: '+key;
      const issue=await request(`repos/${repository}/issues`,{title,body:[
        auditMarker(key),'','Reviewer self-evolution detected a reproducible audit finding.','',
        'Audit key: `'+key+'`  ','Run: `'+runId+'`  ','Source revision: [`'+base.slice(0,12)+'`]('+root+'/commit/'+base+')',
        '','## Measured evidence','',check.auditEvidence,'','## Source','',...links,'',
      ].join('\n')});
      if (!validIssue(issue)) throw Error('evolutionIssueTrackingUnavailable');
      known.set(key,{number:issue.number,title,state:issue.state});
    } catch {failed=true;}
  }
  const issues=new Map();
  const linked=checks.map(check=>{
    const issue=known.get(check.auditKey);
    if (!issue || check.outcome!=='finding') return check;
    if (issue.state!=='closed') issues.set(issue.number,{number:issue.number,title:issue.title});
    return {...check,issue,sources:[...check.sources,'issue:'+issue.number]};
  });
  return {checks:linked,issues:[...issues.values()],failed};
}
