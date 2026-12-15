import {uiCopy} from './i18n.js';
const qualifiers={repo:uiCopy("ui.repository"),author:uiCopy("ui.author"),reviewer:uiCopy("ui.reviewer"),assignee:uiCopy("ui.assignee"),base:uiCopy("ui.base-branch"),label:uiCopy("ui.label-5"),
  is:uiCopy("ui.pr-state"),status:uiCopy("ui.reviewer-status"),ci:'CI',merge:uiCopy("ui.merge-status"),source:uiCopy("ui.source"),recommendation:uiCopy("ui.recommendation"),result:uiCopy("ui.review-outcome")};
const commonlyUsed={is:['open','closed','merged','draft','approved','conflict','mergeable','running','quota-free','auto-merge-suggested','auto-merge-enabled','ready-for-review','paused','queued'],
  ci:['passed','failed','pending','none','unknown'],merge:['clear','conflicting','unknown'],
  source:['github','slack','manual','assigned']};
const normalize=value=>String(value ?? '').toLowerCase();
const logins=new Set(['author','reviewer','assignee']);
const tokens=query=>query.matchAll(/(?:[^\s"]|"(?:[^"\\]|\\.)*"|".*$)+/g);
const unquote=value=>{
  if (!value.startsWith('"')) return value;
  const quoted=/^"((?:[^"\\]|\\.)*)"$/.exec(value);
  const content=quoted ? quoted[1] : value.replace(/^"/,'');
  return content.replace(/\\(["\\])/g,'$1');
};

export function compilePRFilter(query,viewer) {
  const terms=[...tokens(query)].map(([token])=>{
    const negate=token.startsWith('-') && token.length>1;
    const word=negate?token.slice(1):token;
    const split=word.indexOf(':');
    const key=normalize(word.slice(0,split));
    const qualified=split>0 && Object.hasOwn(qualifiers,key);
    const value=normalize(unquote(qualified?word.slice(split+1):word));
    const reference=qualified?null:/^(?:([a-z0-9-]+\/[a-z0-9_.-]+))?#(\d+)$/.exec(value);
    return {key:qualified?key:'',value:logins.has(key) && value!=='@me'?value.replace(/^@/,''):value,negate,reference};
  }).filter(term=>term.value);
  return row=>terms.every(({key,value,negate,reference})=>{
    const target=logins.has(key) && value==='@me'?normalize(viewer):value;
    let found;
    if (key) {
      found=(row[key] || []).includes(target);
    } else if (reference) {
      const [,repo,number]=reference;
      const rowNumber=String(row.number).replace(/^0+(?=\d)/,'');
      const queryNumber=number.replace(/^0+(?=\d)/,'');
      found=rowNumber===queryNumber && (!repo || (row.repo || []).includes(repo));
    } else {
      found=row.text.includes(value);
    }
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
    const loginFragment=logins.has(key)?fragment.replace(/^@/,''):fragment;
    const fragmentFor=value=>value==='@me'?fragment:loginFragment;
    options=[...available].filter(value=>value.includes(fragmentFor(value)))
      .sort((a,b)=>Number(b===fragmentFor(b))-Number(a===fragmentFor(a)) ||
        Number(!a.startsWith(fragmentFor(a)))-Number(!b.startsWith(fragmentFor(b))))
      .map(value=>{
        const quoted=/[\s"\\]/.test(value)?'"'+value.replace(/["\\]/g,'\\$&')+'"':value;
        return {value:sign+key+':'+quoted,detail:qualifiers[key]};
      });
  } else options=[];
  return {start,end,options:options.slice(0,14)};
}

export function indexPR(pr,options={}) {
  const fields={...pr,...options};
  const {number,repo,author,headRef,baseRef,labels,reviewers,assignees,phase,draft,approved,merged,paused,result,recommendation}=fields;
  const githubState=normalize(fields.state || fields.githubState || (phase==='closed' || phase==='merged'?phase:''));
  const disposition=merged===true || phase==='merged'?'merged':githubState;
  const is=[disposition,draft===true?'draft':draft===false?'ready-for-review':'',approved?'approved':'',paused?'paused':'',
    fields.conflict?'conflict':'',fields.ready?'mergeable':'',fields.quotaFree?'quota-free':'',
    fields.autoMerge==='suggested'?'auto-merge-suggested':'',fields.autoMerge==='enabled'?'auto-merge-enabled':'',
    fields.running?'running':'',phase==='queued'?'queued':''].filter(Boolean);
  const assignee=Array.isArray(assignees)
    ? assignees.map(item=>typeof item==='string'?item:item?.login)
    : assignees;
  const record={repo,author,base:baseRef,label:labels,reviewer:reviewers?.map(item=>item?.login),assignee,is,status:phase,
    ci:fields.ci,merge:fields.merge,source:fields.source,recommendation,result};
  return {number,text:normalize([repo+'#'+number,fields.title,fields.url,author,headRef,...(fields.extra || [])].filter(Boolean).join(' ')),
    ...Object.fromEntries(Object.entries(record).map(([key,value])=>[key,(Array.isArray(value)?value:[value]).filter(Boolean).map(normalize)]))};
}
