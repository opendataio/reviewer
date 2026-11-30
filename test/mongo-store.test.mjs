import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const mongod = process.env.REVIEWER_TEST_MONGOD;

async function availablePort() {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('SQLite default and MongoDB persistence, ordering, rollback, and failed writes', {
  skip:!mongod && 'Set REVIEWER_TEST_MONGOD to an installed mongod executable', timeout:90_000,
}, async () => {
  const {MongoClient} = await import('mongodb');
  const temporary = await mkdtemp(join(tmpdir(), 'reviewer-mongo-'));
  const state = join(temporary, 'state');
  const data = join(temporary, 'data');
  const config = join(state, 'config.json');
  await mkdir(state);
  await mkdir(data);
  await cp(join(root, 'config.example.json'), config);
  const port = await availablePort();
  const host = '127.0.0.1:'+port;
  const uri = 'mongodb://'+host+'/?replicaSet=reviewer-test';
  const daemon = spawn(mongod, [
    '--dbpath', data, '--port', String(port), '--bind_ip', '127.0.0.1',
    '--replSet', 'reviewer-test', '--logpath', join(temporary, 'mongod.log'),
  ], {stdio:'ignore'});
  const daemonExit = once(daemon, 'exit');
  let client;
  let app;
  let appExit;

  async function inspect(code, env) {
    const {stdout} = await run(process.execPath, ['--input-type=module', '--eval',
      `import assert from 'node:assert/strict';
       import {get,list,put,del,transaction,storage,storageFailure} from './store.mjs';
       assert.equal(process.env.REVIEWER_MONGODB_URI, undefined);
       ${code}`],
    {cwd:root, env:{...process.env, REVIEWER_STATE:state, REVIEWER_CONFIG:config,
      REVIEWER_STORAGE:undefined, REVIEWER_MONGODB_URI:uri, ...env}, timeout:35_000});
    return stdout;
  }
  const atlas = {REVIEWER_STORAGE:'mongodb'};

  try {
    for (let attempt=0; ; attempt++) {
      client = new MongoClient('mongodb://'+host+'/?directConnection=true', {serverSelectionTimeoutMS:700});
      try { await client.db('admin').command({ping:1}); break; }
      catch (error) {
        await client.close();
        if (attempt===29 || daemon.exitCode!==null) throw error;
        await sleep(200);
      }
    }
    await client.db('admin').command({replSetInitiate:{_id:'reviewer-test', members:[{_id:0, host}]}});
    await client.close();
    client = new MongoClient(uri, {serverSelectionTimeoutMS:15_000});
    await client.db('admin').command({ping:1});
    const records = client.db('reviewer').collection('records');
    await inspect("assert.equal(storage,'sqlite'); put('fixture','local',{local:true});");
    const sqlite = await readFile(join(state, 'reviewer.sqlite'));
    assert.equal(await records.countDocuments(), 0);
    await inspect(`
      assert.equal(storage,'mongodb');
      assert.equal(get('fixture','local'),null);
      transaction(() => {
        put('fixture','first',{n:1});
        put('fixture','second',{n:2});
        put('fixture','first',{n:3});
        assert.deepEqual(list('fixture'),[{n:2},{n:3}]);
      });
      assert.throws(() => transaction(() => {
        del('fixture','first');
        put('fixture','rolled-back',{n:0});
        throw Error('rollback');
      }), /rollback/);
      assert.equal(get('fixture','rolled-back'),null);
      assert.equal(get('fixture','first').n,3);
    `, atlas);
    const indexes = await records.indexes();
    assert.ok(indexes.some(index => index.name==='bucket_1_id_1' && index.unique));
    assert.ok(indexes.some(index => index.name==='bucket_1_sequence_-1'));
    assert.equal(await records.countDocuments({bucket:'fixture'}), 2);
    await inspect(`
      assert.deepEqual(list('fixture'),[{n:2},{n:3}]);
      del('fixture','first');
      assert.equal(get('fixture','first'),null);
    `, atlas);
    assert.equal(await records.countDocuments({bucket:'fixture',id:'first'}), 0);
    assert.deepEqual(await readFile(join(state, 'reviewer.sqlite')), sqlite);
    await inspect("assert.deepEqual(list('fixture'),[{local:true}]);", {REVIEWER_STORAGE:'sqlite'});

    // A server-side write rejection must leave the local view unavailable.
    await client.db('reviewer').command({collMod:'records', validator:{bucket:{$ne:'rejected'}}});
    await inspect(`
      assert.throws(() => transaction(() => {
        put('fixture','partial',{n:8});
        put('rejected','id',{n:9});
      }), /write was not confirmed/);
      assert.ok(storageFailure());
      assert.throws(() => list('fixture'), /Restart Reviewer/);
    `, atlas);
    assert.equal(await records.countDocuments({bucket:'fixture',id:'partial'}), 0);
    assert.equal(await records.countDocuments({bucket:'rejected'}), 0);
    await assert.rejects(inspect('', {...atlas, REVIEWER_MONGODB_URI:undefined}), /Set REVIEWER_MONGODB_URI/);
    await writeFile(join(state, 'connections.env'), 'REVIEWER_STORAGE=mongodb\nREVIEWER_MONGODB_URI="'+uri+'"\n');
    const appPort = await availablePort();
    app = spawn(process.execPath, ['start.mjs', state], {cwd:root, stdio:'ignore',
      env:{...process.env, REVIEWER_STORAGE:undefined, REVIEWER_MONGODB_URI:undefined,
        REVIEWER_CONFIG:undefined, REVIEWER_PORT:String(appPort), REVIEWER_NO_BACKGROUND:'1'}});
    appExit = once(app, 'exit');
    const base = 'http://127.0.0.1:'+appPort;
    let health;
    for (let attempt=0; attempt<100; attempt++) {
      health = await fetch(base+'/health').then(response=>response.json()).catch(()=>null);
      if (health || app.exitCode!==null) break;
      await sleep(100);
    }
    assert.equal(health?.storage,'mongodb');
    const snapshot = await fetch(base+'/api/state').then(response=>response.json());
    assert.deepEqual(snapshot.storageTarget,{engine:'mongodb',target:'reviewer.records',hosts:[host]});
    async function changeTheme() {
      return fetch(base+'/api/preferences', {method:'POST', headers:{
        'Content-Type':'application/json', 'X-Reviewer-Token':snapshot.nonce,
      }, body:JSON.stringify({theme:'dark'})});
    }
    assert.equal((await changeTheme()).status, 200);
    assert.equal(JSON.parse((await records.findOne({bucket:'config',id:'settings'})).value).preferences.theme,'dark');
    await client.db('reviewer').command({collMod:'records', validator:{bucket:{$ne:'config'}}});
    assert.equal((await changeTheme()).status, 503);
    assert.equal((await fetch(base+'/health')).status, 503);
    assert.equal((await fetch(base+'/api/state')).status, 503);
  } catch (error) {
    if (daemon.exitCode!==null) {
      const log = await readFile(join(temporary, 'mongod.log'), 'utf8').catch(()=>'');
      throw Error('Temporary mongod exited with code '+daemon.exitCode+'\n'+log.slice(-3000), {cause:error});
    }
    throw error;
  } finally {
    app?.kill();
    await appExit;
    await client?.close();
    daemon.kill();
    await daemonExit;
    await rm(temporary, {recursive:true, force:true});
  }
});
