import {withReviewDayApps} from './review-day-report-apps.mjs';
import {collectReviewDayGitHub} from './review-day-report-github.mjs';
import {collectReviewDaySlack} from './review-day-report-slack.mjs';
import {checkJobCancellation} from './job-context.mjs';

const readPage='atlassian.getConfluenceContent';
const updatePage='atlassian.updateConfluenceContent';
const escapeHTML=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const headings=[['merged','Merged'],['closed','Closed without merge'],['active','Active reviews / follow-ups']];
const table=(headers,rows)=>'<table><thead><tr>'+headers.map(h=>'<th><p>'+h+'</p></th>').join('')+'</tr></thead><tbody>'+
  rows.map(row=>'<tr>'+row.map(cell=>'<td><p>'+cell+'</p></td>').join('')+'</tr>').join('')+'</tbody></table>';

function windowLabel(job) {
  const formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:job.timezone,dateStyle:'short',timeStyle:'medium'});
  return `Time window: ${formatter.format(new Date(job.start))}–${formatter.format(new Date(job.end))} (${job.timezone})`;
}
const windowLine=job=>escapeHTML(windowLabel(job));

export function renderReviewDayReport(job,{totals,entries},slack) {
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:job.timezone,dateStyle:'short'}).format(new Date(job.start));
  const heading=`${day} @${escapeHTML(job.displayName)}${job.partial?' (in progress)':''}`;
  const summary=table(['Merged','Approved','Commented','Closed (Unmerged)'],
    [[totals.merged,totals.approved,totals.commented,totals.closed]]);
  const slackSummary=slack?
    `<p><strong>Slack acknowledged/handled: ${slack.reduce((sum,r)=>sum+r.handled,0)}/${slack.reduce((sum,r)=>sum+r.actionable,0)}</strong></p>`+
    '<h2>Slack message response</h2>'+
    table(['Workspace','Channel','New actionable messages','Acknowledged/handled','Thread replied','Excluded messages'],
      slack.map(r=>[escapeHTML(r.workspace),escapeHTML('#'+r.name),r.actionable,r.handled,r.replied,
        r.excluded.map(x=>`<a href="https://app.slack.com/archives/${x.id}/p${x.timestamp.replace('.','')}">${escapeHTML(x.reason)}</a>`).join(', ') || '—']))+
    '<p>Each top-level message counts once. Acknowledgements include the duty reviewer’s thread replies and intentional reactions visible when collected. Thread replies are counted separately.</p>':
    '<h2>Slack message response</h2><p>Slack coverage unavailable. No report channels are configured on this worker.</p>';
  const sections=headings.map(([group,title])=>'<h2>'+title+'</h2>'+
    (entries.filter(entry=>entry.group===group).map(entry=>{
      const people=entry.people.map(([name,icon])=>escapeHTML('@'+name)+' '+icon).join(', ') || '—';
      const actions=[entry.approved?'Approved':entry.reviewed?'Submitted a review':'',entry.commented?'Left a comment':'',
        group==='merged'?'Merged during the duty window':group==='closed'?'Closed without merge during the duty window':''].filter(Boolean);
      return `<p>${entry.icon} <a href="https://github.com/${job.repo}/pull/${entry.number}">${escapeHTML(entry.title)} (#${entry.number})</a> · commented by ${people}<br>${actions.join('. ')}.</p>`;
    }).join('') || '<p>None.</p>')).join('');
  return `<h1>${heading}</h1><p>${windowLine(job)}</p>${summary}`+
    '<p>Merged and Closed (Unmerged) count repository outcomes. Approved and Commented count the duty reviewer’s distinct PRs. Commented includes submitted reviews.</p>'+
    slackSummary+sections;
}

function pageOptions(url) {
  return {cloudId:new URL(url).hostname,contentUrl:url};
}

