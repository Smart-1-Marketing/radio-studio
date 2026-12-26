// Work in sample frames throughout. A WAV can have non-audio chunks, padding
// and one or two channels. Editing must never mutate the source samples.
export function readPCM(buffer) {
  const data = new DataView(buffer);
  const id = at => String.fromCharCode(...new Uint8Array(buffer,at,4));
  const u32 = at => data.getUint32(at,true);
  const u16 = at => data.getUint16(at,true);
  function invalid() { throw new Error('Choose an uncompressed mono or stereo PCM WAV.'); }
  if (buffer.byteLength<44 || id(0)!=='RIFF' || id(8)!=='WAVE' || u32(4)!==buffer.byteLength-8) invalid();
  let rate,channels,bits,stride,offset,size;
  for (let i=12;i+8<=buffer.byteLength;) {
    const type=id(i), length=u32(i+4), start=i+8;
    if (start+length>buffer.byteLength) invalid();
    if (type==='fmt ') {
      if (rate || length<16 || u16(start)!==1) invalid();
      channels=u16(start+2);
      rate=u32(start+4);
      bits=u16(start+14);
      stride=channels*bits/8;
      if (![1,2].includes(channels) || ![8,16,24,32].includes(bits) || rate<8000 || rate>192000 ||
          u32(start+8)!==rate*stride || u16(start+12)!==stride) invalid();
    }
    if (type==='data') {
      if (offset) invalid();
      offset=start;
      size=length;
    }
    i=start+length+(length%2);
  }
  if (!size || !rate || size%stride) invalid();
  return {data,rate,channels,bits,stride,offset,frames:size/stride};
}

function sample(data,i,bits) {
  if (bits===16) return data.getInt16(i,true);
  if (bits===24) return data.getUint16(i,true)+(data.getInt8(i+2)<<16);
  if (bits===32) return data.getInt32(i,true);
  return data.getUint8(i)-128;
}

