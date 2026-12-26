import { deliveryWav, readPCM } from './audio-tools.js';

const rate=48000, hop=rate/10;
const db=amplitude=>20*Math.log10(amplitude);
const lufs=energy=>-0.691+10*Math.log10(energy);

// Three intermediate samples per interval plus the original. Blackman-windowed
// sinc interpolation at 4x is an estimate, not a calibrated true peak meter.
const taps=24, margin=taps/2-1;
function kernel(offset) {
  const coefficients=Array.from({length:taps},(_,i)=>{
    const x=Math.PI*(i-margin-offset);
    const w=x/(taps/2);
    return Math.sin(x)/x*(.42+.5*Math.cos(w)+.08*Math.cos(2*w));
  });
  const sum=coefficients.reduce((a,b)=>a+b);
  return Float64Array.from(coefficients,v=>v/sum);
}
const quarter=kernel(.25), half=kernel(.5);

function peakBetween(samples,from,to,buffer) {
  // Preserve filter overlap at each hop. Pad only the edges of the whole take.
  const start=from-margin;
  const end=to+margin+1;
  if (start<0 || end>samples.length) buffer.fill(0);
  buffer.set(samples.subarray(Math.max(0,start),Math.min(samples.length,end)),Math.max(0,-start));
  let peak=0;
  for(let i=0;i<to-from;i++) {
    let a=0,b=0,c=0;
    for(let j=0;j<taps;j++) {
      const value=buffer[i+j];
      a+=value*quarter[j];
      b+=value*half[j];
      c+=value*quarter[taps-1-j];
    }
    peak=Math.max(peak,Math.abs(a),Math.abs(b),Math.abs(c));
  }
  return peak;
}

// BS.1770 K weighting at exactly 48 kHz, followed by 400 ms blocks
// overlapping by 75%. Sum channel energies, without duplicating mono.
function* scan(audio) {
  const {sampleRate,numberOfChannels,length}=audio;
  if (sampleRate!==rate || ![1,2].includes(numberOfChannels) ||
      !Number.isInteger(length) || length<1 || length>180*rate)
    throw new Error('Use a mono or stereo take up to three minutes long.');
  const energy=new Float64Array(Math.floor(length/hop));
  const buffer=new Float32Array(hop+taps-1);
  let peak=0, truePeak=0, clipped=false;
  for (let c=0;c<numberOfChannels;c++) {
    const samples=audio.getChannelData(c);
    if (samples.length!==length) throw new Error('Incomplete recording.');
    let x1=0,x2=0,y1=0,y2=0,z1=0,z2=0;
    for (let start=0;start<length;start+=hop) {
      const end=Math.min(start+hop,length);
      let sum=0;
      for (let i=start;i<end;i++) {
        const x=samples[i];
        peak=Math.max(peak,Math.abs(x));
        if (Math.abs(x)>1 || (Math.abs(x)>=32767/32768 && Math.abs(x1)>=32767/32768)) clipped=true;
        const y=1.53512485958697*x-2.69169618940638*x1+1.19839281085285*x2+
          1.69065929318241*y1-.73248077421585*y2;
        const z=y-2*y1+y2+1.99004745483398*z1-.99007225036621*z2;
        x2=x1; x1=x; y2=y1; y1=y; z2=z1; z1=z;
        sum+=z*z;
      }
      if (!Number.isFinite(sum)) throw new Error('Invalid audio samples.');
      if (end-start===hop) energy[start/hop]+=sum/hop;
      truePeak=Math.max(truePeak,peak,peakBetween(samples,start,end,buffer));
      yield;
    }
  }
  function gatedMean(threshold) {
    let sum=0,n=0;
    for (let i=3;i<energy.length;i++) {
      const block=(energy[i-3]+energy[i-2]+energy[i-1]+energy[i])/4;
      if (block>threshold) { sum+=block; n++; }
    }
    return n ? sum/n : 0;
  }
  const absolute=10**((-70+.691)/10);
  const relative=gatedMean(absolute)/10;
  return {integrated:lufs(gatedMean(Math.max(absolute,relative))),peakDb:db(peak),
    truePeakDb:db(truePeak),clipped,seconds:length/rate};
}

export function measureLoudness(audio) {
  const steps=scan(audio);
  let step=steps.next();
  while (!step.done) step=steps.next();
  return step.value;
}

// Yield between groups of blocks to keep controls responsive on phones.
async function scanInBrowser(audio) {
  const steps=scan(audio);
  let start=performance.now();
  for (;;) {
    const step=steps.next();
    if (step.done) return step.value;
    if (performance.now()-start>16) {
      await new Promise(resolve=>setTimeout(resolve,0));
      start=performance.now();
    }
  }
}

