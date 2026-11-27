import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const state = resolve(process.argv[2] || process.env.REVIEWER_STATE || '.reviewer');
const config = resolve(process.env.REVIEWER_CONFIG || resolve(state, 'config.json'));
await mkdir(state, {recursive:true,mode:0o700});
await mkdir(dirname(config), {recursive:true,mode:0o700});
try {
  const template=await readFile(new URL('./config.example.json', import.meta.url));
  await writeFile(config,template,{flag:'wx',mode:0o600});
  console.log('Created '+config);
} catch (error) {
  if (error.code!=='EEXIST') throw error;
  console.log('Using existing configuration '+config);
}
