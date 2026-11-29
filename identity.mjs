import { gh } from './github.mjs';
import { get, put, list, record, del, settings, time } from './store.mjs';
import { localConfig } from './local-config.mjs';
const plainId = /^[UW][A-Z0-9]{3,}$/;
export const githubId = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
export function normalizeSlack(value) {
  const text = String(value).trim().toUpperCase();
  const [workspace, member, ...rest] = text.split(':');
  if (!member && plainId.test(workspace)) return workspace;
  if (member && !rest.length && /^T[A-Z0-9]{3,}$/.test(workspace) && plainId.test(member)) return text;
  return '';
}
const lower = string => string.toLowerCase();
const connected = (connection, slackId) => connection.slack.includes(slackId) ||
  connection.slack.includes(slackId.split(':').at(-1));
export function resolveSlack(slackId) {
  const entries = list('identity').filter(connection => connected(connection, slackId));
  const manual = entries.filter(connection => connection.source === 'manual');
  const result = manual.length ? manual : entries.filter(connection => connection.source === 'email');
  return result.length === 1 ? result[0].github : [];
}
export function saveIdentity(input) {
  const values = input.github;
  const members = input.slack;
  if (!Array.isArray(values) || !values.length || values.length > 20 || values.some(x => typeof x !== 'string' || !githubId.test(x))) throw Error('请输入有效的 GitHub ID');
  if (!Array.isArray(members) || !members.length || members.length > 30 || members.some(x => !normalizeSlack(x))) throw Error('请输入有效的 Slack ID');
  const github = [...new Set(values.map(lower))];
  const slack = [...new Set(members.map(normalizeSlack))];
  const previous = input.id && get('identity', input.id);
  if (input.id && !previous) throw Error('身份映射不存在');
  const overlaps = list('identity').filter(entry => entry.id !== input.id && entry.source === 'manual' &&
    slack.some(member => entry.slack.some(existing => existing === member ||
      (!existing.includes(':') && member.endsWith(':' + existing)) ||
      (!member.includes(':') && existing.endsWith(':' + member)))));
  if (overlaps.length) throw Error('这个 Slack ID 已有手动映射，请编辑现有映射');
  const row = { github, slack, source:'manual', at:time() };
  for (const member of slack) del('identityDenied', member);
  return previous ? put('identity',previous.id,{...row,id:previous.id}) : record('identity',row);
}
export function removeIdentity(id) {
  const row = get('identity', id);
  if (!row) throw Error('身份映射不存在');
  for (const member of row.slack) put('identityDenied', member, { at: time() });
  del('identity', id);
}
export function actorLogins(event) {
  const resolved=event?.slackId ? resolveSlack(event.slackId) : [];
  return resolved.length ? resolved : [event?.actor].filter(Boolean);
}
export function allowlistedActor(event, config=settings()) {
  const names=actorLogins(event);
  return !names.some(name=>config.ignore.some(ignored=>lower(ignored)===lower(name))) &&
    names.some(name=>(config.allowedActors || []).some(allowed=>lower(allowed)===lower(name)));
}
export function actorAllowed(event) {
  if (['manual','reviewDaySlack'].includes(event?.kind)) return true;
  const config=settings();
  if (config.restrictActors || (event?.kind==='slack' && event.slackSource?.direct)) return allowlistedActor(event,config);
  return !actorLogins(event).some(name=>config.ignore.some(ignored=>lower(ignored)===lower(name)));
}
const inFlight = new Map();
const knownWorkspace = team => (localConfig.slackAccounts || []).find(account=>account.workspace===team);
const profileLabel = value => typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,120) : '';
export function refreshSlackProfiles(workspace, profiles) {
  const account=knownWorkspace(workspace);
  if (!account || !Array.isArray(profiles) || profiles.length>30) throw Error('Slack 资料同步参数无效');
  for (const {member,displayName} of profiles) {
    if (!plainId.test(member) || !profileLabel(displayName)) continue;
    const slackId=workspace+':'+member;
    const previous=get('slackSeen',slackId);
    if (previous) put('slackSeen',slackId,{...previous,displayName:profileLabel(displayName),workspaceName:account.name,profileAt:time()});
  }
}
export function recentSlackProfiles() {
  return list('slackSeen').slice(0,30).map(row=>({
    ...row,workspaceName:row.workspaceName || knownWorkspace(row.slackId.split(':')[0])?.name || '',
  }));
}
export async function identifySlack(team, member) {
  const slackId = normalizeSlack(team + ':' + member);
  if (!slackId) return '';
  if (resolveSlack(slackId).length || get('identityDenied',slackId) || get('identityDenied',member)) return slackId;
  if (inFlight.has(slackId)) return inFlight.get(slackId);
  const work = async () => {
    const previous = get('slackSeen', slackId);
    if (previous && Date.now() - Date.parse(previous.at) < 8 * 3600000) return slackId;
    put('slackSeen', slackId, { ...previous,slackId,at:time() });
    const token = process.env.SLACK_BOT_TOKEN || process.env.SLACK_USER_TOKEN;
    if (!token) return slackId;
    try {
      const response = await fetch('https://slack.com/api/users.info?user=' + encodeURIComponent(member), {
        headers:{ Authorization:'Bearer ' + token }, signal:AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (!result.ok) return slackId;
      const profile = result.user.profile;
      const displayName=profileLabel(profile.display_name || profile.real_name || result.user.name);
      if (displayName) {
        const row=get('slackSeen',slackId);
        const account=knownWorkspace(team);
        put('slackSeen',slackId,{...row,displayName,workspaceName:account?.name || row.workspaceName,profileAt:time()});
      }
      const explicit = [...new Set(Object.values(profile.fields || {}).flatMap(field => {
        const match = (field.value || '').match(/(?:https?:\/\/)?github\.com\/([\w-]+)\/?(?:$|[> |])/i);
        return match && githubId.test(match[1]) ? [lower(match[1])] : [];
      }))];
      const config = settings();
      const candidates = [...new Set([...explicit, ...(config.allowedActors || []), ...config.ignore,
        ...list('pr').slice(0,80).flatMap(x=>[x.author,...x.triggers.map(t=>t.actor)]).filter(Boolean),
        ...list('identity').flatMap(x=>x.github)].map(lower))].slice(0,32);
      const profileEmail = profile.email?.trim().toLowerCase();
      const matched = [];
      if (profileEmail) for (let offset = 0; offset < candidates.length; offset += 5) {
        await Promise.all(candidates.slice(offset, offset + 5).map(async name => {
          try {
            const user = get('githubIdentity',name);
            const value = user && Date.now()-Date.parse(user.at)<86400000 ? user :
              put('githubIdentity', name, { email:(await gh('users/' + name)).email, at:time() });
            if (value.email?.trim().toLowerCase() === profileEmail) matched.push(name);
          } catch {}
        }));
      }
      if (!resolveSlack(slackId).length && !get('identityDenied',slackId) && !get('identityDenied',member)) {
        const candidate = list('identity').find(x => x.source === 'profile' && x.slack.includes(slackId));
        const github = matched.length === 1 ? matched : [...new Set([...explicit,...matched])];
        if (github.length) {
          const row = { github, slack:[slackId], source:matched.length === 1 ? 'email' : 'profile', at:time() };
          if (candidate) put('identity',candidate.id,{...row,id:candidate.id}); else record('identity',row);
        }
      }
    } catch {}
    return slackId;
  };
  try {
    const promise = work();
    inFlight.set(slackId,promise);
    return await promise;
  } finally { inFlight.delete(slackId); }
}