export function gainPlan(reading,target,ceiling) {
  if (!Number.isFinite(target) || target< -36 || target> -10 ||
      !Number.isFinite(ceiling) || ceiling< -9 || ceiling> -1)
    throw new Error('Invalid level target.');
  if (!Number.isFinite(reading.integrated) || !Number.isFinite(reading.truePeakDb)) return null;
  const ideal=target-reading.integrated;
  // Leave a little extra space for quantization when approaching the ceiling.
  const gain=Math.min(ideal,12,ceiling-reading.truePeakDb-.02);
  return {gain,limited:gain<ideal,integrated:reading.integrated+gain,
    truePeakDb:reading.truePeakDb+gain};
}

// Build a separate copy. Remeasure its actual quantized samples, since a very
// quiet passage can cross the absolute gate when the level is changed.
export function adjustedWav(audio,plan) {
  if (!plan || !Number.isFinite(plan.gain) || plan.gain>12) throw new Error('Invalid gain.');
  const factor=10**(plan.gain/20);
  return deliveryWav({
    numberOfChannels:audio.numberOfChannels, length:audio.length, sampleRate:audio.sampleRate,
    getChannelData:c=>Float32Array.from(audio.getChannelData(c),value=>value*factor)
  });
}

export function readCopy(buffer) {
  const pcm=readPCM(buffer);
  if (pcm.bits!==16 || pcm.rate!==rate) throw new Error('Unexpected WAV format.');
  return {numberOfChannels:pcm.channels,length:pcm.frames,sampleRate:pcm.rate,
    getChannelData(c) {
      const samples=new Float32Array(pcm.frames);
      for (let i=0;i<samples.length;i++)
        samples[i]=pcm.data.getInt16(pcm.offset+i*pcm.stride+2*c,true)/32768;
      return samples;
    }};
}

const presets={broadcast:[-24,-2],ebu:[-23,-1],digital:[-16,-1]};
const fixed=n=>Number.isFinite(n)?(Math.abs(n)<.05?0:n).toFixed(1):'—';
const signed=n=>(n>0?'+':'')+fixed(n);

async function decodeSaved(panel) {
  if (!window.OfflineAudioContext) throw new Error('No offline audio decoder.');
  const player=document.querySelector('#recording > audio[aria-label="Saved recording"]');
  const response=await fetch(panel.dataset.source,{redirect:'error'});
  if (!response.ok) throw new Error('Saved recording unavailable.');
  const bytes=await response.arrayBuffer();
  if (bytes.byteLength>12*1024*1024) throw new Error('File too large.');
  if (response.headers.get('content-type')?.startsWith('audio/wav')) {
    const pcm=readPCM(bytes);
    if (pcm.frames>pcm.rate*180) throw new Error('Too long.');
    // Avoid resampling and keep source full-scale samples intact when possible.
    if (pcm.rate===rate && pcm.bits===16) return readCopy(bytes);
  } else if (!Number.isFinite(player?.duration) || player.duration>180) {
    throw new Error('Duration unavailable.');
  }
  const decoder=new OfflineAudioContext(2,1,rate);
  return decoder.decodeAudioData(bytes);
}

