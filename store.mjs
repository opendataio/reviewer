import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { localConfig } from './local-config.mjs';

export const stateDir = process.env.REVIEWER_STATE;
export const storage = process.env.REVIEWER_STORAGE ?? 'sqlite';
if (storage !== 'sqlite' && storage !== 'mongodb')
  throw Error('REVIEWER_STORAGE must be sqlite or mongodb');
const mongoURI = process.env.REVIEWER_MONGODB_URI;
delete process.env.REVIEWER_MONGODB_URI;
const mongo = storage === 'mongodb'
  ? (await import('./mongo-store.mjs')).openMongoStore(mongoURI)
  : null;
const sqliteFile = 'reviewer.sqlite';
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(mongo ? ':memory:' : stateDir + '/' + sqliteFile);
if (!mongo) db.exec('PRAGMA journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS records (bucket TEXT, id TEXT, value TEXT NOT NULL, PRIMARY KEY (bucket, id));`);
let mongoTarget;
if (mongo) {
  const {records, target, hosts} = mongo.load();
  mongoTarget = {engine:storage, target, hosts};
  const insert = db.prepare('INSERT INTO records (rowid, bucket, id, value) VALUES (?, ?, ?, ?)');
  for (const {sequence, bucket, id, value} of records) insert.run(sequence, bucket, id, value);
}
export const storageTarget = mongoTarget ?? {engine:storage, target:sqliteFile, hosts:[]};
const getRow = db.prepare('SELECT value FROM records WHERE bucket = ? AND id = ?');
const rows = db.prepare('SELECT value FROM records WHERE bucket = ? ORDER BY rowid DESC');
const saveRow = db.prepare(`INSERT INTO records VALUES (?, ?, ?)
  ON CONFLICT(bucket,id) DO UPDATE SET value=excluded.value RETURNING bucket, id, value, rowid AS sequence`);
const removeRow = db.prepare('DELETE FROM records WHERE bucket = ? AND id = ?');
let pending;
let storageError;
export const storageFailure = () => storageError ?? mongo?.failure();
function checkStorage() {
  const error = storageFailure();
  if (error) throw error;
}
export const get = (bucket, id) => {
  checkStorage();
  return JSON.parse(getRow.get(bucket, id)?.value ?? 'null');
};
export const list = bucket => {
  checkStorage();
  return rows.all(bucket).map(row => JSON.parse(row.value));
};
export const put = (bucket, id, value) => {
  const row=bucket==='config' && id==='settings'
    ? Object.fromEntries(Object.entries(value).filter(([key,entry])=>!isDeepStrictEqual(entry,localConfig.defaults[key])))
    : value;
  const write = () => {
    const saved = saveRow.get(bucket, id, JSON.stringify(row));
    pending?.push({record:saved});
  };
  if (mongo && !pending) transaction(write);
  else write();
  return value;
};
export const del = (bucket, id) => {
  const write = () => {
    const result = removeRow.run(bucket, id);
    if (result.changes) pending?.push({bucket:String(bucket), id:String(id)});
    return result;
  };
  return mongo && !pending ? transaction(write) : write();
};
export function transaction(write) {
  checkStorage();
  db.exec('BEGIN IMMEDIATE');
  if (mongo) pending = [];
  let committingMongo = false;
  try {
    const result=write();
    if (pending?.length) {
      committingMongo = true;
      mongo.commit(pending);
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (committingMongo)
      storageError = mongo.failure() ?? Error('MongoDB state could not be confirmed. Restart Reviewer to reload it.');
    if (db.isTransaction) db.exec('ROLLBACK');
    throw storageError ?? error;
  } finally {
    pending = undefined;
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
  transaction(() => {
    if (!get('config','settings')) {
      put('config','settings',{autoSince:localConfig.defaults.mode==='auto' ? time() : null});
      for (const {category,text,source} of localConfig.profile) record('profile',{category,text,source});
    }
  });
}
