const qualifiers=new Set(['repo','author','reviewer','assignee','base','label','is','status','ci','merge','source','recommendation','result']);
const normalize=value=>String(value ?? '').toLowerCase();
const logins=new Set(['author','reviewer','assignee']);

export function compilePRFilter(query,viewer) {
  const terms=(query.match(/(?:[^\s"]|"(?:[^"\\]|\\.)*"|".*$)+/g) || []).map(token=>{
    const negate=token.startsWith('-') && token.length>1;
    const word=negate?token.slice(1):token;
    const split=word.indexOf(':');
    const key=normalize(word.slice(0,split));
    const qualified=split>0 && qualifiers.has(key);
    const value=normalize((qualified?word.slice(split+1):word).replace(/^"|"$/g,'').replace(/\\(["\\])/g,'$1'));
    return {key:qualified?key:'',value:logins.has(key) && value!=='@me'?value.replace(/^@/,''):value,negate};
  }).filter(term=>term.value);
  return row=>terms.every(({key,value,negate})=>{
    const target=logins.has(key) && value==='@me'?normalize(viewer):value;
    const found=key?(row[key] || []).includes(target):
      /^#\d+$/.test(value)?row.number===Number(value.slice(1)):row.text.includes(value);
    return negate?!found:found;
  });
}

export function indexPR(pr,options={}) {
  const fields={...pr,...options};
  const {number,repo,author,headRef,baseRef,labels,reviewers,assignees,phase,draft,approved,merged,paused,result,recommendation}=fields;
  const githubState=normalize(fields.state || fields.githubState || (phase==='closed' || phase==='merged'?phase:''));
  const disposition=merged===true?'merged':githubState;
  const is=[disposition,draft===true?'draft':draft===false?'ready-for-review':'',approved?'approved':'',paused?'paused':'',
    fields.conflict?'conflict':'',fields.ready?'mergeable':'',fields.quotaFree?'quota-free':'',
    fields.running?'running':'',phase==='queued'?'queued':''].filter(Boolean);
  const record={repo,author,base:baseRef,label:labels,reviewer:reviewers?.map(item=>item.login),assignee:assignees,is,status:phase,
    ci:fields.ci,merge:fields.merge,source:fields.source,recommendation,result};
  return {number,text:normalize([repo+'#'+number,fields.title,fields.url,author,headRef,...(fields.extra || [])].filter(Boolean).join(' ')),
    ...Object.fromEntries(Object.entries(record).map(([key,value])=>[key,(Array.isArray(value)?value:[value]).filter(Boolean).map(normalize)]))};
}
