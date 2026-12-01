const copy={
  en:{eyebrow:'Cloud administrator',loginTitle:'Sign in to your workspace',loginIntro:'Manage Reviewer from your computer or phone.',
    setupTitle:'Connect your workspace',setupIntro:'Use the MongoDB connection shared with your execution service.',
    username:'Username',password:'Password',signIn:'Sign in',signOut:'Sign out',loading:'Loading…',
    databaseHelp:'Connect to the same MongoDB database as your execution service. It continues to run reviews and GitHub actions.',
    connectionString:'MongoDB connection string',showConnection:'Show connection string',savedHelp:'A connection is saved. Leave this field empty to reconnect, or enter a new connection to replace it.',
    secretHelp:'The server encrypts this connection with its deployment key. The saved credentials are never sent back to this browser.',
    connect:'Test and save connection',reconnect:'Reconnect',openWorkspace:'Open workspace →',connected:'Connected · reviewer database',
    disconnected:'Not connected',connecting:'Testing connection…',saved:'Connected. Your connection is saved securely.',
    footer:'This console sends requests through MongoDB. Your execution service handles the work.',
    loginError:'Invalid username or password.',rateError:'Too many login attempts. Try again in 15 minutes.',
    connectError:'Could not connect. Check the connection string, database permissions, TLS certificates and server IP allowlist.',
    networkError:'The server could not be reached. Please try again.',sessionError:'Please sign in again.',
    uriError:'Use a MongoDB TLS connection string. Percent-encode special characters in credentials.',
    waiting:'The server is connecting. Please wait.',},
  zh:{eyebrow:'云端管理员',loginTitle:'登录审查工作台',loginIntro:'在电脑和手机上管理 Reviewer。',setupTitle:'连接审查工作台',
    setupIntro:'连接到与执行服务共用的 MongoDB。',username:'用户名',password:'密码',signIn:'登录',signOut:'退出登录',loading:'正在读取…',
    databaseHelp:'请连接执行服务使用的同一个 MongoDB 数据库。审查和 GitHub 操作继续由执行服务完成。',
    connectionString:'MongoDB 连接信息',showConnection:'显示连接信息',savedHelp:'已保存连接。留空可重新连接，输入新连接可替换当前配置。',
    secretHelp:'服务器使用部署密钥加密保存连接信息，不会向浏览器返回已保存的凭证。',connect:'测试并保存连接',reconnect:'重新连接',
    openWorkspace:'打开工作台 →',connected:'已连接 · reviewer 数据库',disconnected:'尚未连接',connecting:'正在测试连接…',saved:'连接成功，配置已加密保存。',
    footer:'此控制台通过 MongoDB 提交请求，由执行服务完成实际任务。',loginError:'用户名或密码不正确。',rateError:'登录尝试过多，请在 15 分钟后重试。',
    connectError:'连接失败，请检查连接信息、数据库权限、TLS 证书和服务器 IP 白名单。',networkError:'无法连接服务器，请重试。',
    sessionError:'请重新登录。',uriError:'请使用启用 TLS 的 MongoDB 连接信息，并对凭证中的特殊字符进行百分号编码。',waiting:'服务器正在连接，请稍候。',},
};
let preferred=navigator.language || 'en';
try {preferred=localStorage.getItem('reviewer-cloud-language') || preferred;} catch {}
let language=preferred.startsWith('zh')?'zh':'en';
let session={authenticated:false};
let messageKey='';
let pending=false;
const $=selector=>document.querySelector(selector);
const text=key=>copy[language][key];
function render() {
  document.documentElement.lang=language==='zh'?'zh-CN':'en';
  $('[id=language]').textContent=language==='zh'?'EN':'中文';
  $('#language').setAttribute('aria-label',language==='zh'?'Switch to English':'切换中文');
  for (const node of document.querySelectorAll('[data-copy]')) node.textContent=text(node.dataset.copy);
  $('#title').textContent=text(session.authenticated?'setupTitle':'loginTitle');
  $('#intro').textContent=text(session.authenticated?'setupIntro':'loginIntro');
  $('#login').hidden=session.authenticated;
  $('#database').hidden=!session.authenticated;
  $('#account').textContent=session.username || '';
  $('#connection').textContent=text(session.connecting?'connecting':session.connected?'connected':'disconnected');
  $('#indicator').classList.toggle('connected',session.connected===true);
  $('#saved-help').hidden=!session.configured;
  $('#uri').required=!session.configured;
  $('#workspace').hidden=!session.connected;
  $('#connect').textContent=text(pending?'connecting':session.configured && !$('#uri').value?'reconnect':'connect');
  $('#message').hidden=!messageKey;
  $('#message').textContent=messageKey?text(messageKey):'';
  $('#message').classList.toggle('success',messageKey==='saved');
  for (const button of document.querySelectorAll('form button')) button.disabled=pending || session.connecting===true;
  $('#logout').disabled=pending;
}
async function request(path,data) {
  const response=await fetch('/admin/'+path,{method:data===undefined?'GET':'POST',credentials:'same-origin',
    headers:data===undefined?{}:{'Content-Type':'application/json','x-reviewer-csrf':session.csrf || ''},
    body:data===undefined?undefined:JSON.stringify(data)});
  const result=await response.json();
  if (!response.ok) {
    if (response.status===401 && path!=='login') {session={authenticated:false};$('#uri').value='';$('#password').value='';}
    const error=Error();error.status=response.status;throw error;
  }
  return result;
}
async function refresh() {
  const next=await request('session');
  if (session.authenticated && !next.authenticated) {
    $('#uri').value='';$('#password').value='';$('#show-uri').checked=false;$('#uri').type='password';
  }
  session=next;$('#loading').hidden=true;render();
}
$('#language').addEventListener('click',()=>{language=language==='zh'?'en':'zh';try {localStorage.setItem('reviewer-cloud-language',language);} catch {}render();});
$('#show-uri').addEventListener('change',()=>{$('#uri').type=$('#show-uri').checked?'text':'password';});
$('#uri').addEventListener('input',()=>{if (!pending) render();});
$('#login').addEventListener('submit',async event=>{
  event.preventDefault();pending=true;messageKey='';render();
  const password=$('#password').value;$('#password').value='';
  try {await request('login',{username:$('#username').value,password});await refresh();}
  catch (error) {messageKey=error.status===429?'rateError':error.status===401?'loginError':'networkError';}
  finally {pending=false;render();}
});
$('#database-form').addEventListener('submit',async event=>{
  event.preventDefault();pending=true;messageKey='';render();
  const uri=$('#uri').value.trim();$('#uri').value='';$('#uri').type='password';$('#show-uri').checked=false;
  try {await request('database',{uri});await refresh();messageKey='saved';}
  catch (error) {messageKey=error.status===401?'sessionError':error.status===409?'waiting':error.status===400?'connectError':'networkError';}
  finally {pending=false;render();}
});
$('#logout').addEventListener('click',async()=>{
  try {await request('logout',{});session={authenticated:false};$('#uri').value='';$('#password').value='';$('#show-uri').checked=false;$('#uri').type='password';messageKey='';render();}
  catch {messageKey='networkError';render();}
});
await refresh().catch(()=>{messageKey='networkError';$('#loading').hidden=true;render();});
setInterval(()=>{if (!pending) void refresh().catch(()=>{});},10000);
