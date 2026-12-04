// A push or CI update does not give the reviewer another conversational turn.
const visible = item => Boolean(String(item.body || '').replace(/<!--[\s\S]*?-->/g,'').trim());
const login = item => item.user?.login || item.author?.login;
const human = item => login(item) && item.user?.type!=='Bot' && item.user?.__typename!=='Bot' &&
  item.author?.__typename!=='Bot' && !/\[bot\]$/i.test(login(item));
const same = (a,b) => Boolean(a && b && a.toLowerCase()===b.toLowerCase());
const at = item => item.submitted_at || item.created_at || '';
const feedback = item => visible(item) && human(item) && !['PENDING','DISMISSED'].includes(item.state);

export function repliesToReviewer(item,parts,reviewer) {
  if (item.in_reply_to_id) {
    const root=parts[1].find(comment=>comment.id===item.in_reply_to_id);
    return same(item.threadAuthor || login(root || {}),reviewer);
  }
  if (item.path) return false;
  const previous=parts.flat().filter(other=>feedback(other) && at(other)<at(item))
    .sort((a,b)=>at(a).localeCompare(at(b))).at(-1);
  return same(login(previous || {}),reviewer);
}

export function latestOtherReviewerThread(parts,reviewer,author,since) {
  const root=parts[1].filter(item=>item.threadResolved===false && item.threadOutdated!==true && !item.in_reply_to_id &&
    feedback(item) && !same(login(item),reviewer) && !same(login(item),author) && at(item)>since)
    .sort((a,b)=>at(a).localeCompare(at(b))).at(-1);
  return root ? {at:at(root),reviewer:login(root),url:root.html_url} : null;
}

export function unansweredReviewerThread(parts,reviewer) {
  const latestByThread=new Map();
  for (const item of parts[1]) {
    if (item.threadResolved!==false || item.threadOutdated===true || !feedback(item) ||
        !same(item.threadAuthor || (!item.in_reply_to_id && login(item)),reviewer)) continue;
    const root=item.in_reply_to_id || item.id;
    if (at(item)>at(latestByThread.get(root) || {})) latestByThread.set(root,item);
  }
  const latest=[...latestByThread.values()].filter(item=>same(login(item),reviewer) && item.html_url)
    .sort((a,b)=>at(a).localeCompare(at(b))).at(-1);
  return latest ? {at:at(latest),url:latest.html_url} : null;
}

export function awaitingReply(parts, reviewer, replyTo=null) {
  const [comments=[],inline=[],reviews=[]]=parts;
  const root=replyTo && (inline.find(item=>String(item.id)===String(replyTo))?.in_reply_to_id || replyTo);
  const discussion=root
    ? inline.filter(item=>String(item.id)===String(root) || String(item.in_reply_to_id)===String(root))
    : [...comments,...reviews];
  const latest=discussion.filter(item=>visible(item) && human(item) && item.state!=='PENDING')
    .sort((a,b)=>String(a.submitted_at || a.created_at).localeCompare(String(b.submitted_at || b.created_at)) ||
      Number(a.id || 0)-Number(b.id || 0)).at(-1);
  return same(login(latest || {}),reviewer);
}

const turns=new Map();
export async function withConversationTurn(key, operation) {
  const previous=turns.get(key) || Promise.resolve();
  let release;
  const current=new Promise(resolve=>{release=resolve;});
  turns.set(key,current);
  await previous;
  try { return await operation(); }
  finally { release(); if (turns.get(key)===current) turns.delete(key); }
}
