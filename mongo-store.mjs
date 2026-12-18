import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';

export function openMongoStore(uri, admin) {
  if (!/^mongodb(?:\+srv)?:\/\//.test(uri ?? ''))
    throw Error('Set REVIEWER_MONGODB_URI in connections.env to use MongoDB storage');

  // The application store and its transaction callbacks are synchronous. The
  // driver runs in a worker so it can complete I/O while a write awaits its ack.
  const {port1, port2} = new MessageChannel();
  const worker = new Worker(new URL('./mongo-store-worker.mjs', import.meta.url), {
    workerData:{uri, admin, port:port2}, transferList:[port2], execArgv:[], env:{},
  });
  let fault;
  function fail(message) {
    fault ??= Object.assign(Error(message),{code:'REVIEWER_STORAGE_UNAVAILABLE'});
    port1.close();
    void worker.terminate();
    return fault;
  }
  worker.on('error', () => fail('MongoDB storage worker failed. Reconnecting automatically.'));
  worker.on('exit', () => fail('MongoDB storage worker exited. Reconnecting automatically.'));
  worker.unref();
  port1.unref();

  function request(action, changes, timeout) {
    if (fault) throw fault;
    const signal = new Int32Array(new SharedArrayBuffer(4));
    port1.postMessage({action, changes, signal});
    if (Atomics.wait(signal, 0, 0, timeout) === 'timed-out')
      throw fail('MongoDB storage timed out. Reconnecting automatically.');
    const response = receiveMessageOnPort(port1)?.message;
    if(response?.code==='REVIEWER_RETENTION_LIMIT') throw Object.assign(Error(response.error),{code:response.code});
    if (!response || response.error)
      throw fail(response?.error ?? 'MongoDB storage response was unavailable.');
    return response;
  }

  function control(action, input) {
    if (fault) return Promise.reject(fault);
    return new Promise((resolve,reject)=>{
      const {port1:result,port2:reply}=new MessageChannel();
      // A full administrator snapshot can take longer than a control command.
      const deadline=(admin && action==='refresh') || action==='deployment-snapshot'?230_000:15_000;
      const timeout=setTimeout(()=>finish(reject,Error('MongoDB control request timed out')),deadline);
      function finish(callback,value) {
        clearTimeout(timeout);
        result.close();
        callback(value);
      }
      result.once('message',response=>response.error
        ? finish(reject,Object.assign(Error(response.error),{code:response.code})) : finish(resolve,response));
      port1.postMessage({action,changes:input,reply},[reply]);
    });
  }

  return {
    load:() => request('load', undefined, 240_000),
    commit:changes => request('commit', changes, 12_000),
    failure:() => fault,
    control,
  };
}
