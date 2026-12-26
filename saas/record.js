import { readPCM, importVoice, micPCM, analyze, selectionPeak, gainToTarget, cutWav, timing, slotProgress } from './audio-tools.js';

(() => {
  const controls = document.querySelector('#record-actions');
  if (!controls) return;
  const snap = controls.hasAttribute('data-snap');
  const consent = document.querySelector('#snap-consent');
  const form = controls.querySelector('#upload');
  const upload = form.querySelector('button');
  const options = controls.querySelector('#record-options');
  const previous=controls.querySelector('#load-audio');
  const record = controls.querySelector('#record');
  const message = controls.querySelector('#record-status');
  const elapsed = controls.querySelector('#record-time');
  const countIn = controls.querySelector('#count-in');
  const cue = controls.querySelector('#count-cue');
  const progress = controls.querySelector('#slot-progress');
  const level = controls.querySelector('meter');
  const prompter = controls.querySelector('#prompter');
  const words=prompter.querySelector('p');
  const scroll=prompter.querySelector('#scroll-script');
  const pace=prompter.querySelector('#scroll-pace');
  const preview = controls.querySelector('#record-preview');
  const player = preview.querySelector('audio');
  const saveButton = preview.querySelector('#save-take');
  const download = preview.querySelector('#download-take');
  const discard = preview.querySelector('#discard-take');
  const script = document.querySelector('#script-words');
  let take, capture;
  let saving = false;

  // A take belongs to one specific saved script. Keep the words visible
  // throughout the read and protect the draft until it's saved or discarded.
  function updateControls() {
    const busy = Boolean(capture || take || saving || reading);
    if (script) script.readOnly = busy;
    record.hidden = Boolean(take);
    record.disabled = saving || reading || Boolean(capture?.stopping);
    record.textContent = capture?.stopping ? 'Finishing…' : capture?.ready ? 'Stop recording' :
      capture?.counting ? 'Cancel countdown' : capture ? 'Cancel' : 'Record with microphone';
    controls.classList.toggle('on-air', Boolean(capture?.ready));
    level.hidden = live.hidden = !capture?.ready;
    label.textContent=capture?.ready?'Recording':capture?.counting?'Get ready':capture?'Mic setup':
      take?'Local preview':reading?'Reading recording':'Ready to record';
    if (!snap) {
      countIn.parentElement.hidden=busy;
      cue.hidden=!capture?.counting;
      progress.hidden=!capture?.ready;
      controls.classList.toggle('counting',Boolean(capture?.counting));
      if (!capture?.ready) {
        countdown.textContent=target+' sec slot';
        progress.value=0;
        delete controls.dataset.stage;
      }
    }
    controls.classList.toggle('has-take',Boolean(take));
    if (edit) edit.querySelector('fieldset').disabled=saving;
    if (upload) controls.querySelector('input[type=file]').disabled=reading;
    if (options) options.hidden = busy;
    preview.hidden = !take;
    if (upload) upload.disabled = saving || reading;
    if (previous) previous.disabled = busy;
    if (consent) consent.disabled = saving;
    discard.disabled = saveButton.disabled = saving;
    if (capture?.ready || take || saving) window.addEventListener('beforeunload',warn);
    else window.removeEventListener('beforeunload',warn);
  }
  function warn(event) {
    event.preventDefault();
    event.returnValue = true;
  }
  function clock(seconds) {
    elapsed.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
  }
  function clearTake() {
    player.pause();
    clearTimeout(renderTimer);
    if (take) URL.revokeObjectURL(download.href);
    player.removeAttribute('src');
    player.load();
    download.removeAttribute('href');
    take = null;
    clip = null;
    if (edit) {
      for (const slider of [from,to]) slider.onkeydown=null;
    }
  }
  discard.onclick = () => {
    clearTake();
    clock(0);
    form.querySelector('input[type=file]').value='';
    if (snap) prompter.open = true;
    if (consent) consent.checked = false;
    message.textContent = 'Take discarded. Ready to record again.';
    updateControls();
    record.focus();
  };

  if (consent) consent.onchange=()=>{
    if (consent.checked && take) message.textContent='Ready to send your recording for this commercial.';
    else if (take) message.textContent='Check the consent box before sending your recording.';
  };

  async function save(blob) {
    if (saving || capture || controls.disabled) return;
    if (blob.size > 12 * 1024 * 1024) {
      message.textContent = 'Choose a WAV file of 12 MiB or less.';
      return;
    }
    const headers = {'Content-Type':'audio/wav'};
    if (snap) {
      const key = document.querySelector('#record-key')?.value;
      if (!key) {
        message.textContent = 'Please download your WAV and request a new recording link.';
        return;
      }
      if (!consent?.checked) {
        message.textContent = 'Check the consent box before sending your recording.';
        consent?.focus();
        consent?.reportValidity();
        return;
      }
      headers['X-Recording-Key'] = key;
      headers['X-Recording-Consent'] = 'recording-v1';
    }
    const fields = new URLSearchParams({version:form.elements.version?.value || '',take:form.elements.take?.value || ''});
    saving = true;
    updateControls();
    message.textContent = snap ? 'Sending recording…' : 'Saving recording…';
    try {
      const response = await fetch(form.action+'?'+fields,{method:'POST',body:blob,headers,redirect:'error'});
      if (response.status!==201) {
        const doc = new DOMParser().parseFromString(await response.text(),'text/html');
        const error = doc.querySelector('main p')?.textContent || (snap ? 'Recording could not be sent.' : 'Recording could not be saved.');
        message.textContent = error + (take ? ' Download your WAV before leaving.' : '');
      } else {
        window.removeEventListener('beforeunload',warn);
        clearTake();
        if (snap) {
          location.replace('/snap/sent');
          return;
        }
        history.replaceState(null,'',location.pathname + '#recording');
        location.reload();
        return;
      }
    } catch {
      message.textContent = take ? 'Couldn’t confirm the recording. Download your WAV before leaving.'
        : 'Couldn’t confirm the upload. Check your connection and try again.';
    }
    saving = false;
    updateControls();
    message.focus();
  }
  const wave=controls.querySelector('#audio-wave');
  const live=controls.querySelector('#live-levels');
  const label=controls.querySelector('#mic-label');
  const edit=controls.querySelector('#audio-edit');
  const from=controls.querySelector('#trim-start');
  const to=controls.querySelector('#trim-end');
  const trim=controls.querySelector('#cut-quiet');
  const reset=controls.querySelector('#reset-trim');
  const adjust=controls.querySelector('#match-peak');
  const target=Number(controls.dataset.target);
  const countdown=controls.querySelector('#mic-target');
  const advice=controls.querySelector('#audio-advice');
  const levels=new Float32Array(130);
  let clip, reading=false, renderTimer;

  // Render actual per-channel PCM peaks, downsampled to the screen's width.
  // The playhead tracks the trimmed player against the original timeline.
  function draw(canvas,peaks,start=0,end=1,position=-1,gain=1) {
    const g=canvas.getContext('2d');
    if (!g) return;
    const w=canvas.width,h=canvas.height;
    g.clearRect(0,0,w,h);
    g.fillStyle='#36526a';
    g.fillRect(0,h/2,w,1);
    for (let x=0;x<w;x+=6) {
      const active=x>=start*w && x<end*w;
      let amplitude=0;
      for (let i=Math.floor(x/w*peaks.length);i<Math.ceil((x+6)/w*peaks.length) && i<peaks.length;i++)
        amplitude=Math.max(amplitude,peaks[i]);
      amplitude*=active?gain:1;
      const height=Math.max(2,Math.sqrt(Math.min(amplitude,1))*h*.94);
      g.fillStyle=!active?'#3e5267':amplitude>.999?'#ff845e':x<position*w?'#f5fffb':'#8df1cc';
      g.fillRect(x,(h-height)/2,4,height);
    }
    for (const p of [start,end,position]) if (p>=0) {
      g.fillStyle=p===position?'#ff835d':'#8df1cc';
      g.fillRect(Math.min(w-3,p*w),0,3,h);
    }
  }
  function paint() {
    if (!clip) return;
    const {source,info,start,end,gain}=clip;
    const position=(start+player.currentTime*source.rate)/source.frames;
    draw(wave,info.peaks,start/source.frames,end/source.frames,position,gain);
  }
  player.addEventListener('timeupdate',paint);
  wave.onclick=event=>{
    if (!clip || !Number.isFinite(player.duration)) return;
    const rect=wave.getBoundingClientRect();
    const {source,start,end}=clip;
    const frame=source.frames*(event.clientX-rect.left)/rect.width;
    player.currentTime=(Math.min(end,Math.max(start,frame))-start)/source.rate;
    paint();
  };
  function readout() {
    const {source,info,start,end}=clip;
    const {channels,bits,rate}=source;
    const peak=selectionPeak(source,info,start,end);
    clip.gain=adjust?.checked ? gainToTarget(peak) : 1;
    const level=peak*clip.gain;
    const format=seconds=>seconds.toFixed(3)+' s';
    const duration=(end-start)/rate;
    controls.querySelector('#audio-format').textContent=rate/1000+' kHz · '+bits+'-bit · '+(channels===1?'mono':'stereo');
    controls.querySelector('#audio-peak').textContent=level>0?'Peak '+(20*Math.log10(level)).toFixed(1)+' dBFS':'Silent';
    controls.querySelector('#audio-window').textContent=start || end!==source.frames ?
      format(start/rate)+' – '+format(end/rate) : 'Full take';
    controls.querySelector('#audio-length').textContent=snap?format(duration):timing(duration,target);
    advice.textContent=peak<=.005?'Almost silent. Check your microphone before using this take.':
      peak<.05?'Very quiet recording. Try moving closer to the microphone.':
      peak>=.999?'Possible clipping in the original. Listen for distortion or try recording a little farther from the mic.':'';
    advice.hidden=!advice.textContent;
    if (edit) {
      controls.querySelector('#audio-in').textContent=format(start/rate);
      controls.querySelector('#audio-out').textContent=format(end/rate);
      from.setAttribute('aria-valuetext',format(start/rate));
      to.setAttribute('aria-valuetext',format(end/rate));
      from.value=start;
      to.value=end;
      trim.disabled=info.start===start && info.end===end || !info.start && info.end===source.frames;
      reset.disabled=!start && end===source.frames && !adjust.checked;
    }
    paint();
  }
  function renderCut() {
    clearTimeout(renderTimer);
    renderTimer=undefined;
    const {source,start,end,gain,file}=clip;
    player.pause();
    const old=download.getAttribute('href');
    // Leave untouched imports byte-identical, including any cue metadata.
    take=file && !start && end===source.frames && gain===1 ? file : cutWav(source,start,end,gain);
    player.src=download.href=URL.createObjectURL(take);
    if (old) URL.revokeObjectURL(old);
    paint();
  }
  function loadClip(source,file=null) {
    if (consent) consent.checked=false;
    clip={source,file,info:analyze(source),start:0,end:source.frames,gain:1};
    if (edit) {
      edit.open=false;
      adjust.checked=false;
      from.max=to.max=source.frames;
      // A range with integer frames exposes sample-aligned edits. A keypress
      // moves about a hundredth of a second while the exact endpoint survives.
      const arrow=(slider,event)=>{
        if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const sign=['ArrowLeft','ArrowDown'].includes(event.key)?-1:1;
        slider.value=Number(slider.value)+sign*Math.round(source.rate*(event.shiftKey ? .1 : .01));
        resize(slider);
        renderCut();
      };
      for (const slider of [from,to]) slider.onkeydown=event=>arrow(slider,event);
    }
    if (!snap && !Number(saveButton.dataset.replace)) saveButton.textContent=file?'Save uploaded take':'Save microphone take';
    readout();
    renderCut();
    clock(Math.floor(source.frames/source.rate));
    updateControls();
    player.focus({preventScroll:true});
    preview.scrollIntoView({block:'nearest'});
  }
  function resize(slider) {
    // Maintain at least 50 ms, or the whole clip if shorter.
    player.pause();
    const minimum=Math.min(clip.source.frames,Math.ceil(.05*clip.source.rate));
    if (slider===from) clip.start=Math.min(Number(from.value),clip.end-minimum);
    else clip.end=Math.max(Number(to.value),clip.start+minimum);
    readout();
  }
  if (edit) {
    for (const slider of [from,to]) {
      slider.oninput=()=>{
        resize(slider);
        clearTimeout(renderTimer);
        renderTimer=setTimeout(renderCut,140);
      };
      slider.onchange=()=>{resize(slider);renderCut();};
    }
    function cut(start,end) {
      clip.start=start;
      clip.end=end;
      readout();
      renderCut();
    }
    trim.onclick=()=>cut(clip.info.start,clip.info.end);
    adjust.onchange=()=>cut(clip.start,clip.end);
    reset.onclick=()=>{
      adjust.checked=false;
      cut(0,clip.source.frames);
    };
  }
  async function previewFile(file) {
    if (saving || capture || reading || take || controls.disabled || (!file && !previous)) return;
    reading=true;
    updateControls();
    message.textContent='Preparing a local preview…';
    try {
      if (file) {
        const {source,wav}=await importVoice(file,snap);
        message.textContent=snap?'Listen before sending. Your recording is still on this device.':
          'Preview this WAV. It stays on this device until you save.';
        loadClip(source,wav);
      } else {
        const input=await fetch(previous.dataset.source,{redirect:'error'});
        if (!input.ok) throw new Error();
        const bytes=await input.arrayBuffer();
        message.textContent='Editing a copy. The original recording stays with the previous version.';
        loadClip(readPCM(bytes),new Blob([bytes],{type:'audio/wav'}));
        edit.open=true;
        saveButton.textContent='Save as a new take';
      }
    } catch (error) {
      message.textContent=file?(error.message || 'Choose another voice recording.'):
        'Couldn’t load the previous recording. Reopen the spot and try again.';
      message.focus();
    } finally {
      reading=false;
      updateControls();
    }
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const file=form.querySelector('input[type=file]').files[0];
    if (file) previewFile(file);
  };
  if (previous) previous.onclick=()=>previewFile();
  // Some touch browsers can finish an interrupted drag without a change event.
  function flushCut() { if (renderTimer) renderCut(); }
  download.addEventListener('click',flushCut);
  saveButton.onclick=()=>{
    flushCut();
    if (take) save(take);
  };

  // Scroll only by request. The first visible lines have time to be read
  // before moving. A manual swipe or key press hands control back immediately.
  const settings=prompter.querySelector('.prompter-settings');
  function checkScroll() {
    if (!prompter.open) return;
    // Show controls only for scripts that cannot fit in the recording area.
    const limit=Math.min(window.innerHeight*.34,parseFloat(getComputedStyle(document.documentElement).fontSize)*18);
    settings.hidden=words.scrollHeight<=Math.ceil(limit);
  }
  prompter.addEventListener('toggle',checkScroll);
  window.addEventListener('resize',checkScroll);
  checkScroll();
  const wordCount=words.textContent.trim().split(/\s+/).length;
  function resetScroll() {
    if (!capture) return;
    capture.scrollStart=capture.samples;
    capture.scrollTop=words.scrollTop;
  }
  function scrollPrompter(session) {
    if (!scroll.checked || !prompter.open || settings.hidden) return;
    const height = words.scrollHeight;
    const viewport = words.clientHeight;
    if (!viewport || viewport>=height) return;
    const seconds=(session.samples-session.scrollStart)/session.context.sampleRate;
    const rate=height*Number(pace.value)/(wordCount*60);
    const start=session.scrollTop || -Math.min(viewport*.28,rate*2.5);
    const next=Math.min(height-viewport,Math.max(0,start+seconds*rate));
    words.scrollTop=next;
  }
  scroll.onchange=pace.onchange=resetScroll;
  for (const event of ['wheel','touchstart','keydown','pointerdown']) {
    words.addEventListener(event,()=>{ if (capture) scroll.checked=false; },{passive:true});
  }

  function release(session) {
    clearInterval(session.timer);
    clearTimeout(session.timeout);
    session.stream?.getTracks().forEach(track=>track.stop());
    session.node?.port.close();
    session.context?.close().catch(()=>{});
    capture = null;
  }
  function finish(session,reason) {
    if (capture!==session) return;
    release(session);
    prompter.open = session.samples ? false : session.wasOpen;
    message.textContent = reason || 'No audio was captured. Try recording again.';
    if (session.samples) {
      loadClip(micPCM(session.chunks,session.context.sampleRate,session.samples));
      message.textContent = reason || (snap ? 'Your take is on this device. Listen before you send it.'
        : 'Your take is on this device. Save it to add it to this spot.');
    } else clock(0);
    updateControls();
  }
  function cancelSetup() {
    if (capture && !capture.ready) finish(capture,'Canceled. No audio was recorded.');
  }
  window.addEventListener('pagehide',()=>{
    if (capture) finish(capture,'Recording interrupted.');
  });
  // Never begin a new take in the background or leave a pending count-in.
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) cancelSetup();
  });
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !document.querySelector('dialog[open]')) cancelSetup();
  });
  // The same focused button starts and stops via Space or Enter. Holding a
  // key should never trigger the second action or discard a take.
  controls.addEventListener('keydown',event=>{
    if (event.repeat && event.target.matches('button') && ['Enter',' '].includes(event.key)) event.preventDefault();
  });
  document.addEventListener('play',event=>{
    if (capture && event.target.tagName==='AUDIO') event.target.pause();
  },true);

  function showProgress(session) {
    const rate=session.context.sampleRate;
    if (snap) return clock(Math.floor(session.samples/rate));
    const time=slotProgress(session.samples,rate,target);
    elapsed.textContent=time.elapsed;
    countdown.textContent=time.label;
    progress.value=time.value;
    if (controls.dataset.stage===time.stage) return;
    controls.dataset.stage=time.stage;
    // Announce only milestones. Repeating the timer would drown out the read.
    if (time.stage==='ending') message.textContent=time.label+' in the slot. Recording continues.';
    if (time.stage==='over') message.textContent='Slot reached. Keep reading or stop when ready. Limit 90 seconds.';
  }

  function begin(session) {
    const {context,stream}=session;
    const node = session.node = new AudioWorkletNode(context,'station-microphone');
    node.onprocessorerror = session.interrupted;
    session.timeout = setTimeout(session.interrupted,91000);
    let peak = 0;
    node.port.onmessage = ({data}) => {
      if (capture!==session) return;
      if (data==='done') return finish(session);
      session.chunks.push(data);
      session.samples += data.length;
      for (const sample of data) peak = Math.max(peak,Math.abs(sample));
    };
    level.value = 0;
    levels.fill(0);
    draw(live,levels);
    session.timer = setInterval(()=>{
      level.value = Math.sqrt(peak/32768);
      levels.copyWithin(0,1);
      levels[levels.length-1]=peak/32768;
      draw(live,levels);
      peak = 0;
      showProgress(session);
      scrollPrompter(session);
    },100);
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination);
    session.ready = true;
    session.counting = false;
    resetScroll();
    updateControls();
    checkScroll();
    showProgress(session);
    message.textContent = 'Recording. Stops automatically after 90 seconds.';
  }
  function unavailable(session) {
    if (capture!==session) return;
    finish(session,'Microphone unavailable. Allow microphone access or import your recording below.');
    if (options) options.open = true;
  }
  function countDown(session,seconds) {
    if (capture!==session) return;
    if (document.hidden) return cancelSetup();
    if (!seconds) {
      // Connect the audio graph only after the count. Setup audio never
      // enters the worklet, the take or its 90-second limit.
      try { begin(session); } catch { unavailable(session); }
      return;
    }
    cue.textContent=seconds;
    message.textContent='Recording starts in '+seconds+'…';
    session.timeout=setTimeout(()=>countDown(session,seconds-1),1000);
  }
  record.onclick = async () => {
    if (capture?.ready) {
      const session=capture;
      if (session.stopping) return;
      session.stopping=true;
      updateControls();
      session.node.port.postMessage('stop');
      // A suspended audio context may never deliver its final worklet message.
      clearTimeout(session.timeout);
      session.timeout = setTimeout(()=>finish(session),1000);
      return;
    }
    if (capture) return cancelSetup();
    if (take || saving || reading || controls.disabled) return;
    const session = capture = {chunks:[],samples:0,wasOpen:prompter.open};
    for (const audio of document.querySelectorAll('audio')) audio.pause();
    clock(0);
    updateControls();
    message.textContent = 'Allow microphone access to begin.';
    try {
      // The Snap receiver validates 44.1 kHz mono. Studio mics use the
      // same 48 kHz sample rate as the delivery WAV.
      const context = session.context = new AudioContext({sampleRate:snap?44100:48000});
      await context.resume();
      if (capture!==session) return;
      await context.audioWorklet.addModule('/microphone.js');
      if (capture!==session) return;
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (capture!==session) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      session.stream = stream;
      session.interrupted = () => finish(session,'Microphone disconnected. Check this take before continuing.');
      stream.getAudioTracks()[0].onended=session.interrupted;
      session.counting=Boolean(countIn?.checked);
      prompter.open = true;
      words.scrollTop=0;
      updateControls();
      checkScroll();
      countDown(session,session.counting?3:0);
      controls.scrollIntoView({block:'center'});
    } catch { unavailable(session); }
  };
  updateControls();
})();
