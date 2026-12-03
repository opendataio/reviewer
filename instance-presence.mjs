import { instanceCleanupIDs } from './instance-policy.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { mongoControl, stateDir, storage, storageFailure } from './store.mjs';

const heartbeatInterval=5000;
const hash=value=>createHash('sha256').update(value).digest('hex');

function machineIdentity(name) {
  try {
    if (process.platform==='darwin') {
      const output=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],
        {encoding:'utf8',timeout:1000,stdio:['ignore','pipe','ignore']});
      const uuid=output.match(/"IOPlatformUUID"\s*=\s*"([\da-f-]+)"/i)?.[1];
      if (uuid) return uuid;
    }
    if (process.platform==='linux') {
      const id=readFileSync('/etc/machine-id','utf8').trim();
      if (id) return id;
    }
  } catch {}
  return name.toLowerCase();
}

export function instancePresence({mode,port,version}) {
  const unavailable={available:false,instances:[],machineCount:0,onlineMachineCount:0,onlineInstanceCount:0};
  if (storage!=='mongodb') return {start(){},cleanup:async()=>{throw Error('实例清理需要 MongoDB');},snapshot:async()=>({...unavailable,reason:'sqlite'})};

  const machine=hostname();
  const machineId=hash(process.platform+'\0'+machineIdentity(machine));
  const id=hash([machineId,realpathSync(stateDir),port].join('\0'));
  const identity={id,machineId,machine,mode,port,version,pid:process.pid,platform:process.platform,
    startedAt:new Date(Date.now()-process.uptime()*1000).toISOString()};
  let running=false;
  let reportedError=false;
  async function beat() {
    if (running || storageFailure()) return {status:'skipped',summary:'unavailable'};
    running=true;
    try {
      await mongoControl('instance-heartbeat',identity);
      reportedError=false;
    } catch (error) {
      if (!reportedError) console.error('Reviewer instance heartbeat:',error.message);
      reportedError=true;
      return {status:'failed',summary:'failed'};
    } finally { running=false; }
  }
  return {
    start(schedule) {
      if (schedule) {schedule('instanceHeartbeat',heartbeatInterval,beat);return;}
      void beat();
      setInterval(()=>void beat(),heartbeatInterval).unref();
    },
    async cleanup(ids) {
      return mongoControl('cleanup-instances',{ids:instanceCleanupIDs(ids),currentId:id});
    },
    async snapshot() {
      try {
        const {instances}=await mongoControl('list-instances',{});
        const online=instances.filter(row=>row.online);
        return {available:true,currentId:id,instances,
          machineCount:new Set(instances.map(row=>row.machineId)).size,
          onlineMachineCount:new Set(online.map(row=>row.machineId)).size,onlineInstanceCount:online.length};
      } catch {
        return {...unavailable,reason:'unreachable'};
      }
    },
  };
}
