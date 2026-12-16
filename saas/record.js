(() => {
  const controls = document.querySelector('#record-actions');
  if (!controls) return;
  const snap = controls.hasAttribute('data-snap');
  const consent = document.querySelector('#snap-consent');
  const form = controls.querySelector('#upload');
  const upload = form.querySelector('button');
  const options = controls.querySelector('#record-options');
  const record = controls.querySelector('#record');
  const message = controls.querySelector('#record-status');
  const elapsed = controls.querySelector('#record-time');
  const level = controls.querySelector('meter');
  const prompter = controls.querySelector('#prompter');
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
    const busy = Boolean(capture || take || saving);
    if (script) script.readOnly = busy;
    record.hidden = Boolean(take);
    record.disabled = saving || Boolean(capture && !capture.ready);
    record.textContent = capture?.ready ? 'Stop recording' : 'Record with microphone';
    controls.classList.toggle('on-air', Boolean(capture?.ready));
    level.hidden = !capture?.ready;
    if (options) options.hidden = busy;
    preview.hidden = !take;
    if (upload) upload.disabled = saving;
    if (consent) consent.disabled = saving;
    discard.disabled = saveButton.disabled = saving;
    if (busy) window.addEventListener('beforeunload',warn);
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
    if (take) URL.revokeObjectURL(download.href);
    player.removeAttribute('src');
    player.load();
    download.removeAttribute('href');
    take = null;
  }
  discard.onclick = () => {
    clearTake();
    clock(0);
    if (snap) prompter.open = true;
    if (consent) consent.checked = false;
    message.textContent = 'Take discarded. Ready to record again.';
    updateControls();
    record.focus();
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
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (snap) return;
    const file = form.querySelector('input[type=file]').files[0];
    if (!take && file) save(file);
  };
  saveButton.onclick = () => { if (take) save(take); };

  function wav(chunks,rate) {
    const size = chunks.reduce((sum,c)=>sum+c.byteLength,0);
    const buffer = new ArrayBuffer(44);
    const header = new DataView(buffer);
    function tag(at,str) { [...str].forEach((c,i)=>header.setUint8(at+i,c.charCodeAt(0))); }
    tag(0,'RIFF'); header.setUint32(4,size+36,true); tag(8,'WAVE'); tag(12,'fmt ');
    header.setUint32(16,16,true); header.setUint16(20,1,true); header.setUint16(22,1,true);
    header.setUint32(24,rate,true); header.setUint32(28,rate*2,true);
    header.setUint16(32,2,true); header.setUint16(34,16,true);
    tag(36,'data'); header.setUint32(40,size,true);
    return new Blob([buffer,...chunks],{type:'audio/wav'});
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
    prompter.open = false;
    message.textContent = reason || 'No audio was captured. Try recording again.';
    if (session.samples) {
      take = wav(session.chunks,session.context.sampleRate);
      player.src = download.href = URL.createObjectURL(take);
      clock(Math.floor(session.samples / session.context.sampleRate));
      message.textContent = reason || (snap ? 'Your take is on this device. Listen before you send it.'
        : 'Your take is on this device. Save it to add it to this spot.');
    }
    updateControls();
    if (take) player.focus();
  }
  window.addEventListener('pagehide',()=>{
    if (capture) finish(capture,'Recording interrupted.');
  });

  record.onclick = async () => {
    if (capture?.ready) {
      record.disabled = true;
      capture.node.port.postMessage('stop');
      // A suspended audio context may never deliver its final worklet message.
      const session = capture;
      clearTimeout(session.timeout);
      session.timeout = setTimeout(()=>finish(session),1000);
      return;
    }
    if (capture || take || saving) return;
    const session = capture = {chunks:[],samples:0};
    document.querySelector('#recording > audio')?.pause();
    clock(0);
    updateControls();
    message.textContent = 'Allow microphone access to begin.';
    try {
      const context = session.context = new AudioContext({sampleRate:44100});
      await context.resume();
      await context.audioWorklet.addModule('/microphone.js');
      if (capture!==session) return;
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (capture!==session) {
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      session.stream = stream;
      const node = session.node = new AudioWorkletNode(context,'station-microphone');
      const interrupted = () => finish(session,'Microphone disconnected. Check this take before continuing.');
      stream.getAudioTracks()[0].onended = interrupted;
      node.onprocessorerror = interrupted;
      // Release the microphone even if the worklet stops delivering samples.
      session.timeout = setTimeout(interrupted,91000);
      let peak = 0;
      node.port.onmessage = ({data}) => {
        if (data==='done') return finish(session);
        session.chunks.push(data);
        session.samples += data.length;
        for (const sample of data) peak = Math.max(peak,Math.abs(sample));
      };
      level.value = 0;
      session.timer = setInterval(()=>{
        level.value = Math.sqrt(peak/32768);
        peak = 0;
        clock(Math.floor(session.samples/context.sampleRate));
      },100);
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination);
      session.ready = true;
      prompter.open = true;
      prompter.querySelector('p').scrollTop = 0;
      updateControls();
      controls.scrollIntoView({block:'center'});
      message.textContent = 'Recording. Stops automatically after 90 seconds.';
    } catch {
      if (capture!==session) return;
      finish(session,snap ? 'Microphone unavailable. Allow microphone access in this browser and try again.'
        : 'Microphone unavailable. Allow microphone access or upload a WAV.');
      if (options) options.open = true;
    }
  };
  updateControls();
})();
