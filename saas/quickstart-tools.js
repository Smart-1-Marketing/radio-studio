import { normalizeForSpeech, countWords, WORDS_PER_SECOND } from '../src/services/speech.js';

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


const sentence = text => /[.!?…]$/.test(text) ? text : text+'.';
export function sample(tone,name,offer,cta,target=30,hook=0,disclaimer='') {
  if (!name || !offer || tone==='custom') return '';
  const brand = sentence(name);
  const call = sentence(cta || 'Get the details from '+name+' today');
  const coffee = name===example.advertiser && offer===example.offer && cta===example.cta;
  const hooks = coffee ? {
    conversational:['Think of the friend you keep meaning to catch up with.','When was the last time you sat down for coffee together?','That friend you’ve been texting all week? Call them.'],
    playful:['Your coffee just asked for a plus one.','This is your coffee speaking. I’d like some company.','Two coffees. Two friends. One heroic little wallet.'],
    direct:['Make a coffee date this Saturday.','Grab a friend. Split the bill.','Text a friend right now.']
  } : {
    conversational:['Here’s something worth passing along.','You know that feeling when a friend gives you a great tip?','Got a minute? I’ve got something for you.'],
    playful:['We interrupt your regularly scheduled humming for this.','Plot twist. You’re about to turn the radio up.','If your radio had eyebrows, they’d be up right now.'],
    direct:['Listen up.','Here’s what to do next.','Don’t let this one pass you by.']
  };
  const opener = hooks[tone][hook];
  const body = sentence(offer);
  const intro = `Here’s the word from ${brand}`;
  const tag=coffee && tone!=='conversational' ? (tone==='playful'?'Make that a double.':'Put it on the calendar now.'):'';
  const short = [opener,brand,body,call,tag].filter(Boolean);
  const normal = {
    conversational:coffee
      ? [opener,'You know, the one who always says, “We should do this more often.”','This weekend, make a date at Juniper Coffee.',body,'Pull up a chair, put the phones away, and see where the conversation takes you.',call,'Juniper Coffee. Make time for each other.']
      : [opener,intro,body,'Sound like your kind of thing?',call],
    playful:coffee
      ? [opener,'So give that lonely cup a little company at Juniper Coffee.',body,'That’s one cup for you, and one for the friend who swears they’re cutting back. On spending, obviously.','And if you both order the same thing, good luck remembering whose cup is whose.',call]
      : [opener,intro,body,'That’s your cue.',call,'And now, back to the humming.'],
    direct:coffee
      ? [opener,'Start at Juniper Coffee.',body,'Who’s coming with you? Pick a name, pick a time and put it on the calendar.','Meet up before your errands, after a morning walk, or just because you’re both free for once.',call,'Two coffees. One price. This Saturday at Juniper Coffee.']
      : [opener,brand,body,call,'That’s '+brand]
  }[tone];
  const close = disclaimer && ![body,call].join(' ').includes(disclaimer) ? [disclaimer] : [];
  const complete = parts=>[...parts,...close].join(' ');
  // Offer and client copy remain intact even if they run over time.
  if (target===15) return complete(short);
  if (target===60 && coffee) {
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
    return complete([opener,...story[tone],...normal.slice(1)]);
  }
  // Do not invent details or pad a sparse brief just to fill a longer slot.
  return complete(countWords(complete(normal))>target*WORDS_PER_SECOND ? short : normal);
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
function setupRehearsal(read) {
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

function start(form) {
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
  let previous,restored=false,priorClient=client?.value;
  const isProfile=value=>value && value!=='new' && value!=='spec';
  function fields() {
    const saved=isProfile(client?.value);
    const name=saved?client.selectedOptions[0].textContent:advertiser.value.trim();
    const selected=style();
    const opening=openings.get(selected) || 0;
    const text=sample(selected,name,offer.value.trim(),cta.value.trim(),target(),opening,profile().disclaimer);
    return {name,saved,text,opening,custom:selected==='custom'};
  }
  function snapshot(includeBlank=false) {
    if (!includeBlank && ![advertiser,offer,cta,script,title].some(field=>field.value.trim())) return;
    const draft={savedAt:Date.now(),tone:style(),target:target(),pace:pace.value,hook:Number(hook.value)};
    for (const field of [advertiser,offer,cta,script,title]) draft[field.name]=field.value;
    if (client) draft.client=client.value;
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
    byId('start-name').hidden=saved;
    advertiser.disabled=saved;
    advertiser.required=!saved;
    offer.required=!custom;
    byId('start-extra').hidden=!custom;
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
    updateMeter(read(),target());
    updateShare();
  }
  function remember() {
    const {text}=fields();
    if (script.value===text && text) edits.delete(style());
    else edits.set(style(),{text:script.value,copy:text});
  }
  function restore(draft) {
    for (const field of [advertiser,offer,cta,script,title]) field.value=draft[field.name];
    if (client) {
      if (draft.client) client.value=draft.client;
      else if (advertiser.value===example.advertiser) client.value='spec';
      priorClient=client.value;
    }
    choose('tone',draft.tone);
    choose('target',draft.target || 30);
    pace.value=draft.pace || '156';
    openings.set(draft.tone,draft.hook || 0);
    if (script.value) remember();
  }
  function stash() {
    const draft=snapshot(true);
    if (client) draft.client=priorClient;
    const pending=new Map(edits);
    const variants=new Map(openings);
    previous=()=>{
      restore(draft);
      edits.clear();
      openings.clear();
      for (const [tone,edit] of pending) edits.set(tone,edit);
      for (const [tone,opening] of variants) openings.set(tone,opening);
    };
  }
  function fillExample(clear) {
    if (client) priorClient=client.value=clear?selected:'spec';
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
        restored=true;
      } else sessionStorage.removeItem(scratch);
    } catch { /* Keep plain HTML functional if local storage is unavailable. */ }
    form.addEventListener('submit',()=>{
      try {sessionStorage.removeItem(scratch);} catch { /* Storage unavailable. */ }
    });
  }
  script.addEventListener('input',remember);
  form.addEventListener('input',event=>{
    previous=null;
    if (event.target===client && client.value!==priorClient) {
      // Keep edits between new/spec. A saved client gets its own clean slate
      // and an undo takes the user back to the previous client and copy.
      if (isProfile(client.value) || isProfile(priorClient)) {
        if (snapshot()) stash();
        for (const field of [advertiser,offer,title]) field.value='';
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
if (typeof document!=='undefined') start(byId('quickstart'));
