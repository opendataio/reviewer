import { importConfiguration, configTransferLimit } from './config-transfer.mjs';
import { gh, viewer } from './github.mjs';
import { get, put } from './store.mjs';

const fileName='reviewer-settings.json';
const repoPattern=/^(?:https:\/\/github\.com\/)?([a-z\d](?:[a-z\d-]{0,38})\/[\w.-]{1,100}?)\/?$/i;
const missing=error=>error.message==='GitHub 404';
const sameRepo=(left,right)=>left?.toLowerCase()===right.toLowerCase();

export function backupSettings() {
  return get('config','githubBackup') || {repo:''};
}

export function saveBackupSettings(value) {
  if (typeof value!=='string') throw Error('请输入 GitHub 仓库地址');
  const input=value.trim();
  const repo=input.match(repoPattern)?.[1].replace(/\.git$/i,'') ?? '';
  if (input && (!repo || ['', '.', '..'].includes(repo.split('/')[1]))) throw Error('请输入 GitHub 仓库地址');
  return put('config','githubBackup',{repo});
}

async function privateRepository(create) {
  const configured=backupSettings().repo;
  const login=(await viewer()).login;
  const repo=configured || login+'/reviewer_cfg';
  const [owner,name]=repo.split('/');
  const endpoint='repos/'+repo;
  const current=await gh(endpoint).catch(error=>{if (!missing(error)) throw error;});
  let info=current;
  if (!info) {
    if (!create || !sameRepo(owner,login)) throw Error('找不到备份仓库，或当前账号没有访问权限');
    try {
      info=await gh('user/repos',{name,private:true,auto_init:true});
    } catch (error) {
      if (error.message!=='GitHub 422') throw error;
      info=await gh(endpoint).catch(lookup=>{throw missing(lookup)?error:lookup;});
    }
  }
  if (!sameRepo(info.full_name,repo) || info.private!==true || info.visibility!=='private')
    throw Error('配置备份仅支持 GitHub 私有仓库');
  return {configured,repo,branch:info.default_branch,id:info.id};
}

async function readBackup(repo,branch) {
  const endpoint='repos/'+repo+'/contents/'+fileName;
  const file=await gh(endpoint+'?ref='+encodeURIComponent(branch)).catch(error=>{if (!missing(error)) throw error;});
  if (!file) return {endpoint};
  if (file.type!=='file' || file.path!==fileName || file.encoding!=='base64' || !file.sha ||
      file.size>configTransferLimit) throw Error('无法读取 GitHub 配置备份');
  const content=Buffer.from(file.content || '','base64');
  if (content.length>configTransferLimit) throw Error('配置文件过大');
  return {endpoint,sha:file.sha,text:content.toString('utf8')};
}

function decodeBackup(text) {
  let file;
  try { file=JSON.parse(text); } catch { throw Error('配置文件的内容或格式无效'); }
  return {format:file?.format,version:file?.version,...importConfiguration(file)};
}

export async function saveGitHubBackup(file,destination) {
  const {modelAvailable,...preset}=decodeBackup(JSON.stringify(file));
  const text=JSON.stringify(preset,null,2)+'\n';
  if (Buffer.byteLength(text)>configTransferLimit) throw Error('配置文件过大');
  if (destination!==backupSettings().repo) throw Error('备份地址已更改，请重新打开备份');
  const target=await privateRepository(true);
  const {endpoint,sha,text:existing}=await readBackup(target.repo,target.branch);
  if (sha) decodeBackup(existing);
  const current=await gh('repos/'+target.repo);
  if (target.configured!==destination || destination!==backupSettings().repo || current.default_branch!==target.branch)
    throw Error('备份地址已更改，请重新打开备份');
  if (current.id!==target.id || current.private!==true || current.visibility!=='private')
    throw Error('配置备份仅支持 GitHub 私有仓库');
  if (existing!==text) await gh(endpoint,{
    message:'Back up Reviewer configuration',
    content:Buffer.from(text).toString('base64'),
    branch:target.branch,
    ...(sha?{sha}:{}),
  },false,{method:'PUT'});
  return {repo:target.repo,changed:existing!==text};
}

export async function previewGitHubBackup() {
  const {repo,branch}=await privateRepository(false);
  const {text}=await readBackup(repo,branch);
  if (text===undefined) throw Error('仓库中没有 Reviewer 配置备份');
  return {repo,file:decodeBackup(text)};
}