function setup(panel) {
  const find=id=>panel.querySelector('#level-'+id);
  const check=panel.querySelector('#check-loudness');
  const status=find('status'), preset=find('preset'), goal=find('goal'), limit=find('limit');
  const prepare=find('prepare'), copy=find('copy'), results=find('results');
  const preview=copy.querySelector('audio'), download=copy.querySelector('a');
  const custom=panel.querySelector('.level-custom');
  const target=Number(panel.dataset.target);
  let audio,reading,plan,expected,ceiling;
  panel.hidden=false;

  function message(text,state='') {
    status.textContent=text;
    status.dataset.state=state;
  }
  function forgetCopy() {
    const url=download.getAttribute('href');
    if (url) {
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      download.removeAttribute('href');
      URL.revokeObjectURL(url);
    }
    copy.hidden=true;
  }
  function update() {
    forgetCopy();
    plan=null;
    custom.hidden=preset.value!=='custom';
    prepare.hidden=true;
    find('note').textContent='';
    find('description').hidden=true;
    const integrated=find('integrated'), peak=find('peak');
    integrated.textContent=Number.isFinite(reading.integrated)?fixed(reading.integrated)+' LUFS':'No reading';
    peak.textContent=Number.isFinite(reading.truePeakDb)?fixed(reading.truePeakDb)+' dBTP':'Silent';
    if (!custom.hidden && (!goal.validity.valid || !limit.validity.valid)) {
      find('target').textContent='Custom target';
      message('Use 0.5 dB steps. Choose −36 to −10 LUFS and a ceiling from −9 to −1 dBTP.','warn');
      return;
    }
    [expected,ceiling]=presets[preset.value] || [goal.valueAsNumber,limit.valueAsNumber];
    find('target').textContent=expected+' LUFS · '+ceiling+' dBTP ceiling';
    const diff=reading.integrated-expected;
    const tooLoud=diff>1, tooQuiet=diff< -1, hot=reading.truePeakDb>ceiling;
    const over=reading.seconds>target;
    integrated.toggleAttribute('data-high',tooLoud || tooQuiet);
    peak.toggleAttribute('data-high',hot || reading.clipped);
    plan=gainPlan(reading,expected,ceiling);
    if (!plan) {
      message(reading.seconds<.4?'Too short for a loudness reading. Record at least 0.4 seconds.':
        'No measurable program audio. Check your input and record again.','warn');
      return;
    }
    const issues=[];
    if (reading.clipped) issues.push('Possible clipping. A lower recording level and a new take may help. Turning down a copy cannot repair distortion.');
    if (hot) {
      const excess=reading.truePeakDb-ceiling;
      issues.push('The estimated peak exceeds the ceiling by '+(excess<.05?'less than 0.05':fixed(excess))+' dB.');
    }
    if (over) {
      const excess=reading.seconds-target;
      issues.push('Over the '+target+'s slot by '+(excess<.01?'less than 0.01':excess.toFixed(2))+'s. Trim a new version before delivery.');
    }
    const label=tooLoud?'Louder than target by '+fixed(diff)+' LU':tooQuiet?'Quieter than target by '+fixed(-diff)+' LU':
      hot || reading.clipped?'Check peaks before delivery':over?'Levels in range · Check length':'Levels in range';
    message(label,issues.length || tooLoud || tooQuiet?'warn':'good');
    if (plan.limited && plan.integrated<expected-1)
      issues.push('The boost limit or peak ceiling keeps this copy below target. Try a more even read.');
    find('note').textContent=issues.join(' ');
    prepare.hidden=Math.abs(plan.gain)<.05 && !hot;
    prepare.textContent='Prepare adjusted WAV · '+signed(plan.gain)+' dB';
    find('description').hidden=prepare.hidden;
  }

  check.onclick=async()=>{
    check.disabled=true;
    message('Checking the saved recording on this device…');
    try {
      audio=await decodeSaved(panel);
      reading=await scanInBrowser(audio);
      find('format').textContent=(audio.numberOfChannels===1?'Mono':'Stereo')+' · '+reading.seconds.toFixed(2)+
        's · Sample peak '+fixed(reading.peakDb)+' dBFS · Measured at 48 kHz';
      update();
      results.hidden=false;
      find('heading').hidden=false;
      check.hidden=true;
      status.focus({preventScroll:true});
    } catch {
      check.disabled=false;
      message(window.OfflineAudioContext?
        'Couldn’t check this take. Reopen the spot or try a recording up to three minutes long.':
        'This device cannot measure loudness. Try a recent browser.','warn');
    }
  };
  preset.onchange=goal.oninput=limit.oninput=update;
  prepare.onclick=async()=>{
    if (!plan || prepare.disabled) return;
    const selected=plan;
    prepare.disabled=true;
    const label=prepare.textContent;
    prepare.textContent='Preparing and verifying…';
    try {
      const blob=adjustedWav(audio,selected);
      const measured=await scanInBrowser(readCopy(await blob.arrayBuffer()));
      if (selected!==plan) return;
      if (!Number.isFinite(measured.integrated) || measured.truePeakDb>ceiling)
        throw new Error('Copy failed its level check.');
      const filename='spot-'+panel.dataset.spot+'-adjusted-48k.wav';
      download.download=filename;
      const url=URL.createObjectURL(blob);
      preview.src=url;
      download.href=url;
      find('verified').textContent='Adjusted copy · '+fixed(measured.integrated)+' LUFS · '+
        fixed(measured.truePeakDb)+' dBTP estimated · 48 kHz, 16-bit PCM'+
        (Math.abs(measured.integrated-expected)>1?' · Outside the target range':'');
      prepare.hidden=true;
      copy.hidden=false;
      download.focus({preventScroll:true});
    } catch {
      if (selected===plan) message('Couldn’t verify this copy. Try a lower target or adjust the take.','warn');
    } finally {
      if (selected===plan) prepare.textContent=label;
      prepare.disabled=false;
    }
  };
}

if (typeof document!=='undefined') {
  const panel=document.querySelector('#loudness');
  if (panel) setup(panel);
}
