import { normalizeForSpeech, countWords } from '../src/services/speech.js';

// Shared by the live preview and the plain HTML form submission.
export const tones = {
  conversational:'Conversational',
  playful:'Playful',
  direct:'Direct',
  custom:'My own'
};
export const lengths = [15,30,60];
export const voicePaces = {132:'Relaxed',156:'Natural',180:'Upbeat'};
export const example = {
  advertiser:'Juniper Coffee',
  offer:'Bring a friend on Saturday and get two coffees for the price of one.',
  cta:'Visit us on Oak Street before noon.'
};


const sentence = text => /[.!?…]["”’]?$/.test(text) ? text : text+'.';

// These are editorial prompts, not claims about a client. Keep each brief field
// whole, even when the copy alone takes more time than the requested slot.
export function framing(tone,offer,hook) {
  const event = /\b(?:festival|event|concert|grand opening|workshop|meet the|meet local|fair|live show|class|join us|open house|tour)\b/i.test(offer);
  const sale = /\b(?:save|deal|buy|get .+ free|sale|discount|half price|percent off)\b|%\s*off/i.test(offer);
  const booking = /\b(?:appointments?|booking|book now|consultation|schedule|estimate|inspection)\b/i.test(offer);
  const topic = event ? 'event' : sale ? 'sale' : booking ? 'booking' : 'news';
  const opening = {
    conversational:{event:'Have plans yet?',sale:'Shopping around?',booking:'Been meaning to get that on the calendar?',news:'Mind if I pass along a quick tip?'},
    playful:{event:'Your calendar just perked up.',sale:'Your wallet wants a word.',booking:'Your to-do list left a voicemail.',news:'Psst. Yes, you. The one with the radio.'},
    direct:{event:'Mark your calendar.',sale:'Check the offer before you buy.',booking:'Take it off your to-do list.',news:'Here’s what you need to know.'}
  }[tone][topic];
  const alternatives = {
    conversational:['You know who might want to hear this?','Got a minute? This one’s for you.'],
    playful:['Plot twist. The next thing on your radio is actually useful.','If your radio had eyebrows, they’d be up right now.'],
    direct:['Make a note of this.','Here’s a name to remember.']
  }[tone];
  const first = [opening,...alternatives][hook];
  const [story,bridge] = {
    event:[
      'Think about the last time a friend asked what you wanted to do together. You sent a few ideas back and forth, and somehow the conversation ended without a plan.',
      'Picture who you’d like to go with. Now you’ve got a reason to send that invitation.'
    ],
    sale:[
      'You know that moment when you’ve almost made up your mind, but you want to check one more place first? It helps to know exactly what’s on the table.',
      'Think about what you need and how it fits your budget. If the timing is right, here’s your next step.'
    ],
    booking:[
      'It starts as a note on the fridge. Then a reminder on your phone. Before long, you’ve spent more time reminding yourself about it than it would take to get started.',
      'Take a look at your week. Pick a time that works for you and find out what’s available.'
    ],
    news:[
      'Maybe this is just what you’ve been looking for. Or maybe, as soon as you hear it, you’ll think of somebody else who could use it.',
      'If someone came to mind, pass the word along. And if this sounds like your kind of thing, here’s how to get started.'
    ]
  }[topic];
  const turn = {
    conversational:{
      event:'Who’s the first person you thought of? Send them the details while it’s on your mind.',
      sale:'You know that feeling when you find what you need and it fits your budget? See if this is it.',
      booking:'What’s a good time for you? Have a couple of days in mind when you get in touch.',
      news:'Maybe this is just what you’ve been looking for. Or maybe you know exactly who to share it with.'
    },
    playful:{
      event:'You can practically hear your calendar clearing its throat. Give it something to look forward to.',
      sale:'Hear that? That was your wallet saying thank you. It’s usually so quiet in there.',
      booking:'That’s one less thing for the list to nag you about. Your fridge is running out of room for sticky notes anyway.',
      news:'Know somebody who’d want to hear this? Go ahead and take credit for the tip. Your radio won’t mind.'
    },
    direct:{
      event:'Check your schedule. Decide who’s coming with you and make a plan before you forget.',
      sale:'Check the details. Compare the offer with what you need. Ready to make your move?',
      booking:'Pick a day. Have a second choice ready. Take the first step toward getting it on your schedule.',
      news:'Remember the name. Share it with someone who could use it. Ready to take the next step?'
    }
  }[tone][topic];
  return {first,story,bridge,turn};
}

function versions(tone,name,offer,cta,target=30,hook=0,disclaimer='') {
  if (!name || !offer || tone==='custom') return [];
  const brand = sentence(name);
  const call = sentence(cta || 'Get the details from '+name+' today');
  const body = sentence(offer);
  const close = disclaimer && ![body,call].join(' ').includes(disclaimer) ? [disclaimer] : [];
  const complete = parts=>[...parts,...close].join(' ');
  const core = complete([brand,body,call]);
  const coffee = name===example.advertiser && offer===example.offer && cta===example.cta;
  if (!coffee) {
    const {first,story,bridge,turn}=framing(tone,offer,hook);
    const intro={conversational:'Here’s the word from ',playful:'A message from ',direct:'This is '}[tone]+brand;
    const short=complete([first,intro,body,call]);
    const medium=complete([first,intro,body,turn,call]);
    const long=complete(tone==='direct'
      ? [first,intro,body,story,turn,call]
      : [first,story,intro,body,tone==='playful'?turn:bridge,call]);
    return [target===60 && long,target>=30 && medium,short,core].filter(Boolean);
  }
  const opener = {
    conversational:['Think of the friend you keep meaning to catch up with.','When was the last time you sat down for coffee together?','That friend you’ve been texting all week? Call them.'],
    playful:['Your coffee just asked for a plus one.','This is your coffee speaking. I’d like some company.','Two coffees. Two friends. One heroic little wallet.'],
    direct:['Make a coffee date this Saturday.','Grab a friend. Split the bill.','Text a friend right now.']
  }[tone][hook];
  const short = complete([opener,(tone==='direct'?'Make plans to meet at ':'Meet at ')+brand,body,call]);
  const normal = {
    conversational:[opener,'You know how it goes. “We should do this more often.”','This weekend, make a date at Juniper Coffee.',body,'Pull up a chair, put the phones away, and see where the conversation takes you.',call,'Juniper Coffee. Make time for each other.'],
    playful:[opener,'So give that lonely cup a little company at Juniper Coffee.',body,'That’s one cup for you, and one for the friend who swears they’re cutting back. On spending, obviously.','And if you both order the same thing, good luck remembering whose cup is whose.',call],
    direct:[opener,'Start at Juniper Coffee.',body,'Who’s coming with you? Pick a name, pick a time and put it on the calendar.','Meet up before your errands, after a morning walk, or just because you’re both free for once.',call,'Two coffees. One price. This Saturday at Juniper Coffee.']
  }[tone];
  if (target===60) {
    const story = {
      conversational:[
        'The plans start with a text. “How about next week?” Then the calendar fills up. A week turns into a month, and pretty soon, you’re trading photos of the kids instead of stories over coffee.',
        'What if you kept it simple? One table. Two cups. And enough time to tell the long version of that story you’ve been saving for them. And a chance to hear the long version of theirs, too. No interruptions. No typing bubbles.'
      ],
      playful:[
        'You know how it goes. Your phone lights up. “Coffee soon?” Three days later, you find a date. Three weeks later, somebody has to cancel. Three months later, you’re almost ready to send that coffee invitation again.',
        'Here’s a little shortcut. Text one word. Saturday. Then add a coffee cup. Maybe two. Actually, definitely two. No calendar negotiations, no committee meeting, no seventeen-message discussion about where to meet. And if you’re running late? Send a little running emoji. Then pocket your phone.'
      ],
      direct:[
        'Right now, think of one person you haven’t seen in a while. A friend from work. The neighbor who moved across town. Your sister, who keeps telling you she has a story you need to hear.',
        'This is your chance to get together. No big occasion required. No need to wait for a birthday or a holiday. Just a little time on a Saturday morning, a hot cup of coffee, and the person you’ve been meaning to see. Just talking.'
      ]
    };
    return [complete([opener,...story[tone],...normal.slice(1)]),complete(normal),short,core];
  }
  return [target===30 && complete(normal),short,core].filter(Boolean);
}

export function sample(...args) {
  return versions(...args)[0] || '';
}

// Only propose a shorter studio template when the current read is unchanged.
// Custom writing is never reconstructed from a brief, even after changing slots.
export function shorter(text,pace,tone,name,offer,cta,target,hook,disclaimer) {
  const [full,...cuts]=versions(tone,name,offer,cta,target,hook,disclaimer);
  const current=timing(text,target,pace);
  if (text!==full || !current.over) return text;
  let best=text, count=current.words;
  for (const copy of cuts) {
    const check=timing(copy,target,pace);
    if (!check.over) return copy;
    if (check.words<count) { best=copy; count=check.words; }
  }
  return best;
}

export function timing(text,target,pace) {
  const spoken = normalizeForSpeech(text).spoken;
  const words = countWords(spoken);
  const seconds = words*60/pace;
  const spare = Math.floor(target*pace/60)-words;
  const distance = Math.abs(spare);
  const unit = distance===1?'word':'words';
  const fit = !words?'':spare<0?`Trim about ${distance} ${unit}`:
    target-seconds>2.5?`Room for ${distance} ${unit}`:'Fits the slot';
  return {spoken,words,seconds,fit,over:spare<0};
}

const storageKey = 'radioTrialBrief';
const lifetime = 30 * 60_000;
const limits = {advertiser:120,offer:1500,cta:500,tone:20,script:8000,title:140};
function parseDraft(raw,now) {
  let draft;
  try { draft = JSON.parse(raw); } catch { return; }
  if (!Number.isSafeInteger(draft?.savedAt) || draft.savedAt>now || now-draft.savedAt>=lifetime ||
      typeof draft.tone!=='string' || !Object.hasOwn(tones,draft.tone)) return;
  for (const [key,limit] of Object.entries(limits)) {
    const text = draft[key];
    if (typeof text!=='string' || text.length>limit || text.includes('\0')) return;
  }
  if (draft.target!==undefined && !lengths.includes(draft.target)) return;
  if (draft.hook!==undefined && ![0,1,2].includes(draft.hook)) return;
  if (draft.pace!==undefined && (typeof draft.pace!=='string' || !Object.hasOwn(voicePaces,draft.pace))) return;
  // Ignore damaged alternatives without sacrificing the selected script.
  if (draft.edits) {
    const valid=value=>typeof value==='string' && value.length<=limits.script && !value.includes('\0');
    draft.edits=Object.fromEntries(Object.entries(draft.edits).filter(([key,edit])=>
      Object.hasOwn(tones,key) && valid(edit?.text) && valid(edit?.copy)));
  }
  if (draft.openings) {
    draft.openings=Object.fromEntries(Object.entries(draft.openings).filter(([key,n])=>
      Object.hasOwn(tones,key) && [0,1,2].includes(n)));
  }
  if (typeof draft.requestId!=='string' || !/^[a-f0-9]{64}$/.test(draft.requestId)) delete draft.requestId;
  return draft;
}

export function takeBrief(storage,now=Date.now()) {
  const raw = storage.getItem(storageKey);
  if (raw==null) return;
  storage.removeItem(storageKey);
  return parseDraft(raw,now);
}

const byId = id => document.getElementById(id);
// Pull complete sentences from the pasted copy. Keep amounts, dates, phone
// numbers and conditions intact. No generated facts or requests to a website.
export function promoFields(raw) {
  const parts=raw.split(/\r?\n|(?<=[!?])\s+|(?<=\.)\s+(?=[A-Z])/)
    .map(line=>line.trim()).filter(Boolean);
  const terms=/\b(?:while supplies last|terms|restrictions|conditions|exclusions|participants?|qualifying|subject to|not valid|one per|cannot be combined|must be|limited to|valid only|some exclusions|no purchase)\b/i;
  const dates=/\b(?:today|tomorrow|through|expires?|ends?|until|starts?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d|\d{1,2}\/\d{1,2})\b/i;
  const call=/\b(?:call|visit|text|book|register|order|shop|sign up|stop by|reserve|join us|learn more|come see|go to|click)\b|https?:\/\/|www\.|\.(?:com|org|net)\b|\d{3}[). -]+\d{3}[. -]\d{4}/i;
  const action=/\b(?:save|buy|get|offer|deal|discount|sale|free|special|two for|half off|introducing|off)\b|[%$]/i;
  const content=parts.filter(line=>!terms.test(line));
  const offer=content.find(line=>action.test(line) && !call.test(line)) ||
    content.find(line=>!call.test(line) && !dates.test(line)) || '';
  const cta=content.find(line=>line!==offer && call.test(line)) || '';
  const timing=content.filter(line=>line!==offer && line!==cta && dates.test(line)).join(' ');
  const disclaimer=parts.filter(line=>terms.test(line)).join(' ');
  return {offer,cta,timing,disclaimer};
}

