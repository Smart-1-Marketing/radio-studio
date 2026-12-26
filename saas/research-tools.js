// Extract whole sentences, retaining qualifiers and prices. Never infer claims
// or visit links from the supplied document.
export function factKind(text) {
  if (/\b(?:terms apply|restrictions|exclusions|only valid|valid only|limit(?:ed to)?|one per|expires?|subject to|while supplies last|conditions apply|minimum|must be|cannot be combined|no purchase)\b/i.test(text)) return 'Terms';
  if (/\b(?:call|text us|email|visit us|phone|contact|book online|order online|reservations?)\b|\d{3}[ .-]\d{4}|https?:\/\/|www\.|\S+@\S+/i.test(text)) return 'Contact';
  if (/\b(?:save|deal|discount|special|free|sale|buy|off)\b|[%$]/i.test(text)) return 'Promotion';
  if (/\b(?:open|closed|hours|weekends?|weekdays?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|daily)\b|\b\d{1,2}:\d\d\b/i.test(text)) return 'Hours';
  if (/\b(?:located|location|serving|neighborhood|downtown|based in|street|avenue|road|boulevard)\b/i.test(text)) return 'Location';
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

export function setupResearch({company,notes,offer,apply,website}) {
  const byId=id=>document.getElementById('research-'+id);
  const dialog=byId('dialog');
  if (!dialog?.showModal) return;
  const open=byId('open');
  const web=byId('web');
  const site=byId('site');
  const domain=byId('domain');
  const homepage=byId('homepage');
  const paste=byId('paste');
  const modes=[site,paste,web].filter(Boolean);
  const toggle=panel=>byId('choose-'+panel.id.replace('research-',''));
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
  let choices=[],active,pending;
  const saved=new Map();
  function review() {
    const texts=choices.filter(row=>row.input.checked).sort((a,b)=>a.index-b.index).map(row=>row.text);
    const value=appendFacts(offer.value,texts);
    const tooLong=value.length>offer.maxLength;
    count.textContent=tooLong?'Select fewer lines to fit your brief.':texts.length?texts.length+' selected · '+value.length+' / '+offer.maxLength+' characters':'Select at least one fact.';
    add.disabled=!texts.length || tooLong;
    return value;
  }
  function show(rows,message='',keep=false,url='') {
    const previous=new Set(keep?choices.filter(row=>row.input.checked).map(row=>row.text):[]);
    homepage.hidden=!url;
    if (url) {
      homepage.href=url;
      homepage.textContent='Source · '+new URL(url).hostname+' ↗';
    } else {
      homepage.removeAttribute('href');
      homepage.textContent='';
    }
    saved.set(active,{rows,message,url});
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
  function extract(text,keep=false,url='') {
    const {rows,skipped}=extractFacts(text,company()+' '+offer.value);
    show(rows,!text.trim()&&!url?'':skipped || text.length>=12000?'Some details may be missing. Paste a shorter excerpt and check all terms.':
      !rows.length?(url?'No readable details found. Try Paste text.':'Try pasting a few shorter sentences.'):rows.some(row=>row.suggested)?
        'Suggested details reflect common topics and your brief. Check dates and restrictions before adding them.':'',keep,url);
  }
  function busy(searching) {
    domain.readOnly=byId('import').disabled=searching;
    if (web) query.readOnly=go.disabled=searching;
    for (const panel of modes) {
      panel.setAttribute('aria-busy',String(searching && panel===active));
      toggle(panel).disabled=searching && active===web;
    }
  }
  function stop() {
    pending?.abort();
    pending=null;
    busy(false);
  }
  function method(panel) {
    if (active!==panel) {
      if (pending) {
        stop();
        saved.delete(active);
      }
      const old=saved.get(active);
      if (old) old.choices=choices;
      active=panel;
      for (const option of modes) {
        option.hidden=option!==panel;
        toggle(option).setAttribute('aria-pressed',String(option===panel));
      }
      const last=saved.get(panel);
      choices=last?.choices || [];
      if (panel===paste) extract(source.value,true);
      else show(last?.rows || [],last?.message,true,last?.url);
    }
    panel.querySelector('input,textarea').focus();
  }
  open.hidden=false;
  open.onclick=()=>{
    source.value=notes() || '';
    domain.value=website?.() || '';
    useNotes.hidden=true;
    if (web) query.value=company();
    dialog.showModal();
    method(source.value.trim()?paste:site);
    dialog.scrollTop=0;
  };
  byId('cancel').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    stop();
    if (web) query.value='';
    source.value=domain.value='';
    show([]);
    saved.clear();
    active=null;
  };
  useNotes.onclick=()=>{
    source.value=notes();
    useNotes.hidden=true;
    extract(source.value);
    source.focus();
  };
  source.oninput=()=>{
    useNotes.hidden=Boolean(source.value.trim()) || !notes();
    extract(source.value,true);
  };
  list.onchange=review;
  add.onclick=()=>{
    const value=review();
    if (add.disabled) return;
    const host=active===site && !homepage.hidden?new URL(homepage.href).hostname:'';
    dialog.close();
    apply(value,host);
  };
  for (const option of modes) toggle(option).onclick=()=>method(option);
  domain.oninput=()=>show([]);
  site.onsubmit=async event=>{
    event.preventDefault();
    if (pending) return;
    let website;
    try {
      const value=domain.value.trim();
      const url=new URL(/^https?:\/\//i.test(value)?value:'https://'+value);
      if (!url.hostname.includes('.') || url.username || url.password || url.port || value.includes('\\')) throw new Error();
      website=url.hostname;
    } catch {
      show([],'Enter a public business website like junipercoffee.com.');
      domain.focus();
      return;
    }
    domain.value=website;
    await request('/research/site',{website},'Reading the public homepage…',data=>{
      const url=new URL(data.url);
      if (url.protocol!=='https:' || url.username || url.password || typeof data.text!=='string') throw new Error();
      extract(data.text,false,url.href);
    });
  };
  if (web) {
    query.oninput=()=>show([]);
    web.onsubmit=async event=>{
      event.preventDefault();
      if (pending || !query.value.trim()) return;
      const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
      await request('/research',{query:query.value,request_id:id},'Looking for facts with sources. Closing now still uses this attempt.',data=>{
        show(data.facts,data.facts.length?'Check the linked sources for the right business and location.':
          'No cited facts found. Add a city or paste text instead.');
      });
    };
  }
  async function request(path,fields,message,render) {
    const controller=new AbortController();
    pending=controller;
    busy(true);
    show([],message);
    try {
      const response=await fetch(path,{method:'POST',redirect:'error',signal:controller.signal,
        body:new URLSearchParams(fields)});
      const data=await response.json();
      if (controller!==pending) return;
      if (!response.ok) return show([],data.error || 'Could not find business facts. Try Paste text.');
      render(data);
    } catch {
      if (pending===controller) show([],'Check your connection and sign-in, or try Paste text.');
    } finally {
      if (pending===controller) {
        busy(false);
        pending=null;
      }
    }
  }
}