function header(size,rate,channels,bits) {
  const view = new DataView(new ArrayBuffer(44));
  const stride = channels*bits/8;
  function tag(at,str) { [...str].forEach((c,i)=>view.setUint8(at+i,c.charCodeAt(0))); }
  tag(0,'RIFF'); view.setUint32(4,size+36+(size%2),true); tag(8,'WAVE'); tag(12,'fmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,channels,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*stride,true);
  view.setUint16(32,stride,true); view.setUint16(34,bits,true);
  tag(36,'data'); view.setUint32(40,size,true);
  return view;
}

export function micPCM(chunks,rate,frames) {
  const raw = new Int16Array(frames);
  let i=0;
  for (const chunk of chunks) {
    raw.set(chunk,i);
    i+=chunk.length;
  }
  return {data:new DataView(raw.buffer),rate,frames,offset:0,bits:16,channels:1,stride:2};
}

// One peak per 5 ms, using the louder channel so opposite phases do not
// collapse to a misleading silent waveform. Only trim quiet outer edges.
export function analyze(pcm) {
  const {data,offset,bits,stride,rate,frames} = pcm;
  const scale = 2**(bits-1), step=Math.max(1,Math.floor(rate/200));
  const peaks = new Float32Array(Math.ceil(frames/step));
  let first=frames, last=0, peak=0;
  for (let j=0;j<peaks.length;j++) {
    const from=j*step;
    const end=Math.min(from+step,frames);
    let high=0;
    for (let i=offset+from*stride;i<offset+end*stride;i+=bits/8)
      high=Math.max(high,Math.abs(sample(data,i,bits)));
    peaks[j]=high/scale;
    peak=Math.max(peak,peaks[j]);
    if (peaks[j]>0.005) {
      first=Math.min(first,from);
      last=end;
    }
  }
  const start=last ? Math.max(0,first-Math.round(.08*rate)) : 0;
  const end=last ? Math.min(frames,last+Math.round(.18*rate)) : frames;
  return {step,peaks,peak,start,end};
}

export function selectionPeak(pcm,info,start,end) {
  const {step,peaks}=info;
  const {offset,data,bits,stride}=pcm;
  let peak=0;
  for (let j=Math.floor(start/step);j<Math.ceil(end/step);j++) {
    if (j*step>=start && (j+1)*step<=end) peak=Math.max(peak,peaks[j]);
    else {
      const last=offset+Math.min(end,(j+1)*step)*stride;
      for (let i=offset+Math.max(start,j*step)*stride;i<last;i+=bits/8)
        peak=Math.max(peak,Math.abs(sample(data,i,bits))/2**(bits-1));
    }
  }
  return peak;
}

// Bound boosts to 12 dB. Very quiet or silent audio should be re-recorded.
export const gainToTarget = peak => peak>0.005 ? Math.min(10**.6,10**(-3/20)/peak) : 1;

export function cutWav(pcm,start,end,gain=1) {
  const {data,offset,frames,bits,stride,rate,channels} = pcm;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start<0 || end>frames || start>=end ||
      !Number.isFinite(gain) || gain<=0) throw new Error('Check the start and end of this take.');
  const size=(end-start)*stride;
  const source=new Uint8Array(data.buffer,offset+start*stride,size);
  const bytes=gain===1 ? source : source.slice();
  if (gain!==1) {
    const view=new DataView(bytes.buffer);
    const max=2**(bits-1);
    for (let i=0;i<size;i+=bits/8) {
      const value=Math.max(-max,Math.min(max-1,Math.round(sample(view,i,bits)*gain)));
      if (bits===8) view.setUint8(i,value+128);
      if (bits===16) view.setInt16(i,value,true);
      if (bits===24) {
        view.setUint16(i,value,true);
        view.setInt8(i+2,value>>16);
      }
      if (bits===32) view.setInt32(i,value,true);
    }
  }
  return new Blob([header(size,rate,channels,bits),bytes,new Uint8Array(size%2)],{type:'audio/wav'});
}

export function deliveryWav(audio,target=0) {
  const rate = 48000;
  const channels=audio.numberOfChannels;
  if (audio.sampleRate!==rate || ![1,2].includes(channels) || !audio.length || audio.length>rate*180 ||
      ![0,15,30,60].includes(target)) throw new Error('Unsupported audio.');
  const frames=Math.max(audio.length,target*rate);
  const samples = new DataView(new ArrayBuffer(2*channels*frames));
  for (let c=0;c<channels;c++) {
    const values=audio.getChannelData(c);
    for (let i=0;i<audio.length;i++) {
      const value=Math.max(-1,Math.min(1,values[i]));
      samples.setInt16((i*channels+c)*2,Math.round(value*(value<0?32768:32767)),true);
    }
  }
  return new Blob([header(samples.byteLength,rate,channels,16),samples],{type:'audio/wav'});
}

// Compressed voice files stay on the device. Probe their length before asking
// Web Audio to expand them, then verify the resulting sample count as well.
const voiceLimit=12*1024*1024;
const durationError='Choose a recording of 90 seconds or less.';
const formatError='Choose a mono or stereo MP3, M4A or uncompressed PCM WAV.';
function voiceType(bytes) {
  if (bytes.byteLength<12) throw new Error(formatError);
  const view=new DataView(bytes);
  const tag=(at,n)=>String.fromCharCode(...new Uint8Array(bytes,at,n));
  if (tag(0,4)==='RIFF' && tag(8,4)==='WAVE') return 'audio/wav';
  if (tag(4,4)==='ftyp' && /^(M4A |isom|iso2|mp41|mp42)$/.test(tag(8,4))) return 'audio/mp4';
  // MP3 frames may follow a variable length ID3v2 tag.
  let at=0;
  if (tag(0,3)==='ID3') {
    for (let i=6;i<=9;i++) {
      const digit=view.getUint8(i);
      if (digit>127) throw new Error(formatError);
      at=at*128+digit;
    }
    at+=10;
  }
  if (at+4<=bytes.byteLength && (view.getUint16(at)&0xffe6)===0xffe2) return 'audio/mpeg';
  throw new Error(formatError);
}

