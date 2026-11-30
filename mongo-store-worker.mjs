import { workerData } from 'node:worker_threads';

const {uri, port} = workerData;
let client;
let records;

async function load() {
  const {MongoClient} = await import('mongodb');
  client = new MongoClient(uri, {
    appName:'Reviewer', maxPoolSize:2, serverSelectionTimeoutMS:6000,
    timeoutMS:8000, writeConcern:{w:'majority'},
  });
  records = client.db('reviewer').collection('records');
  await records.createIndexes([
    {key:{bucket:1, id:1}, name:'bucket_1_id_1', unique:true},
    {key:{bucket:1, sequence:-1}, name:'bucket_1_sequence_-1'},
  ]);
  const snapshot = await records.find({}, {projection:{_id:0, bucket:1, id:1, value:1, sequence:1}}).toArray();
  if (snapshot.some(row => typeof row.bucket !== 'string' || typeof row.id !== 'string' ||
      typeof row.value !== 'string' || !Number.isSafeInteger(row.sequence) || row.sequence < 1))
    return {error:'MongoDB reviewer.records contains records with an invalid storage format.'};
  const {srvHost, hosts} = client.options;
  return {records:snapshot, target:records.namespace, hosts:srvHost ? [srvHost] : hosts.map(String)};
}

async function commit(changes) {
  const operations = changes.map(({record, bucket, id}) => record
    ? {replaceOne:{filter:{bucket:record.bucket, id:record.id}, replacement:record, upsert:true}}
    : {deleteOne:{filter:{bucket, id}}});
  if (operations.length === 1) await records.bulkWrite(operations);
  else await client.withSession(session => session.withTransaction(
    () => records.bulkWrite(operations, {session}),
    {timeoutMS:8000, writeConcern:{w:'majority'}},
  ));
  return {};
}

function messageFor(action, error) {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return 'Install the MongoDB driver with npm ci before using MongoDB storage.';
  if (action === 'commit') return 'MongoDB state write was not confirmed. Restart Reviewer to reload it.';
  if (error.code === 18 || error.code === 13 || error.code === 8000)
    return 'MongoDB authentication or authorization failed. Check the database user and access to reviewer.records.';
  if ([85, 86, 11000].includes(error.code))
    return 'MongoDB reviewer.records has conflicting index definitions or duplicate keys.';
  return 'Could not open MongoDB storage. Check the connection string, Atlas network access, and cluster status.';
}

port.on('message', async ({action, changes, signal}) => {
  let response;
  try {
    response = action === 'load' ? await load() : await commit(changes);
  } catch (error) {
    // Driver messages can contain connection details, so return only known diagnostics.
    response = {error:messageFor(action, error)};
  }
  port.postMessage(response);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
