import { start } from './quickstart-tools.js';

function setupSave(form,scratch,rememberAttempt) {
  const selected=form.dataset.initialClient;
  const submit=form.querySelector('button[type=submit]');
  const status=document.getElementById('demo-result');
  let busy=false;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy) return;
    const body=new URLSearchParams(new FormData(form));
    body.set('draft_key',form.dataset.draft);
    if (selected!=='new') body.set('initial_client',selected);
    rememberAttempt(body);
    busy=true;
    submit.disabled=true;
    form.inert=true;
    status.textContent='Saving your spot…';
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),20000);
    let warning='We couldn’t confirm the save. Your draft is here. Try saving again.';
    try {
      const response=await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},
        body,signal:controller.signal});
      if (response.redirected) {
        warning='Your session has ended. Copy your script before signing back in.';
      } else if (response.headers.get('Content-Type')?.includes('application/json')) {
        const result=await response.json();
        if (response.ok && /^\/spots\/\d+(\?saved=profile)?$/.test(result.url)) {
          try { sessionStorage.removeItem(scratch); } catch { /* Storage unavailable. */ }
          window.location.assign(result.url);
          return;
        }
        if (response.status<500 && result.error) warning=result.error;
      }
    } catch { /* Keep the same request ID for a safe retry. */ }
    finally {
      clearTimeout(timer);
      busy=false;
      form.inert=false;
      submit.disabled=false;
    }
    status.textContent=warning;
    submit.focus({preventScroll:true});
  });
}

start(document.getElementById('quickstart'),setupSave);
