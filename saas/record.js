const form = document.querySelector('#upload');
const record = document.querySelector('#record');
const status = document.querySelector('#record-status');
const file = form.querySelector('input[type=file]');
let stopRecording;
let recorded;
const saveButton = document.createElement('button');
saveButton.textContent = 'Save microphone take';
saveButton.hidden = true;
record.after(saveButton);

async function save(blob) {
  const fields = new URLSearchParams({version:form.elements.version.value,take:form.elements.take.value});
  status.textContent = 'Saving recording…';
  try {
    const response = await fetch(form.action+'?'+fields,{method:'POST',body:blob,
      headers:{'Content-Type':'audio/wav'},redirect:'error'});
    if (!response.ok) {
      const doc = new DOMParser().parseFromString(await response.text(),'text/html');
      throw new Error(doc.querySelector('main p')?.textContent || 'Recording could not be saved.');
    }
    location.reload();
  } catch (error) { status.textContent = error.message; }
}
form.onsubmit = event => { event.preventDefault(); if (file.files[0]) save(file.files[0]); };
saveButton.onclick = () => { if (recorded) save(recorded); };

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

record.onclick = async () => {
  if (stopRecording) { record.disabled=true; stopRecording(); return; }
  record.disabled = true;
  let context, stream;
  async function release() {
    stream?.getTracks().forEach(track=>track.stop());
    if (context && context.state!=='closed') await context.close();
    stopRecording = null;
    record.disabled = false;
    record.textContent = 'Record with microphone';
  }
  try {
    context = new AudioContext({sampleRate:44100});
    await context.resume();
    stream = await navigator.mediaDevices.getUserMedia({audio:true});
    await context.audioWorklet.addModule('/microphone.js');
    const mic = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context,'station-microphone');
    const chunks = [];
    node.port.onmessage = async event => {
      if (event.data!=='done') { chunks.push(event.data); return; }
      if (chunks.length) {
        recorded = wav(chunks,context.sampleRate);
        saveButton.hidden = false;
        status.textContent = 'Recording ready. Save it to use it for this spot.';
      } else status.textContent = 'No audio was captured. Try recording again.';
      await release();
    };
    mic.connect(node);
    node.connect(context.destination);
    stopRecording = () => node.port.postMessage('stop');
    record.disabled=false;
    record.textContent='Stop recording';
    status.textContent='Recording. Stops automatically after 90 seconds.';
  } catch {
    await release();
    status.textContent='Microphone unavailable. Allow microphone access or upload a WAV.';
  }
};

const copyLink = document.querySelector('#copy-link');
if (copyLink) copyLink.onclick = async () => {
  const link = document.querySelector('#review-link');
  const message = document.querySelector('#copy-status');
  try {
    await navigator.clipboard.writeText(link.value);
    message.textContent = ' Link copied.';
  } catch {
    link.select();
    message.textContent = ' Select Copy to copy this link.';
  }
};
