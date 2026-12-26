import { micPCM, cutWav, analyze } from './audio-tools.js';

const byId=id=>document.getElementById('ev-'+id);
const node=byId('mic');
const speaker=byId('speaker');
const render=document.getElementById('edison-take');

if (render) {
  const form=render.querySelector('form');
  form.addEventListener('submit',event=>{
    const words=document.getElementById('script-words');
    const message=form.querySelector('small');
    if (words?.readOnly || words?.value!==words?.defaultValue) {
      event.preventDefault();
      message.textContent=words?.readOnly?'Finish or discard your local recording first.':'Save your script edits before recording.';
      return;
    }
    form.querySelector('button').disabled=true;
    message.textContent='Creating the voiceover from the saved script…';
  });
  window.addEventListener('pageshow',()=>{ form.querySelector('button').disabled=false; });
}

function microphone() {
  const record=byId('record'), stage=byId('stage'), level=byId('level');
  const time=byId('time'), message=byId('message'), reading=byId('read');
  const local=byId('local'), player=local.querySelector('audio');
  const retake=byId('retake'), create=byId('create');
  let session, recording;
  function discard() {
    player.pause();
    if (player.src) URL.revokeObjectURL(player.src);
    player.removeAttribute('src');
    recording=null;
    if (create) {
      create.reset();
      create.hidden=true;
    }
    local.hidden=true;
    record.hidden=false;
    record.disabled=false;
    record.textContent='Start recording';
    message.textContent='Find a quiet room. Read at your natural pace, with a few pauses.';
    stage.textContent='Ready to record';
    reading.scrollTop=0;
    time.textContent='0:00';
  }
  function finish(run,warning) {
    if (session!==run) return;
    session=null;
    clearTimeout(run.timeout);
    clearInterval(run.clock);
    run.stream?.getTracks().forEach(track=>track.stop());
    run.node?.port.close();
    run.context?.close().catch(()=>{});
    discard();
    level.value=0;
    if (!run.frames) {
      message.textContent=warning || 'No sound received. Please try again.';
      return;
    }
    const frames=run.frames, rate=run.context.sampleRate;
    const pcm=micPCM(run.chunks,rate,frames);
    const info=analyze(pcm);
    recording=cutWav(pcm,0,frames);
    player.src=URL.createObjectURL(recording);
    local.hidden=false;
    record.hidden=true;
    stage.textContent='Your local recording';
    updateTime(frames/rate);
    const valid=frames>=30*rate && info.peak>0.006;
    message.textContent=frames<30*rate?'Try again and read for at least 30 seconds.':
      !valid?'Too quiet. Move closer to the microphone and try again.':
      create?'Listen to your recording, then review the permissions below.':'Listen to your practice read. Your recording stays on this device.';
    if (create && valid) create.hidden=false;
    local.scrollIntoView({block:'center'});
  }
  function updateTime(seconds) {
    time.textContent=Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
  }
  record.onclick=async()=>{
    if (session) {
      const run=session;
      if (!run.node) return finish(run,'Recording cancelled.');
      record.disabled=true;
      run.node.port.postMessage('stop');
      clearTimeout(run.timeout);
      run.timeout=setTimeout(()=>finish(run),1000);
      return;
    }
    const run=session={frames:0,chunks:[]};
    record.textContent='Cancel';
    message.textContent='Allow microphone access when asked.';
    try {
      const context=run.context=new AudioContext({sampleRate:44100});
      await context.resume();
      if (session!==run) return;
      await context.audioWorklet.addModule('/microphone.js');
      if (session!==run) return;
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if (session!==run) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      run.stream=stream;
      const worklet=run.node=new AudioWorkletNode(context,'station-microphone');
      stream.getAudioTracks()[0].onended=worklet.onprocessorerror=()=>finish(run);
      let peak=0;
      worklet.port.onmessage=({data})=>{
        if (run!==session) return;
        if (data==='done') return finish(run);
        run.frames+=data.length;
        run.chunks.push(data);
        for (const sample of data) peak=Math.max(peak,Math.abs(sample));
      };
      context.createMediaStreamSource(stream).connect(worklet);
      worklet.connect(context.destination);
      record.textContent='Stop recording';
      stage.textContent='Recording';
      message.textContent='Read aloud and tap Stop when finished.';
      node.scrollIntoView({block:'center'});
      run.timeout=setTimeout(()=>finish(run),91000);
      run.clock=setInterval(()=>{
        level.value=Math.sqrt(peak/32768);
        peak=0;
        updateTime(run.frames/context.sampleRate);
      },100);
    } catch {
      finish(run,'Microphone unavailable. Allow microphone access and reopen this page in a recent browser.');
    }
  };
  retake.onclick=()=>{discard();record.focus();};
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden && session) finish(session,'Microphone paused. Tap Start when ready.');
  });
  window.addEventListener('pagehide',()=>{
    if (session) finish(session);
    discard();
  });
  return {discard,audio:()=>recording};
}

