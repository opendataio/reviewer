export const instanceOfflineAfter=20_000;
export const instanceRetention=2*24*60*60*1000;
export function instanceCleanupIDs(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length>200 || ids.some(id=>typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id)))
    throw Error('请选择有效的离线实例，单次最多清理 200 条');
  return [...new Set(ids)];
}
