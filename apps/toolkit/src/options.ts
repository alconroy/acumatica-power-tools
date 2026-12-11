import { readManagedPolicy } from '../../../packages/core/src/chrome';
import { PROMPT_PRESETS } from './prompts';
import { STORE_LINKS, STORE_NAMES, WEBSITE, otherStores, primaryStore, type Tool } from './tool-links';
import { applyTheme, watchTheme } from './theme';
import { INVENTORY_COLORS_KEY, INVENTORY_COLOR_DEFAULTS, INVENTORY_COLOR_KINDS, applyInventoryColors, watchInventoryColors, type InventoryColorKind, type InventoryColors } from './inventory-colors';
const preset=document.querySelector<HTMLSelectElement>('#preset')!, prompt=document.querySelector<HTMLTextAreaElement>('#prompt')!;
const experimental=document.querySelector<HTMLInputElement>('#experimental')!, redactForAi=document.querySelector<HTMLInputElement>('#redact-for-ai')!;
const redactDesc=document.querySelector<HTMLElement>('#redact-desc'), experimentalDesc=document.querySelector<HTMLElement>('#experimental-desc');
const status=document.querySelector<HTMLElement>('#status')!, dirty=document.querySelector<HTMLElement>('#dirty')!, preview=document.querySelector<HTMLElement>('#prompt-preview')!;
const PLACEHOLDERS=['screenId','screenName','ui','environment','url'];
const SAMPLE:Record<string,string>={screenId:'SO301000',screenName:'Sales Orders',ui:'Modern',environment:'Northwind Fire',url:'https://erp.example/acumatica/Main?ScreenId=SO301000'};
let managedRedaction=false, managedDisableExperimental=false;
let saved={prompt:'',experimental:false,redactForAi:false};
for(const entry of [...PROMPT_PRESETS,{id:'custom',name:'Custom (write your own)',text:''}]) {
  const option=document.createElement('option');option.value=entry.id;option.textContent=entry.name;preset.append(option);
}
const match=()=>{preset.value=PROMPT_PRESETS.find(entry=>entry.text===prompt.value)?.id||'custom';};
const renderPreview=()=>{
  preview.replaceChildren(...prompt.value.split(/(\{[^{}]+\})/).filter(Boolean).map(part=>{
    const key=part.slice(1,-1);
    if(part.startsWith('{')&&PLACEHOLDERS.includes(key)){const mark=document.createElement('mark');mark.textContent=SAMPLE[key];mark.title='{'+key+'}';return mark;}
    return document.createTextNode(part);
  }));
};
const snapshot=()=>({prompt:prompt.value.trim(),experimental:managedDisableExperimental?false:experimental.checked,redactForAi:managedRedaction?true:redactForAi.checked});
const refresh=()=>{const now=snapshot();dirty.hidden=now.prompt===saved.prompt&&now.experimental===saved.experimental&&now.redactForAi===saved.redactForAi;if(!dirty.hidden&&status.textContent==='Settings saved.')status.textContent='';renderPreview();};
preset.addEventListener('change',()=>{const entry=PROMPT_PRESETS.find(item=>item.id===preset.value);if(entry)prompt.value=entry.text;refresh();});
prompt.addEventListener('input',()=>{match();refresh();});
experimental.addEventListener('change',refresh);
redactForAi.addEventListener('change',refresh);
document.querySelectorAll<HTMLButtonElement>('[data-placeholder]').forEach(button=>button.addEventListener('click',()=>{
  const token='{'+button.dataset.placeholder+'}';prompt.focus();prompt.setRangeText(token,prompt.selectionStart,prompt.selectionEnd,'end');prompt.dispatchEvent(new Event('input'));
}));
document.querySelector('#reset')!.addEventListener('click',()=>{prompt.value=PROMPT_PRESETS[0].text;match();refresh();status.textContent='Default prompt restored. Select Save settings to apply.';});
document.querySelector('form')!.addEventListener('submit',event=>{
  event.preventDefault();const text=prompt.value.trim();
  if(!text){status.textContent='Enter a prompt before saving.';return;}
  const next=snapshot();
  void chrome.storage.local.set({aiPrompt:text,experimentalClassicResolver:next.experimental,redactForAi:next.redactForAi})
    .then(()=>{saved=next;status.textContent='Settings saved.';refresh();}).catch(error=>{status.textContent=String(error);});
});
void Promise.all([chrome.storage.local.get(['aiPrompt','experimentalClassicResolver','redactForAi']),readManagedPolicy()]).then(([settings,managed])=>{
  managedRedaction=managed.redactForAi===true;
  managedDisableExperimental=managed.experimentalClassicResolver===false;
  prompt.value=typeof settings.aiPrompt==='string'?settings.aiPrompt:PROMPT_PRESETS[0].text;match();
  experimental.checked=managedDisableExperimental?false:settings.experimentalClassicResolver===true;
  experimental.disabled=managedDisableExperimental;
  if(managedDisableExperimental&&experimentalDesc)experimentalDesc.textContent='Disabled by your organization administrator.';
  redactForAi.checked=managedRedaction?true:settings.redactForAi===true;
  redactForAi.disabled=managedRedaction;
  if(managedRedaction&&redactDesc)redactDesc.textContent='Enforced by your organization administrator. Masks sensitive data locally before Copy for AI in Inspect and Upgrade Test.';
  saved=snapshot();refresh();
}).catch(error=>{status.textContent=String(error);});
const themeInputs=document.querySelectorAll<HTMLInputElement>('input[name=theme]');
// Customizations colours are applied and saved as soon as one is picked, like Appearance; they are not part of Save settings.
let chosenColors:InventoryColors={};
const colorInput=(kind:InventoryColorKind)=>document.querySelector<HTMLInputElement>('#color-'+kind)!;
// A kind left at its default shows the current appearance's built-in colour, read from the style sheet.
const builtInColor=(kind:InventoryColorKind)=>{const value=getComputedStyle(document.documentElement).getPropertyValue('--cz-'+kind).trim().toLowerCase();return /^#[0-9a-f]{6}$/.test(value)?value:INVENTORY_COLOR_DEFAULTS[kind];};
const showColors=(colors:InventoryColors)=>{chosenColors=applyInventoryColors(colors);for(const kind of INVENTORY_COLOR_KINDS)colorInput(kind).value=chosenColors[kind]??builtInColor(kind);};
const saveColors=()=>{void Promise.resolve(chrome.storage.local.set({[INVENTORY_COLORS_KEY]:chosenColors})).catch(error=>{status.textContent=String(error);});};
for(const kind of INVENTORY_COLOR_KINDS){
  // Dragging in the picker previews live; letting go saves.
  colorInput(kind).addEventListener('input',()=>{applyInventoryColors({...chosenColors,[kind]:colorInput(kind).value});});
  colorInput(kind).addEventListener('change',()=>{showColors({...chosenColors,[kind]:colorInput(kind).value});saveColors();});
}
document.querySelector('#reset-colors')!.addEventListener('click',()=>{showColors({});saveColors();});
showColors({});
watchInventoryColors(showColors);
watchTheme(theme=>{themeInputs.forEach(input=>{input.checked=input.value===theme;});showColors(chosenColors);});
themeInputs.forEach(input=>input.addEventListener('change',()=>{applyTheme(input.value);void chrome.storage.local.set({theme:input.value});showColors(chosenColors);}));
const links=[...document.querySelectorAll<HTMLAnchorElement>('.index a')];
const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
  for(const entry of entries) if(entry.isIntersecting) links.forEach(link=>link.setAttribute('aria-current',String(link.hash==='#'+entry.target.id)));
},{rootMargin:'0px 0px -70% 0px'}):null;
document.querySelectorAll('.ledger').forEach(section=>observer?.observe(section));
document.querySelector('#version')!.textContent=chrome.runtime.getManifest().version;
// Each tool card opens this browser's store; the line below it lists the other stores.
const store=primaryStore(chrome.runtime.getManifest());
for(const tool of ['trace','audit'] as Tool[]){
  const card=document.querySelector<HTMLAnchorElement>('#'+tool+'-tool')!;card.href=STORE_LINKS[tool][store];card.querySelector('.store')!.textContent=STORE_NAMES[store];
  const also=document.querySelector<HTMLElement>('.also[data-tool="'+tool+'"]')!;also.replaceChildren('Also on ');
  otherStores(store).forEach((other,index)=>{const link=document.createElement('a');link.href=STORE_LINKS[tool][other];link.target='_blank';link.rel='noopener noreferrer';link.textContent=STORE_NAMES[other];also.append(...(index?[' and ',link]:[link]));});
}
document.querySelector<HTMLAnchorElement>('#website')!.href=WEBSITE;
