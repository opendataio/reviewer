const qualifiers={repo:'仓库',author:'作者',reviewer:'审查者',assignee:'负责人',base:'目标分支',label:'标签',
  is:'PR 状态',status:'Reviewer 状态',ci:'CI',merge:'合并状态',source:'来源',recommendation:'建议',result:'审查结果'};
const commonlyUsed={is:['open','closed','merged','draft','approved','conflict','mergeable','running','quota-free','auto-merge-suggested','auto-merge-enabled'],
  ci:['passed','failed','pending','none','unknown'],merge:['clear','conflicting','unknown'],
  source:['github','slack','manual','assigned']};
const normalize=value=>String(value ?? '').toLowerCase();
const logins=new Set(['author','reviewer','assignee']);
const tokens=query=>query.matchAll(/(?:[^\s"]|"(?:[^"\\]|\\.)*"|".*$)+/g);
const unquote=value=>value.replace(/^"|"$/g,'').replace(/\\(["\\])/g,'$1');

export function compilePRFilter(query,viewer) {
  const terms=[...tokens(query)].map(([token])=>{
    const negate=token.startsWith('-') && token.length>1;
    const word=negate?token.slice(1):token;
    const split=word.indexOf(':');
    const key=normalize(word.slice(0,split));
    const qualified=split>0 && Object.hasOwn(qualifiers,key);
    const value=normalize(unquote(qualified?word.slice(split+1):word));
    return {key:qualified?key:'',value:logins.has(key) && value!=='@me'?value.replace(/^@/,''):value,negate};
  }).filter(term=>term.value);
  return row=>terms.every(({key,value,negate})=>{
    const target=logins.has(key) && value==='@me'?normalize(viewer):value;
    const found=key?(row[key] || []).includes(target):
      /^#\d+$/.test(value)?row.number===Number(value.slice(1)):row.text.includes(value);
    return negate?!found:found;
  });
}

export function suggestPRFilters(query,caret,rows) {
  const token=[...tokens(query)].find(match=>match.index<=caret && match.index+match[0].length>=caret);
  const start=token?.index ?? caret;
  const end=token?start+token[0].length:caret;
  const prefix=query.slice(start,caret);
  const sign=prefix.startsWith('-')?'-':'';
  const word=prefix.slice(sign.length);
  const colon=word.indexOf(':');
  const key=normalize(word.slice(0,colon));
  let options;
  if (colon<0) {
    options=Object.entries(qualifiers).filter(([name])=>name.startsWith(normalize(word)))
      .map(([name,detail])=>({value:sign+name+':',detail,next:true}));
  } else if (Object.hasOwn(qualifiers,key)) {
    const fragment=normalize(unquote(word.slice(colon+1)));
    const available=new Set([...(logins.has(key)?['@me']:[]),...(commonlyUsed[key] || [])]);
    for (const row of rows) for (const value of row[key] || []) available.add(value);
    options=[...available].filter(value=>value.includes(logins.has(key) && value!=='@me'?fragment.replace(/^@/,''):fragment))
      .sort((a,b)=>Number(!a.startsWith(fragment))-Number(!b.startsWith(fragment)))
      .map(value=>({value:sign+key+':'+(/[\s"\\]/.test(value)?JSON.stringify(value):value),detail:qualifiers[key]}));
  } else options=[];
  return {start,end,options:options.slice(0,14)};
}

export function indexPR(pr,options={}) {
  const fields={...pr,...options};
  const {number,repo,author,headRef,baseRef,labels,reviewers,assignees,phase,draft,approved,merged,paused,result,recommendation}=fields;
  const githubState=normalize(fields.state || fields.githubState || (phase==='closed' || phase==='merged'?phase:''));
  const disposition=merged===true?'merged':githubState;
  const is=[disposition,draft===true?'draft':draft===false?'ready-for-review':'',approved?'approved':'',paused?'paused':'',
    fields.conflict?'conflict':'',fields.ready?'mergeable':'',fields.quotaFree?'quota-free':'',
    fields.autoMerge==='suggested'?'auto-merge-suggested':'',fields.autoMerge==='enabled'?'auto-merge-enabled':'',
    fields.running?'running':'',phase==='queued'?'queued':''].filter(Boolean);
  const record={repo,author,base:baseRef,label:labels,reviewer:reviewers?.map(item=>item.login),assignee:assignees,is,status:phase,
    ci:fields.ci,merge:fields.merge,source:fields.source,recommendation,result};
  return {number,text:normalize([repo+'#'+number,fields.title,fields.url,author,headRef,...(fields.extra || [])].filter(Boolean).join(' ')),
    ...Object.fromEntries(Object.entries(record).map(([key,value])=>[key,(Array.isArray(value)?value:[value]).filter(Boolean).map(normalize)]))};
}
