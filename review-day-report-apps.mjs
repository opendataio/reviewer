import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {resolveCodexBinary} from './task-agents.mjs';
import {spawn,jobSignal,accountJobBytes} from './job-context.mjs';

const atlassian='asdk_app_6a83901dde988191b3f3cefdcc19acfa';
const slack='asdk_app_69a1d78e929881919bba0dbda1f6436d';
const tools=new Set(['atlassian.getConfluenceContent','atlassian.updateConfluenceContent',
  'atlassian.executeRead','slack.slack_read_channel','slack.slack_read_thread','slack.slack_get_reactions']);

export async function withReviewDayApps(config,work) {
  const directory=await mkdtemp(join(tmpdir(),'reviewer-report-'));
  const timeout=AbortSignal.timeout(240000);
  const signal=jobSignal()?AbortSignal.any([jobSignal(),timeout]):timeout;
  let child,reader;
  try {
    child=spawn(config.binary || resolveCodexBinary(),['--disable','shell_tool','--disable','chronicle',
      '-c','apps._default.enabled=false','-c',`apps.${atlassian}.enabled=true`,
      '-c',`apps.${atlassian}.default_tools_approval_mode="writes"`,
      '-c',`apps.${atlassian}.tools.updateConfluenceContent.approval_mode="approve"`,
      '-c',`apps.${slack}.enabled=true`,
      'app-server','--listen','stdio://'],{cwd:directory,signal,stdio:['pipe','pipe','ignore']});
    child.on('error',()=>{});
    child.stdin.on('error',()=>{});
    reader=createInterface({input:child.stdout});
    const lines=reader[Symbol.asyncIterator]();
    const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
    let id=0;
    async function rpc(method,params) {
      signal.throwIfAborted();
      const current=++id;
      send({id:current,method,params});
      for (;;) {
        const line=await lines.next();
        if (line.done || line.value.length>4*1024*1024) throw Error('reportConnectorUnavailable');
        let payload;
        try {payload=JSON.parse(line.value);} catch {continue;}
        if (payload?.method && payload.id!==undefined) {
          send({id:payload.id,error:{code:-32601,message:'Unsupported request'}});
          continue;
        }
        if (payload?.id!==current) continue;
        if (payload.error || payload.result?.isError) throw Error('reportConnectorUnavailable');
        return payload.result;
      }
    }
    await rpc('initialize',{clientInfo:{name:'reviewer',title:'Reviewer',version:'0.1.0'},
      capabilities:{experimentalApi:true,requestAttestation:false}});
    send({method:'initialized',params:{}});
    const session=await rpc('thread/start',{cwd:directory,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
    const threadId=session?.thread?.id;
    if (!threadId) throw Error('reportConnectorUnavailable');
    return await work(async(tool,args)=>{
      if (!tools.has(tool)) throw Error('reportConnectorUnavailable');
      const result=await rpc('mcpServer/tool/call',{threadId,server:'codex_apps',tool,arguments:args});
      const body=result?.content?.[0]?.text;
      if (!body) throw Error('reportConnectorUnavailable');
      accountJobBytes(Buffer.byteLength(body),Buffer.byteLength(JSON.stringify(args)));
      try {return JSON.parse(body);} catch {throw Error('reportConnectorUnavailable');}
    });
  } finally {
    reader?.close();
    child?.stdin.end();
    child?.kill();
    await rm(directory,{recursive:true,force:true});
  }
}
