import {addToolPaths} from './connection-tools.mjs';
import { access } from 'node:fs/promises';
import {deployedRelease} from './version.mjs';
import {commitPattern,readUpdateFile} from './release-update.mjs';
import {pathToFileURL} from 'node:url';
import { resolve } from 'node:path';
import {applyDeploymentProfile} from './deployment-profile.mjs';

const state=resolve(process.argv[2] || process.env.REVIEWER_STATE || '.reviewer');
const config=resolve(process.env.REVIEWER_CONFIG || resolve(state,'config.json'));
try {
  await access(config);
} catch (error) {
  if (error.code!=='ENOENT') throw error;
  console.error('Reviewer configuration is missing. Run npm run setup first.');
  process.exit(1);
}
try {
  process.loadEnvFile(resolve(state,'connections.env'));
} catch (error) {
  if (error.code!=='ENOENT') throw error;
}
await applyDeploymentProfile(state,process.env);
if(process.env.REVIEWER_MODE!=='admin') addToolPaths(state);
process.env.REVIEWER_STATE=state;
process.env.REVIEWER_CONFIG=config;
const selected=await readUpdateFile(state,'active-release',null);
const managed=selected && commitPattern.test(selected.commit)?resolve(state,'managed-releases',selected.commit):null;
const current=managed?await deployedRelease():null;
const target=managed && selected.commit!==current?.version.commit?await deployedRelease(managed):null;
if (target?.version.commit===selected?.commit && target?.version.commit &&
    (!current || Date.parse(target.version.committedAt)>=Date.parse(current.version.committedAt))) {
  await import(pathToFileURL(resolve(managed,'start.mjs')).href);
} else if(process.env.REVIEWER_STORAGE==='mongodb') {
  const {supervise}=await import('./service-supervisor.mjs');
  const service=supervise();
  for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>void service.stop());
  process.exitCode=await service.done;
} else await import('./server.mjs');