async function voiceDuration(bytes,type) {
  const probe=document.createElement(type==='audio/mp4'?'video':'audio');
  const url=URL.createObjectURL(new Blob([bytes],{type}));
  let timer;
  try {
    await new Promise((resolve,reject)=>{
      timer=setTimeout(reject,10000);
      probe.onloadedmetadata=resolve;
      probe.onerror=reject;
      probe.preload='metadata';
      probe.src=url;
    });
    if (probe.videoWidth || !Number.isFinite(probe.duration) || probe.duration<=0) throw new Error(formatError);
    return probe.duration;
  } finally {
    clearTimeout(timer);
    probe.onloadedmetadata=probe.onerror=null;
    probe.removeAttribute('src');
    probe.load();
    URL.revokeObjectURL(url);
  }
}

function decodeVoice(bytes,rate) {
  return new OfflineAudioContext(2,1,rate).decodeAudioData(bytes);
}

export async function importVoice(file,snap,{duration=voiceDuration,decode=decodeVoice}={}) {
  if (!file?.size || file.size>voiceLimit) throw new Error('Choose a nonempty recording of 12 MiB or less.');
  const bytes=await file.arrayBuffer();
  const type=voiceType(bytes);
  if (type==='audio/wav') {
    const source=readPCM(bytes);
    // Preserve the original studio WAV and any cue markers until an edit.
    if (!snap) return {source,wav:new Blob([bytes],{type})};
    if (source.frames>source.rate*90) throw new Error(durationError);
    // Snap takes use the same 44.1 kHz, mono, metadata-free format as its mic.
    if (source.rate===44100 && source.channels===1 && source.bits===16)
      return {source,wav:cutWav(source,0,source.frames)};
  }
  const unsupported=type==='audio/mp4'?
    'This browser couldn’t read the M4A. Try an MP3 or PCM WAV, or use the microphone.':formatError;
  if (type!=='audio/wav') {
    let seconds;
    try { seconds=await duration(bytes,type); } catch { throw new Error(unsupported); }
    // Some MP3 headers count encoder delay that the decoder removes.
    if (!Number.isFinite(seconds) || seconds<=0 || seconds>90.25) throw new Error(durationError);
  }
  const rate=snap?44100:48000;
  let decoded;
  try { decoded=await decode(bytes,rate); } catch { throw new Error(unsupported); }
  const {length,numberOfChannels}=decoded;
  if (![1,2].includes(numberOfChannels) || decoded.sampleRate!==rate || !Number.isSafeInteger(length) || length<=0)
    throw new Error(formatError);
  if (length>rate*90) throw new Error(durationError);
  // Keep stereo where the studio can store it. Never cut an overrun to fit.
  const mono=snap || (numberOfChannels===2 && length*4+44>voiceLimit);
  let wav;
  if (!mono) {
    wav=deliveryWav(decoded);
  } else {
    const left=decoded.getChannelData(0);
    const right=numberOfChannels===2?decoded.getChannelData(1):left;
    const samples=new DataView(new ArrayBuffer(length*2));
    let peak=0;
    for (let i=0;i<length;i++) {
      const value=Math.min(1,Math.max(-1,(left[i]+right[i])/2));
      peak=Math.max(peak,Math.abs(value));
      samples.setInt16(i*2,Math.round(value*(value<0?32768:32767)),true);
    }
    if (!Number.isFinite(peak) || peak<.0001)
      throw new Error('No audible voice after converting to mono. Try a different recording.');
    wav=new Blob([header(samples.byteLength,rate,1,16),samples],{type:'audio/wav'});
  }
  const source=readPCM(await wav.arrayBuffer());
  return {source,wav};
}