function setupPromo(use) {
  const dialog=byId('promo-dialog');
  const source=byId('promo-source');
  const preview=byId('promo-preview');
  const apply=byId('promo-apply');
  const message=byId('promo-message');
  const rows=Array.from(preview.querySelectorAll('label'));
  let suggestions={};
  function selection() {
    const included = key=>preview.querySelector('[data-promo="'+key+'"]').checked ? suggestions[key] : '';
    const offer=['offer','timing','disclaimer'].map(included).filter(Boolean).join(' ');
    return {offer,cta:included('cta')};
  }
  function validate() {
    const {offer,cta}=selection();
    const tooLong=offer.length>limits.offer || cta.length>limits.cta;
    apply.disabled=tooLong || !(offer || cta);
    message.textContent=tooLong?'Try a shorter excerpt.':source.value.trim() && preview.hidden?
      'Paste the lines describing the offer or the next step.':'';
  }
  function review() {
    suggestions=promoFields(source.value);
    for (const row of rows) {
      const input=row.querySelector('input');
      const quote=suggestions[input.dataset.promo];
      row.hidden=!quote;
      input.checked=Boolean(quote);
      row.querySelector('span').textContent=quote;
    }
    preview.hidden=rows.every(row=>row.hidden);
    validate();
  }
  byId('promo-open').hidden=false;
  byId('promo-open').onclick=()=>{
    dialog.showModal();
    source.focus();
  };
  byId('promo-close').onclick=()=>dialog.close();
  dialog.onclose=()=>{ source.value=''; review(); };
  source.oninput=review;
  preview.onchange=validate;
  apply.onclick=()=>{
    if (apply.disabled) return;
    dialog.close();
    use(selection());
  };
  review();
}

