import { reusableFacts, combinedNotes } from './client-facts.js';
import { factKind } from './research-tools.js';

// Keep the basic form short. More choices appear only after there is
// something to reuse, and nothing is saved to a profile by default.
export function setupClientFacts(form) {
  const {client,advertiser,offer,keep_facts:field}=form.elements;
  const block=document.getElementById('reuse-facts');
  const title=block.querySelector('summary span');
  const list=block.querySelector('.reuse-list');
  const hint=block.querySelector('small');
  const site=block.querySelector('.reuse-site');
  const website=site.querySelector('input');
  const label=site.querySelector('span');
  const suggest=document.getElementById('reuse-suggestion');
  const matchName=name=>name.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
  const known=new Map([...client.options].filter(o=>o.dataset.notes!==undefined)
    .map(o=>[matchName(o.textContent),o]));
  const profile=()=>client.selectedOptions[0]?.dataset || {};
  let rows=[],source='',lastOffer,lastClient,checkedName='';
  const selected=()=>rows.filter(r=>r.input.checked).map(r=>r.text);
  function sync() {
    const picks=selected();
    const size=combinedNotes(profile().notes||'',picks).length;
    const over=size>2000;
    const saveSite=website.checked && !site.hidden;
    const count=picks.length+Number(saveSite);
    title.textContent=count?'Keep for future spots ('+count+')':'Keep for future spots';
    hint.textContent=over?'Choose fewer facts. The client profile holds 2,000 characters.':
      'Only checked details will be saved to the client when you save this spot. Skip one-time offers and dates.';
    hint.classList.toggle('too-long',over);
    field.value=count && !block.hidden?JSON.stringify({
      client:client.value, name:client.value==='new'?advertiser.value.trim():client.selectedOptions[0].textContent,
      facts:picks, website:saveSite?source:''
    }):'';
    field.disabled=!field.value;
    // A full profile must never prevent a commercial from being saved.
    for (const row of rows) {
      const fits=combinedNotes(profile().notes||'',[...picks,row.text]).length<=2000;
      row.input.disabled=!row.input.checked && !fits;
      row.label.title=row.input.disabled?'Not enough room in the client profile. Edit the saved facts in Clients.':'';
    }
    if (!over && rows.some(row=>row.input.disabled)) hint.textContent+=' Some lines exceed the remaining space in the client profile.';
  }
  function render(checked) {
    list.replaceChildren();
    rows=reusableFacts(offer.value,profile().notes||'').map(text=>{
      const label=document.createElement('label');
      const input=document.createElement('input');
      input.type='checkbox';
      input.checked=checked.has(text);
      const copy=document.createElement('span');
      const tag=document.createElement('strong');
      tag.textContent=factKind(text);
      copy.append(tag,text);
      label.append(input,copy);
      list.append(label);
      return {input,text,label};
    });
    lastOffer=offer.value;
    lastClient=client.value;
  }
  function update() {
    const match=client.value==='new' && known.get(matchName(advertiser.value));
    suggest.hidden=!match;
    if (match) suggest.querySelector('b').textContent=match.textContent;
    const newName=matchName(advertiser.value);
    const changed=lastClient!==client.value || (client.value==='new' && checkedName && checkedName!==newName);
    if (changed) checkedName='';
    if (changed) {
      source='';
      website.checked=false;
      block.open=false;
    }
    if (changed || lastOffer!==offer.value) render(new Set(changed?[]:selected()));
    site.hidden=!source || Boolean(profile().website);
    label.textContent=source?'Website · '+source:'';
    block.hidden=client.value==='spec' || Boolean(match) || (!rows.length && site.hidden);
    if (block.hidden) block.open=false;
    sync();
  }
  // A matching saved client can be selected without dropping an existing
  // promotion or manually edited script. The caller owns Undo.
  function match() { return known.get(matchName(advertiser.value)); }
  block.addEventListener('change',()=>{
    checkedName=matchName(advertiser.value);
    sync();
  });
  return {
    update,match,
    setSource(host) {
      if (source!==host) website.checked=false;
      source=host;
      update();
    },
    reset() {
      source='';
      website.checked=false;
      block.open=false;
      rows=[];
      lastOffer=undefined;
    },
    snapshot() { return {source,saveSite:website.checked,facts:selected()}; },
    restore(data) {
      update();
      if (!data || !Array.isArray(data.facts) || typeof data.source!=='string') return;
      source=data.source;
      checkedName=matchName(advertiser.value);
      website.checked=data.saveSite===true;
      render(new Set(data.facts));
      update();
    }
  };
}
