import {messages as en} from './locale-en.js';
import {messages as zh} from './locale-zh.js';
let preferred=navigator.language || 'en';
try {preferred=localStorage.getItem('reviewer-cloud-language') || preferred;} catch {}
let language=preferred.startsWith('zh')?'zh':'en';
let session={authenticated:false};
let messageKey='';
let pending=false;
const $=selector=>document.querySelector(selector);
const text=key=>(language==='en'?en:zh)['cloud.'+key];
function render() {
  document.title=text('pageTitle');
  document.documentElement.lang=language==='zh'?'zh-CN':'en';
  $('[id=language]').textContent=text('languageButton');
  $('#language').setAttribute('aria-label',text('language'));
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