function setupShare(form,snapshot) {
  const copy = byId('demo-copy');
  const download = byId('demo-download');
  const result = byId('demo-result');
  const {script} = form.elements;
  copy.addEventListener('click',async()=>{
    try {
      await navigator.clipboard.writeText(script.value);
      result.textContent = 'Script copied.';
    } catch {
      script.focus();
      script.select();
      result.textContent = 'Choose Copy to copy the selected script.';
    }
  });
  download.addEventListener('click',()=>{
    const url = URL.createObjectURL(new Blob([script.value],{type:'text/plain;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'radio-script.txt';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),60_000);
  });
  byId('demo-trial')?.addEventListener('click',event=>{
    const draft = snapshot();
    try {
      sessionStorage.removeItem(storageKey);
      if (draft) sessionStorage.setItem(storageKey,JSON.stringify(draft));
    } catch {
      if (draft && !window.confirm('Your browser cannot carry this draft to the trial. Continue anyway? Cancel to take a copy first.'))
        event.preventDefault();
    }
  });
  return ()=>{
    copy.disabled = download.disabled = !script.value.trim();
    result.textContent = '';
  };
}

// A visual pacing guide, with no microphone, speech service or audio upload.
export function setupRehearsal(read) {
  const dialog = byId('rehearsal');
  const text = byId('rehearse-text');
  const clock = byId('rehearse-clock');
  const pause = byId('rehearse-pause');
  const progress = byId('rehearse-track');
  let timer,seconds,start,elapsed,index;
  function stop() { clearInterval(timer); timer=null; }
  function tick() {
    elapsed = Math.min(seconds,(performance.now()-start)/1000);
    const next = Math.floor(elapsed/seconds*text.children.length);
    if (index!==next) {
      text.children[index]?.classList.remove('current');
      index=next;
      const word=text.children[index];
      if (word) {
        word.classList.add('current');
        if (word.offsetTop+word.offsetHeight>text.scrollTop+text.clientHeight)
          text.scrollTop=word.offsetTop-text.clientHeight*.25;
      }
    }
    progress.value=elapsed/seconds;
    clock.textContent=elapsed.toFixed(1)+' / '+seconds.toFixed(1)+'s';
    if (elapsed>=seconds) { stop(); pause.textContent='Replay'; }
  }
  function play(from=0) {
    stop();
    if (!from) text.scrollTop=0;
    start=performance.now()-from*1000;
    pause.textContent='Pause';
    timer=setInterval(tick,70);
    tick();
  }
  byId('start-read').onclick=()=>{
    const reading=read();
    if (!reading.words) return;
    seconds=reading.seconds;
    text.replaceChildren();
    for (const value of reading.spoken.split(/\s+/)) {
      const word=document.createElement('span');
      word.textContent=value;
      text.append(word,' ');
    }
    index=-1;
    for (const player of document.querySelectorAll('audio')) player.pause();
    dialog.showModal();
    play();
  };
  pause.onclick=()=>{
    if (timer) { stop(); pause.textContent='Resume'; }
    else play(elapsed>=seconds?0:elapsed);
  };
  byId('rehearse-restart').onclick=()=>play();
  byId('rehearse-close').onclick=()=>dialog.close();
  dialog.addEventListener('close',stop);
  window.addEventListener('pagehide',()=>dialog.close());
}

function setupMeter() {
  const wave=byId('start-wave');
  const bars = Array.from({length:100},(_,i)=>{
    const bar=document.createElementNS('http://www.w3.org/2000/svg','rect');
    const height=4+35*Math.abs(Math.sin(i*.15)*Math.cos(i*.42)*Math.sin(i*1.41));
    for (const [attr,v] of Object.entries({x:i*6,y:(44-height)/2,width:3.5,height,rx:1.75})) bar.setAttribute(attr,String(v));
    wave.appendChild(bar);
    return bar;
  });
  return ({words,seconds,fit,over},target)=>{
    const label = over?Math.ceil(seconds):Math.round(seconds);
    byId('start-count').textContent=words+(words===1?' spoken word':' spoken words');
    byId('start-time').textContent=words?`~${label||1}s read / ${target}s`:`${target}s target`;
    byId('start-fit').textContent=fit;
    byId('start-read').disabled=!words;
    wave.parentElement.classList.toggle('over',over);
    bars.forEach((bar,i)=>bar.classList.toggle('filled',i<seconds/target*bars.length));
  };
}

export function start(form,setupSave) {
  const {client,advertiser,offer,cta,script,title,pace,hook} = form.elements;
  const radio=name=>form.querySelector('input[name='+name+']:checked').value;
  const choose=(name,value)=>{ form.querySelector('input[name='+name+'][value="'+value+'"]').checked=true; };
  const style=()=>radio('tone');
  const target=()=>Number(radio('target'));
  const read=()=>timing(script.value,target(),Number(pace.value));
  const profile=()=>client?.selectedOptions[0]?.dataset || {};
  const demo=!client;
  const notes=byId('start-notes');
  const reset=byId('start-reset');
  const undo=byId('start-undo');
  const fresh=byId('start-example');
  const addDisclaimer=byId('start-disclaimer');
  const edits=new Map();
  const openings=new Map();
  const scratch='radioScratch:'+form.dataset.draft;
  const selected=form.dataset.initialClient;
  const updateMeter=setupMeter();
  const updateShare=setupShare(form,snapshot);
  setupRehearsal(read);
  setupPromo(changes=>{
    stash();
    if (changes.offer) offer.value=changes.offer;
    if (changes.cta) cta.value=changes.cta;
    refresh(); cache();
    if (advertiser.value===example.advertiser || (!isProfile(client?.value) && !advertiser.value.trim())) {
      advertiser.focus();
      advertiser.select();
      byId('demo-result').textContent='Brief updated. Enter your business name to finish the script.';
    } else byId('demo-result').textContent='Brief updated. Review the selected lines before saving.';
  });
  let previous,restored=false,priorClient=client?.value,reuse;
  let pendingFacts,production,fromDirector=false;
  const isProfile=value=>value && value!=='new' && value!=='spec';
  function fields(selected=style()) {
    const saved=isProfile(client?.value);
    const name=saved?client.selectedOptions[0].textContent:advertiser.value.trim();
    const opening=openings.get(selected) || 0;
    const args=[selected,name,offer.value.trim(),cta.value.trim(),target(),opening,profile().disclaimer];
    return {name,saved,args,text:sample(...args),opening,custom:selected==='custom'};
  }
  function snapshot(includeBlank=false) {
    if (!includeBlank && !edits.size && ![advertiser,offer,cta,script,title].some(field=>field.value.trim())) return;
    const draft={savedAt:Date.now(),tone:style(),target:target(),pace:pace.value,hook:Number(hook.value)};
    draft.edits=Object.fromEntries(edits);
    draft.openings=Object.fromEntries(openings);
    for (const field of [advertiser,offer,cta,script,title]) draft[field.name]=field.value;
    if (client) {
      draft.client=client.value;
      draft.requestId=form.elements.request_id.value;
      draft.pendingFacts=pendingFacts;
      draft.production=production;
    }
    if (reuse) draft.reuse=reuse.snapshot();
    return draft;
  }
  function cache() {
    // Signed-in drafts are isolated to this tab, login session and client route.
    if (!client) return;
    try {
      const draft=snapshot();
      if (draft && (selected==='new' || client.value===selected)) sessionStorage.setItem(scratch,JSON.stringify(draft));
      else sessionStorage.removeItem(scratch);
    } catch { /* Private browsing can block storage. */ }
  }
  function refresh() {
    const {name,saved,text,opening,custom}=fields();
    if (client) {
      const selectedPlan=production?.tone===style()?production:null;
      const control=form.elements.production;
      control.disabled=!selectedPlan;
      control.value=selectedPlan?JSON.stringify(selectedPlan):'';
    }
    byId('start-name').hidden=saved;
    advertiser.disabled=saved;
    advertiser.required=!saved;
    const scriptOnly=custom || Boolean(edits.get(style())?.text.trim());
    offer.required=!scriptOnly;
    byId('start-extra').hidden=!scriptOnly;
    const {pronunciation,disclaimer}=profile();
    const guide=byId('start-pronunciation');
    guide.hidden=!pronunciation;
    guide.textContent=pronunciation?'Pronunciation · '+pronunciation:'';
    if (notes) notes.hidden=!profile().notes || profile().notes.length>offer.maxLength || Boolean(offer.value.trim());
    const hasContent=Boolean(name || offer.value || cta.value || edits.size || title.value);
    fresh.hidden=saved && !offer.value && !edits.size && !title.value;
    fresh.textContent=hasContent?'Start fresh':'Try an example';
    title.placeholder=name?name+' · '+tones[style()]:'Named automatically';
    hook.value=String(opening);
    const edit=edits.get(style());
    const value=edit?.text ?? text;
    if (script.value!==value) script.value=value;
    script.required=true;
    script.placeholder=custom?'Type or paste your own script.':'Add a business and an offer to see your script here.';
    const changed=edit && !custom && edit.copy!==text;
    byId('start-stale').hidden=!changed;
    addDisclaimer.hidden=!disclaimer || !value.trim() || value.includes(disclaimer) || value.length+disclaimer.length>=8000;
    reset.hidden=!edit || custom || !text;
    reset.textContent=changed?'Use updated sample':'Reset script';
    byId('start-hook').hidden=custom || !text || Boolean(edit);
    undo.hidden=!previous;
    const report=read();
    const shorten=byId('start-shorten');
    shorten.hidden=!report.over;
    shorten.textContent=edit || custom?'Review timing':'Preview shorter read';
    byId('start-compare').hidden=!name || !offer.value.trim();
    updateMeter(report,target());
    updateShare();
    reuse?.update();
  }
  function remember() {
    const {text}=fields();
    if (script.value===text && text) edits.delete(style());
    else edits.set(style(),{text:script.value,copy:text});
  }
  function restore(draft) {
    for (const field of [advertiser,offer,cta,script,title]) field.value=draft[field.name];
    if (client) {
      production=draft.production;
      if (draft.client) client.value=draft.client;
      else if (advertiser.value===example.advertiser) client.value='spec';
      priorClient=client.value;
    }
    choose('tone',draft.tone);
    choose('target',draft.target || 30);
    pace.value=draft.pace || '156';
    edits.clear();
    openings.clear();
    for (const [tone,edit] of Object.entries(draft.edits || {})) edits.set(tone,edit);
    for (const [tone,opening] of Object.entries(draft.openings || {})) openings.set(tone,opening);
    openings.set(draft.tone,draft.hook || 0);
    if (script.value && !edits.has(draft.tone)) remember();
  }
  function stash() {
    const draft=snapshot(true);
    if (client) draft.client=priorClient;
    previous=()=>{
      restore(draft);
      if (client) {
        form.elements.request_id.value=draft.requestId;
        pendingFacts=draft.pendingFacts;
      }
      reuse?.restore(draft.reuse);
    };
  }
  const compare=byId('compare-dialog');
  byId('start-compare').onclick=()=>{
    byId('compare-hint').textContent=target()+'-second spot · Estimates at '+pace.value+' words per minute';
    for (const panel of compare.querySelectorAll('[data-style]')) {
      const key=panel.dataset.style;
      const draft=fields(key);
      const edit=edits.get(key);
      const text=edit?.text ?? draft.text;
      const read=timing(text,target(),Number(pace.value));
      const current=style()===key;
      panel.classList.toggle('selected',current);
      panel.querySelector('p').textContent=text || 'Empty script';
      panel.querySelector('p').scrollTop=0;
      panel.querySelector('output').textContent=read.seconds.toFixed(1)+'s · '+read.fit;
      panel.querySelector('output').classList.toggle('too-long',read.over);
      const badge=panel.querySelector('small');
      badge.hidden=!edit;
      badge.textContent=edit?.copy===draft.text?'Your edits':'Edited · Check against the new brief';
      const select=panel.querySelector('button');
      select.textContent=current?'Current style':'Use '+tones[key];
      select.disabled=current || !text;
      select.onclick=()=>{
        compare.close();
        choose('tone',key);
        refresh(); cache(); script.focus();
      };
    }
    compare.showModal();
    compare.scrollTop=0;
  };
  byId('compare-close').onclick=()=>compare.close();

  const cut=byId('cut-dialog');
  const apply=byId('cut-apply');
  const extend=byId('cut-extend');
  byId('cut-close').onclick=()=>cut.close();
  byId('start-shorten').onclick=()=>{
    const current=read();
    const next=shorter(script.value,Number(pace.value),...fields().args);
    const changed=next!==script.value;
    const after=timing(next,target(),Number(pace.value));
    const longer=lengths.find(seconds=>seconds>target() && seconds>=current.seconds);
    byId('cut-title').textContent=changed?'Preview shorter read':'Review timing';
    byId('cut-close').textContent=changed || longer?'Cancel':'Close';
    byId('cut-text').textContent=next;
    byId('cut-text').scrollTop=0;
    byId('cut-note').textContent=changed?
      'We shortened the sample around your offer. Your details and any saved disclaimer stay intact.':
      'This copy needs a personal edit. Check for repeated phrases and keep the offer, contact details and terms intact.';
    byId('cut-time').classList.toggle('too-long',after.over);
    byId('cut-time').textContent=(changed?current.seconds.toFixed(1)+'s → ':'')+after.seconds.toFixed(1)+'s estimated · '+target()+'s target';
    const fit=byId('cut-fit');
    fit.textContent=after.over?(changed?'Still over. ':'')+after.fit+'.':after.fit+'.';
    fit.classList.toggle('too-long',after.over);
    apply.hidden=!changed;
    extend.hidden=!longer;
    if (longer) extend.textContent='Keep original in a '+longer+'s spot';
    function commit(copy,slot,message) {
      const existingEdit=edits.get(style());
      const priorCopy=fields().text;
      cut.close();
      stash();
      choose('target',slot);
      script.value=copy;
      // Extending an edited read keeps its original brief comparison.
      if (!existingEdit || existingEdit.copy===priorCopy || changed) remember();
      refresh(); cache();
      byId('demo-result').textContent=message;
      undo.focus();
    }
    apply.onclick=()=>commit(next,target(),'Shorter read applied. Undo restores your original.');
    extend.onclick=()=>commit(script.value,longer,'Length changed. Your script stayed the same.');
    cut.showModal();
    cut.scrollTop=0;
  };
  function fillExample(clear) {
    reuse?.reset();
    if (client) {
      production=undefined;
      priorClient=client.value=clear?selected:'spec';
      // A deliberate reset starts a separate spot, even after a lost response.
      pendingFacts=undefined;
      form.elements.request_id.value=Array.from(crypto.getRandomValues(new Uint8Array(32)),
        n=>n.toString(16).padStart(2,'0')).join('');
    }
    for (const field of [advertiser,offer,cta]) field.value=clear?'':example[field.name];
    title.value='';
    edits.clear();
    openings.clear();
    choose('tone',profile().tone || 'conversational');
    choose('target',profile().target || 30);
    pace.value='156';
    if (clear) cta.value=profile().cta || '';
  }
  const notice=byId('trial-draft');
  if (demo) {
    fillExample(false);
    byId('demo-fallback').hidden=true;
    form.hidden=false;
  } else {
    try {
      const trialDraft=notice && takeBrief(sessionStorage);
      const last=parseDraft(sessionStorage.getItem(scratch),Date.now());
      if (trialDraft) {
        restore({...trialDraft,client:null});
        notice.hidden=false;
        cache();
      } else if (last && (selected==='new' || last.client===selected) &&
                 Array.from(client.options).some(c=>c.value===last.client)) {
        restore(last);
        if (last.requestId) {
          form.elements.request_id.value=last.requestId;
          if (typeof last.pendingFacts==='string') pendingFacts=last.pendingFacts;
        }
        restored=last;
      } else sessionStorage.removeItem(scratch);
    } catch { /* Keep plain HTML functional if local storage is unavailable. */ }
    setupSave(form,scratch,body=>{
      // Recognize saved selections even if a just-created profile now hides them.
      if (pendingFacts && !body.has('keep_facts')) body.set('retry_facts',pendingFacts);
      pendingFacts=body.get('keep_facts') || pendingFacts;
      cache();
    });
    form.addEventListener('input',event=>{
      if (event.target.closest('#reuse-facts') || [client,advertiser,offer].includes(event.target)) pendingFacts=undefined;
    });
  }
  if (!demo) import('./client-facts-tools.js').then(({setupClientFacts})=>{
    reuse=setupClientFacts(form);
    reuse.update();
    if (restored?.client===client.value) reuse.restore(restored.reuse);
    byId('reuse-suggestion').querySelector('button').onclick=()=>{
      const match=reuse.match();
      if (!match) return;
      stash();
      const selections=reuse.snapshot();
      priorClient=client.value=match.value;
      advertiser.value='';
      const defaults=profile();
      if (!cta.value.trim()) cta.value=defaults.cta || '';
      if (!edits.size && !offer.value.trim()) {
        choose('tone',defaults.tone || 'conversational');
        choose('target',defaults.target || 30);
      }
      reuse.restore(selections);
      refresh(); cache();
      byId('demo-result').textContent='Using the saved client. Your offer and edits are still here.';
      offer.focus();
    };
  }).catch(()=>{ /* The brief still works without optional profile tools. */ });
  if (!demo) import('./director-tools.js').then(({setupDirector})=>{
    setupDirector({
      brief:()=>({client:client.value,advertiser:fields().name,offer:offer.value.trim(),cta:cta.value.trim(),
        custom:style()==='custom',edited:edits.has(style()),
        target:target(),tone:style()==='custom'?'conversational':style(),script:script.value,
        pace:pace.value,disclaimer:profile().disclaimer||'',plan:production}),
      research:({advertiser:name})=>{
        if (!name && script.value.trim()) {
          byId('demo-result').textContent='Enter the business name or choose a client, then open Commercial Director.';
          advertiser.focus();
          return;
        }
        const site=!fields().saved && /^(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(name);
        const open=byId('research-open');
        if (!open.hidden && (site || !offer.value.trim())) {
          fromDirector=true;
          open.click();
          const domain=byId('research-domain');
          if (site) {
            byId('research-choose-site').click();
            domain.value=name;
            byId('research-import').click();
          } else if (domain.value && !profile().notes) byId('research-import').click();
          else if (name && !profile().notes) byId('research-choose-web')?.click();
        } else if (!name) advertiser.focus();
        else offer.focus();
      },
      apply:({copy,plan,target:slot})=>{
        stash();
        production=plan;
        choose('tone',plan.tone);
        choose('target',slot);
        script.value=copy;
        remember(); refresh(); cache();
        byId('demo-result').textContent='Direction applied. Save the spot to use these choices in the studio.';
        script.focus();
      }
    });
    byId('research-dialog').addEventListener('close',()=>{ fromDirector=false; });
  }).catch(()=>{ /* Standard scripts remain available. */ });
  if (!demo) import('./research-tools.js').then(({setupResearch})=>{
    setupResearch({
      company:()=>fields().name,
      notes:()=>profile().notes,
      website:()=>profile().website,
      offer,
      apply:(value,host)=>{
        stash();
        offer.value=value;
        refresh();
        if (host) reuse?.setSource(host);
        cache();
        if (fromDirector && host && !fields().saved && /^(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(fields().name)) {
          advertiser.value='';
          refresh(); cache();
        }
        if (!fields().name) {
          byId('demo-result').textContent='Facts added. Enter the business name as listeners should hear it.';
          advertiser.focus();
        } else if (fromDirector) byId('dir-open').click();
        else {
          offer.focus();
          byId('demo-result').textContent='Facts added. Check the script or choose Undo to go back.';
        }
      }
    });
  }).catch(()=>{ /* Keep editing available if the optional helper cannot load. */ });
  // Native maxlength handling can silently drop the closing terms of a paste.
  script.addEventListener('paste',event=>{
    const text=event.clipboardData?.getData('text/plain')?.replace(/\r\n?/g,'\n');
    if (!text || script.maxLength<0) return;
    const available=script.maxLength-script.value.length+script.selectionEnd-script.selectionStart;
    if (text.length<=available) return;
    event.preventDefault();
    byId('demo-result').textContent='Paste canceled. Shorten the script to 8,000 characters or fewer. Your draft is unchanged.';
  });
  script.addEventListener('input',remember);
  form.addEventListener('input',event=>{
    if (event.target.closest('#reuse-facts')) {
      reuse?.update();
      cache();
      return;
    }
    previous=null;
    if (event.target===client && client.value!==priorClient) {
      // Keep edits between new/spec. A saved client gets its own clean slate
      // and an undo takes the user back to the previous client and copy.
      if (isProfile(client.value) || isProfile(priorClient)) {
        if (snapshot()) stash();
        for (const field of [advertiser,offer,title]) field.value='';
        production=undefined;
        edits.clear();
        openings.clear();
        cta.value=profile().cta || '';
        choose('tone',profile().tone || 'conversational');
        choose('target',profile().target || 30);
      }
      priorClient=client.value;
    }
    refresh();
    cache();
  });
  notes?.addEventListener('click',()=>{
    stash();
    offer.value=profile().notes;
    refresh(); cache();
    offer.focus();
  });
  reset.onclick=()=>{
    stash(); edits.delete(style()); refresh(); cache();
    script.focus();
  };
  addDisclaimer.onclick=()=>{
    stash();
    script.value+='\n'+profile().disclaimer;
    remember(); refresh(); cache();
  };
  byId('start-hook').onclick=()=>{
    stash();
    openings.set(style(),(Number(hook.value)+1)%3);
    refresh(); cache();
  };
  undo.onclick=()=>{
    previous();
    previous=null;
    refresh(); cache();
  };
  fresh.onclick=()=>{
    const clear=fresh.textContent==='Start fresh';
    if (clear) stash();
    else previous=null;
    fillExample(clear);
    refresh(); cache();
    if (clear) advertiser.focus();
  };
  refresh();
  if (restored) byId('demo-result').textContent='Draft restored from this tab.';
}
if (typeof document!=='undefined' && byId('demo-fallback')) start(byId('quickstart'));