const reportSections=/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>([\s\S]*?)(?=<h1(?:\s|>)|$)/gi;
const headingText=html=>html.replace(/<[^>]+>/g,'').replace(/&(?:nbsp|#160);/gi,' ').trim();
function existingReport(page,job,{exact=false}={}) {
  const start=new Intl.DateTimeFormat('sv-SE',{timeZone:job.timezone,dateStyle:'short'}).format(new Date(job.start));
  const owner=escapeHTML(job.displayName).toLowerCase();
  const githubLogin=job.login.toLowerCase();
  return [...page.body.value.matchAll(reportSections)].some(([,heading,section])=>{
    const title=headingText(heading);
    if (!title.startsWith(start+' ')) return false;
    const partial=title.endsWith(' (in progress)');
    if (partial!==Boolean(job.partial)) return false;
    const name=title.slice(start.length+1).replace(/ \(in progress\)$/,'').replace(/^@/,'').trim().toLowerCase();
    const linked=[...heading.matchAll(/href=["']https:\/\/github\.com\/([\w-]+)\/?["']/gi)]
      .some(([,login])=>login.toLowerCase()===githubLogin);
    if (!linked && name!==owner && name!==githubLogin) return false;
    return !(partial || exact) || section.includes(windowLine(job));
  });
}

function insertionPoint(html,job) {
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:job.timezone,dateStyle:'short'}).format(new Date(job.start));
  return [...html.matchAll(reportSections)].find(([,heading])=>{
    const day=headingText(heading).match(/^\d{4}-\d{2}-\d{2}\b/)?.[0];
    return day && day<=date;
  })?.index ?? html.length;
}

export async function publishReviewDayReport(call,job,{active,collectGitHub,channels}) {
  const dest=pageOptions(job.destination);
  const read=async(draft=false)=>{
    const result=await call(readPage,{...dest,content_format:'html',detail:'full',...(draft && {draft:true})});
    const page=result?.data;
    if (page?.id!==new URL(job.destination).pathname.match(/\/pages\/(\d+)/)?.[1] ||
        typeof page.body?.value!=='string' || !page.snapshotToken) throw Error('reportConfluenceReadFailed');
    return page;
  };
  const receipt=page=>{
    const version=page.metadata?.version?.number;
    if (!Number.isSafeInteger(version) || version<1) throw Error('reportConfluenceReadFailed');
    return {url:job.destination,version};
  };
  let current=await read();
  if (existingReport(current,job)) return receipt(current);
  const wiki=(await call(readPage,{...pageOptions(job.wiki),content_format:'markdown',detail:'full'}))?.data;
  if (!wiki?.body?.value) throw Error('reportConfluenceReadFailed');
  if (current.metadata?.hasSpaceInstructions!==false) throw Error('reportConfluenceSpaceInstructions');
  const guide=await call('atlassian.executeRead',{cloudId:dest.cloudId,name:'getContentFormatGuide',inputs:{toolName:'updateConfluencePage'}});
  if (!guide?.data?.body) throw Error('reportConfluenceReadFailed');
  const [github,slack]=await Promise.all([collectGitHub(job),collectReviewDaySlack(call,channels,job)]);
  const report=renderReviewDayReport(job,github,slack);
  current=await read();
  if (existingReport(current,job)) return receipt(current);
  const draft=await read(true);
  const html=draft.body.value;
  const point=insertionPoint(html,job);
  const value=html.slice(0,point)+report+html.slice(point);
  const args={...dest,snapshotToken:draft.snapshotToken,body:{format:'html',value},versionMessage:'Reviewer duty report '+job.id};
  if (!active()) throw Error('reportSettingsChanged');
  checkJobCancellation();
  const preview=await call(updatePage,{...args,dryRun:true});
  if (!preview?.data?.ok) throw Error('reportConfluencePublishFailed');
  // If another writer publishes during the dry run, retry using the new page and draft.
  const latest=await read();
  if (existingReport(latest,job)) return receipt(latest);
  if (latest.snapshotToken!==current.snapshotToken) throw Error('reportConfluencePublishFailed');
  if (!active()) throw Error('reportSettingsChanged');
  checkJobCancellation();
  await call(updatePage,args);
  const verified=await read();
  if (!existingReport(verified,job,{exact:true}) || receipt(verified).version<=receipt(latest).version)
    throw Error('reportConfluencePublishFailed');
  return receipt(verified);
}

export function runReviewDayReport(job,config,active) {
  return withReviewDayApps(config,call=>publishReviewDayReport(call,job,{
    active,collectGitHub:collectReviewDayGitHub,channels:config.slackChannels,
  }));
}

const reportErrors=new Set(['reportConnectorUnavailable','reportGitHubLimit','reportGitHubUnavailable','reportSlackIncomplete',
  'reportConfluenceReadFailed','reportConfluencePublishFailed','reportConfluenceSpaceInstructions','reportSettingsChanged']);

export async function runQueuedReviewDayReport({next,save,active,publish,signal}) {
  const job=next();
  if (!job || !save({id:job.id,status:'running'})) return;
  try {
    const receipt=await publish(job,()=>active(job.id));
    save({id:job.id,status:'published',...receipt});
    return {summary:'reportPublished'};
  } catch (error) {
    const code=reportErrors.has(error?.message)?error.message:'reportConnectorUnavailable';
    save({id:job.id,status:signal?.aborted?'pending':'blocked',error:code});
    if (!signal?.aborted) throw Error(code);
  }
}
