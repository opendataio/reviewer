import {DatabaseSync} from 'node:sqlite';
import {chmod,mkdtemp,link,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {recordBytes,totalRecords,totalRecordBytes} from './retention-policy.mjs';

export function initializeRecordTables(db) {
  db.exec('PRAGMA foreign_keys=ON');
  db.exec('CREATE TABLE IF NOT EXISTS records (bucket TEXT, id TEXT, value TEXT NOT NULL, PRIMARY KEY (bucket,id))');
  db.exec('CREATE TABLE IF NOT EXISTS record_retention (bucket TEXT,id TEXT,storedAt INTEGER NOT NULL,'+
    'PRIMARY KEY(bucket,id),FOREIGN KEY(bucket,id) REFERENCES records(bucket,id) ON DELETE CASCADE)');
}

export function checkLocalRecords(path) {
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.prepare('SELECT bucket,id,value FROM records LIMIT 1').get();
    if (db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok') throw Error('deploymentSwitch.sqliteInvalid');
  } finally {db.close();}
}

export async function seedLocalRecords(path,records) {
  const pauseValue=JSON.stringify({paused:true});
  let bytes=Buffer.byteLength(pauseValue),count=1;
  for (const row of records) {
    const size=Buffer.byteLength(row.value);
    if (size>recordBytes) throw Error('deploymentSwitch.snapshotLimit');
    if (row.bucket==='config' && row.id==='trackingPaused') continue;
    bytes+=size;
    count++;
  }
  if (count>totalRecords || bytes>totalRecordBytes) throw Error('deploymentSwitch.snapshotLimit');
  const temporary=await mkdtemp(join(dirname(path),'.sqlite-switch-'));
  const staged=join(temporary,'reviewer.sqlite');
  try {
    const db=new DatabaseSync(staged);
    try {
      initializeRecordTables(db);
      db.exec('BEGIN');
      const insert=db.prepare('INSERT INTO records(rowid,bucket,id,value) VALUES (?,?,?,?)');
      const keep=db.prepare('INSERT INTO record_retention VALUES (?,?,?) ON CONFLICT(bucket,id) DO UPDATE SET storedAt=excluded.storedAt');
      const now=Date.now();
      for (const row of records) {
        insert.run(row.sequence,row.bucket,row.id,row.value);
        keep.run(row.bucket,row.id,Number.isFinite(row.storedAt) && row.storedAt>0?row.storedAt:now);
      }
      db.prepare("INSERT INTO records(bucket,id,value) VALUES ('config','trackingPaused',?) "+
        "ON CONFLICT(bucket,id) DO UPDATE SET value=excluded.value").run(pauseValue);
      keep.run('config','trackingPaused',now);
      db.exec('COMMIT');
    } finally {db.close();}
    await chmod(staged,0o600);
    await link(staged,path);
  } finally {await rm(temporary,{recursive:true,force:true});}
}
