import { sample, shorter, timing } from './quickstart-tools.js';
import { directions, beds, reads, interpret, productionChoice } from './direction.js';

export function setupDirector({brief,apply,research}) {
  const dialog=document.getElementById('director');
  if (!dialog?.showModal) return;
  const find=id=>document.getElementById('dir-'+id);
  const launch=find('open'), form=find('form'), prompt=find('prompt'), write=find('write');
  const voice=find('voice'), music=find('music'), length=find('length'), status=find('status');
  const panels=[...dialog.querySelectorAll('article')];
  let source,recommend,generated,pending,playing;
  const track=new Audio();
  function stop() {
    track.pause();
    if (playing) {
      playing.setAttribute('aria-pressed','false');
      playing.querySelector('span').textContent=playing.dataset.title;
      playing=null;
    }
  }
  track.onended=stop;
  function listen(button,bed) {
    const pause=button===playing;
    stop();
    if (pause) return;
    playing=button;
    track.src='/beds/'+bed+'.mp3';
    button.setAttribute('aria-pressed','true');
    button.querySelector('span').textContent='Stop preview';
    track.play().catch(()=>{ if (playing===button) { stop(); status.textContent='Music preview unavailable.'; } });
  }
  function paint() {
    stop();
    const target=Number(length.value);
    let tooLong=0;
    const choice=recommend;
    for (const panel of panels) {
      const tone=panel.dataset.tone;
      const plan=productionChoice(tone,voice.value,music.value);
      const args=[tone,source.advertiser,source.offer,source.cta,target,0,source.disclaimer];
      const draft=generated?.[tone] || sample(...args);
      const copy=generated?draft:shorter(draft,source.pace,...args);
      const read=timing(copy,target,source.pace);
      if (read.over) tooLong++;
      const selected=tone===choice;
      panel.classList.toggle('recommended',selected);
      panel.querySelector('.dir-tag').textContent=selected?'Recommended':generated?'AI script':'Studio sample';
      const clock=panel.querySelector('output');
      clock.classList.toggle('over',read.over);
      clock.textContent='~'+Math.ceil(read.seconds)+'s / '+target+'s · '+read.words+' words';
      panel.querySelector('p').textContent=copy;
      panel.querySelector('strong').textContent=plan.voice==='natural'?directions[tone].voice:reads[plan.voice]+' read';
      const preview=panel.querySelector('.dir-play');
      preview.hidden=plan.bed==='none';
      preview.dataset.title=beds[plan.bed] || '';
      preview.querySelector('span').textContent=preview.dataset.title;
      preview.onclick=()=>listen(preview,plan.bed);
      const pick=panel.querySelector('.dir-use');
      pick.onclick=()=>{
        if (pending) return;
        dialog.close();
        apply({copy,plan,target});
      };
    }
    status.textContent=(generated?'AI scripts ready. ':'')+(tooLong?'Read times in orange run long. Shorten the brief or choose a longer spot.':'');
  }
  function update() {
    const requested=interpret(prompt.value,{target:source.target,tone:recommend});
    recommend=requested.tone;
    if (/\b(?:15|30|60|short\w*)/i.test(prompt.value)) length.value=String(requested.target);
    if (requested.voice!=='natural') voice.value=requested.voice;
    if (requested.bed!=='auto') music.value=requested.bed;
    generated=null;
    paint();
  }
  form.onsubmit=e=>{ e.preventDefault(); update(); };
  for (const el of form.querySelectorAll('[data-ask]')) el.onclick=()=>{
    prompt.value=el.dataset.ask;
    update();
  };
  length.onchange=()=>{ generated=null; paint(); };
  voice.onchange=music.onchange=paint;
  function busy(value) {
    for (const field of dialog.querySelectorAll('button:not(#dir-close), input, select')) field.disabled=value;
    form.setAttribute('aria-busy',String(value));
  }
  if (write) write.onclick=async()=>{
    if (pending) return;
    update();
    const controller=new AbortController();
    pending=controller;
    busy(true);
    status.textContent='Writing three scripts…';
    const {client,advertiser,offer,cta,script,pace}=source;
    try {
      const request_id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
      const response=await fetch('/director',{method:'POST',redirect:'error',signal:controller.signal,
        body:new URLSearchParams({client,advertiser,offer,cta,script,pace,target:length.value,direction:prompt.value,request_id})});
      const data=await response.json();
      if (pending!==controller) return;
      if (!response.ok) { status.textContent=data.error || 'Try the studio samples.'; return; }
      generated=data.options;
      paint();
    } catch {
      if (pending===controller) status.textContent='Couldn’t fetch the scripts. Your draft is safe.';
    } finally {
      if (pending===controller) { pending=null; busy(false); }
    }
  };
  launch.hidden=false;
  launch.onclick=()=>{
    source=brief();
    if (!source.advertiser || !source.offer || (['spec','new'].includes(source.client) && /^(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(source.advertiser))) return research(source);
    find('context').textContent=source.advertiser+' · '+source.offer;
    prompt.value='';
    generated=null;
    recommend=interpret(source.offer,{target:source.target,tone:source.tone}).tone;
    length.value=String(source.target);
    voice.value=source.plan?.voice || 'natural';
    music.value=source.plan?.bed || 'auto';
    dialog.showModal();
    paint();
    dialog.scrollTop=0;
  };
  find('close').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    stop(); pending?.abort(); pending=null; busy(false);
  };
}
