// Extract whole sentences, retaining qualifiers and prices. Never infer claims
// or visit links from the supplied document.
export function factKind(text) {
  if (/\b(?:terms apply|restrictions|exclusions|only valid|valid only|limit(?:ed to)?|one per|expires?|subject to|while supplies last|conditions apply|minimum|must be|cannot be combined|no purchase)\b/i.test(text)) return 'Terms';
  if (/\b(?:call|text us|email|visit us|phone|contact|book online|order online|reservations?)\b|\d{3}[ .-]\d{4}|https?:\/\/|www\.|\S+@\S+/i.test(text)) return 'Contact';
  if (/\b(?:open|closed|hours|weekends?|weekdays?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|daily)\b|\b\d{1,2}:\d\d\b/i.test(text)) return 'Hours';
  if (/\b(?:located|location|serving|neighborhood|downtown|based in|street|avenue|road|boulevard)\b/i.test(text)) return 'Location';
  if (/\b(?:save|deal|discount|special|free|sale|buy|off)\b|[%$]/i.test(text)) return 'Promotion';
  if (/\b(?:specialize|offer|offers|provide|services?|repairs?|deliver|roast|make|bake|sell|build|design|products?)\b/i.test(text)) return 'What they offer';
  return 'Business fact';
}

export function extractFacts(raw,context='') {
  const clean=String(raw).slice(0,12000).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,' ');
  const segmenter=typeof Intl.Segmenter==='function' && new Intl.Segmenter('en',{granularity:'sentence'});
  const rows=[];
  let skipped=false;
  const seen=new Set();
  for (const line of clean.split(/[\r\n•]+/)) {
    const parts=segmenter?Array.from(segmenter.segment(line),s=>s.segment):line.split(/(?<=[.!?])\s+(?=[A-Z])/);
    for (const part of parts) {
      const text=part.trim().replace(/^[-–*]\s+/,'').replace(/\s+/g,' ');
      const key=text.toLowerCase();
      if (text.length>420) { skipped=true; continue; }
      if ((!text || text.length<4) || seen.has(key) ||
          /^(?:about us|home|our team|services|contact(?: us)?|learn more|read more|skip to content|menu|navigation|sign in|subscribe)$/i.test(text) ||
          /(?:cookie (?:policy|preferences|settings|notice)|privacy policy|all rights reserved|terms of use|^©|^copyright\b)/i.test(text)) continue;
      seen.add(key);
      if (rows.length>=80) { skipped=true; continue; }
      rows.push({text});
    }
  }
  highlights(rows,context);
  return {rows,skipped};
}

const stop=new Set('a an and or as at be by but for from has have if in is it its of on our that the their these this to us was we when where with you your'.split(' '));
const tokens=text=>new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(s=>!stop.has(s)).slice(0,60));
function similarity(a,b) {
  if (!a.size || !b.size) return 0;
  let common=0;
  for (const word of a) if (b.has(word)) common++;
  return common/Math.sqrt(a.size*b.size);
}

// Personalized TextRank. Link sentences by cosine similarity. Restart at
// specific, relevant details and diversify the three highlighted suggestions.
// No text is rewritten. Terms and near-duplicates remain available to review.
function highlights(rows,context) {
  if (rows.length<5) return;
  const topic=tokens(context);
  const words=rows.map(row=>tokens(row.text));
  const kinds=rows.map(row=>factKind(row.text));
  const weight=words.map((bag,i)=>{
    const specificity=/\d|\b(?:family|local|owned|since|award|seasonal)\b/i.test(rows[i].text);
    const value=kinds[i]==='Business fact'?1:kinds[i]==='Terms'?0.3:1.65;
    return bag.size<2?0.1:value*(specificity?1.4:1)*(1+similarity(bag,topic));
  });
  const sum=a=>a.reduce((n,x)=>n+x,0);
  const total=sum(weight);
  const prior=weight.map(v=>v/total);
  const edges=words.map((a,i)=>words.map((b,j)=>i===j?0:similarity(a,b)));
  const totals=edges.map(sum);
  let score=prior;
  for (let pass=0;pass<15;pass++) {
    const next=prior.map(v=>0.25*v);
    for (let i=0;i<rows.length;i++) {
      for (let j=0;j<rows.length;j++) {
        const affinity=totals[i]?edges[i][j]/totals[i]:prior[j];
        next[j]+=0.75*score[i]*affinity;
      }
    }
    score=next;
  }
  const selected=[];
  for (let n=0;n<3;n++) {
    let best=-1,highest=0;
    for (let i=0;i<rows.length;i++) {
      if (rows[i].suggested || words[i].size<2 || kinds[i]==='Terms') continue;
      const overlap=Math.max(0,...selected.map(j=>edges[i][j]));
      if (overlap>=0.75) continue;
      const variety=selected.some(j=>kinds[j]===kinds[i])?0.55:1;
      const value=(score[i]+prior[i])*variety*(1-overlap);
      if (value>highest) { best=i; highest=value; }
    }
    if (best<0) break;
    rows[best].suggested=true;
    selected.push(best);
  }
}

function normalized(text) {
  return text.trim().replace(/\s+/g,' ').toLowerCase().replace(/[.!?]+$/,'');
}

