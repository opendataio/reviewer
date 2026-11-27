import { readFile, writeFile, rename } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { stateDir } from './store.mjs';
import { launchTarget, port, runtime } from './local-config.mjs';

const definitions={
  slack:{ app:['SLACK_APP_TOKEN',/^xapp-[\w-]+$/], bot:['SLACK_BOT_TOKEN',/^xoxb-[\w-]+$/],
    members:['SLACK_USER_IDS',/^[UW][A-Z0-9]{3,}(?:,[UW][A-Z0-9]{3,})*$/] },
  doubao:{ key:['ARK_API_KEY',/^[\w.-]{8,500}$/], model:['ARK_MODEL',/^[\w./:-]{2,160}$/] },
  buildkite:{ token:['BUILDKITE_API_TOKEN',/^[\w.-]{8,500}$/] },
  jira:{email:['REVIEWER_JIRA_EMAIL',/^[a-zA-Z0-9.+_-]+@[a-zA-Z0-9.-]+$/],
    token:['REVIEWER_JIRA_TOKEN',/^[A-Za-z0-9._+=/-]{8,800}$/]},
};
let saving=false;
export async function saveConnection(app, input) {
  const fields=definitions[app];
  if (!fields || saving) throw Error('当前无法保存连接');
  saving=true;
  try {
    const target=join(stateDir,'connections.env');
    let text=await readFile(target,'utf8').catch(error=>{if (error.code==='ENOENT') return '';throw error;});
    let changed=0;
    for (const [key,[name,pattern]] of Object.entries(fields)) {
      let value=String(input[key] ?? '').trim();
      if (key==='members') value=value.split(/[\s,]+/).filter(Boolean).join(',');
      if (!value) continue;
      if (value.length>1200 || !pattern.test(value)) throw Error('连接字段格式无效 · '+name);
      const line=new RegExp('^\\s*(?:export +)?'+name+'\\s*=.*$','gm');
      text=text.replace(line,'').trimEnd()+'\n'+name+'='+value+'\n';
      changed++;
    }
    if (!changed) throw Error('请填写要保存的连接字段');
    const temp=target+'.tmp-'+process.pid;
    await writeFile(temp,text,{mode:0o600,flag:'wx'});
    await rename(temp,target);
    const launch=process.platform==='darwin' && launchTarget();
    if (launch && !process.env.REVIEWER_NO_BACKGROUND && port===runtime.port) {
      setTimeout(()=>execFile('/bin/launchctl',['kickstart','-k',launch],
        {timeout:10000},()=>{}),500);
    }
  } finally {saving=false;}
}
