// A push or CI update does not give the reviewer another conversational turn.
const visible = item => Boolean(String(item.body || '').replace(/<!--[\s\S]*?-->/g,'').trim());
const login = item => item.user?.login || item.author?.login;
const human = item => login(item) && item.user?.type!=='Bot' && item.author?.__typename!=='Bot' && !/\[bot\]$/i.test(login(item));
const same = (a,b) => Boolean(a && b && a.toLowerCase()===b.toLowerCase());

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
