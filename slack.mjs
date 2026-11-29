import { localConfig } from './local-config.mjs';

const token = process.env.SLACK_APP_TOKEN;
const targets = new Set((process.env.SLACK_USER_IDS || '').split(',').map(x => x.trim()).filter(Boolean));
const connectedMembers=new Map((localConfig.slackAccounts || []).map(account=>[account.workspace,account.recipient]));
export const slackConfigured = Boolean(token && targets.size);
export const slackBridgeConfigured = connectedMembers.size>0;
export const slackStatus = { connected: false, error: '' };

export async function importSlackMentions(workspace, messages, onEvent) {
  const recipient=connectedMembers.get(workspace);
  if (!recipient || !Array.isArray(messages) || messages.length>40) throw Error('Slack 同步参数无效');
  const events=messages.map(({channel,sender,ts,mention,recipient:directRecipient,direct=false,channelName,solo=true,urls})=>{
    const at=Number(ts)*1000;
    if (!/^[CGD][A-Z0-9]{3,}$/.test(channel) || !/^[UW][A-Z0-9]{3,}$/.test(sender) || sender===recipient ||
        typeof ts!=='string' || !/^\d{10}\.\d{6}$/.test(ts) ||
        (direct===true ? !channel.startsWith('D') || directRecipient!==recipient : direct!==false || mention!==recipient) ||
        typeof solo!=='boolean' || !Array.isArray(urls) || urls.length>8 ||
        !urls.length || urls.some(url=>typeof url!=='string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d{0,8}$/.test(url)))
      throw Error('Slack 提及记录无效');
    const name=!direct && typeof channelName==='string' && /^[\p{L}\p{N}_.-]{1,80}$/u.test(channelName) ? channelName : '';
    return {channel,sender,ts,urls,at,direct,channelName:name,solo};
  });
  const now=Date.now();
  for (const event of events.sort((a,b)=>a.at-b.at)) {
    if (event.at<now-30*60000 || event.at>now+60000) continue;
    await onEvent({team_id:workspace,event_id:[workspace,event.channel,event.ts].join(':')},
      {user:event.sender,channel:event.channel,ts:event.ts,text:event.urls.join(' ')},
      {direct:event.direct,channelName:event.channelName,solo:event.solo});
  }
}

export async function slack(onEvent) {
  if (!slackConfigured) return;
  try {
    const response = await fetch('https://slack.com/api/apps.connections.open', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    if (!data.ok) throw Error(data.error || 'Slack 请求失败');
    const socket = new WebSocket(data.url);
    socket.addEventListener('message', event => {
      let packet;
      try { packet = JSON.parse(event.data); } catch { return; }
      if (packet.type === 'hello') {
        slackStatus.connected = true;
        slackStatus.error = '';
      }
      if (packet.type === 'disconnect') socket.close();
      const message = packet.payload?.event;
      const mentions=new Set([...(message?.text || '').matchAll(/<@([UW][A-Z0-9]+)>/g)].map(match=>match[1]));
      const mentioned=[...mentions].some(user=>targets.has(user));
      if (packet.type === 'events_api' && message?.user && !message.bot_id && !message.subtype &&
          !targets.has(message.user) && mentioned) {
        const solo=mentions.size===1 && !/<!(?:here|channel|everyone|subteam\^)/.test(message.text);
        try { Promise.resolve(onEvent(packet.payload, message,{solo})).catch(error => { slackStatus.error = error.message; }); }
        catch { socket.close(); return; }
      }
      if (packet.envelope_id && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ envelope_id: packet.envelope_id }));
    });
    socket.addEventListener('close', () => {
      slackStatus.connected = false;
      setTimeout(() => slack(onEvent), 5000);
    });
    socket.addEventListener('error', () => {
      slackStatus.connected = false;
      slackStatus.error = 'Socket Mode 连接中断';
      socket.close();
    });
  } catch (error) {
    slackStatus.connected = false;
    slackStatus.error = error.message;
    setTimeout(() => slack(onEvent), 60000);
  }
}
