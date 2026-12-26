const words = document.querySelector('#script-words');
if (words) {
  const form = document.querySelector('#edit-script');
  const count = document.querySelector('#word-count');
  const clock = document.querySelector('#read-clock');
  const target = Number(form.dataset.target);
  const fit = document.querySelector('#slot-fit');
  const practice = document.querySelector('#start-read');
  const terms = document.querySelector('.script-terms');
  const undo = document.querySelector('#reset-script');
  const speech = document.querySelector('#spoken-view');
  const copy = document.querySelector('#copy-script');
  const status = document.querySelector('#edit-status');
  const notice = document.querySelector('#restore-note');
  const draftKey = 'studio-copy-'+form.dataset.draft;
  const earlier = [...document.querySelectorAll('.script-history button')];
  const dirty = ()=>words.value!==words.defaultValue;
  const defaultCopy = words.defaultValue;
  let normalize = value=>value;
  let saved;
  try {
    // Saving a recorded script forks it. Retire only the matching local copy
    // after the server returns the successfully saved revision.
    if (form.dataset.parent) {
      const parent = 'studio-copy-'+form.dataset.parent;
      const previous = JSON.parse(sessionStorage.getItem(parent));
      if (previous?.text?.trim()===defaultCopy.trim()) sessionStorage.removeItem(parent);
    }
    const draft = JSON.parse(sessionStorage.getItem(draftKey));
    if (draft && draft.savedAt>Date.now()-1800000 && typeof draft.text==='string' && draft.text!==defaultCopy && draft.text.length<=words.maxLength) {
      // A client attachment reloads this same editor with a fresh form snapshot.
      // Restore only the copy carried through that action, never a newer script.
      if (form.hasAttribute('data-client') && draft.attachVersion===form.elements.version.value &&
          draft.savedAt>Date.now()-60000) {
        words.value=draft.text;
        status.textContent='Spot saved to the client. Your script edits are still unsaved.';
        delete draft.attachVersion;
        sessionStorage.setItem(draftKey,JSON.stringify(draft));
      } else {
        saved = draft.text;
        notice.hidden = false;
      }
    } else sessionStorage.removeItem(draftKey);
  } catch { /* The editor still works without session storage. */ }
  const spec=document.querySelector('#spec-client');
  if (spec) {
    const panel=spec.querySelector('details');
    const warning=spec.querySelector('.spec-warning');
    const savedClient=spec.querySelector('select');
    const name=spec.querySelector('[name=name]');
    const key=text=>text.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
    document.querySelector('a[href="#spec-client"]').onclick=()=>{ panel.open=true; };
    if (location.hash==='#spec-client') panel.open=true;
    spec.addEventListener('input',()=>{ warning.textContent=''; });
    spec.addEventListener('submit',event=>{
      function stop(message) {
        event.preventDefault();
        warning.textContent=message;
        warning.focus();
      }
      if (words.readOnly) return stop('Finish or discard the recording before saving to a client.');
      if (event.target.contains(name)) {
        if (!name.value.trim()) return stop('Enter a client name.');
        const match=savedClient && Array.from(savedClient.options).find(option=>option.value && key(option.textContent)===key(name.value));
        if (match) {
          savedClient.value=match.value;
          savedClient.closest('details').open=true;
          stop('This client is already saved. Check the selected client and choose Save to client.');
          savedClient.focus();
          return;
        }
      }
      if (!dirty()) return;
      try {
        sessionStorage.setItem(draftKey,JSON.stringify({
          text:words.value,savedAt:Date.now(),attachVersion:form.elements.version.value
        }));
      } catch {
        stop('Save your script edits first. This browser can’t keep them during the client change.');
      }
    });
  }
  function lockMail() {
    const locked=dirty() || words.readOnly;
    const create=document.querySelector('#campaign button');
    if (create) {
      create.disabled=locked;
      create.nextElementSibling.hidden=!locked;
    }
    for (const field of document.querySelectorAll('#client-review .mail-invite :is(button,input,select)'))
      field.disabled = locked;
  }
  function updateTiming() {
    const changed = dirty();
    practice.disabled = words.readOnly || !words.value.trim();
    for (const load of earlier) load.disabled=words.readOnly || changed;
    const controls = document.querySelector('#record-actions');
    if (controls) controls.disabled = changed;
    lockMail();
    const link = document.querySelector('.record-link');
    if (link) link.hidden = changed;
    form.querySelector('button:not([type])').disabled = !changed;
    undo.hidden = !changed;
    document.querySelector('#save-reminder').hidden = !changed;
    for (const button of document.querySelectorAll('#script-options form[action$="/script"] button, .spot-versions form[action$="/details"] button, #client-review form[action$="/share"] button, form[action$="/versions"] button, #snap form[action$="/snap"] button'))
      button.disabled = changed;
    const text = words.value.trim();
    const spoken = normalize(text);
    const total = spoken.split(/\s+/).filter(Boolean).length;
    const rate = Number(clock.dataset.rate);
    const spare = Math.floor(target*rate)-total;
    count.textContent = total + (total===1?' word':' words');
    clock.textContent = '~'+Math.ceil(total/rate)+'s read / '+target+'s';
    fit.textContent = spare<0?'Trim about '+(-spare)+' words':spare>6?'Room for '+spare+' words':'Fits the slot';
    fit.classList.toggle('over',spare<0);
    speech.hidden = spoken===text.replace(/\s+/g,' ');
    speech.querySelector('p').textContent=spoken;
    if (terms) terms.hidden = text.includes(terms.querySelector('p').textContent);
  }
  function edited() {
    updateTiming();
    notice.hidden = true;
    status.textContent = '';
    try {
      if (dirty()) {
        sessionStorage.setItem(draftKey,JSON.stringify({text:words.value,savedAt:Date.now()}));
        status.textContent = 'Unsaved edits kept in this tab for 30 minutes.';
      } else sessionStorage.removeItem(draftKey);
    } catch { if (dirty()) status.textContent='Temporary storage unavailable. Save before leaving.'; }
  }
  const replace = text=>{words.value = text; edited(); words.focus();};
  document.querySelector('#restore-copy').onclick = ()=>replace(saved);
  document.querySelector('#discard-copy').onclick = edited;
  undo.onclick = ()=>replace(defaultCopy);
  for (const load of earlier) {
    load.hidden=false;
    load.onclick=()=>{
      if (dirty() || words.readOnly) return;
      replace(load.previousElementSibling.textContent);
      status.textContent=dirty()?'Earlier draft loaded. Save to keep it or choose Undo edits.':'This is already the saved script.';
    };
  }
  if (terms) terms.querySelector('button').onclick = ()=>{
    const text = (words.value.trim()+'\n'+terms.querySelector('p').textContent).trim();
    if (text.length>words.maxLength) { status.textContent='Shorten the script before adding the disclaimer.'; return; }
    replace(text);
  };
  copy.hidden = false;
  copy.onclick = async ()=>{
    try {await navigator.clipboard.writeText(words.value); status.textContent='Script copied.';}
    catch { words.select(); status.textContent='Select Copy to copy this script.'; }
  };
  const protect = ()=>{
    practice.disabled = words.readOnly || !words.value.trim();
    lockMail();
    undo.disabled = words.readOnly;
    for (const load of earlier) load.disabled=words.readOnly || dirty();
    document.querySelector('#restore-copy').disabled = words.readOnly;
    if (terms) terms.querySelector('button').disabled = words.readOnly;
  };
  new MutationObserver(protect).observe(words,{attributes:true,attributeFilter:['readonly']});
  words.addEventListener('input', edited);
  window.addEventListener('pageshow',updateTiming);
  words.addEventListener('keydown',event=>{
    if ((event.metaKey || event.ctrlKey) && event.key==='Enter' && dirty() && !words.readOnly) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  updateTiming();
  import('/quickstart-tools.js').then(({timing,setupRehearsal})=>{
    const read=text=>timing(text,target,Number(clock.dataset.rate)*60);
    normalize = text=>read(text).spoken;
    if (document.querySelector('#rehearsal')?.showModal) {
      setupRehearsal(()=>read(words.value.trim()));
      practice.hidden=false;
    }
    updateTiming();
  }).catch(()=>{ /* Retain the plain word counter if the speech helper is unavailable. */ });
}

const client = document.querySelector('#draft-client');
if (client) {
  const brief = document.querySelector('#draft-brief');
  let previous = '';
  client.addEventListener('change', () => {
    const next = client.selectedOptions[0].dataset.brief || '';
    if (!brief.value.trim() || brief.value === previous) brief.value = next;
    previous = next;
  });
}

const copyLink = document.querySelector('#copy-link');
if (copyLink) copyLink.onclick = async () => {
  const link = document.querySelector('#review-link');
  const message = document.querySelector('#copy-status');
  const label = copyLink.dataset.label || 'Link';
  try {
    await navigator.clipboard.writeText(link.value);
    message.textContent = ' ' + label + ' copied.';
  } catch {
    link.focus();
    link.select();
    message.textContent = ' Select Copy to copy this ' + label.toLowerCase() + '.';
  }
};

const share = document.querySelector('[data-share-link]');
if (share && navigator.share) {
  share.hidden = false;
  share.onclick = async ()=>{
    const url = document.querySelector('#review-link').value;
    try { await navigator.share({url}); }
    catch (error) {
      if (error.name!=='AbortError') document.querySelector('#copy-status').textContent='Use Copy link to share this privately.';
    }
  };
}

// Pair a note with the exact reviewed audio, even when the revision also has
// a take of its own. Preserve plain text if playback is unavailable.
function linkFeedback(note,player) {
  if (!note || !player) return;
  const status=note.parentElement.querySelector('.cue-status');
  const text=note.textContent;
  let active;
  function reset() {
    if (!active) return;
    active.setAttribute('aria-label','Play from '+active.textContent.slice(1,-1));
    active.classList.remove('playing');
    active=null;
  }
  function cue(part) {
    const [m,s]=part.slice(1,-1).split(':').map(Number);
    const seconds=60*m+s;
    if (seconds>=player.duration) return part;
    const button=document.createElement('button');
    button.className='cue';
    button.type='button';
    button.textContent=part;
    button.setAttribute('aria-label','Play from '+part.slice(1,-1));
    button.onclick=async()=>{
      if (active===button && !player.paused) {
        player.pause();
        return;
      }
      reset();
      active=button;
      button.classList.add('playing');
      button.setAttribute('aria-label','Pause playback');
      status.textContent='';
      try {
        player.currentTime=seconds;
        await player.play();
      } catch (error) {
        if (active!==button) return;
        reset();
        if (error.name!=='AbortError') status.textContent='Use the recording controls to play this moment.';
      }
    };
    return button;
  }
  function link() {
    if (!Number.isFinite(player.duration) || player.duration<=0) return;
    const parts=text.split(/(\[\d{1,2}:[0-5]\d\])/);
    note.replaceChildren(...parts.map((part,i)=>i%2?cue(part):part));
  }
  function unavailable() {
    reset();
    note.textContent=text;
    status.textContent='This recording is unavailable. Refresh to check the latest version.';
  }
  player.addEventListener('error',unavailable);
  player.addEventListener('pause',()=>{ if (player.paused) reset(); });
  if (player.error) unavailable();
  else if (player.readyState) link();
  else player.addEventListener('loadedmetadata',link,{once:true});
}

linkFeedback(document.querySelector('#client-review blockquote'),document.querySelector('#recording > audio'));
const previousReview=document.querySelector('.revision-feedback');
if (previousReview) {
  const audio=previousReview.querySelector('audio');
  linkFeedback(previousReview.querySelector('.copy'),audio);
  previousReview.addEventListener('toggle',()=>{ if (!previousReview.open) audio.pause(); });
}