function enrollment(mic) {
  const stage=byId('status'),result=byId('result'),create=byId('create'),approve=byId('approve');
  const sample=byId('sample'),intro=byId('intro'),preview=byId('preview');
  const manage=byId('manage'),stop=byId('stop'),identity=byId('identity');
  const personal=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
  let key=location.hash.slice(1) || history.state?.voiceKey;
  let fallback=location.hash ? undefined : history.state?.voiceInvite;
  let receipt, busy=false, ended=false;
  function use(value,invite) {
    // The server switches to a speaker-only link when the upload arrives.
    // A reload during that handoff needs both possibilities in this tab.
    history.replaceState({voiceKey:value,voiceInvite:invite},'','/voice');
    key=value;
    fallback=invite;
  }
  async function request(path,body,extra={}) {
    const response=await fetch('/voice/'+path,{method:'POST',body,headers:{'X-Voice-Key':key,...extra},
      credentials:'omit',redirect:'error'});
    if (!response.ok) {
      let warning='Could not complete this step. Open your private link to check its status.';
      if (response.status===410) warning='This link is closed. Ask the studio for a new invitation.';
      else if (response.status===409 && path==='reading') warning='The studio needs space for your preview. Ask them to check storage and then try again.';
      else if (response.status===429) warning='The studio has reached its limit. Please try again later.';
      else if (response.status===403) warning='Check your name, permissions and studio access.';
      else if (response.status===400) warning='Try a clear reading of 30 to 90 seconds.';
      else if (response.status===422) warning='The voice provider needs more verification. The voice was not enabled.';
      else if (response.status===502) warning='The preview failed. Ask the studio for a new invitation.';
      throw Object.assign(new Error(warning),{status:response.status});
    }
    return response;
  }
  function warning(error) {
    result.textContent=error?.message || 'Please reopen your private link and try again.';
  }
  function forgetPreview() {
    sample.pause();
    if (sample.src) URL.revokeObjectURL(sample.src);
    sample.removeAttribute('src');
    receipt=null;
  }
  async function display(data) {
    if (ended) return;
    const state=data.state;
    identity.hidden=state==='revoked';
    intro.hidden=state!=='invited';
    preview.hidden=state!=='preview';
    manage.hidden=state==='invited' || state==='revoked';
    stop.hidden=state==='revoked';
    byId('person').textContent=data.speaker || '';
    byId('studio').textContent=data.studio || '';
    byId('scope').textContent='Your voice for '+data.advertiser+' only · '+data.days+' days from your approval.';
    stage.textContent={
      invited:'Step 1 of 2 · Record a sample',
      building:'Creating your private AI preview…',
      preview:'Step 2 of 2 · Review your voice',
      accepted:'Approved. The studio will confirm with you before use.',
      active:'Active until '+new Date(data.expires || 0).toLocaleDateString()+'.',
      revoked:'Permission withdrawn. New use is blocked and deletion has been requested.'
    }[state];
    result.textContent='';
    if (state==='building') {
      setTimeout(()=>{ if (!ended) open().catch(warning); },4000);
    } else if (state==='revoked') {
      ended=true;
      forgetPreview();
      mic.discard();
      use('');
    } else if (state==='preview') {
      approve.querySelector('button').disabled=true;
      const response=await request('preview');
      const blob=await response.blob();
      if (ended) return;
      receipt=response.headers.get('X-Preview-Receipt');
      sample.src=URL.createObjectURL(blob);
      sample.onended=()=>{approve.querySelector('button').disabled=!receipt;};
      sample.onerror=()=>{result.textContent='Playback failed. Reopen the link in a browser that supports MP3.';};
      result.textContent='Play the preview through to the end to enable approval.';
      preview.scrollIntoView({block:'center'});
    } else if (state==='accepted') {
      forgetPreview();
      stage.scrollIntoView({block:'center'});
    }
  }
  async function open() {
    let data;
    try {
      data=await (await request('open')).json();
    } catch (error) {
      // Try the invitation only after a definite rejection of the new link.
      // Never resubmit the reading to recover an interrupted preview.
      if (!fallback || error.status!==410) throw error;
      data=await (await request('open',undefined,{'X-Voice-Key':fallback})).json();
      use(fallback);
    }
    if (fallback) use(key);
    if (data.state!=='invited' && mic.audio()) mic.discard();
    await display(data);
    return data.state;
  }
  if (!/^[a-f0-9]{64}$/.test(key)) {
    stage.textContent='Open the complete private link sent by your studio.';
    return;
  }
  use(key,fallback);
  create.onsubmit=async event=>{
    event.preventDefault();
    if (busy || !mic.audio()) return;
    const reading=mic.audio(), next=personal();
    busy=true;
    create.querySelector('button').disabled=true;
    byId('retake').disabled=true;
    result.textContent='Creating your private preview. This may take about a minute…';
    const label=create.elements.speaker.value.trim();
    try {
      if (fallback && await open()!=='invited') return;
      use(next,key);
      const response=await request('reading',reading,{'Content-Type':'audio/wav','X-Voice-Consent':'edison-voice-v1',
        'X-Voice-Name':encodeURIComponent(label),'X-Voice-Personal':next,'X-Voice-Key':fallback});
      const data=await response.json();
      use(next);
      mic.discard();
      await display(data);
    } catch (error) {
      if (fallback) {
        if (error.status>=400 && error.status<500 && error.status!==410) use(fallback);
        else {
          try { if (await open()!=='invited') return; }
          catch (recovery) {
            if (recovery.status!==410) {
              result.textContent='We couldn’t confirm the preview. Reconnect and reload this tab to check it.';
              return;
            }
          }
        }
      }
      warning(error);
    } finally {
      create.querySelector('button').disabled=false;
      byId('retake').disabled=false;
      busy=false;
    }
  };
  approve.onsubmit=async event=>{
    event.preventDefault();
    if (busy || !receipt || approve.querySelector('button').disabled) return;
    busy=true;
    approve.querySelector('button').disabled=true;
    try {
      const body=new URLSearchParams({permission:'edison-voice-v1',receipt});
      await display(await (await request('approve',body)).json());
    } catch (error) { warning(error); }
    finally { busy=false; approve.querySelector('button').disabled=!receipt; }
  };
  byId('copy').onclick=async()=>{
    const link=location.origin+'/voice#'+key;
    try {
      await navigator.clipboard.writeText(link);
      result.textContent='Private link copied. Keep it somewhere safe.';
    } catch {
      const field=byId('link');
      field.hidden=false;
      field.value=link;
      field.select();
      result.textContent='Copy the selected permission link and keep it safe.';
    }
  };
  byId('revoke').onclick=async()=>{
    if (busy) { result.textContent='Please wait for the current step to finish first.'; return; }
    busy=true;
    try {
      await display(await (await request('revoke')).json());
    } catch (error) { warning(error); }
    finally { busy=false; }
  };
  window.addEventListener('pagehide',forgetPreview);
  window.addEventListener('pageshow',event=>{if (event.persisted && !ended) open().catch(warning);});
  open().catch(error=>{stage.textContent='Private invitation unavailable.';warning(error);});
}

if (node) {
  const mic=microphone();
  if (speaker) enrollment(mic);
}
