import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { localConfig } from './local-config.mjs';

export const stateDir = process.env.REVIEWER_STATE;
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(stateDir + '/reviewer.sqlite');
db.exec(`PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS records (bucket TEXT, id TEXT, value TEXT NOT NULL, PRIMARY KEY (bucket, id));`);
const getRow = db.prepare('SELECT value FROM records WHERE bucket = ? AND id = ?');
const rows = db.prepare('SELECT value FROM records WHERE bucket = ? ORDER BY rowid DESC');
const saveRow = db.prepare('INSERT INTO records VALUES (?, ?, ?) ON CONFLICT(bucket,id) DO UPDATE SET value=excluded.value');
const removeRow = db.prepare('DELETE FROM records WHERE bucket = ? AND id = ?');
export const get = (bucket, id) => JSON.parse(getRow.get(bucket, id)?.value ?? 'null');
export const list = bucket => rows.all(bucket).map(row => JSON.parse(row.value));
export const put = (bucket, id, value) => {
  const row=bucket==='config' && id==='settings'
    ? Object.fromEntries(Object.entries(value).filter(([key,entry])=>!isDeepStrictEqual(entry,localConfig.defaults[key])))
    : value;
  saveRow.run(bucket,id,JSON.stringify(row));
  return value;
};
export const del = (bucket, id) => removeRow.run(bucket, id);
export function transaction(write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export const time = () => new Date().toISOString();
export const id = randomUUID;
export function record(bucket, fields) {
  const key = id();
  return put(bucket, key, { ...fields, id: key, at: time() });
}
export function log(text, pr) {
  record('activity', { text, pr });
  for (const entry of list('activity').slice(149)) del('activity', entry.id);
}
export const settings=()=>{
  const config={autoReviewMaxLines:500,authorAutoPushLimit:10,...localConfig.defaults,...get('config','settings')};
  delete config.reviewTrial;
  delete config.pilot;
  if (config.reviewMode==='trial') config.reviewMode='running';
  if (config.preferences.filter==='pilot') config.preferences={...config.preferences,filter:'all'};
  return config;
};
if (!get('config', 'settings')) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!get('config','settings')) {
      put('config','settings',{autoSince:localConfig.defaults.mode==='auto' ? time() : null});
      for (const {category,text,source} of localConfig.profile) record('profile',{category,text,source});
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
