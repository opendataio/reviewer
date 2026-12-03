export function ciLogCache({maxEntries=256,maxBytes=2*1024*1024,ttlMs=6*3600000,clock=Date.now}={}) {
  const entries=new Map();
  const pending=new Map();
  let bytes=0;
  function remove(key) {
    const entry=entries.get(key);
    if (!entry) return;
    bytes-=entry.bytes;
    entries.delete(key);
  }
  function sweep() {
    const now=clock();
    for (const [key,entry] of entries) if (entry.expires<=now) remove(key);
  }
  function read(key,load) {
    sweep();
    const cached=entries.get(key);
    if (cached) {
      entries.delete(key);
      entries.set(key,cached);
      return Promise.resolve(cached.value);
    }
    if (pending.has(key)) return pending.get(key);
    // Leave room for unrelated work instead of starting unbounded log downloads.
    if (pending.size>=32) return Promise.resolve({state:'retry'});
    const task=Promise.resolve().then(load).then(value=>{
      if (value?.state!=='read' || !value.tail) return value;
      const size=Buffer.byteLength(key)+Buffer.byteLength(JSON.stringify(value));
      if (size>maxBytes) return value;
      entries.set(key,{value,bytes:size,expires:clock()+ttlMs});
      bytes+=size;
      while (entries.size>maxEntries || bytes>maxBytes) remove(entries.keys().next().value);
      return value;
    }).finally(()=>pending.delete(key));
    pending.set(key,task);
    return task;
  }
  return {read,sweep};
}
