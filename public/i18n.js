import {messages as zh} from './locale-zh.js';
import {messages as en, legacyPhrases as phrases, substitutions as rules} from './locale-en.js';
const substitutions=rules.map(([pattern,replacement])=>[new RegExp(pattern,'g'),replacement]);
export const uiCopy = key => zh[key];
for (const [key,value] of Object.entries(zh)) if (!key.startsWith('cloud.')) phrases[value.trim()]=en[key].trim();
const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const pattern = new RegExp(Object.keys(phrases).filter(key=>key.length>1).sort((a,b)=>b.length-a.length).map(escaped).join('|'),'g');
let language='zh';
const originals=new WeakMap();
export function setLanguage(value) { language=value==='en'?'en':'zh'; }
export function text(key, locale=language) { return (locale==='en'?en:zh)[key] ?? translate(key); }
export function translate(value) {
  if (typeof value!=='string' || language!=='en') return value;
  const label=value.trim();
  if (Object.hasOwn(phrases,label)) return value.replace(label,phrases[label]);
  for (const [regex,replacement] of substitutions) value=value.replace(regex,replacement);
  return value.replace(pattern,match=>phrases[match]);
}
export function displayLanguage(root) {
  const tree=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  for(let text=tree.nextNode();text;text=tree.nextNode()) {
    const element=text.parentElement;
    if (!element || element.closest('script,style,textarea,.pr-title,code,[data-no-translate]')) continue;
    if (!originals.has(text)) originals.set(text,text.nodeValue);
    text.nodeValue=translate(originals.get(text));
  }
  for (const node of root.querySelectorAll('[aria-label],[placeholder],[title]')) {
    if (node.matches('[data-action=theme],[data-action=language]')) {
      if (node.dataset.action==='theme') node.setAttribute('aria-label',translate(node.getAttribute('aria-label')));
      continue;
    }
    const values=originals.get(node) || {};
    for (const name of ['aria-label','placeholder','title']) if (node.hasAttribute(name)) {
      values[name] ??= node.getAttribute(name);
      node.setAttribute(name,translate(values[name]));
    }
    originals.set(node,values);
  }
}
