import {jobFetch} from './job-context.mjs';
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
const vipKey = value => value.trim().replace(/^@/,'').trim().normalize('NFC').toLowerCase();
export function cleanVipNames(values, limit=40) {
  if (!Array.isArray(values) || values.length>limit ||
      values.some(value=>typeof value!=='string' || !vipKey(value) || value.length>120 || /[\u0000-\u001f\u007f]/.test(value)))
    throw Error('VIP 名称格式无效');
  return [...new Map(values.map(value=>[vipKey(value),value.trim()])).values()];
}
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
  if (!Array.isArray(members) || members.length > 30 || members.some(x => !normalizeSlack(x))) throw Error('请输入有效的 Slack ID');
  const github = [...new Set(values.map(lower))];
  const slack = [...new Set(members.map(normalizeSlack))];
  const previous = input.id && get('identity', input.id);
  if (input.id && !previous) throw Error('身份映射不存在');
  const aliases=cleanVipNames(input.aliases ?? previous?.aliases ?? [],20);
  if (!slack.length && !aliases.length) throw Error('请输入 Slack ID 或至少一个 Slack 名称');
  const names=new Set(aliases.map(vipKey));
  if (list('identity').some(entry=>entry.id!==input.id && entry.source==='manual' && entry.aliases?.some(name=>names.has(vipKey(name)))))
    throw Error('这个 Slack 名称已经映射到其他身份');
  const overlaps = list('identity').filter(entry => entry.id !== input.id && entry.source === 'manual' &&
    slack.some(member => entry.slack.some(existing => existing === member ||
      (!existing.includes(':') && member.endsWith(':' + existing)) ||
      (!member.includes(':') && existing.endsWith(':' + member)))));
  if (overlaps.length) throw Error('这个 Slack ID 已有手动映射，请编辑现有映射');
  const row = { github, slack, aliases, source:'manual', at:time() };
  for (const member of slack) del('identityDenied', member);
  return previous ? put('identity',previous.id,{...row,id:previous.id}) : record('identity',row);
}
export function removeIdentity(id) {
  const row = get('identity', id);
  if (!row) throw Error('身份映射不存在');
  for (const member of row.slack) put('identityDenied', member, { at: time() });
  del('identity', id);
}
function observedSlackName(slackId) {
  const profile=get('slackSeen',slackId);
  if (!profile?.displayName || !(Date.now()-Date.parse(profile.profileAt)<48*3600000) ||
      get('identityDenied',slackId) || get('identityDenied',slackId.split(':').at(-1))) return '';
  const key=vipKey(profile.displayName);
  return list('slackSeen').some(other=>other.slackId!==slackId && other.displayName && vipKey(other.displayName)===key)?'':key;
}
function namedIdentity(slackId, name) {
  return name && list('identity').find(row=>row.source==='manual' && (!row.slack.length || connected(row,slackId)) &&
    row.aliases?.some(alias=>vipKey(alias)===name));
}
export function actorLogins(event) {
  const slackId=event?.slackId;
  const resolved=slackId ? resolveSlack(slackId) : [];
  if (!resolved.length && slackId) {
    const identity=namedIdentity(slackId,observedSlackName(slackId));
    if (identity) return identity.github;
  }
  return resolved.length ? resolved : [event?.actor].filter(Boolean);
}
export function isVipActor(event, config=settings()) {
  const vip=new Set((config.allowedActors || []).map(vipKey));
  const logins=actorLogins(event);
  if (logins.some(name=>config.ignore.some(ignored=>lower(ignored)===lower(name)))) return false;
  if (logins.some(login=>vip.has(vipKey(login)))) return true;
  if (event?.slackId) {
    const slackId=event.slackId;
    if ([slackId,slackId.split(':').at(-1)].some(id=>vip.has(vipKey(id)))) return true;
    const name=observedSlackName(slackId);
    if (vip.has(name) && !list('identity').some(row=>row.source==='manual' && row.slack.length &&
      !connected(row,slackId) && row.aliases?.some(alias=>vipKey(alias)===name))) return true;
  }
  return logins.length>0 && list('identity').some(row=>['manual','email'].includes(row.source) &&
    row.github.some(login=>logins.some(actor=>lower(actor)===lower(login))) &&
    (row.aliases?.some(alias=>vip.has(vipKey(alias))) ||
      row.slack.some(id=>vip.has(vipKey(id)) || vip.has(vipKey(id.split(':').at(-1))))));
}
export function actorIgnored(event, config=settings()) {
  return actorLogins(event).some(name=>config.ignore.some(ignored=>lower(ignored)===lower(name)));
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
export function suggestSlackProfiles(workspace,profiles) {
  refreshSlackProfiles(workspace,profiles);
  const known=new Set([
    ...(settings().allowedActors || []).map(vipKey),
    ...list('pr').slice(0,80).flatMap(row=>[row.author,...(row.triggers || []).map(event=>event.actor)]),
    ...list('identity').flatMap(row=>row.github),
  ].filter(value=>typeof value==='string' && githubId.test(value)).map(lower));
  for (const {member,handle} of profiles) {
    const slackId=normalizeSlack(workspace+':'+member);
    const login=vipKey(profileLabel(handle));
    if (!slackId || !get('slackSeen',slackId) || get('identityDenied',slackId) || get('identityDenied',member) ||
        !known.has(login) || list('identity').some(row=>connected(row,slackId))) continue;
    record('identity',{github:[login],slack:[slackId],source:'profile',at:time()});
  }
}
export function recentSlackProfiles() {
  return list('slackSeen').sort((a,b)=>String(b.at).localeCompare(String(a.at))).slice(0,30).map(row=>({
    ...row,workspaceName:row.workspaceName || knownWorkspace(row.slackId.split(':')[0])?.name || '',
  }));
}
export function observedSlackProfile(id) {
  if (typeof id!=='string') return null;
  const matches=id.includes(':')?[get('slackSeen',id)].filter(Boolean):
    list('slackSeen').filter(row=>row.slackId?.endsWith(':'+id));
  return matches.length===1?matches[0]:null;
}
export async function identifySlack(team, member, {force=false}={}) {
  const slackId = normalizeSlack(team + ':' + member);
  if (!slackId) return '';
  if (get('identityDenied',slackId) || get('identityDenied',member)) return slackId;
  if (inFlight.has(slackId)) return inFlight.get(slackId);
  const work = async () => {
    const previous = get('slackSeen', slackId);
    if (!force && previous && Date.now() - Date.parse(previous.at) < 8 * 3600000) return slackId;
    put('slackSeen', slackId, { ...previous,slackId,at:time() });
    if (resolveSlack(slackId).length) return slackId;
    const token = process.env.SLACK_BOT_TOKEN || process.env.SLACK_USER_TOKEN;
    if (!token) return slackId;
    try {
      const response = await jobFetch('https://slack.com/api/users.info?user=' + encodeURIComponent(member), {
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
      const candidates = [...new Set([...explicit, ...(config.allowedActors || []).map(vipKey).filter(value=>githubId.test(value) && !normalizeSlack(value)), ...config.ignore,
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
        const handles=[...new Set([result.user.name,profile.display_name].map(value=>vipKey(profileLabel(value)))
          .filter(value=>value && githubId.test(value) && candidates.includes(value)))];
        const github=matched.length===1?matched:[...new Set([...explicit,...matched,...(handles.length===1?handles:[])])];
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
