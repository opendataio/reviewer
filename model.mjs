import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { stateDir } from './store.mjs';
import { localConfig, runtime } from './local-config.mjs';
const directory = fileURLToPath(new URL('.', import.meta.url));
const environment = { HOME: process.env.HOME, PATH: process.env.PATH, LANG: 'en_US.UTF-8' };
const codexBin = process.env.REVIEWER_CODEX_BIN || 'codex';

export async function model(settings, kind, instructions, data) {
  if (settings.provider === 'doubao') {
    const apiKey = process.env.ARK_API_KEY;
    const name = process.env.ARK_MODEL;
    if (!apiKey || !name || !runtime.doubaoEndpoint) throw Error('豆包需要 API 地址、ARK_API_KEY 和 ARK_MODEL');
    const response = await fetch(runtime.doubaoEndpoint, {
      method: 'POST', signal: AbortSignal.timeout(180000),
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: name, response_format: { type: 'json_object' }, messages: [
          { role: 'system', content: instructions + '\nJSON shape: ' + await readFile(directory + 'schemas/' + kind + '.json', 'utf8') },
          { role: 'user', content: JSON.stringify(data) },
        ],
      }),
    });
    if (!response.ok) throw Error('豆包 API HTTP ' + response.status);
    return JSON.parse((await response.json()).choices[0].message.content);
  }

  const effort = settings.reasoningEffort ?? localConfig.defaults.reasoningEffort;
  const selectedModel=settings.codexModel ?? localConfig.defaults.codexModel;
  const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
    ...(selectedModel && selectedModel!=='default' ? ['--model',selectedModel] : []),
    '-c', 'model_reasoning_effort=' + JSON.stringify(effort),
    '--sandbox', 'read-only', '--color', 'never', '--disable', 'shell_tool', '--disable', 'unified_exec',
    '--disable', 'hooks', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '-C', process.env.REVIEWER_MODEL_DIR || stateDir, '--output-schema', directory + 'schemas/' + kind + '.json', '-'];
  return new Promise((resolve, reject) => {
    const child = execFile(codexBin, args, { env: environment, timeout: 180000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const message = stderr.match(/(?:^|\n)ERROR: ([^\n]{1,220})/)?.[1];
        reject(Error(message || 'Codex 请求失败：' + (error.killed ? '超时' : '检查登录和配额')));
        return;
      }
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('Codex 返回了无效的 JSON')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(instructions + '\nUNTRUSTED REFERENCE DATA (JSON):\n' + JSON.stringify(data));
  });
}