export function timing(seconds,target) {
  const over=seconds-target;
  const difference=Math.abs(over);
  const length=difference<.01 ? '<0.01' : difference.toFixed(2);
  const delta = difference<1e-8 ? 'On target' : length+' s '+(over>0?'over':'under');
  return seconds.toFixed(2)+' s · '+delta+' · '+target+' s slot';
}

// Base the on-air clock on captured frames. The UI timer can be delayed when
// the tab is busy. Round time remaining up and elapsed time down.
export function slotProgress(frames,rate,target) {
  const remaining=target*rate-frames;
  const seconds=Math.floor(frames/rate);
  const elapsed=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')+'.'+Math.floor((frames%rate)*10/rate);
  const stage=remaining<=0?'over':remaining<=5*rate?'ending':'reading';
  const label=remaining>0 ? Math.ceil(remaining/rate)+' sec left' :
    -remaining<rate/10 ? 'Target reached' : (Math.floor(-remaining*10/rate)/10).toFixed(1)+' sec over';
  return {elapsed,stage,label,value:Math.min(frames/rate,target)};
}

function setupExport(panel) {
  const player=document.querySelector('#recording audio[aria-label="Saved recording"]');
  const prepare=panel.querySelector('#prepare-export');
  const status=panel.querySelector('[role=status]');
  const pad=panel.querySelector('#pad-export');
  const target=Number(panel.dataset.target);
  const link=panel.querySelector('a');
  const label=panel.querySelector('.audio-duration');
  if (!player || !window.OfflineAudioContext) return;
  panel.hidden=false;
  function showLength() {
    label.textContent=Number.isFinite(player.duration) ? timing(player.duration,target) : 'Check the saved recording';
  }
  player.addEventListener('loadedmetadata',showLength);
  player.addEventListener('error',showLength);
  if (player.readyState) showLength();
  prepare.onclick = async () => {
    prepare.disabled=true;
    status.textContent='Making a local copy…';
    try {
      const url = new URL(player.src);
      url.searchParams.set('take',panel.dataset.take);
      const res=await fetch(url,{redirect:'error'});
      if (!res.ok) throw new Error();
      const bytes=await res.arrayBuffer();
      // Bound memory before expanding long or unusually low-rate WAV files.
      if (res.headers.get('content-type')?.startsWith('audio/wav')) {
        const pcm=readPCM(bytes);
        if (pcm.frames>pcm.rate*180) throw new Error();
      } else if (!Number.isFinite(player.duration) || player.duration>180) throw new Error();
      const context=new OfflineAudioContext(2,1,48000);
      const decoded=await context.decodeAudioData(bytes);
      const mode=decoded.numberOfChannels===1?'mono':'stereo';
      function render() {
        const blob=deliveryWav(decoded,pad.checked?target:0);
        const previous=link.getAttribute('href');
        link.href=URL.createObjectURL(blob);
        if (previous) URL.revokeObjectURL(previous);
        const seconds=pad.checked?target:decoded.length/48000;
        link.download='spot-'+panel.dataset.spot+'-48k-'+mode+(pad.checked?'-'+target+'s':'')+'.wav';
        link.textContent='Download 48 kHz WAV · '+mode;
        status.textContent=seconds.toFixed(3)+' s · 16-bit PCM · '+mode+' · '+(pad.checked?'Silence added at the end.':'No gain or timing adjustment.');
      }
      if (decoded.length<target*48000) pad.parentElement.hidden=false;
      pad.onchange=render;
      render();
      prepare.hidden=true;
      panel.querySelector('.export-ready').hidden=false;
    } catch {
      prepare.disabled=false;
      status.textContent='Couldn’t prepare this copy. Reopen the spot or download the original. Conversion supports recordings up to three minutes.';
    }
  };
}

if (typeof document!=='undefined') {
  const panel=document.querySelector('#audio-export');
  if (panel) setupExport(panel);
}
