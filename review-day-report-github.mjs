import {gh} from './github.mjs';
import {checkJobCancellation} from './job-context.mjs';

const actor='author {login __typename}';
const info=`number title state mergedAt closedAt ${actor}
  reviews(last:100){pageInfo{hasPreviousPage} nodes{state submittedAt ${actor}}}
  comments(last:100){pageInfo{hasPreviousPage} nodes{createdAt ${actor}}}
  reviewThreads(last:100){pageInfo{hasPreviousPage} nodes{
    comments(last:100){pageInfo{hasPreviousPage} nodes{createdAt ${actor}}}}}`;
const statuses=new Set(['APPROVED','CHANGES_REQUESTED']);
const login=entry=>entry?.author?.login?.toLowerCase();
const human=entry=>login(entry) && entry.author.__typename==='User' &&
  !/^(?:copilot|github-actions|gemini-code-assist)(?:$|\[bot\])|\[bot\]$/i.test(entry.author.login);

function nodes(connection) {
  if (!connection || connection.pageInfo?.hasPreviousPage) throw Error('reportGitHubLimit');
  return connection.nodes;
}

export function summarizePRs(rows,job) {
  const inWindow=at=>Boolean(at && Date.parse(at)>=Date.parse(job.start) && Date.parse(at)<Date.parse(job.end));
  const totals={merged:0,approved:0,commented:0,closed:0}, entries=[];
  for (const pr of rows) {
    const reviews=nodes(pr.reviews).filter(row=>row.submittedAt && row.state!=='PENDING');
    const comments=[...nodes(pr.comments),...nodes(pr.reviewThreads).flatMap(thread=>nodes(thread.comments))];
    const mine=row=>login(row)===job.login.toLowerCase() && inWindow(row.submittedAt || row.createdAt);
    const approved=reviews.some(row=>mine(row) && row.state==='APPROVED');
    const commented=reviews.some(mine) || comments.some(mine);
    const merged=inWindow(pr.mergedAt);
    const closed=!pr.mergedAt && inWindow(pr.closedAt);
    if (!(approved || commented || merged || closed)) continue;
    for (const [name,value] of Object.entries({merged,approved,commented,closed})) totals[name]+=Number(value);
    const people=new Map(), opinions=new Map();
    for (const row of [...reviews,...comments].filter(human)) {
      if (login(row)===login(pr)) continue;
      people.set(login(row),row.author.login);
    }
    for (const row of reviews.filter(human).sort((a,b)=>a.submittedAt.localeCompare(b.submittedAt))) {
      if (!people.has(login(row))) continue;
      if (statuses.has(row.state)) opinions.set(login(row),row.state);
      if (row.state==='DISMISSED') opinions.delete(login(row));
    }
    const approvals=[...opinions.values()].filter(state=>state==='APPROVED').length;
    const changes=[...opinions.values()].includes('CHANGES_REQUESTED');
    entries.push({number:pr.number,title:pr.title,group:merged?'merged':closed?'closed':'active',
      icon:pr.state==='MERGED'?'✌️':pr.state==='CLOSED'?'❌':changes?'⌛️':approvals?'✅'.repeat(Math.min(2,approvals)):'💬',
      people:[...people].map(([id,name])=>[id===job.login.toLowerCase()?job.displayName:name,
        opinions.get(id)==='APPROVED'?'✅':opinions.get(id)==='CHANGES_REQUESTED'?'⌛️':'💬']),
      approved,reviewed:reviews.some(mine),commented:comments.some(mine)});
  }
  return {totals,entries};
}

export async function collectReviewDayGitHub(job) {
  const [owner,name]=job.repo.split('/');
  const updated=job.start.slice(0,10);
  const rows=[];
  let cursor;
  for (let page=0;page<10;page++) {
    checkJobCancellation();
    const result=await gh('graphql',{query:`query($query:String!, $after:String){
      search(query:$query,type:ISSUE,first:50,after:$after){
        issueCount pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number}}}}`,
      variables:{query:`repo:${job.repo} is:pr updated:>=${updated}`,after:cursor}});
    const found=result.data?.search;
    if (!found || result.errors?.length) throw Error('reportGitHubUnavailable');
    if (found.issueCount>500) throw Error('reportGitHubLimit');
    rows.push(...found.nodes.map(pr=>pr.number));
    if (!found.pageInfo.hasNextPage) break;
    cursor=found.pageInfo.endCursor;
    if (!cursor || page===9) throw Error('reportGitHubLimit');
  }
  const numbers=[...new Set(rows)], records=[];
  for (let i=0;i<numbers.length;i+=5) {
    checkJobCancellation();
    const fields=numbers.slice(i,i+5).map(number=>`p${number}:pullRequest(number:${number}){${info}}`).join('\n');
    const result=await gh('graphql',{query:`query($owner:String!, $name:String!){
      repository(owner:$owner,name:$name){${fields}}}`,variables:{owner,name}});
    const batch=result.data?.repository;
    if (!batch || result.errors?.length || Object.values(batch).some(pr=>!pr)) throw Error('reportGitHubUnavailable');
    records.push(...Object.values(batch));
  }
  return summarizePRs(records,job);
}
