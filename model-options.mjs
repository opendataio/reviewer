import { readFileSync } from 'node:fs';
import { localConfig, runtime } from './local-config.mjs';
const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

function codexCatalog() {
  let models = [];
  try {
    const cached = JSON.parse(readFileSync(runtime.codexCatalogPath, 'utf8'));
    if (Array.isArray(cached.models)) models = cached.models;
  } catch {}
  const options = models.flatMap(model => {
    if (model?.visibility !== 'list' || typeof model.slug !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,79}$/.test(model.slug) ||
        typeof model.display_name !== 'string' || !Array.isArray(model.supported_reasoning_levels)) return [];
    const supported = efforts.filter(effort => model.supported_reasoning_levels.some(level => level?.effort === effort));
    if (!supported.length) return [];
    return [{ id: model.slug, name: model.display_name, efforts: supported,
      defaultEffort: supported.includes(model.default_reasoning_level) ? model.default_reasoning_level : supported[0] }];
  });
  for (const model of localConfig.models) if (!options.some(item=>item.id===model.id)) options.push(model);
  if (!options.some(item=>item.id==='default')) options.push({id:'default',name:'Codex CLI default',
    efforts:['low','medium','high'],defaultEffort:'medium'});
  return options;
}

export const codexModels = codexCatalog();
