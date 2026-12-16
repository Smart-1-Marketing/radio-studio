// Shared by the live preview and the plain HTML form submission.
export const tones = {
  conversational:'Conversational',
  playful:'Playful',
  direct:'Direct',
  custom:'My own'
};

export function sample(tone,name,offer,cta) {
  if (!name || !offer || tone==='custom') return '';
  const sentence = text => /[.!?…]$/.test(text) ? text : text+'.';
  const hook = sentence(offer);
  const close = sentence(cta || 'Get the details from '+name+' today');
  if (tone==='playful')
    return `We interrupt your regularly scheduled humming for a message from ${sentence(name)} ${hook} ${close} Okay, back to the chorus!`;
  if (tone==='direct')
    return `Don’t miss this from ${sentence(name)} ${hook} ${close}`;
  return `Hey, have you heard what’s happening at ${name}? ${hook} ${close}`;
}

const storageKey = 'radioTrialBrief';
const lifetime = 30 * 60_000;
const limits = {advertiser:120,offer:1500,cta:500,tone:20,script:8000,title:140};

export function takeBrief(storage, now=Date.now()) {
  const raw = storage.getItem(storageKey);
  if (raw==null) return;
  storage.removeItem(storageKey);
  let draft;
  try { draft = JSON.parse(raw); } catch { return; }
  if (!Number.isSafeInteger(draft?.savedAt) || draft.savedAt>now || now-draft.savedAt>=lifetime ||
      typeof draft.tone!=='string' || !Object.hasOwn(tones,draft.tone)) return;
  for (const [key,limit] of Object.entries(limits)) {
    const text = draft[key];
    if (typeof text!=='string' || text.length>limit || text.includes('\0')) return;
  }
  return draft;
}

function setupDemo(form) {
  const copy = form.querySelector('#demo-copy');
  const download = form.querySelector('#demo-download');
  const result = form.querySelector('#demo-result');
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
  form.querySelector('#demo-trial').addEventListener('click',event=>{
    const draft = {savedAt:Date.now()};
    for (const key of Object.keys(limits)) draft[key] = form.elements[key].value;
    draft.tone = form.querySelector('input[name=tone]:checked').value;
    const hasContent = draft.advertiser.trim() || draft.offer.trim() || draft.script.trim() || draft.cta.trim() || draft.title.trim();
    try {
      sessionStorage.removeItem(storageKey);
      if (hasContent) sessionStorage.setItem(storageKey,JSON.stringify(draft));
    } catch {
      // Private browsing can block storage. Let the visitor take a copy first.
      if (hasContent && !window.confirm('Your browser cannot carry this draft to the trial. Continue anyway? Cancel to take a copy first.'))
        event.preventDefault();
    }
  });
  document.querySelector('#demo-fallback').hidden = true;
  form.hidden = false;
  return ()=>{
    copy.disabled = download.disabled = !script.value.trim();
    result.textContent = '';
  };
}

function start(form) {
  const {client,advertiser,offer,cta,script,title} = form.elements;
  // A fieldset without a form can return just the first radio for a name.
  const style = () => form.querySelector('input[name=tone]:checked').value;
  const nameField = form.querySelector('#start-name');
  const example = form.querySelector('#start-example');
  const notes = form.querySelector('#start-notes');
  const reset = form.querySelector('#start-reset');
  const stale = form.querySelector('#start-stale');
  const timing = form.querySelector('#start-time');
  // Keep edits by style. Trying another sample or changing the brief should
  // never wipe out someone's work.
  const edits = new Map();
  const updateDemo = !client && setupDemo(form);
  const demo = [advertiser,offer,cta];
  const hasDemo = () => (!client || client.value==='spec') && demo.every(field=>field.value===field.placeholder);
  const fields = () => {
    const saved = client && client.value!=='new' && client.value!=='spec';
    const name = saved ? client.selectedOptions[0].textContent : advertiser.value.trim();
    return {saved, name, copy:sample(style(),name,offer.value.trim(),cta.value.trim())};
  };

  function refresh() {
    const {saved,name,copy} = fields();
    nameField.hidden = saved;
    advertiser.disabled = saved;
    advertiser.required = !saved;
    const custom = style()==='custom';
    offer.required = !custom;
    form.querySelector('#start-extra').hidden = !custom;
    if (notes) {
      const brief = client.selectedOptions[0].dataset.notes;
      notes.hidden = !brief || brief.length>offer.maxLength || Boolean(offer.value.trim());
    }
    example.hidden = custom || saved || edits.size>0 || (!hasDemo() && Boolean(name || offer.value || cta.value));
    example.textContent = hasDemo()?'Clear example':'Try an example';
    title.placeholder = name ? name+' · '+tones[style()] : 'Named automatically';
    const edit = edits.get(style());
    const text = edit?.text ?? copy;
    if (script.value!==text) script.value = text;
    script.required = true;
    script.placeholder = custom ? 'Type or paste your own script.' : 'Your sample will appear as you fill in the brief.';
    const changed = edit && !custom && edit.copy!==copy;
    stale.hidden = !changed;
    reset.hidden = !edit || custom || !copy;
    reset.textContent = changed?'Use updated sample':'Use original sample';
    if (updateDemo) updateDemo();
    const count = text.trim().split(/\s+/).filter(Boolean).length;
    timing.textContent = count ? count+(count===1?' word':' words')+' · About '+Math.ceil(count/Number(timing.dataset.rate))+' sec' : '';
  }

  function remember() {
    const {copy} = fields();
    if (script.value===copy && copy) edits.delete(style());
    else edits.set(style(),{text:script.value,copy});
  }
  // The server emits this marker only for a new, empty trial workspace.
  const notice = document.querySelector('#trial-draft');
  if (notice) {
    let draft;
    try { draft = takeBrief(sessionStorage); } catch { /* Storage disabled. */ }
    if (draft) {
      for (const key of Object.keys(limits)) form.elements[key].value = draft[key];
      if (demo.every(field=>field.value===field.placeholder)) client.value = 'spec';
      notice.hidden = false;
    }
  }
  if (script.value) remember();
  script.addEventListener('input',remember);
  form.addEventListener('input',refresh);
  notes?.addEventListener('click',()=>{
    offer.value = client.selectedOptions[0].dataset.notes;
    refresh();
    offer.focus();
  });
  reset.addEventListener('click',()=>{
    edits.delete(style());
    refresh();
    script.focus();
  });
  example.addEventListener('click',()=>{
    const clear = hasDemo();
    if (client) client.value = clear?'new':'spec';
    for (const field of demo) field.value = clear?'':field.placeholder;
    refresh();
    if (clear) advertiser.focus();
    else form.querySelector('input[name=tone]:checked').focus();
  });
  refresh();
}

if (typeof document!=='undefined') start(document.querySelector('#quickstart'));
