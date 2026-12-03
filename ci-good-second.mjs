import {gh} from './github.mjs';
import {get,put,time} from './store.mjs';
import {repositoryPolicy} from './repository-policy.mjs';

const issueURL=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d*)$/;
export function goodSecondParent(repo) {
  const configured=repositoryPolicy(repo)?.ciTriage?.goodSecondIssue;
  const value=configured ?? (repo.toLowerCase()==='lmcache/lmcache'?'https://github.com/LMCache/LMCache/issues/5751':'');
  const match=typeof value==='string' && value.match(issueURL);
  return match?{url:value,repo:match[1],number:Number(match[2])}:null;
}
export function saveGoodSecondParent({repo,url}) {
  if(typeof repo!=='string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) || typeof url!=='string' || url && !issueURL.test(url)) throw Error('请输入有效的 GitHub 父 Issue 地址');
  const key=repo.toLowerCase(),old=get('repositoryPolicy',key) || {};
  put('repositoryPolicy',key,{...old,ciTriage:{...repositoryPolicy(repo)?.ciTriage,goodSecondIssue:url}});
}
export async function createGoodSecondIssue(group,{summary,lines},api=gh) {
  if(!group.canIssue || group.rows.some(row=>row.private)) throw Error('不能将私有 CI 记录发布为公开 Issue');
  const parent=goodSecondParent(group.repo);
  if(!parent) throw Error('请先配置 Good second issue 父任务');
  const key=group.id+':good-second';
  let receipt=get('ciTriageReceipt',key);
  if(receipt?.linked) return receipt;
  if(receipt?.pending && !receipt.url) throw Error('上次创建结果未确认，请先核对 GitHub，避免重复创建 Issue');
  const target=await api(`repos/${parent.repo}/issues/${parent.number}`);
  if(target.pull_request || target.state!=='open') throw Error('父 Issue 不存在或已关闭');
  if(!receipt?.url) {
    put('ciTriageReceipt',key,{pending:true,parent:parent.url,at:time()});
    let issue;
    try {
      issue=await api(`repos/${group.repo}/issues`,{title:('[good-second-issue] '+summary).slice(0,200),body:[
        '## Problem',...lines,'','## Expected outcome',
        'Investigate the linked CI failure, implement a focused fix, and add or update regression coverage. Verify against the affected revision and target branch.',
        '','## Contributor workflow',`Follow the instructions in ${parent.url}. Link the fixing PR to this issue and the parent issue.`,
        '',`Refs ${parent.url}`,`<!-- reviewer-ci-good-second:${group.id} -->`,
      ].join('\n')});
    } catch(error) {
      if(/^GitHub (?:400|401|403|404|422)$|GitHub 暂时限制请求频率|GitHub REST 配额/.test(error.message)) put('ciTriageReceipt',key,{pending:false,parent:parent.url,error:error.message,at:time()});
      throw error;
    }
    if(!Number.isSafeInteger(issue?.id) || !Number.isSafeInteger(issue?.number) || issue.html_url!==`https://github.com/${group.repo}/issues/${issue.number}`) throw Error('Issue 创建结果未确认，请核对 GitHub');
    receipt={url:issue.html_url,issueId:issue.id,number:issue.number,parent:parent.url,linked:false,pending:false,at:time()};
    put('ciTriageReceipt',key,receipt);
  }
  // Persist creation before linking. A failed attachment retries the same issue,
  // including after a response is lost, rather than creating another issue.
  try {
    let actual=await api(`repos/${group.repo}/issues/${receipt.number}/parent`).catch(error=>{if(error.message!=='GitHub 404') throw error;return null;});
    if(actual && actual.html_url!==receipt.parent) throw Error('此 Issue 已关联到另一个父任务，请手工核对');
    if(!actual) {
      const saved=receipt.parent.match(issueURL);
      await api(`repos/${saved[1]}/issues/${saved[2]}/sub_issues`,{sub_issue_id:receipt.issueId});
      actual=await api(`repos/${group.repo}/issues/${receipt.number}/parent`);
    }
    if(actual?.html_url!==receipt.parent) throw Error('子 Issue 关联结果尚未确认');
    receipt={...receipt,linked:true,error:null};put('ciTriageReceipt',key,receipt);
    return receipt;
  } catch(error) {put('ciTriageReceipt',key,{...receipt,error:error.message});throw error;}
}