export function appendFacts(original,texts) {
  const lines=original.trimEnd()?[original.trimEnd()]:[];
  for (const text of texts) {
    const clean=text.trim();
    if (!clean) continue;
    if (lines.length && !/[.!?…]["”’]?$/.test(lines.at(-1))) lines[lines.length-1]+='.';
    lines.push(clean);
  }
  return lines.join(' ');
}

export function setupResearch({company,notes,offer,apply}) {
  const byId=id=>document.getElementById('research-'+id);
  const dialog=byId('dialog');
  if (!dialog?.showModal) return;
  const open=byId('open');
  const web=byId('web');
  const paste=byId('paste');
  const useNotes=byId('notes');
  const source=byId('source');
  const query=byId('query');
  const go=byId('go');
  const status=byId('status');
  const results=byId('results');
  const list=byId('list');
  const actions=byId('actions');
  const count=byId('count');
  const add=byId('apply');
  let choices=[],facts=[],searched=false,pending=null;
  function review() {
    const texts=choices.filter(row=>row.input.checked).sort((a,b)=>a.index-b.index).map(row=>row.text);
    const value=appendFacts(offer.value,texts);
    const tooLong=value.length>offer.maxLength;
    count.textContent=tooLong?'Select fewer lines to fit your brief.':texts.length?texts.length+' selected · '+value.length+' / '+offer.maxLength+' characters':'Select at least one fact.';
    add.disabled=!texts.length || tooLong;
    return value;
  }
  function show(rows,message='',keep=false) {
    const previous=new Set(keep?choices.filter(row=>row.input.checked).map(row=>row.text):[]);
    choices=[];
    list.replaceChildren();
    const first=fact=>fact.suggested || factKind(fact.text)==='Terms';
    const more=document.createElement('details');
    const summary=document.createElement('summary');
    more.append(summary);
    const collapse=rows.length>6 && rows.some(fact=>fact.suggested);
    for (const [index,fact] of rows.entries()) {
      if (!fact.text) continue;
      const card=document.createElement('div');
      const label=document.createElement('label');
      const input=document.createElement('input');
      input.type='checkbox';
      const heading=document.createElement('strong');
      const text=document.createElement('span');
      const present=normalized(offer.value).includes(normalized(fact.text));
      input.disabled=present;
      input.checked=!present && previous.has(fact.text);
      heading.textContent=factKind(fact.text)+(present?' · In brief':fact.suggested?' · Suggested':'');
      text.textContent=fact.text;
      label.append(input,heading,text);
      card.append(label);
      if (fact.url) {
        const url=new URL(fact.url);
        if (['https:','http:'].includes(url.protocol)) {
          const link=document.createElement('a');
          link.href=url.href;
          link.target='_blank';
          link.rel='noopener noreferrer';
          link.textContent='Source · '+url.hostname+' ↗';
          card.append(link);
        }
      }
      choices.push({text:fact.text,input,index});
      if (collapse && !first(fact)) {
        more.append(card);
        if (input.checked) more.open=true;
      } else list.append(card);
    }
    if (more.children.length>1) {
      summary.textContent='More details ('+(more.children.length-1)+')';
      list.append(more);
    }
    status.textContent=message;
    results.hidden=actions.hidden=!choices.length;
    review();
  }
  function extract(keep=false) {
    const {rows,skipped}=extractFacts(source.value,company()+' '+offer.value);
    show(rows,!source.value.trim()?'':skipped?'Some lines were too long or beyond 80 details. Paste a shorter excerpt and check all terms.':
      !rows.length?'Try pasting a few shorter sentences.':rows.some(row=>row.suggested)?
        'Suggested details reflect common topics and your brief. Check dates and restrictions before adding them.':'',keep);
  }
  function method(search) {
    paste.hidden=search;
    if (web) {
      web.hidden=!search;
      byId('choose-web').setAttribute('aria-pressed',String(search));
      byId('choose-paste').setAttribute('aria-pressed',String(!search));
    }
    if (search) {
      show(facts,searched&&!facts.length?'No cited facts found. Add a city or paste text instead.':'');
      query.focus();
    } else {
      extract();
      source.focus();
    }
  }
  open.hidden=false;
  open.onclick=()=>{
    useNotes.hidden=!notes();
    if (web) query.value=company();
    dialog.showModal();
    method(Boolean(web));
    dialog.scrollTop=0;
  };
  byId('cancel').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    pending?.abort();
    pending=null;
    facts=[];
    searched=false;
    if (web) {
      query.value='';
      busy(false);
    }
    source.value='';
    show([]);
  };
  useNotes.onclick=()=>{
    source.value=notes();
    useNotes.hidden=true;
    extract();
    source.focus();
  };
  source.oninput=()=>{
    useNotes.hidden=Boolean(source.value.trim()) || !notes();
    extract(true);
  };
  list.onchange=review;
  add.onclick=()=>{
    const value=review();
    if (add.disabled) return;
    dialog.close();
    apply(value);
  };
  if (!web) return;
  function busy(searching) {
    query.readOnly=searching;
    byId('choose-paste').disabled=go.disabled=searching;
    web.setAttribute('aria-busy',String(searching));
  }
  byId('choose-web').onclick=()=>method(true);
  byId('choose-paste').onclick=()=>method(false);
  query.oninput=()=>{ facts=[]; searched=false; show([]); };
  web.onsubmit=async event=>{
    event.preventDefault();
    if (pending || !query.value.trim()) return;
    const controller=new AbortController();
    pending=controller;
    busy(true);
    show([],'Looking for facts with sources. Closing now still uses this attempt.');
    try {
      const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
      const response=await fetch('/research',{method:'POST',redirect:'error',signal:controller.signal,
        body:new URLSearchParams({query:query.value,request_id:id})});
      const data=await response.json();
      if (controller!==pending) return;
      if (!response.ok) return show([],data.error || 'The search could not finish.');
      facts=data.facts;
      searched=true;
      show(facts,facts.length?'Check the linked sources for the right business and location.':
        'No cited facts found. Add a city or paste text instead.');
    } catch {
      if (pending===controller) show([],'Search is unavailable. Check your connection and sign-in, or paste text instead.');
    } finally {
      if (pending===controller) {
        busy(false);
        pending=null;
      }
    }
  };
}
