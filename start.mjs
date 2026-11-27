import { access } from 'node:fs/promises';
import { resolve } from 'node:path';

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
process.env.REVIEWER_STATE=state;
process.env.REVIEWER_CONFIG=config;
await import('./server.mjs');
